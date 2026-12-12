import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { Loader2, Mic, Square, X } from 'lucide-react'
import { IDLE_SPEECH_STATE, SpeechSession } from './speechRecognition'
import { getInputRecognitionSupport } from './recognitionSupport'
import { findVoiceTarget } from './voiceTargets'
import type { SpeechState } from './speechRecognition'
import type { VoiceTarget } from './voiceTargets'
import './voice-input.css'

export function VoiceInput() {
  // Discard late recognition callbacks even when a route reuses the same editor DOM.
  const location = useLocation()
  return <VoiceInputToolbar key={location.key} />
}

function VoiceInputToolbar() {
  const [target, setTarget] = useState<VoiceTarget | null>(null)
  const [state, setState] = useState<SpeechState>(IDLE_SPEECH_STATE)
  const [language, setLanguage] = useState('zh-CN')
  const [session] = useState(() => new SpeechSession(setState))
  const panel = useRef<HTMLDivElement>(null)
  const currentTarget = useRef<VoiceTarget | null>(null)
  const support = getInputRecognitionSupport()
  const active = state.phase !== 'idle'

  useEffect(() => {
    const selectTarget = (next: VoiceTarget | null) => {
      if (next?.element === currentTarget.current?.element) return
      session.cancel()
      currentTarget.current = next
      setTarget(next)
    }
    const withinPanel = (node: EventTarget | null) => node instanceof Node && panel.current?.contains(node)
    // Removing the inline speech toolbar changes a bottom sheet's height. Keep
    // buttons in place from pointerdown through click so one tap can submit.
    let pendingButton: Element | null = null
    const onFocus = (event: FocusEvent) => {
      if (!withinPanel(event.target) && !(event.target instanceof Node && pendingButton?.contains(event.target))) {
        selectTarget(findVoiceTarget(event.target))
      }
    }
    const onPointer = (event: PointerEvent) => {
      pendingButton = null
      if (withinPanel(event.target)) return
      const button = event.target instanceof Element ? event.target.closest('button') : null
      if (button && currentTarget.current?.element.closest('[role="dialog"]')?.contains(button)) {
        session.cancel()
        pendingButton = button
        return
      }
      const next = findVoiceTarget(event.target)
      if (session.active && next?.element === currentTarget.current?.element) {
        session.cancel('已停止语音输入，可继续编辑。')
      }
      selectTarget(next)
    }
    const finishButton = () => {
      if (pendingButton) selectTarget(null)
      pendingButton = null
    }
    const onTyping = () => {
      if (session.active) session.cancel('已停止语音输入，可继续编辑。')
    }
    const onHidden = () => {
      if (document.hidden) selectTarget(null)
    }
    const onPageHide = () => selectTarget(null)
    const onBack = (event: Event) => {
      if (!session.active) return
      session.cancel('语音输入已停止。')
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const onKey = (event: KeyboardEvent) => {
      if (!session.active) return
      if (event.key === 'Escape') {
        session.cancel('语音输入已停止。')
        event.preventDefault()
        event.stopImmediatePropagation()
      } else if (event.target instanceof Node && currentTarget.current?.element.contains(event.target)
        && (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
          || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'))) {
        session.cancel('已停止语音输入，可继续编辑。')
      }
    }
    document.addEventListener('focusin', onFocus)
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('click', finishButton, true)
    document.addEventListener('pointercancel', finishButton, true)
    document.addEventListener('beforeinput', onTyping, true)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mobile-back', onBack, true)
    window.addEventListener('pagehide', onPageHide)
    selectTarget(findVoiceTarget(document.activeElement))
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('click', finishButton, true)
      document.removeEventListener('pointercancel', finishButton, true)
      document.removeEventListener('beforeinput', onTyping, true)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mobile-back', onBack, true)
      window.removeEventListener('pagehide', onPageHide)
      session.dispose()
    }
  }, [session])

  useEffect(() => {
    if (!target) return
    const checkTarget = () => {
      if (currentTarget.current !== target || target.isAvailable()) return
      session.cancel()
      currentTarget.current = null
      setTarget(null)
    }
    const observer = new MutationObserver(checkTarget)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'readonly', 'hidden', 'inert', 'aria-hidden', 'contenteditable', 'type', 'style', 'class', 'data-voice-input'] })
    checkTarget()
    return () => observer.disconnect()
  }, [session, target])

  const toggle = () => {
    if (active) { session.stop(); return }
    if (!target?.isAvailable()) return
    if (!support.constructor) { session.cancel(support.reason); return }
    target.element.focus({ preventScroll: true })
    session.start(support.constructor, language, target.begin())
  }

  if (!target) return null
  const status = state.phase === 'starting' ? '正在启动，请允许麦克风权限…'
    : state.phase === 'listening' ? '正在聆听…再次点击可停止。'
    : state.phase === 'stopping' ? '正在完成识别…'
    : state.message

  const dialog = target.element.closest('[role="dialog"]')
  return createPortal(
    <div ref={panel} className="voice-input" role="region" aria-label="语音输入工具"
      data-active={active} data-chat-input={target.element.dataset.chatInput} data-in-dialog={!!dialog}>
      <div className="voice-input-controls">
        <button type="button" className="voice-input-toggle" onClick={toggle}
          onPointerDown={(event) => event.preventDefault()}
          disabled={state.phase === 'stopping'} aria-pressed={active}
          title="识别文字会填入所选位置，可编辑后再提交。语音识别服务可能需要联网。">
          {state.phase === 'starting' || state.phase === 'stopping' ? <Loader2 className="voice-input-spinner" size={16} aria-hidden="true" />
            : active ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
          {active ? '停止语音输入' : '语音输入'}
        </button>
        <select aria-label="语音识别语言" value={language} disabled={active} onChange={(event) => setLanguage(event.target.value)}>
          <option value="zh-CN">普通话</option>
          <option value="en-US">英语</option>
        </select>
        <button type="button" className="voice-input-close" aria-label="关闭语音输入" onClick={() => {
          session.cancel()
          currentTarget.current = null
          setTarget(null)
        }}><X size={16} aria-hidden="true" /></button>
      </div>
      <p className="voice-input-target" title={target.label}>输入到：{target.label}</p>
      <p className="voice-input-status" role="status" aria-live="polite">{status}</p>
      {state.interim && <p className="voice-input-interim">{state.interim}</p>}
    </div>, dialog || document.body,
  )
}
