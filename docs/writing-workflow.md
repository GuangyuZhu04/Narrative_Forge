# Agent 与 AI 辅助写作流程

2026-11-11。本轮改进以现有分阶段 Agent 为基础，把作者可控的局部编辑、状态校验与 API 提示缓存纳入同一开发流程。

## 参考产品与取舍

以下能力来自产品官方资料，不代表市场排名；右栏是本项目的实现或后续方向。

| 参考 | 公开能力 | 本项目采用方式 |
| --- | --- | --- |
| [Sudowrite Story Bible](https://docs.sudowrite.com/using-sudowrite/1ow1qkGqof9rtcyGnrWUBS/what-is-story-bible/jmWepHcQdJetNrE991fjJC) | 集中组织风格、人物、世界观和大纲 | 复用已有小说圣经；局部辅助可选择参考已保存的世界规则和文风，动态事实与稳定设定分开 |
| [Sudowrite Scenes & Draft](https://docs.sudowrite.com/using-sudowrite/1ow1qkGqof9rtcyGnrWUBS/scenes--chapter-prose/49p5MTVxTKkVFEC5rVUzpY) | 场景计划先于章节正文 | 保留章节合同中的 POV、场景、顺序节拍、信息揭示边界和状态变化目标；本轮没有增加额外场景生成调用 |
| [Sudowrite Quick Edit](https://docs.sudowrite.com/using-sudowrite/1ow1qkGqof9rtcyGnrWUBS/quick-edit/2asL35fds36oHAFJN7bYzz) | 选区定向修改、原文对照、接受或拒绝 | 编辑器生成候选，作者采纳后替换原选区；采纳前保存版本，原文变化则要求重新生成 |
| [Novelcrafter Context](https://www.novelcrafter.com/help/faq/chat/chat-multiple-scenes) 与 [Prompt Preview](https://www.novelcrafter.com/help/docs/prompts/prompt-preview) | 显式控制上下文并检查实际提示 | 保留整章的“AI 输入”预览；局部辅助发送当前未保存正文，展示原文和参考来源；完整局部 prompt 预览仍是后续功能 |
| [ProWritingAid Chapter Critique](https://help.prowritingaid.com/article/271-how-do-i-use-chapter-critique) | 针对结构、节奏、视角等问题给出定位反馈 | 保留现有一致性分析与打磨分离；逐条带证据审校、打磨后的自动复检作为后续方向 |

## 作者使用流程

### Agent 创作

创意 → 确认设定与大纲 → 确认人物、场景、章节合同 → 选择写作范围及质量策略 → 按章生成 → 可选审校与打磨 → 提取实际故事状态。

模型生成的计划不等于已发生事实。正文完成后的状态增量必须符合字段契约；`summary` 不能为空，数组和对象不得混用。缺省的可选字段可以补空，显式错误类型不会被当作成功提取。失败时保留已写正文与版本，标记 `story_state_updated=false`，失效的旧正文事实不会恢复。作者可根据错误重新执行相关步骤。

### 编辑器 AI 助手

1. 选择续写、改写、润色、扩写、摘要或对白。改写、润色、扩写必须选中文本。
2. 填写本次要求，选择是否参考故事设定。请求使用编辑器当前正文，尚未自动保存的修改同样参与；空正文不会回退到数据库旧稿。
3. 查看候选、请求时原文及参考来源。生成结果不会直接保存为正文。
4. 采纳前再次检查全文快照并保存版本。局部修改替换执行时的选区，续写追加到章末，对白插入原位置；摘要仅供参考。
5. 生成期间如果继续编辑，旧候选不能覆盖新内容。放弃建议不修改正文。

这里的候选采纳保护适用于**章节编辑器的 AI 助手**。小说正文页已有的“AI 编写 / AI 打磨”仍沿用其原有整章执行与保存流程，不应误认为所有生成入口均增加了候选确认。

## 开发一项 Agent 能力

1. **先定义任务契约**：输入材料、可写范围、输出类型、确认时机、错误状态和重试边界。服务层负责行为，路由只校验项目范围、解析参数与发送事件。
2. **复用上下文组装**：同步与流式走同一个任务构建器，避免动作、温度或规则漂移。资料保留 user 角色，不升级为系统指令。实际事实、候选计划和作者要求分别标识。
3. **标记缓存边界**：固定规则与稳定设定置前，当前选区、正文、章节合同、状态及反馈置后；内部 `_cache_stable` 只标记可复用消息。供应商映射与用量口径见 [提示缓存](prompt-cache.md)。不要为凑缓存长度增加无用上下文。
4. **实现可恢复的失败行为**：模型空输出、结构错误和断流不能发送成功事件；失败不能把旧故事状态重新认定为事实。新正文和已有版本按实际完成情况保留。
5. **运行针对性的离线回归**：使用模拟 Provider 和内存数据库。确认通过后再用作者授权的真实模型样例评估语言质量和缓存数据；离线前缀稳定性测试不能证明服务端真实命中率。

| 代表性场景 | 必须满足的结果 |
| --- | --- |
| 同一段落润色、扩写、摘要，分别走同步/流式 | 各动作使用对应契约；摘要不变成改写 |
| 未保存内容、清空正文、重复文本选区 | 使用当前内容；不猜选区位置；不回退旧稿 |
| 候选生成后继续编辑或切换章节 | 拒绝过期采纳，旧请求不污染新章节 |
| 模型返回错误类型或空状态 | 明确失败；保留正文，不复用旧章事实 |
| 连续两章 / 同章重试 | 稳定消息逐字一致；动态事实仍正确更新 |
| 更新世界规则 / 旧模型 / 缺少 usage | 对应前缀失效；旧模型不接收不支持参数；缺报不等于零命中 |

常用检查（项目根目录）：

```powershell
cd backend
python -m pytest tests/test_chapter_assist.py tests/test_agent_chapter_pipeline.py tests/test_novel_agent_chat.py tests/test_writing_cache_context.py tests/test_prompt_cache.py -q
cd ../frontend
npm run test:assist
npm run build
```

Web、桌面和 Android 有各自源码。移植时保留桌面分支差异与 Android 本机草稿、跨编辑器保存协调和移动布局；不能直接覆盖整份目录。`dsh` 是独立 TypeScript 插件流水线，本轮未更改，后续移植应执行其独立契约测试。

## 后续方向

- 给整章生成和打磨增加与局部助手一致的候选采纳机制。
- 审校问题绑定正文证据和版本，自动打磨后重新检查指定问题。
- 为章节合同增加质量评估样例，衡量信息越界、节拍完成度及作者采纳率。
- 使用实际 API 用量日志比较缓存前后净输入费用、首字延迟和失败率；不预设固定命中率目标。
