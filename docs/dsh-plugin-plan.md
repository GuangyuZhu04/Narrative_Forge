# Novel Writing Agent → DeepSeek Harness 插件转换计划

> 版本：v1（2026 规划稿）
> 依据：cloud_claw → DSH 插件改造的完整实施经验（含 7 项排障记录）、Novel Writing Agent 现有代码与文档、DSH 检出版本（C:\D_disk\Github\deepseek-harness-Guangyu）的插件机制。

---

## 1. 背景与目标

### 1.1 目标

把现有 Novel Writing Agent（下称 NWA，FastAPI + React 的单机小说创作应用）转化为一个 **DeepSeek Harness（DSH）插件**，让 DSH 会话中的 agent 拥有小说创作全流程能力：项目/大纲/人物/场景/章节的领域数据管理，以及蓝图生成、对话式创作、章节正文生成、打磨、一致性分析等结构化生成流水线。

### 1.2 成功标准

1. 在任意 DSH 部署中挂载插件后，会话内 agent 可通过模型工具完成「新建项目 → 生成蓝图 → 确认 → 落库大纲/人物/场景/章节 → 生成正文 → 一致性分析 → 打磨」完整闭环；
2. 领域数据跨会话持久化，重启 DSH 后不丢失；
3. 插件包结构自包含（仅依赖 `@deepseek-ai/cordis` + `@deepseek-ai/dsh-tools` 的 peer 依赖），编译与类型检查 0 错误；
4. 通过预设/宿主挂载校验（`standingKeyFor` 探针），并通过重启后冒烟清单；
5. 原 NWA 可独立运行（转换期间不破坏现有应用）。

---

## 2. 先例经验：cloud_claw → DSH 改造的结论（直接复用）

上一次把 cloud_claw 改造为 DSH 插件的成果位于 `C:\D_disk\Github\cloud_claw\dsh\`，其终态架构与全部排障结论直接适用于本次改造：

| # | 结论 | 对本次改造的含义 |
|---|------|------------------|
| E1 | **插件形态**：npm 包导出 `name` + `inject` + `apply(ctx)`，内部用 `ctx.tools.register(defineTool(...))`、`ctx.provide(serviceName, svc)`、`ctx.systemPrompt.section(...)`、`ctx.effect(...)` | 所有 NWA 能力以 Cordis 插件包形式重写为 TypeScript |
| E2 | **defineTool schema 规则**：object 参数必须显式 `additionalProperties`（true/false），否则运行时被拒 | NWA 所有嵌套结构参数（蓝图、节点、答案卡）都要显式声明 |
| E3 | **inject 穿透 realm，`ctx.get` 不穿透**：硬依赖（`tools`/`storage`/`systemPrompt` 等宿主服务）必须写进 `inject` | 流水线包若跨 realm 取存储服务，依赖必须 `inject` 声明 |
| E4 | **storage JSON 单元单活句柄**：每个 unit 只允许一个活句柄，每会话实例互相抢占会导致降级 in-memory → 提供持久化服务的包必须**宿主平面单例挂载**，绝不能放进 preset 的每会话 realm | nwa-store 必须宿主挂载（`~/.dsh/profiles/<profile>/cordis.patch.yml` 的 insert 层） |
| E5 | **preset 不得替换工具面**：preset 必须是 standard 全量副本 + 附加行；只挂自己的行会丢掉文件/Shell 工具 | novel 预设基于部署当前版本 standard 预设全量复制 |
| E6 | **包解析起点是 harnessBase**：`~/.dsh/profiles/<profile>\`（不是 checkout 的 node_modules）；包名解析失败是挂包位置问题而非代码问题 | 安装文档明确三种包解析方式与正确结点位置 |
| E7 | **进程缓存**：宿主补丁、preset 文件内容、包代码都被 ESM 缓存；**任何挂载/预设/包改动后必须重启 DSH 验证** | 每个阶段的验收都以重启后冒烟为准 |
| E8 | **验证姿势**：用动态探针插件调用 `ctx.agentPresets.standingKeyFor(id)` 验证挂载；子会话功能验证用 `setup: presets.mount(agentCtx, id)` 驱动 | 照搬该验证矩阵 |
| E9 | **工具面差异实测**：先前"仅插件工具"会话无法工作（无文件/Shell） | 验收必须确认标准工具 + novel 工具并存 |

另有两个对 NWA 直接可用的结论：

- **LLM 编排不需要移植**：NWA 的 provider 层（openai/anthropic/deepseek/google/兼容接口）、JSON mode、限流器在 DSH 中全部有等价或更强的对应物（模型路由、strict schema、请求治理）——这是上轮"应移植 / 不应移植"判断的同款逻辑。
- **确认流程有原生对应物**：NWA 对话创作状态机的「问题卡（2–3 互斥选项 + 唯一推荐项 + 自由输入）」与 DSH 的 `ask_user_question` 工具语义几乎一致；「生成计划 → 用户确认 → 执行」与 DSH 的 plan mode / `exit_plan_mode` 一致。这些环节复用 DSH 原生机制，不重造。

---

## 3. 现状盘点（NWA 代码事实）

| 维度 | 事实 |
|------|------|
| 后端 | FastAPI + SQLAlchemy(async) + SQLite，`backend/app` 下 93 个 .py 文件、约 22K 行；分层：api/v1（14 个路由模块）→ services（18 个服务）→ models（11 个实体）/ schemas → llm（providers 5 种、prompts 11 个提示词模块、json_mode、rate_limiter） |
| 前端 | React 19 + Vite + Zustand + TipTap，`frontend/src` 下 49 个 ts/tsx 文件、约 17K 行；modules（agent/outline/character/scene/chapter/consistency/audiobook/export 等）+ stores + SSE 流式交互 |
| 领域模型 | Project（项目为中心，级联删除）→ Outline/OutlineNode（树）、Character/CharacterRelationship、Scene、Chapter/ChapterVersion、AnalysisReport、NovelAgentSession、Discussion、AudiobookConfig/Job |
| 核心流水线 | ① Agent 生成（`write-stream`/`write-execute-stream`：一句话 → 蓝图 JSON → 确认 → 固定 7 步落库）；② 对话创作（`chat-turn-stream`：确定性状态机，白名单阶段迁移，草案→确认→重做，逐章检查点）；③ 续写改编（LLM 生成 Plan 后复用写作/打磨步骤）；④ 一致性分析（人物/剧情/时间线/内容）；⑤ 打磨；⑥ 导出、有声书(TTS) |
| 部署 | 单机 B/S：uvicorn + 静态前端 + SQLite 文件；API 密钥用 cryptography 加密存库 |

---

## 4. 差距分析：移植 / 复用 / 舍弃

| NWA 能力 | DSH 对应物 | 决策 |
|----------|-----------|------|
| LLM provider 抽象（5 种）、json_mode、输出预算、限流器 | DSH 模型路由 + strict schema + 请求治理 | **舍弃**（DSH 已有，DeepSeek 大输出预算由路由配置解决） |
| FastAPI REST 层（14 个路由模块、Pydantic schemas、SSE） | DSH tools registry（模型工具）+ 工具逐次返回 | **舍弃 REST**，改造为模型工具；SSE 进度改为工具返回 + `todo_write` |
| SQLite + SQLAlchemy 持久化 | storage hub JSON backend kv unit（E4 单活句柄约束） | **移植**为 TS 存储层；见 §5.3 混合存储 |
| 领域模型与级联关系（11 实体） | 新 TS 类型 + 存储表结构 | **移植**（可精简：版本表、讨论、有声书见下） |
| 提示词资产（prompts/*.py 11 个模块，中文创作提示词） | 插件内嵌常量 + `systemPrompt.section` + preset persona | **移植文本**（核心资产，逐字搬运） |
| 蓝图生成流水线（JSON 大输出蓝图 → 确认 → 7 步落库） | 插件服务函数 + 模型工具 + `ask_user_question` 确认 | **移植** |
| 对话创作确定性状态机（白名单迁移、草案/确认/重做、检查点） | 插件服务（按 session 键控状态）+ 工具 + `ask_user_question` | **移植**（最大工作量；状态存 storage unit，逐章检查点语义保留） |
| 一致性分析 / 打磨 / 正文生成 | 插件服务 + 工具（复用 DSH 的 llm 调用） | **移植** |
| 章节版本（ChapterVersion） | 正文落 workspace 文件后天然获得 DSH 文件 diff/编辑能力 | **简化**：正文文件化，版本表可省（保留变更摘要字段） |
| 人物关系图谱、富文本编辑器、壁纸/排版等 UI | DSH web client-plugin（`packages/client/*`） | **延后**（Phase 4 可选）；关系图可先输出 Mermaid/结构化 JSON |
| 讨论（NovelDiscussion） | DSH 会话本身就是对话；领域讨论价值低 | **舍弃** |
| 有声书 TTS（providers、ffmpeg、任务队列） | DSH 无音频管线；worker 可用 subagent/background job | **延后**（Phase 5 可选工具化） |
| 导出（EPUB/TXT） | 可作工具：组装正文写文件到 workspace（复用 DSH fs） | **移植**（Phase 3 顺带，工作量小） |
| API 密钥加密存储 | DSH credentials 子系统 | **舍弃** |
| 前端整站 SPA | 见上 | **延后**（默认不做，见 §9 开放决策 D1） |

---

## 5. 目标架构

### 5.1 包划分与平面（plane）规则

仿照 cloud_claw/dsh 的目录形态，在 NWA 仓库内建 `dsh/` 子目录（或独立仓库，见 D3），含两个插件包：

```
dsh/
├── packages/
│   ├── nwa-store/          # @novel-agent/dsh-nwa-store
│   │   ├── src/{types,store,service,index}.ts
│   │   └── package.json    # peerDeps: @deepseek-ai/cordis, @deepseek-ai/dsh-tools
│   └── nwa-pipeline/       # @novel-agent/dsh-nwa-pipeline
│       ├── src/{prompts/, blueprint, chat-machine, chapter, polish, consistency, index}.ts
│       └── package.json
├── presets/novel/          # agent.cordis.yml + preset.yml（standard 全量副本 + persona）
├── deploy/host-rows.yml    # - insert: 两行（宿主挂载清单）
├── docs/{DESIGN,installation}.md
└── typecheck-stubs/{cordis,dsh-tools}.d.ts   # 独立类型检查桩
```

- **nwa-store（宿主平面单例）**：提供 `nwaStore` 服务（领域 CRUD + 状态机状态 + 校验），**不注册模型工具**。宿主挂载是硬要求（E4：存储单活句柄 + 跨会话数据必须是进程单例）。
- **nwa-pipeline（宿主平面，注册工具）**：`inject: ['tools', 'nwaStore', 'systemPrompt']`（E3：硬依赖全部 inject），注册全部 `nwa_*` / `novel_*` 工具，发布 `systemPrompt.section` 使用引导。挂宿主层的理由：沿用已验证模式（E4/E5），工具全员可见、避免双重注册与句柄抢占。
- **preset（`novel`）**：standard 预设全量副本（E5），persona 替换为小说创作助手说明，`agent-instructions` 注入创作规范引导；**不含任何 nwa 行**（工具来自宿主行）。
- 可选优化（记录不默认启用）：把 nwa-pipeline 移入 preset 的 `isolate` realm，使工具仅 novel 会话可见——需验证 `inject: ['nwaStore']` 跨 realm 解析自定义服务的可行性；若验证失败则维持宿主挂载。

### 5.2 服务与工具面设计

`nwaStore` 服务接口（对应 NWA models + services 的 CRUD 子集）：

```
projects:  list/get/create/update/delete（含级联删除语义）
outlines:  getTree/saveTree（或按节点操作）
characters: list/get/upsert/delete（含 biography、setting_collection、关系）
scenes:    list/get/upsert/delete
chapters:  list/get/create/update/setContent/wordCount
analysis:  save/list
agentState: get/put（对话创作状态机，按 sessionId 键控）
```

模型工具（API → 工具映射，工具描述中写明参数与语义；所有 object 参数显式 `additionalProperties`（E2））：

| 工具名 | 来源 | 说明 |
|--------|------|------|
| `nwa_project_list/create/update/delete` | projects API | 项目 CRUD |
| `nwa_outline_get/upsert_node` | outlines API | 大纲树读写 |
| `nwa_character_list/upsert/delete` | characters API | 人物档案 |
| `nwa_scene_list/upsert/delete` | scenes API | 场景卡 |
| `nwa_chapter_list/get/update` | chapters API | 章节元数据 + 正文（正文文件路径） |
| `novel_blueprint` | write-stream 前半 | 一句话创意 → 蓝图 JSON（草案，不落库） |
| `novel_apply_blueprint` | write-execute-stream | 确认蓝图 → 固定 7 步落库（大纲/人物/场景/章节/可选前 N 章正文），逐步返回进度 |
| `novel_chat_turn` | chat-turn-stream | 对话创作状态机推进一步：入参 session 态 + message/answers → 出下一步问题卡或执行动作结果 |
| `novel_consistency_report` | analysis | 人物/剧情/时间线/内容一致性分析，报告落 analysis 表 |
| `novel_polish_chapter` | 打磨 | 单章打磨（备份→打磨→替换） |
| `novel_write_chapter` | ChapterService.novel_write | 单章正文生成（大纲/人物/场景/前文/文风上下文） |
| `novel_export` | export API | 组装全文 → workspace 文件（TXT/EPUB 骨架，Phase 3） |

**确认与进度语义的 DSH 化**：

- NWA 的「生成计划 → awaiting_confirmation → 用户确认」→ 工具返回结构化草案 + 后续工具调用携带确认标记；大流程用 plan mode；分支选择用 `ask_user_question`（问题卡语义一一对应：2–3 互斥选项、唯一推荐项、可选自由输入）。
- NWA 的 SSE 步骤流 → 每个执行工具在调用内逐步返回文本进度（`{type:'text'}` 累积），并配合 `todo_write` 展示步骤。
- 对话创作状态机的 `state_version` 防重放 → 状态存 storage（`agentState`），问题 ID 带版本号，服务端白名单校验（移植 NWA 现有校验逻辑）。

### 5.3 数据与持久化设计（混合存储）

- **结构/元数据/状态机状态** → storage hub JSON 后端，**单一 unit `nwa_store` v1**，多表：`projects`、`outlines`、`characters`、`scenes`、`chapter_meta`、`analysis`、`agent_state`（E4：一个 unit 装全部表，绝不能每实体一个 unit；写操作走 write chain 串行化——照搬 cc-memory 的 chainWrite 模式）。
- **章节正文** → workspace 文件：`<workspace>/novels/<project_id>/chapters/<chapter_id>.md`，`chapter_meta` 表存文件路径 + 摘要 + 字数。理由：① 正文单章可达数万字，JSON 文件整体膨胀影响读改写性能；② 用户可直接用 DSH 文件工具查看/编辑正文，天然获得 diff 与编辑能力；③ 蓝图/前文上下文由 pipeline 按需读文件组装。
- 降级语义照搬 cc-memory：hub 缺失 / json 后端缺失 / open 失败 → in-memory 降级 + `note` 诊断字段暴露原因。
- 数据迁移：提供一次性导入脚本（读 NWA 的 SQLite `*.db` → 写 nwa_store unit + 正文文件），属于 Phase 3 交付物（可选，见 D5）。

### 5.4 部署与安装（照搬 cloud_claw 终态）

1. **包解析**（三选一，推荐①）：① 把两个包拷进 DSH checkout `packages/` 或加入其 `pnpm-workspace.yaml`；② `pnpm add file:`；③ 发布 npm。裸包名必须能从 harnessBase（`~/.dsh/profiles/<profile>\`）解析（E6）。
2. **宿主挂载**：`deploy/host-rows.yml` 的 `- insert:` 两行合并进 `~/.dsh/profiles/<profile>/cordis.patch.yml`，重启 DSH（E7）。
3. **预设**：`presets/novel/` 放到用户预设根（`~/.dsh/.agent-presets/novel/`，`agent.cordis.yml` + `preset.yml`），会话选择 novel 预设。
4. **验证**：见 §7 冒烟清单。

---

## 6. 分阶段实施计划

### Phase 0 — 脚手架与挂载探针（约 0.5 天）

- 产出：`dsh/` 目录骨架、两个空包（含 tsconfig、typecheck-stubs）、一个 probe 插件（`apply` 中打印 `ctx.agentPresets.standingKeyFor(...)` 结果）、`docs/DESIGN.md` 骨架。
- 验收：probe 在目标 DSH 部署上挂载成功（E8）；`pnpm -r build/typecheck` 0 错误；包名从 harnessBase 可解析（E6）。

### Phase 1 — nwa-store：领域数据层（约 2–3 天）

- 内容：TS 类型（§5.2 实体，含 validation）；storage unit `nwa_store` 的 open/降级/写串行化；CRUD 服务（级联删除、排序、字数统计）；`chapter_meta` 与正文文件的读写桥；单测（vitest）。
- 验收：宿主挂载后进程内测试全部 CRUD 工具路径；`nwa_stats` 诊断工具报告 `mode=persistent-json`；重启后数据仍在；单测覆盖降级路径。

### Phase 2 — nwa-pipeline：生成流水线（约 5–8 天，最大头）

- 内容：
  1. **提示词移植**：`prompts/*.py` 11 个模块逐字转为 TS 常量（中文原文不动），蓝图的 JSON schema（含 `additionalProperties` 全量声明，E2）；
  2. **蓝图流水线**：`novel_blueprint`（大输出蓝图，移植 NWA 的解析兜底：直接解析 / 剥代码围栏 / 截取 JSON）+ `novel_apply_blueprint`（7 步执行器，逐步进度）；
  3. **对话创作状态机**：移植 `novel_agent_chat_service` 的确定性状态机（白名单迁移、question card、草案确认/重做、单卷大纲、逐卷检查点、章节合同 target_chars 缩放、quality 流水线选项、continue 循环），状态落 `agent_state`；
  4. **正文/打磨/一致性**：`novel_write_chapter`、`novel_polish_chapter`、`novel_consistency_report`（复用移植的 prompts）；
  5. 服务层模型调用全部走 DSH 的 llm 路由（strict schema / JSON mode 按模型能力选择，移植 NWA 的 normalizer 约束逻辑）。
- 验收：真实模型闭环脚本（照搬 dsh-prototype-record §4 的验证矩阵风格）：蓝图生成 → 确认落库 → 状态机三阶段推进（question card 由 `ask_user_question` 呈现）→ 单章生成 → 一致性 → 打磨；`nwa_stats`/`nwa_project_list` 核对落库结果；失败路径（非法状态迁移、过期 question id）被拒。

### Phase 3 — preset、部署与迁移（约 1–2 天）

- 内容：`presets/novel/`（standard 全量副本 + persona，E5）；`deploy/host-rows.yml`；`docs/installation.md`（包解析三选一、宿主补丁、重启）；SQLite → nwa_store 一次性导入脚本（可选，D5）；`novel_export` 工具。
- 验收（重启后冒烟，E7）：
  1. 重启后启动日志无 `Cannot find package` / inactive-row；
  2. `standingKeyFor('novel')` → mounted OK（E8）；
  3. standard 会话也可见 nwa 工具（宿主挂载），novel 会话 persona 生效；
  4. 标准工具面 + novel 工具面并存（E9）：文件读写 ✅ Shell ✅ novel 工具 ✅；
  5. 跨会话读取同一项目数据；重启 DSH 数据仍在。

### Phase 4 — Web UI（可选，约 5–10 天）

- 内容：以 client-plugin 方式把关键面板（章节编辑器/大纲树/人物面板）挂进 DSH web；开发需在 DSH checkout 内运行 `pnpm run dev:web` 重建 client-plugin 包，其余改动需重建 Web 产物并刷新页面验证（上轮已记录该约束）。
- 验收：面板在 DSH web 内可用，与 nwa 工具读写同一份数据。
- 默认**不做**，见 D1。

### Phase 5 — 有声书与高级导出（可选，约 3–5 天）

- 内容：TTS 工具化（`audiobook_synthesize` 之类，调外部 TTS/ffmpeg，进度用后台任务）、EPUB 导出完善。
- 默认**不做**，见 D2。

---

## 7. 风险与排障经验映射

| 风险 | 先例依据 | 防范措施 |
|------|----------|----------|
| 工具参数 schema 运行时被拒 | E2（defineTool 要求显式 additionalProperties） | 蓝图/答案卡等所有 object 参数在 schema 编写时即声明；Phase 2 单测覆盖 schema 校验 |
| 存储单元句柄抢占 → 全量降级 in-memory | E4 | nwa-store 一律宿主挂载；`nwa_stats` 暴露 mode/note；验收以 persistent-json 为准 |
| 工具面被 preset 替换，agent 无文件/Shell | E5/E9 | preset 严格基于部署当前 standard 副本；验收第 4 项 |
| `Cannot find package`（包解析） | E6 | 安装文档写清 harnessBase 结点位置；Phase 0 探针先验 |
| 改动不生效（进程缓存） | E7 | 每个阶段验收前重启 DSH；文档标注 |
| 状态机/流水线在长会话中状态丢失 | 新增 | 状态落 storage（`agent_state` 表），与正文文件路径一致；每完成一卷立即持久化检查点（移植 NWA 语义） |
| 大正文导致 JSON 存储膨胀/慢 | 新增 | 正文文件化（§5.3），storage 只存元数据 |
| 蓝图解析失败 | NWA 已有兜底 | 逐字移植三重解析兜底 + normalizer 约束 |
| 对话状态机越权迁移/重放 | NWA 已有校验 | 移植白名单迁移 + `state_version` 校验 |
| 仅做工具、无 UI 时用户确认体验差 | 新增 | 复用 `ask_user_question`（问题卡语义一致）+ plan mode；UI 为可选 Phase 4 |

---

## 8. 测试策略

1. **单测**（vitest）：类型校验、store 降级/写串行化、状态机白名单迁移、蓝图 normalizer、章节合同 target_chars 缩放；
2. **挂载校验**（E8 探针矩阵）：宿主行 mounted OK、preset standingKey、realm 审计；
3. **进程内集成**：`presets.mount` 驱动的子会话真实模型轮次（照搬上轮 §6.4 姿势）；
4. **重启后冒烟清单**（§6 Phase 3 验收 5 项，逐项打勾）；
5. **回归**：原 NWA 的 pytest 套件在转换期间保持绿色（转换不破坏现有应用）。

---

## 9. 开放决策点（默认建议已给出）

| # | 决策 | 默认建议 | 影响 |
|---|------|----------|------|
| D1 | 是否移植 Web UI（Phase 4） | **不做**，纯工具面 + preset；UI 留作后续 | 工作量 -5~10 天；用户体验依赖 DSH 原生 UI + 工具卡 |
| D2 | 有声书/EPUB 是否进范围 | **不做**（Phase 5 可选） | 工作量 -3~5 天 |
| D3 | 插件代码放哪 | **NWA 仓库内 `dsh/` 子目录**（仿 cloud_claw） | 独立仓库则包名/发布路径略改 |
| D4 | 工具全员可见 vs 仅 novel 预设可见 | **全员可见**（双宿主挂载，已验证模式） | 仅预设可见需验证 inject 跨 realm 解析自定义服务 |
| D5 | 是否做 SQLite → nwa_store 迁移脚本 | **做**（一次性导入现有项目数据） | 旧项目数据可带入新插件 |
| D6 | 原 FastAPI 后端去留 | **保留**（两套并存，插件为增量） | 维护成本；也可在插件稳定后冻结原后端 |

---

## 10. 工作量估算

| 阶段 | 估算 | 依赖 |
|------|------|------|
| Phase 0 脚手架 | 0.5 天 | — |
| Phase 1 nwa-store | 2–3 天 | Phase 0 |
| Phase 2 nwa-pipeline | 5–8 天 | Phase 1 |
| Phase 3 preset/部署/迁移 | 1–2 天 | Phase 2 |
| Phase 4 Web UI（可选） | 5–10 天 | Phase 3 |
| Phase 5 有声书（可选） | 3–5 天 | Phase 3 |

**合计（默认范围 Phase 0–3）：约 8.5–13.5 天。**
