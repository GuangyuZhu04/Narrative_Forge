# macOS 应用打包与使用

macOS 包将 Python 后端和已构建的前端一起放入 `NarrativeForge.app`。使用者无需安装 Python 或 Node.js；双击应用后会启动本机 FastAPI 服务并打开默认浏览器。

## 在 macOS 上构建

构建需要：

- Node.js 22.12+ 或 24 LTS（包含 npm；前端使用 Vite 8，建议 24 LTS）。
- Python 3.11+，且该版本受所安装的 PyInstaller 支持，并带有可供打包的共享 Python 库。建议使用 python.org 或 Homebrew 安装的 Python。
- 首次构建可联网安装前后端依赖和 PyInstaller。

从完整仓库根目录运行：

```bash
bash open_source_release/narrative-forge/scripts/build-macos-app.sh
```

如果已进入 `open_source_release/narrative-forge`，运行 `bash scripts/build-macos-app.sh`。脚本根据自身位置定位项目，也可从任意工作目录使用脚本的绝对路径调用。

需要指定解释器时：

```bash
PYTHON=/opt/homebrew/bin/python3 bash open_source_release/narrative-forge/scripts/build-macos-app.sh
```

脚本使用独立的 `.venv-macos-build` 环境，安装依赖、构建前端和应用图标，再用 PyInstaller 生成应用。已有环境会继续复用；更换 Python 安装位置、版本或架构前，请先移除旧的 `.venv-macos-build` 后重建。显式设置 `PYTHON` 时会检查它是否与现有环境一致，`--skip-install` 也遵循此检查。可以用 `--help` 查看选项：

| 选项 | 用途 |
|------|------|
| `--skip-install` | 跳过依赖安装，适用于已准备好构建虚拟环境和前端依赖的重复构建 |
| `--no-dmg` | 仅生成应用和 ZIP，并清理同架构目录中先前生成的 DMG |

产物位于本目录下的 `dist/macos/<架构>/`：

```text
dist/macos/arm64/
├── NarrativeForge.app
├── NarrativeForge-macOS-arm64.zip
├── NarrativeForge-macOS-arm64.dmg
└── SHA256SUMS
```

架构由构建所用的 Python 决定：Apple Silicon 为 `arm64`，Intel 为 `x86_64`，文件名也相应变化。脚本生成单架构包，不生成 Universal 2；要分发两个架构，需要分别用对应架构的 Python 和依赖构建。应用支持的 macOS 版本也受构建所用的 Python 及其依赖限制。

## 应用图标

图标原图为 `assets/macos/NarrativeForge.png`（至少 1024 × 1024 的正方形 PNG，带透明 alpha 通道），构建时使用 macOS 自带的 `sips` 和 `iconutil` 下采样生成包含标准与 Retina 尺寸的 `assets/macos/NarrativeForge.icns`，并写入应用包。单独重建图标可从仓库根目录运行：

```bash
bash open_source_release/narrative-forge/scripts/build-macos-icon.sh
```

修改原图后重新运行应用打包脚本即可更新 `.app`、ZIP 和 DMG 中的图标。

## 安装、启动与退出

1. 打开 DMG，将 `NarrativeForge.app` 拖入「应用程序」；也可解压 ZIP 后手动复制应用。
2. 双击 `NarrativeForge.app`。应用会显示控制窗口，并自动打开浏览器。
3. 控制窗口中的「在浏览器中打开」可重新进入创作界面。「退出」、关闭控制窗口、`⌘Q` 或 Dock 菜单中的「退出」会停止本地服务。

关闭浏览器不会退出应用。更新应用前请先退出；用户数据保存在独立目录，更新时不用将数据复制进 `.app`。

默认构建未配置 Developer ID 签名或 Apple 公证。首次打开下载的未签名应用时，macOS 可能拦截；确认来源可信后，可按系统提示在「系统设置 → 隐私与安全性」中允许打开。对外分发建议使用下文的签名和公证流程。

## 数据、日志与环境变量

默认运行目录为：

```text
~/Library/Application Support/NarrativeForge/
├── data/
│   ├── novel_agent.db
│   ├── uploads/
│   └── audiobooks/
└── logs/
    └── desktop.log
```

启动失败或浏览器无法连接时，先查看 `logs/desktop.log`。

| 环境变量 | 用途 |
|----------|------|
| `NARRATIVE_FORGE_HOME` | 更改运行数据根目录；其下创建 `data/` 和 `logs/` |
| `NARRATIVE_FORGE_PORT` | 指定本地端口；未设置时从 `8765` 开始查找可用端口 |
| `NARRATIVE_FORGE_NO_BROWSER=1` | 启动时不自动打开浏览器，仍可使用控制窗口打开 |
| `NARRATIVE_FORGE_SECRET_KEY` | 设置用于加密 LLM/TTS API 密钥的主密钥 |
| `NARRATIVE_FORGE_DATABASE_URL` | 指定数据库连接串 |
| `NARRATIVE_FORGE_DEBUG` | 设置后端调试模式，默认 `False` |
| `NARRATIVE_FORGE_CORS_ORIGINS` | 自定义允许的前端来源 |

Finder 启动的应用不会自动继承终端里临时设置的环境变量。需要使用上述配置时，可在终端直接运行应用内的可执行文件，例如：

```bash
NARRATIVE_FORGE_PORT=8765 \
NARRATIVE_FORGE_HOME="/Users/你的用户名/NarrativeForgeData" \
"/Applications/NarrativeForge.app/Contents/MacOS/NarrativeForge"
```

有声书的 FFmpeg 高质量拼接需要另外安装 FFmpeg；不启用此选项时无需安装。使用 Homebrew 的用户可运行 `brew install ffmpeg`。应用启动时会补充常见 Homebrew 路径，便于从 Finder 启动时找到 FFmpeg。

## 备份与从 Windows 迁移

先退出应用、停止所有写入，再完整备份运行目录中的 `data/`，并另外保存使用的 `NARRATIVE_FORGE_SECRET_KEY`。

从 Windows 迁移时，同样先退出 Windows 程序，将 EXE 同目录的整个 `data/` 复制到 macOS 运行目录下；请先备份 macOS 上已有的数据。迁移后必须使用与原 Windows 环境相同的主密钥，否则已保存的 LLM/TTS API 密钥无法解密，需要在设置页重新填写。

## 可选的 Developer ID 签名与公证

默认构建不执行 Developer ID 签名或公证。已有 Apple Developer 证书时，可通过环境变量启用签名；已有 `notarytool` Keychain 凭据配置时，还可启用公证。以下为配置示例，请替换为自己的签名身份和已保存的凭据配置名称：

```bash
NARRATIVE_FORGE_CODESIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" \
NARRATIVE_FORGE_NOTARY_PROFILE="narrative-forge-notary" \
bash open_source_release/narrative-forge/scripts/build-macos-app.sh
```

只设置 `NARRATIVE_FORGE_CODESIGN_IDENTITY` 即可执行签名；公证还需要有效的 Apple 开发者凭据和网络连接。不要在仓库或构建脚本中保存 Apple ID 密码或凭据。
