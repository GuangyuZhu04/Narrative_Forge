# OpenAI API 接入

## OpenAI GPT-6 接入（2026-10-31）

在「设置 → 添加配置」选择 `openai`，Base URL 填 `https://api.openai.com/v1`，填入 API Key 和账户可用的模型名，然后点击「测试连接」。新建 OpenAI 配置预设为 `gpt-6-astra`，同时提供 `gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6-luna`；也支持已有的 `gpt-6-sol` 和手动模型名。已保存配置不会自动改写，模型权限以实际账户为准。

按[官方 GPT-6 迁移说明](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra.md#migration-quickstart)，OpenAI 服务商始终使用 `/responses`。兼容代理如支持 Responses，也可选择 `openai` 并填写代理的 Base URL；`openai_compatible` 仍用于仅支持 Chat Completions 的服务。

- 支持 `reasoning.effort` 和旧别名 `reasoning_effort`。每次调用的设置优先于保存的默认值；同一层同时提供时，以原生 `reasoning.effort` 为准。
- GPT-6 的 `minimal` 自动映射为 `low`。Astra、6.1 Sol 的 `none` 也映射为 `low`；6.1 Terra、6 Sol、Luna 保留 `none`。
- 开启推理或未显式关闭推理时，自动移除 `temperature`、`top_p`、`top_logprobs` 和输出 logprobs 的 include 项。小说风格仍可通过提示词控制；支持 `none` 的模型关闭推理后可使用温度参数。
- `max_tokens`、`max_completion_tokens`、`max_output_tokens` 统一为 `max_output_tokens`。调用时任一别名覆盖配置中的预算，预算包含推理和正文 token。GPT-6 连接测试使用 `low` 推理和 4096 token 上限，避免原来的 64 token 过早截断。
- 保留 `prompt_cache_key`，透传 `prompt_cache_options`；GPT-6 配置中的旧 `prompt_cache_retention` 转为 `prompt_cache_options.ttl: "30m"`，显式缓存选项优先。
- JSON 分析继续使用 `text.format`。支持 `previous_response_id` 或 `conversation`（两者不能同时使用），也可重放本地保存的语义历史。
- 函数工具保留 `async` 字段，Chat 格式的函数选择转换为 Responses 格式；流式参数增量通过 `item_id` 关联正确的 `call_id` 和函数名。
- 拒绝生成、截断、上游失败和缺少终态的断流均作为错误处理，不把空回复或半章内容当作成功结果。

高级参数可通过 LLM 配置 API 的 `default_params` 设置，例如：

```json
{
  "reasoning": {"effort": "medium"},
  "max_output_tokens": 16384,
  "text": {"verbosity": "medium"},
  "prompt_cache_key": "novel-project-123",
  "prompt_cache_options": {"ttl": "30m"}
}
```

源码适配同步覆盖 Web 后端、桌面发行目录和 Android 本地运行时。自动回归使用模拟 HTTP/SSE，覆盖生成、结构化输出、工具历史、参数覆盖、连接探测及失败终态；没有执行真实计费请求，也没有重新打包现有安装包。

