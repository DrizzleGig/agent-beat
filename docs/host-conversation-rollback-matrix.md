# agent-beat · 主流 Agent 对话回退支持矩阵与统一契约（Phase 4A）

> 本页记录能力分类与早期验证。实际可执行的入口、宿主版本限制和故障处理见 1.0.0 [改选和对话恢复](execution-and-results.md#conversation-recovery)。

2026-12-15。后续能力参考官方公开文档（采样日期 2026-12-15，链接见末节）；变化很快，真正接入前必须按当时版本重核。本文件回答：**对话回退不是只做 DSH；统一契约覆盖哪些主流 Agent、它们各自能做到什么、没有原生能力时如何降级。** 文件回退与对话回退的联合预览/模拟执行见 [Phase 4B](host-paired-rollback.md)。

## 0. 结论

- **当前生产代码里，只有 DSH 有真正接通的对话回退**（`sessionController.fork` at `tool/call` eventSeq，已隔离/mock 验证）。Phase 4E 另外用真实 Claude Code CLI + mock Anthropic、真实 Codex CLI + mock Responses 以及真实 OpenCode CLI 1.19.6 + mock chat-completions 隔离验证了 **CLI fork-latest**，并通过 `executePairedRollbackCli` 完成了真实文件交易 + journal/adopt 端到端（模型均为 mock）。Claude 的 fork-at-anchor/rewind UI、Codex 的任意早期点回退、OpenCode 的交互 Revert 及其他宿主仍只有（或部分只有）文档能力 + 模拟。
- 这种“只有 DSH 能做”的状态不能满足“最终实测前在预期与模拟上覆盖主流 Agent”的要求。本轮新增：
  - 宿主能力矩阵与统一模式（本文件）；
  - 宿主无关的 contract + 确定性模拟器 [conversation-rollback.js](../src/hosts/conversation-rollback.js)；
  - [conversation-rollback.test.js](../test/conversation-rollback.test.js) 6 项测试，验证 15 个宿主都有声明、默认路由、前缀复制、原地回退、latest-only 拒绝、便携 brief 与结构化错误。
- **模拟不等同于真实宿主可用**。矩阵中的 `maturity` 与“当前状态”列严格区分 `implemented-isolated`（DSH）|`documented`（官方文档明确陈述，未实测）|`documented-files-only`|`docs-not-found`。

## 1. 统一对话回退模式

| 模式 | 语义 | 原会话 | 是否真正回到过去 |
|---|---|---|---|
| `fork-at-anchor` | 从指定消息/事件边界复制前缀到**新会话**，原会话不动 | 保留 | 是（新分支） |
| `rewind-at-anchor` | 原地截断当前会话到边界（可能可同时恢复文件），**破坏性** | 不保留旧尾部 | 是（原会话内） |
| `fork-latest` | 复制当前完整会话到新 chat | 保留 | 否，只是当前克隆 |
| `continue-brief` | 用可移植的续做 brief 开新会话；不声称恢复模型记忆或删除旧消息 | 保留 | 不是原生回退，是**统一兜底路径** |

`fork-at-anchor`、`rewind-at-anchor`、`fork-latest`、`continue-brief` 都在 `CONVERSATION_ROLLBACK_MODES` 中。`auto` 的优先级：**fork-at-anchor（保留原会话）> rewind-at-anchor > continue-brief**。`fork-latest` 不是“回到过去”，不会当作自动回退；锚定版本只用于需要明确 latest 的调用。`continue-brief` 在所有宿主上始终可用（由调用方传入 brief；核心已有 `resumeContext` 生成可移植上下文）。

`rewind-at-anchor` 在不同宿主上“是否连文件一起回退”不同：Claude、Gemini、OpenCode、Cline、Roo 都提供文件/会话的不同组合；agent-beat 在真正接入时仍需把**文件回退与对话回退**分开，只由宿主或核心其中一方执行文件恢复，避免双重回退（见 [decision-tree.md](decision-tree.md)）。

## 2. 主流宿主支持矩阵（2026-12-15）

“支持”表示官方公开文档确认的宿主能力；“模拟默认”是 `planConversationRollback` 的 `auto` 路径。

| 宿主（id） | 官方能力事实（摘要） | 模拟支持 | 模拟默认 | 本仓库当前状态 |
|---|---|---|---|---|
| DeepSeek Harness (`dsh`) | `sessionController.fork({sessionId,atSeq})` 按事件边界分叉；Web 命令已验证原会话保留 | fork-at-anchor | fork-at-anchor | **已实现（隔离 + mock 模型）**；见 Phase 3B/3D |
| Claude Code (`claude-code`) | `/rewind` 可 Restore conversation / code / both；VS Code 有 **Fork session from here** 与 Fork session and rewind code；`/branch`、`claude --fork-session` 复制会话为独立 session ID | fork-at-anchor, rewind-at-anchor, fork-latest | fork-at-anchor | 文件 hook 已隔离验证；**CLI fork-latest 已真实 CLI + mock 模型隔离验证**；fork-at-anchor/rewind UI 仍文档+模拟 |
| OpenAI Codex CLI (`codex-cli`) | `/fork` 复制当前聊天，`codex fork` / `codex exec fork` 复制已保存会话为新会话；未检出任意历史点的 rewind/checkpoint 命令 | fork-latest | continue-brief（`HOST_FORK_IS_LATEST_ONLY`） | 文件 hook 已隔离验证；**CLI fork-latest 已真实 CLI + mock Responses API 隔离验证**；无早期点回退 |
| Gemini CLI (`gemini-cli`) | `/rewind` 回到某次交互，可选只回退对话、只回退 AI 文件改动或两者都回退；破坏当前尾部；`/resume` 恢复保存会话、`/resume save` 手动命名检查点 | rewind-at-anchor | rewind-at-anchor（破坏性） | 仅模拟；官方文档注明 Gemini CLI 已被 Antigravity CLI 取代（2026-06-18）；0.73.0 help 只观测 resume/session flags，无 fork/rewind flag |
| Google Antigravity (`antigravity`) | App 可从任意已完成 turn 的 **Fork Conversation** 建分支；CLI `/fork` 只从最新一步分叉；CLI `/rewind` 原地回退并可回退 workspace 改动 | fork-at-anchor, rewind-at-anchor, fork-latest | fork-at-anchor（App 语义） | 仅模拟；CLI/App 可用性有差别 |
| Kiro (`kiro`) | 文档明确“checkpoints restore files；fork starts a new conversation from an earlier turn”；IDE: Fork conversation；CLI: `/rewind` | fork-at-anchor | fork-at-anchor | 仅模拟 |
| OpenCode (`opencode`) | `/undo` 暂存回退，`/redo` 取消；选中更早消息的 Revert 可回退会话与文件；需 Git 的文件系统快照（无 Git 仍可回退对话）；CLI 1.19.6 `run --fork --session` | rewind-at-anchor, fork-latest（CLI 1.19.6 实测） | rewind-at-anchor | **CLI fork-latest 已真实 CLI + mock chat-completions 隔离验证**；rewind/UI 仍文档+模拟 |
| Cline (`cline`) | 每个工具步骤有 checkpoint；Restore Files / **Restore Task Only**（删除后续消息）/ Restore Files & Task 三种；原地恢复，无分支 | rewind-at-anchor | rewind-at-anchor | 仅模拟 |
| Roo Code (`roo-code`) | Restore Files Only / **Restore Files & Task**（恢复文件并删除后续消息） | rewind-at-anchor | rewind-at-anchor | 仅模拟 |
| Cursor (`cursor`) | Checkpoints 是文件快照；“Restoring a checkpoint reverts files only; it does not remove messages from the conversation” | 无对话回退 | continue-brief | 仅模拟；文件 checkpoint 不能代替对话回退 |
| Windsurf Cascade (`windsurf`) | 旧 Cascade 文档的 revert 回到某步“all code changes”；未见对话回退；JetBrains 插件已 deprecated | 无对话回退 | continue-brief | 仅模拟；仅旧文档快照 |
| GitHub Copilot (`github-copilot`) | 官方说 checkpoint 可能是 compaction summary、文件恢复点、or a point to fork a conversation；**available and actions varies by client and surface** | 无统一对话回退 | continue-brief | 仅模拟；需按 surface 细分，不能宣称统一原生 |
| Continue (`continue`) | 采样的官方 Chat 文档未找到 checkpoint/fork 回退接口 | 无已证实对话回退 | continue-brief | 仅模拟；docs-not-found，不等于不存在 |
| Aider (`aider`) | `/undo` 仅撤销 aider 最后一个 git commit；`/reset` 清空聊天历史；没有回到任意点的会话分支 | 无对话回退 | continue-brief | 仅模拟 |
| 豆包 (`doubao`) | 采样的公开来源未找到可复核的会话 fork/checkpoint API | 无已证实对话回退 | continue-brief | 仅模拟；docs-not-found，不等于不存在 |

覆盖计数：**15 个宿主/入口**，其中 4 个声明 `fork-at-anchor`，6 个声明 `rewind-at-anchor`，4 个 `fork-latest`；所有 15 个都支持 `continue-brief` 兜底。这里的 15 是 2026-12-15 的明确有界集合，不声称数学意义上的“所有”；新增宿主只需在 registry 增加 profile，不改变 contract。

### 2.1 Surface × 版本门控

同一宿主的不同 surface 能力不能混为一谈；`planConversationRollback(hostId, {..., surface})` 支持可选 `surface`，未给时用宿主 union（旧行为）。实现（`getConversationSurfaceSupport`）：

| 宿主 | surface | 对话能力 |
|---|---|---|
| DSH | `desktop` / `web` | fork-at-anchor |
| DSH | `headless` | 无锚点回退（continue-brief 兜底） |
| Claude Code | `cli` | rewind-at-anchor（交互 `/rewind`）、fork-latest（`--resume --fork-session`） |
| Claude Code | `vscode` | fork-at-anchor（每消息 Fork session from here）、rewind-at-anchor |
| Antigravity | `app` | fork-at-anchor（已完成 turn 的 Fork conversation） |
| Antigravity | `cli` | rewind-at-anchor（`/rewind`）、fork-latest（`/fork` 只从最新一步） |
| Codex CLI | `cli` | fork-latest |
| Gemini CLI | `cli` | rewind-at-anchor |
| Kiro | `ide` / `cli` | fork-at-anchor |
| OpenCode | `cli` | rewind-at-anchor、fork-latest（`run --session --fork` 实测） |
| 其他无 surface map 的宿主 | 任意传入 | `host-default`：使用宿主 union |

- 未知 surface 对声明了 surface map 的宿主 **fail closed**：`UNSUPPORTED_CONVERSATION_SURFACE`。未声明 surface map 的宿主显式传入 surface 时用 `host-default` scope，不假装已逐 surface 审计。
- 文档里的版本要点（不自动检查二进制版本，真实 adapter 必须检查）：Kiro IDE 的 Fork conversation 标注 **1.4.215+**；Claude 的 “Rewind session to here” 标注 **2.1.339+**（本机 Claude CLI 2.1.327 `--help` 已确认 `--fork-session`，不代表 2.1.339 的 VS Code rewind 可用）；Gemini CLI 文档注明 2026-06-18 被 Antigravity CLI 取代；GitHub Copilot 的 checkpoint 行为随 client/surface 变化。`surface` gating 已进入 `conversation-rollback.js` **和** `paired-rollback.js` 的联合预览（`capabilityScope` 字段）；`surface` 也随 paired journal record 持久化，resume 会沿用。**Kiro IDE 1.4.215+ 已进入代码 hostVersion gate（Phase 4E）；其余仍只是文档备注。**

### 2.2 版本门控实现（Phase 4E）

- 新增 `parseHostVersion`（从 `Kiro 1.4.215 (IDE)` 这类文本提取 `1.4.215`）、`compareHostVersions`；`getConversationSurfaceSupport(hostId, {surface, hostVersion})` 可接可选 `hostVersion`。
- 目前进入代码的 gate：`kiro` + `ide` + `fork-at-anchor` 要求 `>=1.4.215`。低于该版本时：auto 会回退到 `continue-brief` 且 warnings 含 `HOST_VERSION_BELOW_MINIMUM`；显式请求 `fork-at-anchor` 返回 `CONVERSATION_MODE_UNSUPPORTED`。`kiro cli` 不受该 IDE gate 影响（文档的 1.4.215 说明针对 IDE Fork 按钮）。
- `hostVersion` 已透传到 `planConversationRollback`、`simulateConversationRollback`、`planPairedRollback`、`executePairedRollbackSimulation`；paired journal record 持久化 `hostVersion`（与 surface 一起进入 operation id 的种子），resume 沿用。`parseHostVersion` 只解析调用方传入的原始版本文本，**不启动子进程**。
- 测试：conversation-rollback 8 项（新增 Kiro 版本 gate）；paired-rollback 10 项（新增 hostVersion 进联合预览/日志）。全量见开发计划/报告的实际验证。
- 本地 CLI 探测：新增 `scripts/conversation-host-probes.js`，只读调用 `--version`/`--help`（不启动交互、不用凭据/模型）。2026-12-15 本机实测：Claude Code 2.1.327 `--help` 含 `--fork-session` / `--resume` / `--continue`；Codex CLI 0.177.4 顶层 help 含 `fork` / `resume` 子命令；两者仅观测到 CLI `fork-latest`，不证明早期边界回退。OpenCode CLI **1.19.6** `run --help`（帮助走 stderr）含 `--fork` / `--session` / `--format json`，经可选 `OPENCODE_BIN` 探测得到同样 CLI `fork-latest` 观测；随后由真实隔离 paired e2e 确认 fork 成功（见 §2.5），`CONVERSATION_HOSTS` 现已声明 fork-latest。Gemini CLI **0.73.0**（`GEMINI_BIN` 指向 bundle/gemini.js，通过 Node 调用）：`--help` 有 `--resume` / `--session-file` / `--session-id` / `--list-sessions`，没有 `--fork` 或 `--rewind` flag；profile 仍按文档 `rewind-at-anchor`，交互 `/rewind` 未实测。Kiro / Antigravity 本机无 CLI（`npm view kiro-cli` 仅 0.0.1 placeholder），本轮未探测。解析器由 `test/conversation-probes.test.js` 5 项测试覆盖。**探测结果现可注入 plan**：把探测对象作为 `hostProbe` 传入 conversation/paired plan 时，若未显式给 `hostVersion` 且 host/surface 匹配，会解析并注入版本；显式 `hostVersion` 优先，host/surface 不匹配失败关闭，`version:null` 不猜测版本。规划本身不启动子进程。探测实现已迁入 `src/hosts/conversation-probes.js` 并从 package export `agent-beat/conversation-probes` 暴露（四个解析器与 `probeLocalConversationHosts`）；`scripts/conversation-host-probes.js` 作为兼容 CLI 包装继续可用，不改变只读 `--version`/`--help` 边界。DSH 包在 asar 中未能通过当前脚本读到版本，其他宿主的版本要求（如 Claude VS Code 2.1.339 的某项 rewind）尚未细化成 gate，以免误伤旧版已有能力。
- 测试：conversation-rollback 新增“CLI/headless 不能继承 UI-only capability”用例（Dsh headless→brief、Claude cli→rewind/vscode→fork、Antigravity cli→rewind/app→fork、未知 surface→错误），paired-rollback 新增 surface 传入联合计划用例。

### 2.3 Phase 4E · Claude Code CLI fork-latest 隔离实测

- 脚本 [verify-claude-conversation.js](../scripts/verify-claude-conversation.js)（可选，需 `CLAUDE_BIN`；本机 `claude.exe` 2.1.327）在临时项目 + 隔离 HOME/CLAUDE_CONFIG_DIR + 本地 mock Anthropic Messages 下运行真实 CLI（不使用真实账号或模型）。
- 流程：`claude --bare -p --output-format json --session-id <uuid>` → 得到 session；再 `claude --bare --resume <id> --fork-session -p`。
- 实测 `ok:true`：两次退出 0 且 JSON result；第二 session id 与首 session 不同；第二个 `/v1/messages` 请求携带首轮 token；两个会话 `.jsonl` 存在；**首会话文件只含首轮，fork 文件含两轮**（原会话文件未变化）。
- 覆盖范围仅是 **CLI fork-latest**：`--fork-session` 的 CLI 语义。没有验证 `--help` 不能体现的交互 `/rewind`、VS Code per-message fork，也没有把 CLI 接入 durable adapter、没有真实账号/模型/真人确认。

### 2.4 Phase 4E · Codex CLI fork-latest 隔离实测

- 脚本 [verify-codex-conversation.js](../scripts/verify-codex-conversation.js)（可选，需 `CODEX_BIN`；本机 Codex CLI 0.177.4）在临时项目 + 隔离 CODEX_HOME/HOME + 本地 mock Responses API 下运行真实 CLI（不使用真实账号或模型）。
- 流程：`codex exec --skip-git-repo-check --json -m <model> --dangerously-bypass-approvals-and-sandbox <first prompt>` 建立首个 thread；然后 `codex exec fork <thread> --json ... <second prompt>`。
- 实测 `ok:true`：两次退出 0、均能解析 JSONL thread id；新 thread id 与首 thread 不同；第二个 `/v1/responses` 请求的 input 含首轮和次轮 token（inputItems 7→9）；两个 `.jsonl` 存在；首 session 文件只有首轮、无次轮；fork session 文件只有次轮但首行 `session_meta.payload.forked_from_id` 等于首 thread id 且有 `forked_from_ordinal_exclusive`（说明 fork 从父 session 的 ordinal 继承，不是复制一份全文）。
- 覆盖范围仅是 **Codex CLI fork-latest**，且模型是 mock；不证明任意历史点的 rewind/checkpoint，不证明 UI，不接 durable adapter/adopt，也不是真实账号/模型。
- 两个 CLI 实测共用 [cli-fork-adapters.js](../src/hosts/cli-fork-adapters.js) 的 `buildCliForkArgs` / `parseCliForkOutput` / `validateForkResult`（纯函数，不 spawn）。`test/cli-fork-adapters.test.js` 5 项覆盖参数、JSON/JSONL 解析、未知宿主与 child==source；现由 [paired-rollback-cli.js](../src/hosts/paired-rollback-cli.js) 的 `executePairedRollbackCli` 接入真实文件交易 + journal pending/adopt。**真实 CLI paired 端到端已跑通（mock 模型）**：`verify-claude-paired-rollback.js` 14 项全 true、`verify-codex-paired-rollback.js` 15 项全 true（真实 core reviewRevert revision 6→7、原文件恢复、journal completed/child id 一致、source session 不变、fork 继承）。两个脚本的第二个 fixture 又验证了“真实 CLI fork 成功但编排收到模拟超时”的 adopt e2e：journal 留 pending，用捕获到的真实 child id adopt 到 completed；各 8 项检查全 true（非实际超时）。两个脚本的第三 fixture 再让独立 Node 子进程在真实 fork 输出捕获后 SIGKILL 自终止，父进程重启读 pending 并 adopt 成功（各 9 项检查全 true；Claude 整体 31、Codex 32 项检查全 true）。

### 2.5 Phase 4E · OpenCode CLI fork-latest 隔离 paired 实测

- 脚本 [verify-opencode-paired-rollback.js](../scripts/verify-opencode-paired-rollback.js)（`npm run verify:opencode-paired`，需 `OPENCODE_BIN`）。本机为 `opencode.exe` **1.19.6**，隔离 `HOME` 与 `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` / `XDG_STATE_HOME`，本地 mock OpenAI-compatible `/v1/chat/completions`，配置 `mock/mock-model`；不使用真实账号/模型。
- 流程：先 `opencode run --format json --model mock/mock-model <首轮>` 建立来源 session；再 `executePairedRollbackCli(host:'opencode')` 走真实 core `reviewRevert` → journal pending → `opencode run --format json --session <source> --fork <次轮>` → 从 JSONL 顶层 `sessionID` 取 child → completed。
- 实测 `ok:true`（17 项检查）：来源 session 导出 2 条消息只含首轮；fork 后来源导出仍完全一致（2 条、无次轮）；child 导出 4 条含首轮+次轮；请求中同时出现两轮 token；journal `completed`/`adopted:false`、child 一致；ledger revision 6→7，fixture 文件回到 original。
- 这使 `CONVERSATION_HOSTS` 的 OpenCode profile 声明 **rewind-at-anchor + fork-latest**；但只验证 CLI fork-latest，不验证 `/undo`/交互 Revert/UI，也不是真实账号/模型。同一脚本另有第二 fixture（真实 fork 成功、runProcess 回报 timedOut）7 项 adopt 检查与第三 fixture（独立 Node 子进程 SIGKILL 后重启）8 项 crash 检查全 true；OpenCode 脚本整体 17+7+8=**32 项检查全 true**。

## 3. 模拟器与测试（已实现）

`src/hosts/conversation-rollback.js`：

- `CONVERSATION_HOSTS`：上述 15 个 profile（id、名称、支持的原生模式、成熟度、备注）。
- `listConversationHosts()` / `getConversationHost(id)`：返回矩阵；未知 host 抛 `UNSUPPORTED_CONVERSATION_HOST`。
- `planConversationRollback(hostId, {session, atMessageId, strategy='auto'})`：只读能力路由。返回 `mode`、`originalPreserved`、`requiresNewConversation`、`boundary`（消息 index/keep count）和缺失时的结构化 `CONVERSATION_MODE_UNSUPPORTED` / `CONVERSATION_FORK_LATEST_ONLY`。
- `simulateConversationRollback(hostId, {...})`：纯函数模拟，不改输入会话：
  - fork-at-anchor → 新 `resultSession` id `~fork`，只复制到边界的消息前缀，`originalUnchanged:true`；
  - rewind-at-anchor → `resultSession` 保留边界前缀与原 id，`originalUnchanged:false`（表示真实宿主会改写原会话）；
  - fork-latest → 仅允许 `atMessageId` 是最后一条消息，复制整段；更早边界显式不支持；
  - continue-brief → 新 `~brief` 会话仅含 `kind:'continuation-brief'` 消息；缺 brief 时 `INVALID_INPUT`。
- 边界有意采用消息 id；真实 DSH 继续使用 eventSeq + `sessionQuery` 校验。真实宿主适配器以后需要把各自 session 数据结构映射到 message/turn 边界，不能把模拟器当成真实会话。

测试 `test/conversation-rollback.test.js` 8 项全过：矩阵完整性/15 个 id 和声明集合、auto 选择（4 fork / 4 rewind / 7 brief）、fork 保留原会话且复制正确前缀、rewind 仅生成截断结果且输入不变、fork-latest 仅末尾且旧边界结构化拒绝、continue-brief 通用兜底、无效 host/boundary/host mismatch 的结构化错误。

## 4. 还缺什么（不把模拟说成真实）

1. **真实宿主接入**：Claude Code/Codex/Gemini/Antigravity/Kiro/OpenCode/Cline/Roo 等还需要真实 CLI/IDE 适配，包括获得 session id、定位锚点、调用/触发权威 API 或 UI、读取结果、确认原/子会话实际存在。
2. **文件回退配对**：Phase 4B 已实现 `planPairedRollback`（真实 core `previewRevert` + 对话契约）和 `executePairedRollbackSimulation`（真实 core `reviewRevert` 文件交易 + 模拟对话步骤，含确认门、拒绝不改状态、失败报告 `fileApplied:true`/forkId 可重试；见 [Phase 4B](host-paired-rollback.md)）。**真实宿主的对话步骤与持久化联合日志/强杀重启恢复仍未做**；DSH 已有自己的 `branches.json` 重试/adopt，但未接入通用层。
3. **surface 差异**：Claude Code 的 per-message fork 在 VS Code 与 CLI 的能力不同；Antigravity App/CLI 不同；GitHub Copilot 随 surface 不同。后续矩阵要扩为 **宿主 × surface × 版本**。
4. **真实账号/模型/真人确认**按用户要求后置；不阻塞模拟和合同测试，但最终验收必须补。
5. 尚未登记的可能宿主（如 Qwen Code、Kilo Code、Devin 等）不会自动继承“已验证”；需要在 registry 明确新增 profile 和证据。

## 5. 官方来源（采样 2026-12-15）

- Claude Code：[Checkpointing](https://code.claude.com/docs/en/checkpointing)、[Sessions / Branch a session](https://code.claude.com/docs/en/sessions)、[CLI reference](https://code.claude.com/docs/en/cli-reference)
- Codex CLI：[CLI reference](https://developers.openai.com/codex/cli/reference)；本机 `npx @openai/codex@0.177.4 --help` / `fork --help`
- Gemini CLI：[Checkpointing](https://geminicli.com/docs/cli/checkpointing/)、[Rewind](https://geminicli.com/docs/cli/rewind/)、[Session management](https://geminicli.com/docs/cli/session-management/)
- Google Antigravity：[Fork conversations](https://antigravity.google/docs/fork/)
- Kiro：[Checkpoints and rewind](https://kiro.dev/docs/checkpoints/)
- OpenCode：[Snapshots](https://opencode.ai/docs/snapshots/)
- Cline：[Checkpoints](https://docs.cline.bot/core-workflows/checkpoints)
- Roo Code：[Checkpoints](https://roocodeinc.github.io/Roo-Code/features/checkpoints/)
- Cursor：[Agent overview / Checkpoints](https://cursor.com/docs/agent/overview)
- Windsurf：[Cascade overview](https://docs.devin.ai/windsurf/plugins/cascade/cascade-overview)
- GitHub Copilot：[Managing context for GitHub Copilot](https://docs.github.com/en/copilot/concepts/prompting-and-context/context-management)
- Continue：[Chat how to use it](https://docs.continue.dev/chat/how-to-use-it)
- Aider：[In-chat commands](https://aider.chat/docs/usage/commands.html)
- 豆包：未找到可引用的官方公开会话 fork/checkpoint 文档；本矩阵不推断支持。
