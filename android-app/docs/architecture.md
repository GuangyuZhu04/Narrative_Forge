# Android 独立运行架构

## 运行边界

应用使用原生 Java Activity 承载 Android WebView，通过 Chaquopy 16.1.0 在同一应用进程中运行 Python 3.11。React 界面、FastAPI 业务服务、SQLite 数据库和用户文件都在设备本地；只有模型推理与在线语音服务请求离开设备。

```text
Android 应用进程
  MainActivity / WebView
    ├─ 本地 React 界面
    ├─ 原生文件选择、文件保存、剪贴板与外部浏览器
    └─ 同源 HTTP / SSE
          127.0.0.1:<本次启动分配的端口>
            └─ Chaquopy → Python → Uvicorn → FastAPI
                  ├─ SQLite / 图片 / 音频：应用私有目录
                  └─ HTTP / WebSocket：用户配置的模型或语音服务
```

此处的本地 HTTP 服务随应用启动，端口由系统分配，只绑定回环地址。用户无需安装 Python、启动服务或维护服务器地址。前端资源和 `/api/v1`、`/uploads` 使用同一个来源，因此原有 POST SSE、图片与音频路径可继续使用。

## 源码与构建

| 路径 | 职责 |
| --- | --- |
| `src/mobile/` | 移动导航、概览、设定/工具入口与平台集成 |
| `src/modules/` | 独立副本中的主要写作功能模块 |
| `src/services/api.ts` | 现有业务接口与流式请求入口 |
| `runtime/app/` | 从原项目迁移的完整后端业务源码 |
| `runtime/mobile_server.py` | 设备私有路径、内嵌服务启动与会话访问控制 |
| `runtime/requirements-android.txt` | Android Python 固定依赖 |
| `android/app/src/main/java/` | Activity、进程级运行时、原生文件交互与服务 |
| `scripts/sync-web.mjs` | 将前端构建产物复制进 Android assets |
| `scripts/gradle.mjs` | 从 npm 脚本调用 Gradle Wrapper |
| `tests/` | Android 专用的兼容性与行为验证 |

`npm run android:debug` 依次构建 React、同步资源、执行 `assembleDebug`。Python 源码由 Chaquopy 的 `sourceSets` 从 `runtime/` 打包，依赖安装不依赖原工程的虚拟环境。原 `frontend/`、`backend/` 与个人 `data/` 目录不作为此构建的数据来源。

最低系统版本为 API 26，编译与目标 SDK 为 35，包含 `arm64-v8a` 和 `x86_64` 两种 ABI。Gradle 8.11.1、AGP 8.9.1 与 Chaquopy 16.1.0 在工程内固定，避免自动升级产生不一致。

## 启动与持久化

1. `DeviceRuntime` 将打包的界面资源准备到应用私有目录，并初始化一次 Python 运行时。
2. 从 Android Keystore 保护的存储中获取持久主密钥；每次进程启动另生成临时访问令牌。
3. `mobile_server.start()` 在导入 FastAPI 应用之前，将工作目录和环境变量设置为设备私有位置，创建上传目录，设置 SQLite 地址。
4. 预先绑定 `127.0.0.1:0` 获得可用端口，再将同一监听 socket 交给 Uvicorn，避免探测端口与实际绑定之间的竞争。
5. Python 完成数据库初始化及待恢复音频任务处理后，原生端检查健康接口，为 WebView 设置 HttpOnly 会话 Cookie，再加载界面。

设备上的核心目录如下；`filesDir` 由 Android 分配，不硬编码包的安装路径：

```text
filesDir/
  web/                         本地前端资源
  workspace/
    data/
      novel_agent.db           SQLite 写作数据库
      uploads/                 封面、人物图像、导入封面
      audiobooks/              音频任务文件
      appearance/              自定义壁纸
```

Activity 的旋转与尺寸改变不重新创建数据库。数据库存储作品、章节、大纲、人物、场景、AI 会话、提示词配置与任务记录。Android 中的 `localStorage` 通过原生存储桥映射到 SharedPreferences，界面偏好和部分输入草稿不受重启后回环端口变化影响；自定义壁纸由设备文件接口保存。进程被系统终止时，已经提交的数据库内容保留，未持久化的页面状态不能被视为已保存。

## Android Python 兼容处理

### 模型校验

Android 构建固定使用 Pydantic 1.10.21 的纯 Python 发行包，避开缺少 Android wheel 的 `pydantic-core`。FastAPI 使用兼容 Pydantic 1 的 0.118.0；此版本会在流式响应结束后清理 `yield` 数据库依赖，避免 AI 生成过程中数据库会话提前关闭。不能回退到会提前清理依赖的 0.115.x。

`runtime/app/core/schema.py` 提供共享模型基类，使现有服务继续调用 `model_validate()` 与 `model_dump()`。模型内部采用 Pydantic 1 的 `validator`、`root_validator`、`regex` 及列表长度限制，并保留以下接口契约：

- ORM 数据可序列化为原有 API 响应，`mode="json"` 将日期转换为 JSON 字符串。
- PATCH 请求的 `exclude_unset` 保留「未提供字段」和「显式设为 null」的区别。
- 大纲数据库字段 `metadata_` 仍向前端输出 `metadata`，避免碰到 SQLAlchemy 保留属性。
- Agent 全书章数、问题选项数量、唯一 ID、唯一推荐项及空回答校验继续执行。

### 网络与原生依赖

Uvicorn 使用 `asyncio`、`h11`、单进程模式，不安装 `uvicorn[standard]` 中的额外原生加速组件。TTS 的外部 WebSocket 请求由 `websockets` 客户端处理，不依赖 Uvicorn WebSocket 服务端。

SQLAlchemy asyncio 与 greenlet 的版本必须与 Chaquopy 支持的 Python 3.11 和目标 ABI 匹配；更新时应先检查 Android wheel 和原生库页面对齐，再构建两种 ABI。

APK 不打包 cryptography 原生库。密钥派生由标准库 `hashlib.pbkdf2_hmac` 执行，AES-GCM 由 `DeviceCrypto.java` 调用 Android 平台实现，避免引入只适配 4 KB 内存页面的加密 wheel。密文格式仍为 16 字节 salt、12 字节 nonce 与附带认证标签的密文。主机回归使用 `requirements-dev.txt` 中的 cryptography 作为参考实现；它不属于设备依赖。

### Word 与有声书

DOCX 导出使用标准库 `zipfile` 和 XML 构造 WordprocessingML 包，保留书名、章节标题和正文，不需要 `python-docx` 或 `lxml`。输出包含内容类型声明、文档关系、正文、样式及页面设置；中文和特殊 XML 字符按格式编码。

有声书沿用现有任务、语音提供商、角色声音与试听逻辑。Android 采用 `use_ffmpeg=false` 的 MP3 路径，直接获取 MP3 片段并拼接。依赖外部 FFmpeg 可执行文件的音量标准化、转码及停顿处理不执行；这不影响在线语音生成的主要工作流。

## 手机与平板交互

书架与项目工作区重新设计为适应屏幕宽度的界面。手机提供五项底部导航，「设定」汇集大纲、人物、场景和章节规划，「工具」汇集讨论、一致性、有声书与导出；AI 创作内部保留对话、生成、续写改编入口。平板展开完整侧栏，支持更多并排内容。

工作区在当前作品内保留已打开的固定创作模块，以便切页后继续填写或查看生成进度。富文本章节切换时保存草稿并卸载编辑器，概览、设定目录和工具目录只在打开时挂载。离开作品时解除流式请求与界面资源，各设备按本机保存的会话、草稿和任务记录恢复。

导航缓存跳过项目根地址的重定向组件，防止隐藏的重定向把后续导航拉回概览。前台服务请求使用独立的任务计数；有声书的活跃项目由模块级轮询跟踪，离开有声书页面后仍会在任务结束时释放前台服务。

上传通过系统文件选择器读取 TXT、EPUB 和图像。下载通过原生保存入口写入用户选择的位置。投稿链接在系统浏览器中打开，外部网页不会进入具有原生桥接权限的主 WebView。

## 功能与接口映射

以下接口前缀都相对于设备本地 `/api/v1`：

| 功能 | 界面模块 | 后端接口 |
| --- | --- | --- |
| 书架、作品与小说导入 | `project` | `/projects`、`/projects/import`、`/{id}/cover` |
| 大纲、树节点、生成与扩展 | `outline` | `/projects/{id}/outlines` |
| 人物、图像、关系图谱 | `character` | `/projects/{id}/characters` |
| 场景与导入 | `scene` | `/projects/{id}/scenes` |
| 章节正文、版本、AI 辅助 | `novel`、`chapter` | `/projects/{id}/chapters` |
| 对话、规划确认、自动生成、续写 | `agent` | `/projects/{id}/novel-agent` |
| 章节计划查阅 | `chapter-planning` | `/projects/{id}/novel-agent/chapter-plans` |
| 小说讨论与会话 | `discussion` | `/projects/{id}/discussions` |
| 一致性与历史报告 | `consistency` | `/projects/{id}/analysis` |
| 有声书与任务文件 | `audiobook` | `/projects/{id}/audiobook` |
| 文件与投稿文本导出 | `export` | `/projects/{id}/export` |
| 模型与系统提示词 | `llm-config`、`system-settings` | `/llm-configs`、`/system-settings/prompts` |

原有流式请求仍使用 POST + `fetch` + `ReadableStream`，因此没有把 AI 服务密钥搬到网页请求里；Python 提供商层负责解密配置并连接模型。

从 1.0.1 起，对话创作的 15 个模型阶段通过 `novel_agent_chat.<stage>_system` 分别读取系统提示词配置；事实提取在各 Agent 章节流水线中使用同一项配置。默认值保持原来的提示词，自定义内容后附加该阶段必需的 JSON 结构约束。设置每次请求时读取，避免旧会话继续使用缓存配置。界面按阶段保留未保存草稿，手机使用列表/编辑切换，平板使用分栏。

## 访问与密钥边界

本地服务除仅绑定回环地址外，还检查每次启动生成的会话 Cookie、Host 与 Origin。令牌不放入 URL。WebView 只加载应用主页面，原生桥处理限定的文件与系统交互；远程投稿站点由外部浏览器打开。

API Key 延用加密存储，持久主密钥由 Android Keystore 保护。工程不包含开发电脑的 `.env`、现有数据库或个人密钥。不同设备不自动共享作品或配置，也不自动搬迁原电脑数据库。

## 验证边界

验证应覆盖前端类型检查与构建、手机/平板布局、Python 接口兼容、两种 ABI 打包、APK 安装启动，以及设备断网时手动创作和联网时 AI/TTS 的实际请求。模型与语音端到端测试需要用户自己的服务配置。

`test_docx_export.py` 检查 Word 包的关系、内容、中文与特殊字符、空作品；`test_schema_compat.py` 检查 Android 模型迁移的序列化与校验契约；`test_streaming_api.py` 使用真实 ASGI 路由与临时数据库检查流式会话的创建和持久化，不调用外部模型。

`runtime/tests/runtime_smoke.py` 进一步启动本机服务，检查 SQLite CRUD、密钥加解密、会话访问控制和禁用 FFmpeg 的默认路径。主机 Python 测试通过不能替代 Android wheel 加载及真机安装验证。最终 APK 与真机测试状态以交付时实际记录为准。

`runtime/tests/crypto_compat.py` 在主机 JDK 上直接编译实际 `DeviceCrypto.java`，不替换加密实现，交叉检查 Java 与 Python 的 AES-GCM 密文、认证标签及既有打包格式；它不替代 Android Keystore 的设备测试。

迁移回归已使用 Python 3.11、Pydantic 1.10.21 和 FastAPI 0.118.0 完成：189 条既有后端测试及上述 8 条 Android 专项测试通过。既有测试按文件运行在独立进程和临时目录中，断言导入路径属于 `android-app/runtime`，并阻断真实外部网络。回归期间发现并修复了 FastAPI 0.115.x 提前关闭 SSE 数据库依赖的问题；升级至 0.118.0 后 39 条 API 用例全部通过。

真实浏览器验证已完成新建作品、章节创建、SQLite 自动保存、跨模块草稿保留与导出流程。工作区和设置页在 360、800、1280 像素宽度检查均未发现页面错误或横向溢出；该结果描述浏览器中的业务和布局行为，不代表已经完成真机安装及系统交互验证。
