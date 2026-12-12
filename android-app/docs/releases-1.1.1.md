# Android 1.1.1 更新说明

构建日期：2026-10-26。版本号 `1.1.1`，`versionCode 5`，应用包名 `com.novelwriting.android`。

[下载安装包](../releases/narrative-forge-1.1.1-debug.apk) · [SHA-256](../releases/narrative-forge-1.1.1-debug.apk.sha256) · [构建验证记录](../releases/verification-1.1.1.json)

## 本次更新

- 普通话和英语语音输入：支持普通文字框、创作对话和章节富文本编辑器，通过 Android 系统识别服务填入文字。
- 跨章节引用：选择前置章节辅助创作，保存生成参考记录；一致性分析可选择更多参考章节。
- 更新系统默认提示词和 DeepSeek Flash 适配，保留用户自定义提示词。
- 重新构建 Android 独立源码中的全部前端资源与内置 Python 服务。

## 安装

安装包约 48.5 MB，支持 Android 8.0 及以上、`arm64-v8a` 和 `x86_64`，需要 WebView / Chrome 111 或更新版本。

本包沿用旧版 debug 签名，可以覆盖安装同签名旧版，无需卸载；卸载会删除应用内数据。普通编辑与阅读可离线使用，AI 功能仍需模型服务；语音输入需要设备提供可用的系统识别服务，详见[语音输入说明](voice-input.md)。

## 本次验证

- 前端 TypeScript / Vite 构建、Android `assembleDebug` 和 `lintDebug` 通过，Lint 无问题。
- 39 项前端回归、18 项提示词升级回归，以及隔离环境中的内置服务启动和数据库读写验证通过。
- 使用实际打包的前端资源，通过 360 / 800 像素布局下的语音插入、选区替换、保存、错误处理、返回键及富文本自动保存回归。原开发服务器回归发生页面加载超时，因此改用 Vite preview 执行相同断言。
- APK 的 38 个前端文件与构建结果逐字节一致；96 个内置 Python 模块与当前源码编译结果一致。
- APK v2 签名验证通过，证书与 1.1.0 相同；ZIP 的 16 KB 对齐及 144 个 ELF 原生库的 16 KB 页兼容检查通过。

本次未连接设备安装，也未进行真机麦克风或系统语音服务测试。
