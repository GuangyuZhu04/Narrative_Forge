# LLM 前缀缓存与使用量

本项目通过稳定消息顺序和提供者原生前缀缓存减少重复输入计算。缓存命中由 API 返回的使用量判断；本地不会缓存模型回答，也不保证某个命中率。

## 2026-12-13 提示词与缓存调整

系统提示词先交代任务、判断依据和可改动范围，再说明输出格式。正文写作以已发生的事实为准，明确区分人物所知、读者所知和未来计划。审校要求指出具体证据，打磨只修改当前章。已保存的自定义提示词及已有讨论记录保持原样。新讨论使用后端统一默认值，不再带入上一场讨论的草稿。

| 功能 | 可复用的前缀 | 放在后面的变化内容 |
| --- | --- | --- |
| 整章写作、截断接续 | 写作规则、项目设定和大纲，随后是卷信息和文风 | 本章合同、人物与场景选择、前文、最新状态及中断处 |
| 局部编辑与整章打磨 | 操作规则、所选故事规则、同一份原文 | 选区、补充材料和修改要求。选区摘要只读取目标范围 |
| 小说讨论 | 系统提示词及此前各轮消息，保留最近的用户消息边界 | 新问题追加到末尾，供下一轮继续复用 |
| 对话创作与续写 | 固定协议、已提供的大纲、人物和场景 | 章节范围、已写进度、事实变化、本次指令和重试反馈 |
| 四维一致性审校 | 共用审校规则、当前章正文和作者选择的参考章节 | 各维度判断标准、输出示例及该维度专用的补充材料 |
| 大纲扩展与有声书 | 父节点信息或人物目录和分段上限 | 本批节点范围或本章标题、朗读正文 |

较长的多维审校会先完成一项实际检查，再并发执行其余检查，给服务端留出写入缓存的时间。调用总次数不变，首次完成整份报告可能更慢。触发条件是至少两个维度使用内置提示词、共用资料达到 4,096 个 UTF-8 字节，并且配置允许使用原生缓存。该长度仅用于本地调度。关闭自动缓存、短文本和无匹配支持的网关继续并发。自定义审校规则始终留在系统消息中。

第三方 Responses 或 Messages 网关默认只接收普通消息。确认网关支持相应扩展后，可在模型配置的 `default_params` 中设置 `prompt_cache_enabled: true`。已明确提供的 OpenAI 缓存选项与 `prompt_cache_key` 会优先保留。自定义写作、打磨和总结模板保持原有占位符及排版。

### 如何看效果

打开「设置 → 模型配置」的用量面板，在同一模型和配置上，对同一段文字连续执行两次不同的修改要求。刷新后比较同一期间缓存读取量、写入量和总输入量。只有服务商上报的 token 数能用来计算实际命中率。更新提示词后首次请求通常需要重新建立前缀。

离线对照使用一篇 4,320 字符的模拟章节，逐条拼接四维审校消息的文本，比较四次请求从开头起完全相同的字符数。相较于 `676a72c`，共用前缀从 1,161 字符增加到 5,442 字符，覆盖整篇模拟正文。四次输入文本合计从 24,693 字符减至 23,621 字符。该实验只验证消息布局，无法预测供应商路由、实际命中率或费用。

## 消息构造约定

将反复使用的规则、风格和故事设定放在前面，将本次任务、选区、变化中的正文放在后面。稳定消息末尾可加内部字段 `_cache_stable: true`：

```python
messages = [
    {"role": "system", "content": stable_rules, "_cache_stable": True},
    {"role": "user", "content": story_reference, "_cache_stable": True},
    {"role": "user", "content": current_task_and_selection},
]
```

断点覆盖其前面的整个前缀；不是仅缓存单条消息。保持文本、设定排序、工具定义及其顺序一致，避免在稳定前缀内加入时间、随机 ID、当前章节号或当前任务。设定实际修改时应更新文本，不应为追求命中率使用过期设定。不要填充无用内容来达到最短缓存长度。

## 提供者适配

- **OpenAI**：项目明确识别的 GPT-5.6、GPT-6、GPT-6.1、GPT-6.2、GPT-6.3 Astra 及日期快照将稳定文本转成 Responses `input_text.prompt_cache_breakpoint`。系统规则保留为 `input` 内的 developer 消息，因为顶层 `instructions` 不能设置断点。默认 `prompt_cache_options={"mode":"explicit","ttl":"30m"}`，本次动态正文留在最后一个断点之后。旧模型和自定义别名保留隐式缓存，不发送新断点或新缓存选项。支持模型的可缓存前缀至少需要 1,024 tokens，短前缀不会因为加了断点就命中。
- **Anthropic**：稳定内容使用 `cache_control={"type":"ephemeral"}` 文本块，采用服务默认 5 分钟生命周期；相邻同角色消息合并时仍保留原块边界。最多选取四个断点。
- **DeepSeek**：保持原生自动前缀缓存，只稳定内容与顺序，不传 OpenAI/Anthropic 缓存字段。
- **Google / OpenAI 兼容接口**：不注入其他厂商的显式缓存协议。兼容接口是否返回缓存统计取决于其实现。

`_cache_stable` 不进入 API 请求，调用者的消息对象也不会被修改。OpenAI 显式模式最多选取四个断点，混合隐式模式最多选三个，保留第一个稳定前缀以及最后几个边界。

模型配置的 `default_params` 或单次调用参数可覆盖 `prompt_cache_options`，例如 `{"mode":"implicit","ttl":"12h"}`；更长生命周期的写入费不同，应根据复用次数选择。`prompt_cache_enabled=false` 关闭本项目自动断点：Anthropic 不发送自动标记，支持新协议的 OpenAI 使用没有断点的 explicit 模式；旧模型/DeepSeek 的服务端自动缓存无法由此关闭。

## 观测与评估

同步 `response` / `chat`、流式 `stream_chat_events` / `stream_chat` 均在收到使用量后记录一次 `llm_usage` JSON 日志；日志需启用 `app.services.llm_orchestrator` 的 INFO 级别。字段包括配置 ID、provider、model、stream、elapsed_ms 和以下计数，不记录正文或密钥：

- `input_tokens`：全部输入，包括普通输入、缓存读取和缓存写入。
- `cached_input_tokens`：命中的缓存输入。
- `cache_write_tokens`：本次写入缓存的输入。
- `cache_write_30m_tokens` / `cache_write_12h_tokens`：OpenAI 写入生命周期细分。
- `cache_write_5m_tokens` / `cache_write_1h_tokens`：Anthropic 写入生命周期细分。
- `cache_usage_available`：提供者是否返回了缓存计数字段，明确区分零命中与未上报。
- `cache_reported_input_tokens`：日志内有缓存计数的请求输入量，未上报时为零。
- `output_tokens`、`reasoning_tokens`、`total_tokens`：原有生成用量。

OpenAI 的缓存读取/写入已包含在其 `input_tokens` 中，不重复相加。Anthropic 的原始 `input_tokens` 仅统计普通输入，因此适配层将 `cache_read_input_tokens + cache_creation_input_tokens` 加入统一的输入总数。流式累计快照只记录最后一份，避免重复计数；若取消/失败时没有 usage，则不推算缓存命中。

Google 的统一输入包含 `promptTokenCount + toolUsePromptTokenCount`，输出包含 `candidatesTokenCount + thoughtsTokenCount`；`reasoning_tokens` 是输出的子集，不能再叠加到输出总量。

按模型、配置和时间窗口，在已返回缓存统计的请求中计算 `SUM(cached_input_tokens) / SUM(input_tokens)`；日志聚合分母可直接用 `SUM(cache_reported_input_tokens)`，分母为零时记为无数据。没有缓存统计的请求不能当作零命中。不要平均每次请求的命中百分比。比较相同场景下冷请求与重复请求的命中 tokens、写入 tokens、延迟和实际费用；缓存写入费与读取费按对应模型报价计算。未联网回归测试只能验证请求结构和统计口径，不能证明真实命中率提升。

对话 Agent 会话保存 `cache_reported_cached_tokens` 与 `cache_reported_input_tokens`，前端按这两个可测累计量计算比例。旧会话原有的未注明来源计数仍可查看，但不会混入续跑后的可测分母或分子。会话卡片只涵盖已记录的规划与状态提取调用。

### 前端查看各服务商用量

打开“模型配置”页的用量面板，查看服务商汇总和配置 / 模型明细，包括输入、输出、缓存读取、缓存写入 tokens 和命中率；点击刷新获取最新统计。它覆盖正文、审校、打磨、Agent、辅助写作和模型连接测试，使用后端统一调用入口的实际返回计数。

统计从本次后端进程启动开始，在内存中累计，重启清零；`GET /api/v1/llm-configs/usage` 的 `since` 给出起点。当前项目按单进程运行，多 worker 或多实例之间不共享计数。该面板是本应用用量，不是供应商账户的历史账单。不同配置或模型分别累计；未上报 usage 的失败、取消或兼容接口调用计入请求次数，但不虚构输入输出用量。

## 核实来源

参考资料更新于 2026-12-13。

- [OpenAI Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)：显式边界、最短长度、生命周期、token 统计与按总量计算命中率。
- [Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)：内容块标记、生命周期、写入/读取使用量。
- [DeepSeek Context Caching](https://api-docs.deepseek.com/guides/kv_cache/)：默认自动缓存、前缀复用与命中统计。
- [Google UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata)：提示、工具输入、候选输出与推理 tokens 的定义。

## 回归验证

```powershell
cd backend
python -m pytest tests/test_prompt_cache.py tests/test_writing_cache_context.py tests/test_consistency_analysis.py tests/test_openai_provider.py tests/test_model_providers.py tests/test_deepseek_provider.py tests/test_llm_response_streams.py tests/test_llm_orchestrator.py -q
```

测试使用 mock，不调用真实付费 API。
