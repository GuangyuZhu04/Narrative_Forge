# Windows EXE 使用说明

2026-12-13 的[单文件版](dist/2026-12-13-prompts/NarrativeForge.exe)已优化[系统提示词与前缀缓存](docs/prompt-cache.md)，加入模型默认思考深度和各创作页面的临时档位选择，并修复了讨论折叠、大纲展开和系统提示词初始加载的问题。可使用 [SHA-256](dist/2026-12-13-prompts/NarrativeForge.exe.sha256) 核对文件。此次仅重新打包了单文件版。

2026-12-02 的 Windows 包已同步 Web 书架、章节规划、小说导入及跨章引用。章节切换会保存待写入的修改，并释放上一章的编辑器。

Windows 启动修复版会在默认端口 8765 已被占用时自动选择并保留下一个可用端口。双击单文件版即可打开书架。若手动设置了固定端口且启动失败，错误窗口会显示原因和日志位置。

2026-09-10 更新：加入文字高亮和阅读模式，支持阅读主题、排版、目录搜索、书签、进度记忆和按屏翻页。旧数据库自动增加章节标注字段。使用方式见 [文字高亮与阅读模式](docs/reading-highlights.md)。

2026-09-09 更新：同步新版系统提示词，并修复桌面包首页及工作区深层链接返回 404 的问题。详见 [提示词更新说明](docs/system-prompts-2026-09-09.md)。

此前 2026-12-02 的发行包说明如下。

- 快速启动版 `NarrativeForge-Windows-fast.zip` 将运行时预先展开。完整解压后运行 `NarrativeForge.exe`，并将 `_internal/` 保留在旁边。
- 单文件版 `NarrativeForge.exe` 也可独立运行。其分发压缩包为 `NarrativeForge-Windows.zip`。

升级已有作品时，先退出旧程序。可将环境变量 `NARRATIVE_FORGE_HOME` 设为包含原有 `data/` 的文件夹，再运行新版。使用历史自定义密钥的用户须沿用原值。

构建产物位于：

```text
dist/NarrativeForge.exe
```

双击运行后，程序会启动本地 FastAPI 服务并自动打开浏览器。关闭程序窗口即可退出。

首次运行会在 exe 同目录下创建：

```text
data/novel_agent.db
data/uploads/
```

这些是本机运行数据，不应提交到 Git。

## 重新构建

需要先安装：

- Node.js 22.12+（包含 `npm`）
- Python 3.11 或更高版本

在项目根目录运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-windows-exe.ps1
```

脚本会构建前端、安装后端依赖与 PyInstaller，并重新生成 `dist/NarrativeForge.exe`。

运行以下命令会构建目录版，并生成可完整解压的 `dist/NarrativeForge-Windows-fast.zip`。

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-windows-exe.ps1 -FastStart
```

如果 `frontend/node_modules` 已存在但缺少 `tsc` 或 `vite`，脚本会自动使用 `npm ci` 重新安装前端依赖，避免依赖目录残缺导致打包失败。

打包后的 exe 会内置 `frontend/dist`，启动时挂载到本地 FastAPI 服务。首页、设置页和项目工作区的直接访问及刷新均可返回前端页面；不存在的 API 和资源仍返回 404。

## 可选环境变量

- `NARRATIVE_FORGE_PORT`：指定本地端口，默认从 `8765` 开始自动查找。
- `NARRATIVE_FORGE_NO_BROWSER=1`：启动时不自动打开浏览器。
- `NARRATIVE_FORGE_SECRET_KEY`：替换默认本机密钥。
- `NARRATIVE_FORGE_DATABASE_URL`：指定数据库连接串。
