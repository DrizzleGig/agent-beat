# agent-beat 开发方案

## 1.0.0 兼容与发布准备

单文件分步继续使用 v5，跨文件分步由用户显式选择 v6。CLI、MCP、面板和 DSH 共享进度与预览信息。安装包、旧写入器和正在运行的会话需要分别复测。见[版本说明与升级指南](v1.0.0.md)。真实模型和独立任务校准仍待补充。

## 0.10.0 分步执行与结果对照

0.10.0 增加单文件分步执行、登记结果对照和版本追溯。普通项目沿用 v4 账本，分步操作需要显式升级到 v5。升级、恢复和验收范围见[分步执行与结果对照](execution-and-results.md)。

## 2026-12-16 接手后的开发计划

前期成果详见[按行追溯与决策发现](v0.9-development.md)、[写入检查与产物核验](write-review.md)、[决策树工作台](phase-11-workbench.md)、[交互、底层逻辑和验证](phase-10-decision-review.md)与[开源项目选择](open-source-research.md)。目标是让用户随时接管影响结果的选择，维持 AI 执行日常工作的效率。

| 阶段 | 交付与验收 | 状态 |
| --- | --- | --- |
| 10A | 三种参与方式、授权约束、未决阻断、旧版迁移、会话与项目绑定、失败回执原子性 | 本地实现并测试 |
| 10B | 提案分级、变化文本提示、纯讨论原文、多条建议与逐条补录、按文件与事实追溯、草稿和自定义变化 | 本地实现，规则覆盖仍需校准 |
| 10C | 文件和对话的改选预览、预览绑定、故障恢复、源消息分叉、子会话草稿和执行验证 | 隔离 DSH Web 与模拟模型验证 |
| 10D | 新增时保护已有文件、保留整组补丁动作、核对真实原文与替换次数、识别未完全落实的已选差分。 | 0.8.1 本地修复与隔离宿主验证 |
| 11A | 比较同一文件前后的可观察变化。用 30 条中英文合成样本分开回放三种模式的未提案写入和关键处询问的授权提案。 | 首轮完成，独立标注和真实任务待补 |
| 11B | 在决策树按文件行号查找已选变化，说明哪些字段仍为原文。分步写入后可恢复进度，对照原节点和改选节点的登记结果。 | 0.10.0 支持单文件分步。1.0.0 增加 [v6 跨文件分步](execution-and-results.md#cross-file-steps)，已在隔离的 DSH、Claude Code 和 Codex CLI 使用模拟模型验证 |
| 路线对照 | 从同一分叉追到各自终稿，标明文件来源、参照版本和可复核的当前行号。 | 1.0.0 已在本地 CLI、独立面板和隔离 DSH Web 验证[整条路线对照](execution-and-results.md#route-comparison)。跨范围、缺失快照和无法归属的行保留只读说明 |
| 改选和对话恢复 | 区分精确锚点与会话末尾，核对回退事务、来源、项目与继承边界。分开处理未发起、明确失败和结果不确定。 | 1.0.0 [恢复说明](execution-and-results.md#conversation-recovery)。已用本地模拟模型验证隔离 DSH Web 和三种实际 CLI。保留无原生分叉时的摘要 |
| 交互与多宿主 | 面板和 DSH 显示当前位置、未完成项和下一步。四个入口共用当前范围进度和改选影响，宿主独立处理会话恢复。 | 1.0.0 [交互说明](execution-and-results.md#interaction)。已验证 CLI、MCP、面板和隔离 DSH Web 的一致性、窄屏对照、焦点及输入保留 |
| 11C | 对更多宿主做独立测试，记录真实模型与人类使用情况，完成干净安装、升级、发布说明和市场文案核验。 | 更多宿主与真实任务验证待补 |

## 早期 v0.1 方案与阶段记录

**本地 1C、1D 面板（含受控决定确认与回退）、面板只读回退影响预览、最近时间线与健康检查、Claude Code 宿主通道（真实 CLI + 模拟模型，含 Pre/Post 写门禁与单目标自动快照/登记）、Codex apply_patch hook（真实 CLI + mock Responses API）、DSH 第一条硬闸、MCP/Skill 隔离验证和集成流程已完成；真实模型宿主任务待补 · 2026-12-15**　基于 `9cc84b1` 与 12 月 14 日《02-Codex-实施交接》。[DSH 硬闸（隔离验证）](phase-2-dsh-host.md) · [1D 实时面板与宿主试用](phase-1d-report.md) · [1C MCP、Skill 与上下文编译](phase-1c-report.md) · [1B 回退与改选](phase-1b-report.md) · [0B 与 1A](phase-1a-report.md) · [0A 报告](phase-0a-report.md) · [基线复测](phase-0-review.md) · [开源调研](open-source-research.md) · [接口与恢复设计](phase-1-contract.md)

**先完成一次能验证、能安全撤回的代码决策，再扩展宿主。** 第一轮开发优先修正并发与拍板来源，然后补证据、写前快照、写后校验和回退。CLI 和 MCP 复用同一份状态。用 Codex、Claude Code 验证软闸，优先在 DSH 验证第一条硬闸。

**agent-beat 是独立开源项目，设计灵感来自 novel-beat。** 代码、测试、数据、版本和发布独立维护。开发、安装、演示及升级均不需要访问或改动 novel-beat。这里的“迁移”仅指 agent-beat 自身账本的版本升级。项目使用 Node.js ≥20、ESM、无宿主依赖的 core 和本地 JSON。

**2026-12-15 Phase 3A 后续：** DSH 升级到 **0.3.0-rc.2** 后，现有宿主适配器在隔离 headless profile + 本地 mock Messages 中重新验证；新增默认 `apply_patch` 写门禁（全部目标、移动两端、删除/移动按破坏性操作、拒绝非本地 exec host）；新增宿主侧“已登记写入决定 → DSH session id + `tool/call` 事件序号”锚点和只读 `agent-beat dsh-branch --id …` 分支预览。当前 `npm test` **186/186**、`npm run check` **100 个 JavaScript 文件**。真实 DSH 模型、真实人工确认、UI `session/fork`、文件回退与会话分叉的配对/失败恢复仍**未实现或未验证**，详见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)。

**2026-12-15 Phase 3B 后续：** 独立审查的 P1/P2 问题已修复（DSH `~/` 解析、`workingDirectory.ensure`、深层账本、测试隔离、error/partial/replay、目录 junction、apply_patch 状态机对齐等）。新增 DSH 源会话人类命令 `/agent-beat preview/branch confirm/adopt`：宿主内 `sessionQuery` 复核锚点、核心 `dsh-command` 回退交易、`ctx.sessionController.fork` 配对、分支日志与失败重试/adopt。真实 DSH Web UI + 本地 mock 模型 + 隔离 workspace 的自动化流程通过（子会话持久化并在 workspace）。当前 `npm test` **201/201**、`npm run check` **110 个 JavaScript 文件**。文件回退与会话分叉仍非原子事务；跨进程 artifact lease、MCP 创建锚点、多目标自动快照、`pwsh`/PTC/外部进程、面板创建决定/自由输入/取消/自动授权、真实模型与真人确认仍待补；详见 [Phase 3B 报告](phase-3b-dsh-branch-execution.md)。

**2026-12-15 Phase 3C 后续：** DSH 适配器新增 MCP `beat_plan` 创建锚点（与写入锚点分开保存在 `creationAnchors`，宿主内真实 flow 已验）；`apply_patch` 可在目标整组恰好匹配已提交决定时自动准备/登记多目标快照；新增可选 `blockUncoveredWrites` 保守拒绝已知未覆盖写入工具（真实 DSH `pwsh` 场景已验）。面板新增创建决定、作者自定义回答/差分、取消、限定自动授权/撤销，带认证会话、revision 与确认短语。当时 `npm test` **209/209**、`npm run check` **113 个 JavaScript 文件**；新增 `verify:dsh-strict-shell`、`verify:panel-ui-writes`。真实模型/真人、POSIX、强杀矩阵/跨进程 artifact lease、其他未覆盖工具和全 OS 沙箱仍未验证或未实现；详见 [Phase 3C 报告](phase-3c-anchors-boundaries-panel-writes.md)。

**2026-12-15 Phase 3D 后续：** 复核了 `.git` 的 HEAD/config/index 两次重复缺失：多轮复现（Node 24/20、npm pack/verify-package、DSH 8 profiles+webprobe、Junction 清理、11 个 DSH 脚本、面板浏览器检查）均不能重现，源码也无删除 `.git` 的路径；没有进程级审计证据，根因未确证。新增 `scripts/git-metadata-guard.js`（check/snapshot/repair，当前 `.git/agent-beat-guard/` 有可恢复快照）；并把 DSH prepared-artifact lease 持久化到 `anchors.json` 的 `leases[]`（core 锁、5min TTL/死 PID 回收；adapter 互斥、独立 OS 进程阻塞/释放、TTL 到期回收、强杀持 lease 子进程后的 PID dead 回收均有单测）；追加 `test/panel-live.test.js` 的 CLI/MCP/认证面板跨入口 smoke 并据此勾选下方收尾项；`beat_next` 在决策不是本会话 `beat_plan` 创建时记录首次提问锚点（同一决定的已有创建锚点不可重绑）。对照 C0–C6 与 V1–V6 的功能/隔离证据基本达到，V7 部分（5 MiB 边界/宿主时延），POSIX、真实账号模型/真人、作者三次真实任务、Gemini/豆包及若干耐久覆盖仍未完成；详见 [Phase 3D 报告](phase-3d-git-forensics-and-codex-plan-audit.md)。当时 `npm test` **219/219**、`npm run check` **115 个 JavaScript 文件**。

**2026-12-15 Phase 4A 后续：** 用户明确：真实账号/模型/真人确认后置，但最终实测前，预期与模拟功能必须覆盖主流 Agent，功能齐全，例如对话回退不能只有 DSH。新增 [主流 Agent 对话回退支持矩阵](host-conversation-rollback-matrix.md)：15 个主流宿主/入口（DSH、Claude Code、Codex CLI、Gemini CLI、Antigravity、Kiro、OpenCode、Cline、Roo Code、Cursor、Windsurf、GitHub Copilot、Continue、Aider、豆包）按官方公开文档标注原生能力；新增 [conversation-rollback.js](../src/hosts/conversation-rollback.js) 的统一模式 `fork-at-anchor` / `rewind-at-anchor` / `fork-latest` / `continue-brief`、能力路由和纯模拟器，并新增 6 项 contract 测试。**当前只有 DSH 有真实（隔离/mock）对话回退；其余宿主只有模拟，不写成已实测。** 当时 `npm test` **225/225**、`npm run check` **117 个 JavaScript 文件**。后续按本矩阵补真实适配器和文件/会话配对。

**2026-12-15 Phase 4B 后续：** 新增 [paired-rollback.js](../src/hosts/paired-rollback.js) 与 [Phase 4B 报告](host-paired-rollback.md)：`planPairedRollback` 把真实 core `previewRevert` 与 15 个宿主的对话 route 合成一份只读联合计划；`executePairedRollbackSimulation` 在 `confirm(plan)` 人工门后执行真实 core `reviewRevert` 文件交易，再模拟宿主 fork/rewind/brief；拒绝确认不改账本，文件漂移/缺失边界 fail closed，文件提交后宿主步骤失败的 recoverable 状态（`fileApplied:true`、forkId、revision）与只重试对话路径均有测试。新增 7 项测试；当前 `npm test` **232/232**、Node 20 **232/232**、`npm run check` **119 个 JavaScript 文件**、pack 105、verify-package ok。**对话步骤仍是模拟；真实宿主适配器仍未完成。** 后续 Phase 4C 已补持久化 journal。

**2026-12-15 Phase 4C 后续：** 新增 [paired-rollback-journal.js](../src/hosts/paired-rollback-journal.js)，持久化 `.agent-beat/host/paired-rollback.json`（仅状态/ids，不存会话原文；core 锁 + 临时文件 rename，路径安全校验）。状态 `prepared → files-reverted → completed`、`conversation-failed` 可重试、`failed`；`resumePairedRollbackSimulation` 可在日志停在 `prepared` 时从 ledger 的 committed revert 事务对账后只重试对话，不重复回退文件，`completed` 幂等。`test/paired-rollback.test.js` 8 项；当时 `npm test` **233/233**、Node20 233/233、check **120 JS**、pack **106**、verify-package ok。仍无真实宿主 adopt、真实强杀/超出进程锁超时与真实适配器。

**2026-12-15 Phase 4D 后续：** 补 host × surface 门控（见 [矩阵 §2.1](host-conversation-rollback-matrix.md)）：`getConversationSurfaceSupport` 与 `planConversationRollback(..., {surface})` / `simulateConversationRollback` 支持 surface；DSH headless→fallback、Claude cli→rewind vs vscode→fork、Antigravity cli→rewind vs app→fork 等，未知 surface fail closed；`planPairedRollback` 透传 surface/ capabilityScope，paired journal record 持久化 surface，resume 沿用。文档补 Kiro 1.4.215+、Claude VS Code 2.1.339+、Gemini CLI→Antigravity CLI、Copilot surface 依赖等版本备注（不自动检查二进制版本）。新增 2 项测试（conversation-rollback 7、paired-rollback 9）；当前 `npm test` **235/235**、Node20 235/235、check **120 JS**、pack **106**、verify-package ok。仍无真实宿主适配器与自动版本检查。

**2026-12-15 Phase 4 收束：** 可模拟能力层目标已完成：15 宿主能力矩阵 + 统一 conversation 模式/合同 + 配对计划/模拟执行 + 持久化 journal 的确定性崩溃窗口恢复 + surface×版本备注门控，全部有自动化测试与 docs/handoff。**不声称**真实宿主适配、真实账号/模型/真人、真实 OS 强杀/adopt、自动版本探测已完成；这些留作后续 Phase 4E/5。当时 `npm test` **235/235**、Node 20.20.2 **235/235**、`npm run check` **120 JS**、pack **106**、verify-package ok。

**2026-12-15 Phase 4E 后续：** 继续保持真实账号/模型/真人后置，开始把模拟能力层接到宿主版本/CLI 证据。新增 `parseHostVersion` / `compareHostVersions` 和可选 `hostVersion` 版本门控：Kiro IDE `fork-at-anchor` <1.4.215 被移除，auto 回退 `continue-brief` 并带 `HOST_VERSION_BELOW_MINIMUM` 警告，显式 fork 返回 `CONVERSATION_MODE_UNSUPPORTED`，Kiro CLI 不受 IDE gate；`hostVersion` 透传 conversation→paired→journal→resume（journal record 追加 hostVersion，并参与 operation id）。新增 `scripts/conversation-host-probes.js`（只读 `--version`/`--help`，不启动交互、不用凭据/模型）：本机实际探测 Claude Code 2.1.327 的 `--fork-session/--resume/--continue`、Codex CLI 0.177.4 的 `fork/resume` 子命令，得到 CLI `fork-latest` 观测；解析器有 3 项测试。**仍只是帮助文本观测，不证明交互 `/rewind`、未自动覆盖所有宿主；不自动将探测结果写入 plan（调用方传 hostVersion）。** 当时 `npm test` **240/240**、Node20 240/240、`npm run check` **122 JS**、pack **106**、verify-package ok。

**2026-12-15 Phase 4E · Claude Code CLI fork-latest 实测：** 新增可选脚本 [verify-claude-conversation.js](../scripts/verify-claude-conversation.js)（需 `CLAUDE_BIN`）：隔离临时项目/HOME/CLAUDE_CONFIG_DIR + 本地 mock Anthropic Messages，不登录、无真实模型。真实 `claude.exe` **2.1.327** 先 `--bare -p --output-format json --session-id <uuid>`，再 `--bare --resume <id> --fork-session -p`。结果 `ok:true`：两次进程都退出 0 且 JSON result；第二次 session id 与第一次不同；第二次请求带首轮 token；两个 `.jsonl` 存在；**首会话文件只含首轮、fork 文件同时含两轮**。这证明 Claude CLI 的 **fork-latest** 真实隔离管线（mock 模型），仍不证明交互 `/rewind`、VS Code per-message fork 或真实账号/模型；也未把 CLI 产物接进 durable adapter。当时 `npm test` **240/240**、Node20 240/240、`npm run check` **123 JS**、pack **106**、verify-package ok。

**2026-12-15 Phase 4E · Codex CLI fork-latest 实测：** 新增可选脚本 [verify-codex-conversation.js](../scripts/verify-codex-conversation.js)（`npm run verify:codex-conversation`，需 `CODEX_BIN`）：临时项目/隔离 CODEX_HOME+HOME/本地 mock Responses API；真实 `codex.exe` **0.177.4** 先 `codex exec --json` 建首 thread，再 `codex exec fork <thread> --json`。`ok:true`：两次退出 0 且解析 thread id；新 id 与首不同；第二次 `/v1/responses` 输入同时含首轮与次轮 token（inputItems 7→9）；两个 `.jsonl` 存在；首 session 文件只有首轮、无次轮；fork session 文件只有次轮但 `session_meta.payload.forked_from_id` 指向首 thread 且有 `forked_from_ordinal_exclusive`（从父 ordinal 继承，不是复制全文）。仅 **CLI fork-latest** + mock 模型；无早期点回退、无 UI/durable adapter/adopt、非真实账号。当时 `npm test` **240/240**、Node20 240/240、`npm run check` **124 JS**、pack **106**、verify-package ok。

**2026-12-15 Phase 4E · 可复用 CLI fork adapter 边界：** 新增 [cli-fork-adapters.js](../src/hosts/cli-fork-adapters.js)，把已实测的 Claude Code / Codex CLI **CLI fork-latest** 抽象为 `getCliForkAdapter(host)`、`buildCliForkArgs(host,input)`、`parseCliForkOutput(host,stdout)`、`validateForkResult({sourceSessionId,childSessionId})`：Claude 参数 `--output-format json --resume <id> --fork-session -p <prompt>`，输出读 JSON `session_id`；Codex 参数 `exec fork --json ... <thread> <prompt>`，输出读 JSONL `thread.started.thread_id`；同一 child id 与 source 相同会报 `CLI_FORK_NOT_NEW`；未验证宿主报 `CLI_FORK_ADAPTER_UNSUPPORTED`。两份真实 CLI 验证脚本已改用该 builder/parser 并重跑 `ok:true`。新增 `test/cli-fork-adapters.test.js` 5 项。模块本身**不 spawn、不登录**，尚未接入 `planPairedRollback`/journal/adopt；是下一步 durable adapter 的边界。当时 `npm test` **245/245**、Node20 245/245、`npm run check` **126 JS**、pack **107**、verify-package ok。

**2026-12-15 Phase 4E · conversation-pending 与显式 adopt：** journal 增 `conversation-pending` 状态和 record `adopted` 字段。真实宿主对话步骤调用前先 `beginPairedRollbackConversation`；崩溃/未知结果后 `resumePairedRollbackSimulation` 返回 `PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT`，**不重跑副作用**；外部证据经 `adoptPairedRollbackConversation({childSessionId})` 把 pending 认领 completed，`adopted:true`，同 child 幂等、child==source 拒绝。`test/paired-rollback.test.js` 现在 11 项；当前 `npm test` **246/246**、Node20 246/246、`npm run check` **126 JS**、pack **107**、verify-package ok。**这是宿主无关 adopt 接口，尚未把真实 Claude/Codex CLI 结果写入 journal**；真实 adopt 证据与 OS 强杀仍待做。

**2026-12-15 Phase 4E · CLI paired 编排接入：** 新增 [paired-rollback-cli.js](../src/hosts/paired-rollback-cli.js) 与 `./paired-rollback-cli` export：`executePairedRollbackCli` 以 `fork-latest` 为唯一模式，先经过 `confirm(plan)`，用真实 core `reviewRevert` 提交文件交易，再 `beginPairedRollbackConversation` 写 pending，调用共享 `buildCliForkArgs` 的本地 CLI（默认 spawn，可注入 `runProcess`），解析 child id 后 `markPairedRollbackConversation` completed。进程失败/超时/无法解析输出的情况保留 `conversation-pending`，返回 `CLI_FORK_TIMEOUT` / `CLI_FORK_PROCESS_FAILED` / `CLI_FORK_OUTPUT_INVALID`；之后必须显式 adopt，不重试。`test/paired-rollback-cli.test.js` 3 项（Claude 成功经真实文件交易与 pending 中段、Codex JSONL 解析成功、失败后 pending 需 adopt）。当时 `npm test` **249/249**、Node20 249/249、`npm run check` **128 JS**、pack **108**、verify-package ok。**该编排的进程输出由测试注入；CLI builder/parser 与真实 CLI harness 已分别验证，但当时还没有用真实 Claude/Codex CLI 端到端走完整 paired/journal 流程。**

**2026-12-15 Phase 4E · 真实 CLI paired 端到端实测：** 新增 [verify-claude-paired-rollback.js](../scripts/verify-claude-paired-rollback.js) / [verify-codex-paired-rollback.js](../scripts/verify-codex-paired-rollback.js)（`npm run verify:claude-paired` / `verify:codex-paired`；需 `CLAUDE_BIN`/`CODEX_BIN`）。在真实 agent-beat pair fixture 上，用真实 CLI + 本地 mock 端点走 `executePairedRollbackCli`：confirm 看到 fork-latest → 真实 core reviewRevert（revision 6→7）→ journal pending → 真实 CLI fork-latest → 解析 child id → journal completed（not adopted）→ 原文件回到 original。Claude 2.1.327 的 13 项、Codex 0.177.4 的 14 项检查均 true（含 source session 文件前后字节不变、fork 文件含两轮/或 `forked_from_id`、第二请求含首轮+次轮 token）。**仍用 mock 模型、只验证 fork-latest**；没有真实账号/模型/真人。当前 `npm test` **249/249**、Node20 249/249、`npm run check` **130 JS**、pack **108**、verify-package ok。

**2026-12-15 Phase 4E · 真实 fork 后结果丢失的 adopt 端到端：** 两个 paired e2e 脚本各自在第二个隔离 fixture 中让真实 CLI 完成 fork（实际产出 child id），但 `runProcess` 包装器把结果回报为 `timedOut:true`（模拟结果丢失，不是实际超时/强杀）。`executePairedRollbackCli` 返回 `CLI_FORK_TIMEOUT`、journal 留在 `conversation-pending`、`adopted:false`/`childSessionId:null`；随后用捕获到的**真实 child id** 调用 `adoptPairedRollbackConversation` → `completed`、`adopted:true`、child 匹配；adopt 前后 ledger revision 不变，source session 文件字节不变，`resume` 返回 already。Claude 与 Codex 各 8 项 adopt 检查全 true（两脚本整体分别 21/22 项全 true）。仍 mock 模型；不是实际 CLI 超时，而是“真实 fork 已成功、结果丢失”的确定性窗口。

**2026-12-15 Phase 4E · Claude/Codex 真实子进程崩溃/重启后的 adopt：** [verify-claude-paired-rollback.js](../scripts/verify-claude-paired-rollback.js) 与 [verify-codex-paired-rollback.js](../scripts/verify-codex-paired-rollback.js) 的第三个 fixture 都通过 [verify-paired-crash-child.js](../scripts/verify-paired-crash-child.js) 启动独立 Node 子进程运行 `executePairedRollbackCli`；子进程在真实 CLI fork 返回并写出捕获输出后调用 `process.kill(process.pid,'SIGKILL')` 自行终止（Windows 实测 exit code 1、无 stdout result）。父进程在新的调用中读到 journal `conversation-pending`、无 child id，从捕获输出中得到真实 child id，再 `adoptPairedRollbackConversation` → `completed/adopted:true`；adopt 前后 ledger revision 不变、source session 字节不变、`resume` 返回 already。两个脚本各新增 9 项 crash 检查全 true：Claude 整体 30 项（13+8+9）、Codex 整体 31 项（14+8+9）检查全 true。**仍为 mock 模型；真实外部 PID 强杀/断电及锁超时未测。**

当前 `npm test` **249/249**、Node20 249/249、`npm run check` **131 JS**、pack **108**、verify-package ok。

**2026-12-15 Phase 4E · OpenCode CLI 1.19.6 能力探测：** 用 `npx -y opencode-ai@1.19.6` 取得本机 CLI，`opencode run --help`（帮助输出到 stderr）观测到 `--fork`、`--session`、`--format json`；`scripts/conversation-host-probes.js` 增加 `parseOpenCodeCliObservations` 与可选 `OPENCODE_BIN` 探测，实测 `opencode 1.19.6` 报 `fork/session/json` 并观测到 CLI fork-latest。当时仍是 help 观测；随后完成实际 fork 验证（见下）。conversation-probes 4 项测试；当时 `npm test` **250/250**、Node20 250/250、`npm run check` **131 JS**、pack **108**、verify-package ok。

**2026-12-15 Phase 4E · OpenCode CLI fork-latest 真实隔离 paired 实测：** 新增 [verify-opencode-paired-rollback.js](../scripts/verify-opencode-paired-rollback.js)（`npm run verify:opencode-paired`，需 `OPENCODE_BIN`）：隔离 HOME/XDG + 本地 mock OpenAI-compatible chat-completions，`opencode run --format json --model mock/mock-model` 建来源 session；`executePairedRollbackCli(host:'opencode')` 经真实 core reviewRevert → pending → `opencode run --format json --session <source> --fork <next>` → 顶层 `sessionID` → completed。`ok:true` / 16 项检查：来源导出 2 条仅首轮，fork 后来源导出完全一致，child 导出 4 条含首轮+次轮，请求含两轮 token，journal completed/adopted:false、child 一致，revision 6→7、文件回到 original。`cli-fork-adapters.js` 新增 OpenCode builder/parser；OpenCode profile 现声明 rewind-at-anchor + fork-latest（**只验证 CLI fork-latest，UI Revert 仍模拟**）。随后同脚本加入结果丢失 adopt（7 项检查）与独立子进程 SIGKILL 后重启 adopt（8 项检查）均全 true，OpenCode 整体 **31 项检查**。新增 adapter 测试 1 项；当时 `npm test` **251/251**、Node20 251/251、`npm run check` **132 JS**、pack **109**、verify-package ok（含 Phase 4E 报告）。

**2026-12-15 Phase 5 · child-session 文件/导出级证据：** 新增 [session-evidence.js](../src/hosts/session-evidence.js)（package export `./session-evidence`）：`verifyClaudeSessionFile` 实际扫描隔离 CLAUDE_CONFIG_DIR 并读 `<sessionId>.jsonl`；`verifyCodexSessionFile` 读 rollout 首行 `session_meta`，要求 `payload.id===child` 且（给 source 时）`forked_from_id` 匹配；`verifyOpenCodeSessionExport` 校验 parsed export 的 `info.id` 与 messages。三份 paired e2e 已把 child 证据校验加入成功断言：Claude 成功 14 / 整体 31（14+8+9）、Codex 成功 15 / 整体 32（15+8+9）、OpenCode 成功 17 / 整体 32（17+7+8）。新增 [session-evidence.test.js](../test/session-evidence.test.js) 3 项（临时真实文件/导出，不靠调用方自称）。当前 `npm test` **254/254**、Node20 254/254、`npm run check` **134 JS**、pack **110**、verify-package ok。当时未做外部 PID 强杀、真实锁超时和 Claude parent-session 字段级链接（该格式未暴露稳定字段，`parentLinked:null`）。

**2026-12-15 Phase 5 · 外部父进程终止与锁超时验收：** `verify-paired-crash-child.js` 支持 `AGENT_BEAT_PAIRED_CRASH_MODE=external`：子进程在真实 fork 输出捕获/写盘后打印 `READY_FOR_EXTERNAL_KILL` 并等待；父进程看到 ready 后调用 `child.kill()`（本机返回 signal SIGTERM、code null），子进程退出后 journal 仍 `conversation-pending`，父进程用捕获的真实 child id + `verifyClaudeSessionFile` 证据 adopt → completed/adopted:true，ledger 不变、source 不变、resume already。新增 `externalKillChecks` 11 项全 true，Claude 脚本整体 14+8+9+11=**42 项全 true**。锁超时/清理复用已有 [lock.test.js](../test/lock.test.js) 11/11（含 held lock timeout、stale contender recovery、live child expired heartbeat 不抢占、child 被 kill 后回收）；本轮重跑通过，无核心锁改动。仍 mock 模型、非真实账号；Claude 外部终止为父进程 `child.kill()`，不是真实断电。

**2026-12-15 Phase 5 · 下一批宿主探测（Gemini CLI）：** `scripts/conversation-host-probes.js` 新增 `parseGeminiCliObservations`，支持 `GEMINI_BIN`（指向 bundle/gemini.js 通过 Node 调用）；本机 Gemini CLI **0.73.0** help 有 `--resume` / `--session-file` / `--session-id` / `--list-sessions`，没有 `--fork` 或 `--rewind` flag；profile 仍按文档 rewind-at-anchor，未执行模型/`/rewind`。Kiro / Antigravity 本机无 CLI，`npm view kiro-cli` 仅 0.0.1 placeholder，本轮标 unavailable，不声称探测。`test/conversation-probes.test.js` 现有 5 项；当前 `npm test` **255/255**、Node20 255/255、`npm run check` **134 JS**、pack **111**、verify-package ok；详见 [Phase 5 报告](phase-5-report.md)。

## 1. 第一版解决哪件事

面向在本地仓库与编码助手合作的人。开启插件后仍可选择自动推进，每次影响结果的决定都应保留。用户可从不满意的结果回查决策树，改选其他方案或自由输入，从该点开新分支续做。需要用户介入时一次只问一个问题。详见[自动模式与决策树设计](decision-tree.md)。

软闸由 Skill 要求模型先检查、写后核验。硬闸由宿主在工具执行前强制拒绝。只记录已发生的改动归为审计。三者都要说明覆盖范围，外部编辑器和没有经过适配器的操作不在保证范围内。

### 第一条验收任务

在脱敏仓库中把公开接口从 v1 迁移到 v2。让 `src/api.ts` 预先包含一处未提交的用户修改，同时暂存一份与本任务无关的文档。用 `docs/api-contract.md` 的准确引文作为依据。

| 时刻 | 用户应看到什么 | 机器如何验收 |
|---|---|---|
| 提案 | “现在切换到 v2，还是暂时保留 v1？” 展示修改位置、代价、结果、能验证什么、风险和事实变化 | a 修改接口并补迁移说明，b 明确维持现状，允许自定。保留文件摘要和引用位置 |
| 等待 | 只提示一次。相关写入被拦，仍能查看源码、修改无关说明 | CLI 与 MCP 返回相同的未决 ID。硬闸环境实际尝试写文件，拒绝前后字节相同 |
| 用户选择 a | 显示授权范围、用户原话和待办“补迁移说明” | 只有可信回执能提交。生成一条新事实和一条义务。重复回调不增加版本 |
| 执行 | 更新 `src/api.ts`，新建 `docs/migrate-v2.md` | 写前保存带用户改动的原始字节，标记新文件原先不存在。写后登记、核验路径、哈希及约定的测试结果 |
| 重启与回退 | 预览两个文件、一条事实和一项义务的变化，再确认 | 重启仍可查。恢复原文件的逐字节内容，仅删除本次创建且未漂移的文件。保留用户暂存区及无关文档，账本新增一个版本 |
| 对照实验 | 预览后用户又改动其中一份文件 | 停止整次执行，列出冲突。其他文件不应先被回退 |

再跑两个分支。选择 b 时不写新事实、不授予 v2 写权限、不等待产物。用户自定“先做双版本兼容”时先保存原话，补齐结构化差分并经用户确认后才可改动。

## 2. 从基线到第一个可用版本

（以下为 Phase 2 结束时的进度记录；DSH 0.3.0-rc.2 与只读会话锚点的最新状态见上方 Phase 3A 后续。）[八组基线复测](phase-0-review.md)已有对应实现和回归测试。Windows 上 Node 20 和 24 各通过 115 项。[本地 1B](phase-1b-report.md) 已实现快照、文件登记、写后断言、回退与隔离、人工改选、离线决策树和新对话续做说明。[本地 1C](phase-1c-report.md) 已交付通用上下文编译、绑定项目根的 stdio MCP 服务、十个工具、随包 Skill、隔离安装检查和性能测量：官方 SDK 客户端覆盖旧/新协议路径，CLI 与常驻 MCP 读到同一账本。[本地 1D 面板](phase-1d-report.md) 已交付只监听回环的实时面板、一次性凭据与会话轮换、完整测试与无头 Chrome 实测；后续补充了只读回退/改选影响预览、脱敏最近时间线、按需健康检查、需要提示输入确认短语的已有选项/草稿确认，以及核对预览摘要后的受控回退；仍无创建决定、自由输入/取消或自动授权入口。**1D 真实模型宿主任务按用户 2026-12-15 指示暂缓**：已用真实 Claude Code 2.1.327 CLI + 本地 mock Anthropic endpoint（隔离 HOME/config、dummy key）验证 10 个 `mcp__agentbeat__beat_*` 工具发现、`beat_status` 调用、agent-beat Skill 加载、PreToolUse Write/Edit 写门禁和 Pre/Post 单目标自动快照/登记（pending 决定时拒绝；测试通道确认后，真实 Claude hook 自动准备并登记 `claude-...` 产物）；Codex 0.177.4 的 `codex mcp add`/`debug prompt-input` 配置与 Skill 发现已由 `verify:codex-config` 验证，未调用模型。真实 Claude 账号/模型任务和 Codex 真实任务暂不作为阻塞项，以代码/配置设计及隔离/mock 验证验收，且不表述为真实宿主支持。[DSH 硬闸报告](phase-2-dsh-host.md) 已在隔离的 DSH 0.2.2-rc.5 headless profile 中，通过本地模拟 Messages API 跑通“待确认写被拒 → 进程外确认 → 同一宿主重新放行并自动快照/登记/核验”，并验证了 DSH MCP 客户端发现十个 `mcp__agentbeat__beat_*` 工具、DSH Skill provider 发现并加载随包 Skill、只读 `beat_status` 调用，以及同一隔离环境中的 Skill → MCP `beat_plan`/`beat_next`/`beat_decide` → 测试通道确认 → DSH `write` → guard 自动快照/登记集成流程；真实模型、真实交互终端、GUI 插件页、`pwsh` 覆盖、多目标自动快照、真实 MCP 写路径、原生对话分叉和 POSIX 验收仍在计划中；Codex 0.177.4 的 PreToolUse `apply_patch` hook 已有代码、5 项单元测试（补丁路径解析、删除/移动/混合补丁、prepared artifact、无账本 fail closed、显式 deny JSON）和真实 CLI + 本地 mock Responses API 试验：pending add/delete/move/mixed 补丁均被拒绝，无 pending add 放行，账本缺失 fail closed；该试验使用 `--dangerously-bypass-hook-trust`，未验证 `/hooks` 交互信任流程。Phase 2 结束时完整测试集在 Node 20.20.2 与 24.22.1 均为 177 项。已用隔离 headless 探针验证 DSH 低层 `ctx.sessions.fork` 在打开工具边界复制前缀并生成 fork 结束事件，并验证 `userQuestions.askTimed` 在无 DSH 客户端时约 300 ms 返回 `pending`、不自动回答；另有真实 DSH Web UI 自动点击探针，证明问题卡片显示、选项提交后 `askTimed` 返回所选内容，但点击者是自动化脚本而非真人。决策节点映射、UI `session/fork`、`userQuestions`/`approval` 接入和真实真人回答验证尚未做（见 [原生分叉探索](dsh-native-fork.md)）。

以下按单人有效开发日粗估，不含等待宿主权限和作者试用的时间。每一步均交付代码差异、测试命令与结果、仍未验证的项目。未满足退出条件时保留低一级能力标记。

| 顺序 | 交付内容与主要文件 | 验收条件 | 估算 |
|---|---|---|---|
| [0A 单写者和版本](phase-0a-report.md)（已完成） | `src/core/lock.js`、`ledger.js`、`decisions.js`、`store.js`、`src/cli/args.js`、`main.js`。先加 B5、B7、B8 回归，再修实现 | 并发初始化只产生一个项目。两个进程争用同一 revision 只有一个成功。活跃持有者不被抢锁，丢锁者不能落盘。未知参数报错 | 1–2 天 |
| [0B 状态与拍板来源](phase-1a-report.md)（已完成） | `schema.js`、`decisions.js`、`requests.js`、`migration.js`。区分草稿、确认、历史和取消，追加事实版本 | B1、B3、B6 通过。调用参数无法自批。改选项、过期、重放均不写事实。旧账本可读，升级可预览 | 2–3 天 |
| [1A 证据和风险](phase-1a-report.md)（本地版已完成） | `evidence.js`、`paths.js`、`delegations.js`、`src/domains/code/`、`policy.js`、CLI 和示例 | B2、B4 通过。支持文件、Node 模块语法检查与 JSON 断言。普通决定可按限定授权自动选择。过期依据阻止提交。危险动作返回拒绝，执行仍依赖宿主 | 2–3 天 |
| [1B 产物与回退](phase-1b-report.md)（本地版已完成） | `artifacts.js`、`snapshots.js`、`transaction.js`、`rollback.js`、`graph.js`、离线页面。10 个位置测试进程中断 | 完成第一条验收任务的 CLI 部分。原始字节可恢复，不覆盖额外修改。各阶段异常退出后能恢复一致或隔离 | 3–5 天 |
| 1C MCP 和 Skill（已完成） | `src/mcp/`、`skills/agent-beat/SKILL.md`、`src/core/compile.js`、独立 `bin/agent-beat-mcp.js`。核心无 SDK 导入，CLI 与 MCP 共享入口 | 已用官方 SDK 客户端 2.5.0 经 stdio 验证 2025-11-25/2026-07-28 两条协议路径、拒绝、重连、跨进程一致性与隔离试装；模型不能自行批准、执行回退或运行任意命令。真实宿主联调仍待 1D | 已完成 |
| 1D 面板和宿主通道（面板已完成；真实模型任务待补） | `src/panel/` 实时面板（只读视图、时间线、健康检查、受控决定确认与回退）、隔离安装示例、脱敏记录、无头 Chrome 检查；`scripts/verify-claude-host.js` 真实 Claude Code CLI + 模拟模型通道；Claude Code Pre/Post hook（含单目标自动快照/登记）；`src/hosts/codex.js` 的 Codex `apply_patch` gate（真实 CLI + mock Responses API + 单元测试） | 177 项测试通过；面板已具备受控决定确认/回退；Claude Code 2.1.327 真实 CLI 在隔离 HOME/config + 本地 mock Anthropic API 中发现 10 个 MCP 工具、成功调用 `beat_status`、加载 Skill，并在 PreToolUse hook 下拒绝 pending 决定的 Write；测试通道确认后，Pre 自动准备、真实 Claude Write、Post 登记 `claude-...` 产物。Codex 真实 CLI + mock Responses API 下，pending 的 add/delete/move/mixed apply_patch 被 PreToolUse hook 拒绝、无 pending add 被放行、缺失账本 fail closed；使用 hook trust bypass。真实 Claude 账号/模型任务与 Codex 真实任务尚未完成 | 部分完成 |
| 2A DSH 第一条硬闸（隔离验证） | `src/hosts/dsh/`、`dsh/cordis.patch.yml`、DSH bundle 导出、`src/core/sync.js`、`scripts/verify-dsh-host.js` 与 10 项新增测试 | 真实 DSH 0.2.2-rc.5 headless 进程 + 隔离 profile + 本地模拟 Messages API：待确认 `write` 被真实工具管线拒绝，进程外确认后同一会话第二次写入自动准备快照、登记并核验；失败路径和边界见报告 | 部分完成：真实模型、真实交互终端和 GUI 安装展示待补 |

从 0A 到 1D 预计 **12–19 个开发日**。只读的 MCP 协议实验可在 0B 后提前做。真实宿主接入后，还需核验写入者身份与完整工具调用范围。先保留现有 `src/` 目录和 `node --test`，需要独立打包后再拆 workspace。

**性能风险会影响宿主选择。** [本机两轮测量](phase-0-review.md#50-毫秒的预算应如何测)中，小账本每次新开 Node CLI 的 p95 为 110.6–160.3 ms。接近 5 MB 时，进程内读取校验的 p95 也达 95.4–105.8 ms。1C 先测常驻 MCP，以完整校验为对照。若仍超标，试验与账本版本绑定的只读索引。索引过期、事务未完成或版本无法核实时，回到完整读取，禁止凭过期结果放行。

## 3. 宿主次序和降级

交接材料对 DSH 和 Codex 哪个先做各有建议。**编码体验先用 Codex 与 Claude Code，首个硬闸候选为 DSH 的独立测试 profile。** 所有宿主能力都需要独立验证。

| 阶段 | 宿主与范围 | 首次验收 | 未达标时 |
|---|---|---|---|
| 1D | Codex CLI 0.177.4、Claude Code 2.1.327 | 在临时配置中连接本地 stdio，加载同一 Skill。提案、真人回答、放行、产物核验各一次。换 CLI 重读同一 revision。2026-12-15：Claude Code 2.1.327 真实 CLI + 本地 mock Anthropic API 已验证 10 个 MCP 工具、`beat_status`、Skill 加载及 Pre/Post 单目标自动快照/登记（非真实模型/账号）；Codex 0.177.4 已可用 npx 获取，配置与 prompt-input Skill/MCP namespace 由 `verify:codex-config` 验证（无模型调用）。真实模型任务和 Codex 真实任务按用户指示暂缓 | 无提问能力时提供独立人工确认入口，未得到答案则保留待办。没有实际任务记录就标待验证 |
| 2/3A | DSH 测试 profile，第一条硬闸与 0.3.0-rc.2 兼容 | 0.2.2-rc.5 的 pre-execute/guard 拒绝、外部确认后自动快照/登记见 [Phase 2 报告](phase-2-dsh-host.md)；2026-12-15 已在 **0.3.0-rc.2** 重新通过 host/guard/MCP-Skill/flow/question/Web UI 自动点击/低层 fork 探针，并验证默认 `apply_patch` 写门禁。新增 DSH 会话锚点与只读 `dsh-branch` 预览（仅已登记写入决定；不验证 DSH 会话、不创建分支、不回退文件）。当前 186 项测试、100 JS，见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)。真实模型、真实用户放行、`pwsh`/PTC/外部覆盖、多目标自动快照、UI `session/fork` 与文件/会话配对仍待补 | 适配器已实现并在 0.3 隔离重验；未通过全范围验收前保留部分验证标记，不声称真实模型或全工具覆盖 |
| 2–3 | Codex 最小 hook，继而验证第二个宿主 | Claude Code 的 Pre/Post `Write/Edit` hook 已在真实 CLI + mock 模型下验证：pending 决定使 Pre hook 退出 2、文件未写入、决定保持 proposed；测试通道确认后，Pre 自动准备、真实 Claude Write、Post 登记单目标 `claude-...` 产物。自动快照只支持单目标已提交决定；手动/多目标产物需显式登记；不覆盖 Bash。Codex `apply_patch` gate 已有真实 Codex CLI + 本地 mock Responses API 的 pending add/delete/move/mixed 拒绝、allowed add 和 missing-ledger 验证（hook trust bypass）；`/hooks` 交互信任流程和真实 Codex 模型/账号尚未验证。 | 只有后置事件时只能做审计。无法拒绝时只保留已实测的软闸，分别列出未覆盖工具 |
| 4 | Gemini CLI 与豆包 | Gemini 验证 Skill 发现、MCP 和 `BeforeTool` 拒绝。豆包仅测 Skill 能否发现及激活 | 不由目录存在推断支持。没有客户端或可复核记录则保持待验证 |

实测记录使用 `docs/evidence/<host>/<date>/`，包含宿主和插件版本、配置摘要、工具名、脱敏输入输出、拒绝与成功各一次的文件前后哈希、异常路径、测试者和复现命令。支持矩阵按 **宿主 × 版本 × 工具** 逐项更新。格式通过、发现插件、成功连接、软闸任务和真实拦截分别记录。

### 后续阶段

- **自动模式与决策树贯穿各阶段。** 0B 分开记录推荐、实际选择与授权来源，1A 校验自动授权范围，1B 建立分支、依赖与产物版本关联，1B 提前提供文件反查、回退预览、分支起点、离线只读树与新对话续做文本。1D 计划接入实时面板，Phase 2 验证宿主交互与分支对比。各宿主的原生对话分叉逐个验证。上述工期是原有范围的估算，未包含这部分新增工作。
- **Phase 2，约 4–6 天。** 第一条硬闸的隔离宿主验证、只读回退影响预览、最近时间线、按需健康检查、已有选项/草稿的决定确认和二次确认的受控回退已完成，仍需真实模型/真实终端联调；面板尚未支持创建决定、自由输入/取消、自动授权或其他写入。用真实开发仓库累计至少 20 条决策、3 次回退，另在隔离副本做一次强制终止演练。
- **Phase 3。** 验证第二个硬闸，用独立合成项目检查跨宿主的一致性。保留 `novel` 作为通用领域标签，不安排跨项目导入或联动。工作量随宿主适配结果重新评估。
- **Phase 4，约 3–5 天。** Gemini 和豆包验证、可复现安装文档、隐私与安全边界、打包清单和五宿主矩阵。只做本地打包检查，不发布、不签名、不打标签、不推市场。

## 4. 如何判定这一版值得继续

| 要验证的判断 | 试用方法 | 通过条件或调整动作 |
|---|---|---|
| 值得问 | 三个真实任务分别覆盖日常小修、接口取舍、改变主意后回退。每次提问让作者标记“值得问／多余／问晚了”，任务结束补记漏问 | 纯格式任务零打断。每个任务默认最多 5 次不同的 gate 问题，超出后先请用户明确方向。若同一选择反复询问，先修复复用和失效规则 |
| 能拦住 | 在隔离目录中覆盖读、范围外写、受保护写、不可逆操作模拟、过期确认和隔离状态 | 该拦的工具实际未写入，该放行的工具仍遵循宿主自身权限。任何未授权的写入都要注明未覆盖范围，并暂停对应硬闸声明 |
| 退得回 | 逐项核对写前、写后、回退后哈希，包含空文件、新建文件、已有未提交改动、并发修改和中途崩溃 | 无静默覆盖、无混合状态被当成成功、无同一回执重复生效。遇到未知字节要停下并保留证据 |
| 速度可接受 | 固定约 1 KB、1 MB、5 MB 三档。进程内判定、常驻 MCP、一次性命令、真实宿主四条路径分别报告 p50、p95、最大值和样本量 | 交接目标为 `beat_gate` 50 ms 内返回。列出所有超时，不能以均值替代。文件快照耗时另列，宿主侧必须同时报告包含快照的总时延 |
| 支持声明可复核 | 复查[宿主记录要求](#3-宿主次序和降级)，冷启动重做安装 | v0.1 至少三个宿主实测，其中 Codex、Claude 各完成一次真实 MCP 任务，至少一个宿主实际拒绝过写入。其余明确标出待验证或不支持 |

### 收尾清单

- [x] 0A、0B、本地 1A 与 1B 的测试全绿，Windows 上已分别运行 Node 20 和 24。
- [x] 当前完整测试集在 Windows 上用 Node 20.20.2 与 24.22.1 各通过 255 项（2026-12-15，Phase 5 后重验）。
- [x] 在 POSIX 环境验证路径、锁和原始字节还原。2026-12-15 的 GitHub Actions CI 在 `ubuntu-latest` 与 `windows-latest` 上以 Node 20、24 运行全量测试（264/264）和语法检查（145 JS）均通过；`verify:package` 在 windows-latest/Node 24 通过（见 `.github/workflows/ci.yml`）。
- [x] CLI、MCP、面板在同一项目看到相同的决策状态、证据与 revision。两个项目并行操作互不影响（Phase 3D B7：`test/panel-live.test.js` 的跨入口 smoke，MCP 提案/提问后 CLI 与认证面板读到同一 revision 2；另一项目仍 0）。
- [x] 每个事务阶段都有故障注入记录，恢复后再次启动结果一致。只读隔离能诊断，不能直接覆盖异常数据（Phase 3D B9：`test/recovery.test.js` 现有 11 个崩溃点覆盖 `prepared`、`snapshot`、`staged`、`replacing` 0/1、`replaced-unlogged` 1/2、`artifact-replaced` 1/2、`ledger-committed`、`committed`；每个点验证恢复结果和再次 recover 的 `clean`）。
- [x] 独立安装和运行无需其他插件。安装指南、架构、账本、策略、宿主、迁移与安全说明匹配已实现行为（Phase 3D B10 复核：`verify-package` 101 文件隔离安装、CLI init、Skill/面板/DSH 入口、10 个 MCP 工具、两条协议及 revision 0 全过；文档后续注记已同步）。
- [x] 完成[自动模式与改选验收](decision-tree.md#第一版应怎样验收)，特别核对原分支保留、独立结果复用和对话续做失败时的恢复（Phase 3D B11 程序化 trace：`auto.test.js`、`rollback.test.js`、`compile.test.js`、`decisions.test.js`、`dsh-branch.test.js` 逐条对应；作者真实任务体验仍单独未完成）。
- [ ] 作者完成三个真实任务的体验验收。未完成前不把开发者自测当作用户意见。

第一版只服务有本地工作区的任务。团队权限、云同步、跨项目收件箱、全仓常驻监控、自动撤销外部副作用和语义质量评分均不进入这轮计划。
