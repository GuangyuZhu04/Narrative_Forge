# LLM Provider 适配说明

> 更新于 2026-10-31。模型和服务端能力会持续变化；模型名允许在配置页手动填写，但 API 表面与结构化输出能力由后端适配器明确控制。

## 按 API 选择思考深度

在「模型配置」中为每个配置设置默认思考深度。创作页面选择的档位优先于配置默认值。选择「自动」且没有配置默认值时，沿用原有任务策略，包括已知 DeepSeek 模型的正文高强度推理和部分规划步骤的低强度提示。关闭思考需要选择接口支持的关闭档位。

1. 官方地址和已识别的模型使用内置选项。模型名相同的第三方网关可能支持不同档位，需按实际接口配置。
2. 保存配置后，点「从 API 读取档位」查询该模型的元数据。系统先访问 `/models/{model}`，必要时查询 `/models` 并按模型 ID 匹配。只读取明确列出的选项，支持 `reasoning_efforts`、`thinking_levels`、`capabilities.reasoning.efforts` 等字段和 [Claude 模型能力表](https://platform.claude.com/docs/en/api/models/retrieve)。查询不会发起文本生成。检查后点「保存」覆盖内置列表。
3. 若接口只声明是否支持推理，或不公开档位，可点「手动填写档位」，用逗号分隔原始参数值。留空并保存会禁用选择。「恢复自动匹配」可恢复内置选项。读取失败不会清空已保存的设置。
4. 「测试连接」会发起一次模型请求。已选择的默认档位也会参与测试。较高档位可能增加推理用量、延迟和截断风险。

| 接口 | 发送方式 |
| --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode/) | Responses 使用 `reasoning.effort`。Chat 使用 `thinking.type`，开启时同时指定 `reasoning_effort`。 |
| [OpenAI Responses](https://developers.openai.com/api/docs/models/) | `reasoning.effort`，按模型区分能否关闭以及最高档位。 |
| OpenAI Compatible | 使用 Chat Completions 的 `reasoning_effort`，只列出用户或网关声明的档位。 |
| [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/effort) | 自适应思考使用 `output_config.effort`。支持手动预算的模型可使用数字档位，预算应小于本次输出上限。 |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/thinking) | 在 `generationConfig.thinkingConfig` 内使用 `thinkingLevel`，数字档位使用 `thinkingBudget`。 |

使用连续 token 预算的模型会显示若干常用预算值，可按该模型文档修改。选项仅控制语言模型，包括有声书文档解析与语音脚本生成。语音合成和系统语音识别不接收推理参数。

## Provider 与 API 表面

| provider | 默认 Base URL | API 表面 | 说明 |
| --- | --- | --- | --- |
| `deepseek` | `https://api.deepseek.com` | Chat Completions 或 Responses | `deepseek-v4-flash` 与 `deepseek-v4-pro` 在未指定 `api_mode` 时默认使用 `/responses` |
| `openai` | `https://api.openai.com/v1` | Responses | 支持 Responses 消息项、工具调用、结构化输出和 `prompt_cache_key` |
| `anthropic` | `https://api.anthropic.com/v1` | Messages | `system` 与 `messages[]`，结构化输出映射到 `output_config.format` |
| `google` | `https://generativelanguage.googleapis.com/v1beta` | `generateContent` | API Key 通过 `x-goog-api-key` 请求头发送，不写入 URL |
| `openai_compatible` | 自定义 | Chat Completions | 保守地只调用 `/chat/completions`，不会因为模型名自动切到 Responses |

DeepSeek 的 `api_mode`/`interface` 显式设置优先于自动判断：

- `api_mode: "chat_completions"`：强制 Chat Completions；控制参数不会下发到上游请求体。
- `api_mode: "responses"`：强制 Responses；当前支持 `deepseek-v4-flash` 与 `deepseek-v4-pro`，其他模型会在发请求前报配置错误。
- 未设置：上述两个 DeepSeek V4 模型默认使用 Responses，其他模型使用 Chat Completions。
- `use_responses_api: true/false` 作为兼容控制项保留；推荐新配置使用 `api_mode`。

DeepSeek Responses 当前没有服务端会话状态。每一轮必须在 `input` 中带上完整历史；不要依赖 `previous_response_id`、`conversation` 或 `store`。这些字段不受支持且可能被服务端静默忽略。后端会保留并允许回传以下语义项：

- `message`
- `reasoning`
- `function_call`
- `function_call_output`
- `web_search_call`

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

## 统一返回契约

`app.llm.contracts` 提供 Provider 无关的类型：

- `LLMResult.text`：兼容现有业务的纯文本。
- `LLMResult.output_items`：未经文本扁平化的语义输出项。
- `LLMResult.tool_calls`：统一后的函数调用 ID、名称与 JSON 参数。
- `LLMResult.finish_status`：`completed`、`incomplete`、`failed`、`cancelled`、`tool_calls` 或 `unknown`。
- `LLMResult.usage`：输入、输出、总量、缓存命中输入和推理 token。
- `response_id`、`model`：用于追踪与用量归因，不作为 DeepSeek 会话状态使用。

业务代码可调用：

```python
result = await llm_orchestrator.response(config_id, messages, **params)
```

原有的 `llm_orchestrator.chat(...) -> str` 保持兼容，内部返回 `result.text`。流式调用可使用 `stream_chat_events`；除 `content`、`thinking` 外，还可能收到：

- `tool_call_delta`：函数参数增量。
- `output_item`：完成的 Responses 语义项。
- `usage`：终态、模型、响应 ID 以及 token/cache 用量。

只消费正文的旧代码可以继续使用 `stream_chat`。

## 消息与工具格式

普通对话继续使用：

```json
[
  {"role": "system", "content": "稳定的系统提示词"},
  {"role": "user", "content": "用户输入"},
  {"role": "assistant", "content": "上一轮回复"}
]
```

Responses 适配器把普通 `system`/`developer` 内容合并到 `instructions`，把其他普通消息写入 `input`。已经是 Responses 语义项的历史不会被转成字符串。工具定义既接受 Chat 格式：

```json
{"type":"function","function":{"name":"save_outline","parameters":{"type":"object"}}}
```

也接受 Responses 格式：

```json
{"type":"function","name":"save_outline","parameters":{"type":"object"}}
```

适配器会按上游 API 表面转换，避免业务层维护多套工具定义。

## 结构化输出映射

业务层可继续传 `response_format`，也可直接传 `json_schema` 与可选的 `schema_name`：

```python
await llm_orchestrator.response(
    config_id,
    messages,
    json_schema={
        "type": "object",
        "properties": {"title": {"type": "string"}},
        "required": ["title"],
        "additionalProperties": False,
    },
    schema_name="novel_outline",
)
```

映射规则：

| Provider/API | 上游字段 |
| --- | --- |
| DeepSeek Responses | `text.format`；可移植 JSON Schema 降级为 `json_object`，必需字段和业务结构由本地校验 |
| OpenAI Responses | `text.format` |
| DeepSeek/OpenAI-compatible Chat | `response_format` |
| Anthropic Messages | `output_config.format` |
| Google Gemini | `generationConfig.responseMimeType = "application/json"`，JSON Schema 写入 `responseJsonSchema` |

`max_tokens` 会分别映射为 Responses 的 `max_output_tokens`、Anthropic 的 `max_tokens`、Gemini 的 `maxOutputTokens`。DeepSeek 会先合并 `max_tokens`、`max_completion_tokens`、`max_output_tokens` 三种别名，再规范为当前接口的唯一字段；本次调用显式传入的任一别名优先于 LLM 配置中的默认别名。Agent 生成、对话创作和续写改编都会先按模型解析有效预算，DeepSeek V4 使用官方最大 384K。OpenAI 的 `prompt_cache_key` 会原样透传。

DeepSeek 普通 JSON Output 官方只保证 `json_object`。为了避免 `/responses` 在推理前拒绝 `maxLength`、`maxItems` 等严格 Schema 关键字，适配器会把 `json_schema` 降级为 `json_object`；原 Schema 中适用于当前业务的必需字段和结构约束仍由提示词及本地 normalizer/validator 执行，不把供应商兼容性当作本地数据校验的替代品。

## 流终态与错误

OpenAI/DeepSeek Responses 流必须出现 `response.completed`、`response.incomplete`、`response.failed` 或 `response.cancelled` 终态。仅收到正文增量后连接中断会抛出流协议错误，不会把半章内容当作成功结果保存。

- `max_output_tokens`/`max_tokens`：抛出 `LLMOutputTruncatedError`。
- `content_filter`/`safety`/取消：抛出 `LLMContentFilteredError`。
- `failed`：保留上游失败语义并抛出异常。

配置连通性测试会清理 HTTP URL、Authorization 和 API Key 信息；Gemini Key 不会出现在异常 URL 中。

## 配置缓存与限流

Orchestrator 对每个 `llm_config_id` 分别维护 provider 和令牌桶，配置之间不会共享 RPM 状态。每次调用都会比较持久化配置指纹；模型、Base URL、默认参数、限流或加密 Key 发生变化时自动重建 provider。停用配置会在请求上游前拒绝，更新和删除 API 也会立即使本地缓存失效。

为了提高服务端前缀缓存命中率，建议消息顺序保持为：稳定系统提示词 → 稳定且规范化的项目快照 → 完整历史 → 最新用户输入。不要在稳定前缀中加入时间戳或随机值。创作正文不建议做应用层结果缓存；应优先观察 `usage.cached_input_tokens`。

## 官方文档

- [DeepSeek Responses API](https://api-docs.deepseek.com/zh-cn/guides/responses_api)
- [DeepSeek 模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)
- [DeepSeek上下文缓存](https://api-docs.deepseek.com/guides/kv_cache)
- [OpenAI Responses API](https://developers.openai.com/api/reference/responses/overview)
- [Anthropic Messages API](https://docs.anthropic.com/en/api/messages)
- [Anthropic Structured Outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- [Google generateContent API](https://ai.google.dev/api/generate-content)
