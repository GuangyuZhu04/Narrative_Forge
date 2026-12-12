"""Native lifecycle controls for the windowed macOS desktop application.

PyObjC is loaded only by the macOS application launcher. Other platforms and
normal backend development do not need the Cocoa dependency.
"""
from __future__ import annotations

import threading
import traceback
import webbrowser
from socket import socket


def run_macos_desktop(server, url: str, listener: socket) -> None:
    import objc
    from AppKit import (
        NSAlert,
        NSApplication,
        NSApplicationActivationPolicyRegular,
        NSBackingStoreBuffered,
        NSButton,
        NSMenu,
        NSMenuItem,
        NSTextField,
        NSTerminateLater,
        NSTerminateNow,
        NSWindow,
        NSWindowStyleMaskClosable,
        NSWindowStyleMaskMiniaturizable,
        NSWindowStyleMaskTitled,
    )
    from Foundation import NSMakeRect, NSObject, NSRunLoop, NSRunLoopCommonModes, NSTimer

    application = NSApplication.sharedApplication()
    application.setActivationPolicy_(NSApplicationActivationPolicyRegular)
    finished = threading.Event()
    failures: list[str] = []

    def serve() -> None:
        try:
            server.run(sockets=[listener])
        except BaseException as exc:
            traceback.print_exc()
            failures.append(f"{type(exc).__name__}: {exc}")
        finally:
            server.should_exit = True
            finished.set()

    worker = threading.Thread(target=serve, name="desktop-server", daemon=True)

    class NarrativeForgeController(NSObject):
        @objc.python_method
        def set_status(self, text: str) -> None:
            self.status.setStringValue_(text)

        def openBrowser_(self, sender):
            if server.started and not server.should_exit:
                webbrowser.open(url)

        def quit_(self, sender):
            application.terminate_(sender)

        def windowShouldClose_(self, sender):
            application.terminate_(sender)
            return False

        def applicationShouldTerminate_(self, sender):
            server.should_exit = True
            if finished.is_set() or not worker.is_alive():
                return NSTerminateNow
            self.termination_pending = True
            self.set_status("正在退出，等待本地服务关闭…")
            self.open_button.setEnabled_(False)
            return NSTerminateLater

        def pollServer_(self, timer):
            if self.termination_pending:
                if finished.is_set():
                    application.replyToApplicationShouldTerminate_(True)
                return
            if finished.is_set():
                self.open_button.setEnabled_(False)
                self.set_status("本地服务已停止。")
                if not self.failure_shown:
                    self.failure_shown = True
                    alert = NSAlert.alloc().init()
                    alert.setMessageText_("文脉工坊启动失败" if not self.ready else "本地服务意外停止")
                    alert.setInformativeText_(
                        (failures[0] if failures else "本地服务未能保持运行，请检查端口和运行日志。")
                        + "\n详细日志：运行目录中的 logs/desktop.log。"
                    )
                    alert.addButtonWithTitle_("退出")
                    alert.runModal()
                    application.terminate_(None)
                return
            if server.started and not self.ready:
                self.ready = True
                self.set_status("本地服务已就绪，可在浏览器中开始写作。")
                self.open_button.setEnabled_(True)

    controller = NarrativeForgeController.alloc().init()
    controller.termination_pending = False
    controller.failure_shown = False
    controller.ready = False
    application.setDelegate_(controller)

    menu_bar = NSMenu.alloc().initWithTitle_("")
    app_menu_item = NSMenuItem.alloc().initWithTitle_action_keyEquivalent_("", None, "")
    menu_bar.addItem_(app_menu_item)
    app_menu = NSMenu.alloc().initWithTitle_("文脉工坊")
    for title, action, key in (
        ("在浏览器中打开", "openBrowser:", "o"),
        ("退出文脉工坊", "quit:", "q"),
    ):
        menu_item = NSMenuItem.alloc().initWithTitle_action_keyEquivalent_(title, action, key)
        menu_item.setTarget_(controller)
        app_menu.addItem_(menu_item)
    app_menu_item.setSubmenu_(app_menu)
    application.setMainMenu_(menu_bar)

    window = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
        NSMakeRect(0, 0, 520, 190),
        NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable,
        NSBackingStoreBuffered,
        False,
    )
    window.setTitle_("文脉工坊")
    window.setReleasedWhenClosed_(False)
    window.setDelegate_(controller)
    content = window.contentView()

    def label(text: str, rect, *, selectable: bool = False):
        field = NSTextField.alloc().initWithFrame_(rect)
        field.setStringValue_(text)
        field.setBezeled_(False)
        field.setDrawsBackground_(False)
        field.setEditable_(False)
        field.setSelectable_(selectable)
        content.addSubview_(field)
        return field

    controller.status = label("正在启动本地服务…", NSMakeRect(24, 140, 472, 26))
    label(url, NSMakeRect(24, 103, 472, 26), selectable=True)
    label("关闭此窗口或按 Command+Q 退出程序。", NSMakeRect(24, 73, 472, 24))
    open_button = NSButton.alloc().initWithFrame_(NSMakeRect(24, 20, 170, 32))
    open_button.setTitle_("在浏览器中打开")
    open_button.setTarget_(controller)
    open_button.setAction_("openBrowser:")
    open_button.setEnabled_(False)
    content.addSubview_(open_button)
    controller.open_button = open_button
    quit_button = NSButton.alloc().initWithFrame_(NSMakeRect(376, 20, 120, 32))
    quit_button.setTitle_("退出")
    quit_button.setTarget_(controller)
    quit_button.setAction_("quit:")
    content.addSubview_(quit_button)
    window.center()
    window.makeKeyAndOrderFront_(None)
    application.activateIgnoringOtherApps_(True)
    timer = NSTimer.timerWithTimeInterval_target_selector_userInfo_repeats_(
        0.2, controller, "pollServer:", None, True,
    )
    NSRunLoop.mainRunLoop().addTimer_forMode_(timer, NSRunLoopCommonModes)

    try:
        worker.start()
        application.run()
    finally:
        timer.invalidate()
        server.should_exit = True
        worker.join(timeout=10)
        if worker.is_alive():
            server.force_exit = True
            worker.join(timeout=2)
