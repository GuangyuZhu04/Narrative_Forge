# 文脉工坊 Android

1.1.4 已优化写作、讨论、审校和有声书等系统提示词，并让多轮请求复用相同的规则和参考材料。具体说明见[提示缓存与用量](docs/prompt-cache.md)。

2026-12-13 发布的 1.1.3 支持在「设置 → 模型配置」调整默认思考深度。可从已保存配置的 API 读取档位，也可按接口文档填写。各创作页面可以临时切换档位，对话创作的选项位于「会话与模型」。本版还修复了讨论内容折叠和大纲展开状态的同步问题。

2026-12-02：1.1.2 与 Web 端同步了书房界面、书名排序和返回上次创作栏目的行为。设置与创作模块按需加载，章节编辑器切换时保存草稿并释放资源。已安装版本再次启动时可直接使用上次展开的界面资源。

1.1.2 也包含 2026-11-11 的写作更新。AI 助手增加候选采纳与版本保护，模型配置页增加服务商 Token 用量，API 增加稳定前缀缓存适配。见 [写作流程](docs/writing-workflow.md) 和 [缓存与用量](docs/prompt-cache.md)。

2026-10-26：已重新构建 1.1.1 APK，包含普通话/英语语音输入、跨章节引用、一致性分析和新版 DeepSeek 适配。语音输入使用 Android 系统识别服务，支持普通文字框和章节编辑器，见 [语音输入说明](docs/voice-input.md)。

这是放在原项目根目录下的独立 Android 应用工程。安装后，界面、Python 运行时、写作服务和 SQLite 数据库都在手机或平板上运行，无需启动电脑后端，也无需填写电脑的 IP 地址。

手动编辑、阅读、管理设定和导入导出可离线使用。AI 创作、模型测试和语音生成由设备连接你配置的模型或语音服务，需要联网及相应服务的 API Key；应用不包含离线大语言模型。

### Android 1.1.4 安装选择

本次构建沿用 1.1.3 的调试签名。已安装 1.1.3 时请选择相同版本类型升级。1.1.2 及更早的原签名版本无法直接覆盖，请使用共存版。**已有作品请保留旧版，不要卸载或清除数据。**

| 使用场景 | 安装文件 | 应用 ID |
| --- | --- | --- |
| 已安装旧版，保留旧版和数据 | [共存版 APK](https://github.com/GuangyuZhu04/Narrative_Forge/releases/download/v2026.12.13/narrative-forge-1.1.4-parallel-debug.apk) · [SHA-256](releases/narrative-forge-1.1.4-parallel-debug.apk.sha256) | `com.novelwriting.android.parallel` |
| 首次安装 | [标准版 APK](https://github.com/GuangyuZhu04/Narrative_Forge/releases/download/v2026.12.13/narrative-forge-1.1.4-debug.apk) · [SHA-256](releases/narrative-forge-1.1.4-debug.apk.sha256) | `com.novelwriting.android` |

共存版的桌面图标名称为「文脉工坊（共存版）」。它使用独立存储，可从旧版导出作品的 `.nwa` 归档后导入。模型配置和密钥需在新应用中重新填写。以后更新需使用与已安装版本相同的应用 ID 和签名。

面向使用者的功能介绍、Android 版本与设备适配要求见 [App 介绍与 Android 适配说明](docs/APP介绍与Android适配说明.md)。

## 设备与界面

- Android 8.0 及以上；支持 `arm64-v8a` 手机、平板，以及 `x86_64` 模拟器。
- 需要 Android System WebView / Chrome 111 或更新版本；建议保持系统 WebView 更新。
- 重新设计的书架、作品搜索、创作概览与工具入口。
- 手机使用「概览、正文、AI 创作、设定、工具」底部导航；平板使用侧栏并提供更多内容空间。
- 针对触屏调整表单、弹窗、章节目录、工具栏和软键盘占用空间；原项目的业务模块保留在独立副本中。

## 保留的主要功能

| 能力 | Android 入口与内容 |
| --- | --- |
| 项目管理 | 书架支持创建、重命名、删除作品，设置封面，恢复 NWA 项目备份或导入 TXT / EPUB 书稿 |
| 正文创作 | 正文；章节编辑、保存、选文高亮、章节上下文、AI 续写与润色 |
| 阅读模式 | 正文 → 阅读模式；目录、主题、排版、进度记忆、书签、按屏翻页和沉浸阅读 |
| 对话创作 | AI 创作 → 对话创作；问题卡片、确认流程、会话记录与生成结果 |
| Agent 生成 | AI 创作 → Agent 生成；从创作要求到大纲、人物、场景、章节的分阶段生成 |
| 续写与改编 | AI 创作 → 续写与改编；已有小说的规划、确认与执行 |
| 大纲与章节规划 | 设定；卷、章、场景、情节点、关键事件及章节目标 |
| 人物与场景 | 设定；人物小传、图片、关系图谱、场景与世界设定 |
| 小说讨论 | 工具；独立讨论会话、上下文与流式回答 |
| 一致性检查 | 工具；检查人物、情节与设定，查看历史报告 |
| 有声书 | 工具；语音接口配置、角色声音、试听、章节/整书任务与音频保存 |
| 导出 | 工具；TXT、Markdown、Word，以及番茄、起点投稿文本准备 |
| 模型与个性化 | 设置；模型配置与连接测试、系统提示词、字体排版、内置及自定义壁纸 |

平台导出提供投稿文本复制和平台网站入口，实际提交仍由你在对应平台完成。有声书使用直接生成 MP3 的路径，不依赖设备安装 FFmpeg；桌面版的 FFmpeg 响度处理、转码和额外停顿处理不在此路径中执行。

## 构建 APK

构建电脑需要：

| 工具 | 版本 |
| --- | --- |
| Node.js | 22.12 或更高 |
| JDK | 17 或 21 |
| Android SDK | Platform 35、Build Tools 35.0.0、Platform Tools |
| Python | 完整版 3.11，供 Chaquopy 构建使用；须包含 `venv` |
| Gradle | 项目 Wrapper 固定为 8.11.1 |
| Android Gradle Plugin | 8.9.1 |
| Chaquopy | 16.1.0，APK 内嵌 Python 3.11 |

先配置 `JAVA_HOME`、`ANDROID_HOME`，确保相应工具可用。安装 Android Studio 后，可在 SDK Manager 中安装 SDK 35 和 Build Tools 35.0.0，也可在 `android/local.properties` 中配置 `sdk.dir`。该文件只用于本机，不应提交。

在本目录执行：

```powershell
npm install
npm run android:debug
```

首次构建会下载 npm 包、Gradle、Android 构建依赖和嵌入式 Python 依赖，需要网络。若有多个 Python 版本，可明确指定构建解释器：

```powershell
$env:CHAQUOPY_BUILD_PYTHON = 'C:\Python311\python.exe'
npm run android:debug
```

Windows 的 Python embeddable 压缩包不包含 `venv`，不能直接替代完整构建解释器；它可以用于单独运行已安装依赖的部分验证脚本。

成功后，调试安装包位于：

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

通过 USB 连接已开启调试的设备后，可以安装：

```powershell
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

也可以先执行 `npm run android:sync`，再使用 Android Studio 打开本目录下的 `android/` 工程。`npm run android:release` 生成发布构建；正式分发前需配置自己的签名密钥，默认工程不包含个人签名文件。

## 第一次使用

1. 打开应用，等待内嵌写作服务创建本机数据库。
2. 在设置中添加模型：选择服务商，填写 API 地址、模型名称和 API Key，测试连接并设为使用中的配置。
3. 从书架新建作品，或使用系统文件选择器导入 TXT / EPUB。手动创作可以跳过模型配置。
4. 进入作品，通过正文、大纲或 AI 创作开始写作。语音服务在有声书设置中单独配置。
5. 导出时通过 Android 系统文件界面选择保存位置。投稿入口会打开系统浏览器。

设置中的模型地址应是设备能访问的实际服务地址。例如，自定义语音服务中的 `127.0.0.1` 指当前 Android 设备；它不是电脑地址。使用外部模型或语音服务不需要部署本项目的后端。

## 数据与原工程

- `src/` 和 `runtime/app/` 是 Android 工程持有的界面与业务源码副本；构建不会读取上级 `frontend/` 或 `backend/`。
- 从当前源码构建的版本可在作品的导出页选择「完整项目备份 (NWA)」。在目标设备书架点击「导入作品」并选中该文件，即可新建包含章节历史、创作资料、会话、阅读进度、本地草稿与附件的项目。全局模型配置由各设备独立管理，项目有声书密钥换设备后需要重新填写。
- 作品、图片和音频写入应用私有目录。API Key 在数据库中加密保存，主密钥由 Android Keystore 保护。
- 各设备的数据独立。清除应用数据或卸载会移除本地作品与配置；需要保留的正文和音频可提前导出。

## 开发与验证

```powershell
npm run build
npm test
```

Android 后端使用 `runtime/requirements-android.txt` 固定依赖，验证环境应使用 Python 3.11。主机验证通过 `requirements-dev.txt` 额外安装加密参考实现与测试工具；这些主机专用依赖不会打入 APK。可在独立虚拟环境执行：

```powershell
python -m pip install -r runtime/requirements-dev.txt
python -m unittest discover -s tests -p "test_*.py" -v
python runtime/tests/runtime_smoke.py
python runtime/tests/crypto_compat.py
```

迁移阶段曾通过 189 条既有后端回归；1.0.1 针对本次改动复跑的 159 条 API、对话 Agent 和章节流水线回归也已通过。测试使用本目录的 `runtime/app`、隔离数据库和模拟模型。工程自带的 14 条 Python 回归已通过，覆盖 Word 文件、模型校验兼容、流式数据库会话及各阶段提示词的保存与实际应用。

真实浏览器回归已验证新建作品、新建章节、自动保存到 SQLite、切换模块保留草稿及导出。工作区与设置页已在 360、800、1280 像素宽度下检查，未发现页面错误或横向溢出。

`npm test` 的 10 条前端回归覆盖跨启动草稿存储、编辑器切换时的保存同步、流式取消与失败、并行任务保活，以及离开有声书页面后的任务结束。浏览器回归还覆盖从设置返回后恢复章节、项目默认路由，以及富文本编辑页。

需要复跑真实页面测试时，先安装 Playwright 浏览器并运行隔离预览服务：

```powershell
npx playwright install chromium
npm run build
python scripts/preview-runtime.py
```

保持预览服务运行，在另一个终端执行 `npm run test:mobile`。测试数据和截图位于 `.tools/`，不使用原项目数据库，也不调用外部 AI 服务。

针对本次修复，也可以分别运行 `npm run test:imports`（TXT/EPUB 正文与编辑）和 `npm run test:prompts`（手机/平板布局及全部阶段编辑保存）。

已完成 Android `assembleDebug` 和 `lintDebug`，Lint 未发现问题；调试 APK 签名验证、16 KB ZIP 对齐及内置 144 个 ELF 文件的 16 KB 页兼容检查均通过。

1.0.0 曾在三星 Galaxy S24 Ultra（SM-S928B，Android 16）成功安装并启动。1.0.1 已通过构建、Lint、签名一致性及 16 KB 兼容检查，并已通过 USB 成功覆盖安装到该手机。按用户要求，安装后未执行额外校验或业务测试；真机交互测试由用户自行进行。没有向手机复制 API Key，也没有执行真实 AI 计费请求。

实现细节与功能映射见 [架构说明](docs/architecture.md)。
