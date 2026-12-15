# agent-beat 新对话交接（2026-12-15，Phase 4B 后续）

> **新对话优先读：[CODE-REVIEW-2026-12-15.md](CODE-REVIEW-2026-12-15.md)。** 它是 2026-12-15 的完整代码现状、功能地图、审查发现与二次核对记录；本文件是既有长 handoff，内含阶段性历史数字，若与审查报告冲突以审查报告和当前代码/重跑为准。

> **接手更新（2026-12-15，追加）：** 第一轮已按 CODE-REVIEW 处理 F7–F10、完成 F1–F4 小重构，并补齐 Codex / OpenCode 外部父进程终止后的 adopt e2e 覆盖；第二轮完成 F5/F6 小重构与 `hostProbe` 注入 conversation/paired plan；第三轮新增 `agent-beat paired` 日志检查与显式 `--adopt` CLI 入口；第四轮把 conversation-probes 迁入 src 并以 `./conversation-probes` package export 暴露；第五轮新增离线 `npm run release:check` 与 GitHub/npm 发布清单；后续已发布 `0.1.0-alpha.0`，回退中性 CLI 拆分、新增崩溃恢复测试与 Windows/Ubuntu CI；现已发布稳定 `agent-beat@0.1.0`（GitHub release + npm latest）。当前 `npm test` **264/264**、`npm run check` **145 JS**；详见 [Phase 5 接手跟进](../docs/phase-5-followup.md)。下文保留的 255/134 等数字是接手前阶段快照。

这份文件用于在**同一个工作区新开对话**后快速恢复上下文。详细证据在 [DSH 进度记录](dsh/progress.md)、[Phase 3B 报告](../docs/phase-3b-dsh-branch-execution.md)、[Phase 3C 报告](../docs/phase-3c-anchors-boundaries-panel-writes.md)、[Phase 3D 取证与 Codex 计划审计](../docs/phase-3d-git-forensics-and-codex-plan-audit.md)、[主流 Agent 对话回退矩阵](../docs/host-conversation-rollback-matrix.md)、[文件+对话统一配对](../docs/host-paired-rollback.md) 和 [Phase 3A 报告](../docs/phase-3-dsh-session-anchors.md)；若本文件与代码/报告不一致，以当前代码和重跑结果为准。

## 0. 先读这段

- 工作区 `D:\Agent`；项目根 `D:\Agent\agent-beat`；分支 `main`；最近提交仍是 `9cc84b1`（`docs: clarify gate vs ask and exit codes`）。
- **所有修改都未提交、未推送**。不要 `git reset --hard`、`git clean` 或覆盖未提交文件；`git status --short` 是当前权威列表。中途曾发现 `.git` 缺少 `HEAD`/`config`/`index`，已用剩余 refs/objects 最小重建（`git init --initial-branch=main --template=` + `git read-tree HEAD`，未动工作树）；本轮结束前清理临时 home 后又发现一次相同缺失，按同一最小方式再次重建并 `git fsck --full --strict` 通过。当前索引显示 **20 个 tracked 修改 + 86 个 untracked**，没有 staged 内容；原 remote/暂存区信息没有保留，需要时向用户确认。
- **不得访问或修改 `novel-beat` / `novel-kit`**；只借鉴设计。`D:\Agent\agent-beat-placeholder\` 也不在范围内。
- 不读取、复制、展示真实账号凭据；DSH 验证只用隔离临时 home/profile、mock 模型和 dummy key。**不要修改用户日常 DSH `desktop` profile**。
- 长期目标 `goal-7d235ed4-4884-4068-9399-0d399b6bd03e`（Phase 3D 取证、审计与缺口）已完成并收束（6/8 收尾清单勾选，剩余仅 POSIX 与作者真实任务）。**长期目标 `goal-cfa52716-8357-4e8c-800e-4bef18cd747e` 已完成（Phase 4 统一可模拟对话回退层）**：真实账号/模型/真人确认后置，15 个主流宿主的矩阵/契约/模拟/配对/journal/surface 门控与测试已收束；时间线 `tree-7d706b232a63e6de`。真实宿主适配器、版本自动探测与真实 adopt/强杀仍为后续阶段，不在本次“可模拟层”完成声明内。**长期目标 `goal-6f748479-4504-4c82-b2e1-1d937265a2e8` 已完成（Phase 4E，时间线 `tree-e2aa1bc1d5c0d92f`）**：真实账号/模型/真人后置，完成 Claude Code、Codex CLI、OpenCode 的隔离真实 CLI fork-latest 适配、paired/journal/adopt e2e 与本地版本探测；Antigravity/Kiro/UI rewind 等仍为后续 backlog（不声称完成）。详见 `docs/phase-4e-report.md`。**长期目标 `goal-1a3e68b8-f2c9-438a-aa7c-8012440ecebb` 已完成（Phase 5，时间线 `tree-ce4d6a533164d90d`）**：完成三宿主 child-session 文件/导出级证据、Claude 父进程外部终止 adopt、锁超时/回收复用验收与 Gemini CLI 0.73.0 探测；Kiro/Antigravity 无本地 CLI 未探测，详见 `docs/phase-5-report.md`。
- 当前检查点：`npm test` **255/255** 通过，`npm run check` **134 个 JavaScript 文件**（Windows、项目 Node 24.22.1）。Node **20.20.2** 同样 255/255、134 JS（Phase 4E 后重验）。
- Phase 4C 打包：`npm pack --dry-run --ignore-scripts --json` 为 **111 个文件**、`verify:package` 为 `ok: true`、`packageFiles: 111`、`dshEntryLoadable: true`。Phase 3C 的两个面板脚本和全部 11 个 DSH 验证脚本（host/guard/mcp-skill/flow/question/apply-patch/fork/path-safety/patch-parser/strict-shell/web-branch）此前均 `ok:true`；Phase 3D 新增了 git 元数据 guard 3 项、DSH durable lease 4 项、CLI/MCP/面板跨入口 smoke 1 项、`beat_next` 首次提问锚点 1 项、事务 `replacing` 1 故障注入 1 项；Phase 4A 新增主流 Agent 对话回退 contract + 模拟器 6 项；Phase 4B 新增配对预览/模拟执行 7 项；Phase 4C 新增 journal 崩溃恢复 1 项（paired-rollback 共 8 项）；Phase 4D 新增 surface gating 2 项（conversation 7、paired 9）；Phase 4E 新增版本 gate 2 项 + CLI 探测 parser 3 项（conversation 8、paired 10、conversation-probes 3，总测试 245）。
- **Phase 4A 结论：** 真实代码里目前**只有 DSH** 有原生对话回退；Claude Code、Codex CLI、Gemini CLI、Antigravity、Kiro、OpenCode、Cline、Roo Code、Cursor、Windsurf、GitHub Copilot、Continue、Aider、豆包共 15 个宿主/入口新增了能力矩阵与模拟 contract（4 fork-at-anchor / 6 rewind-at-anchor / 3 fork-latest / 全部有 continue-brief）。文件 `docs/host-conversation-rollback-matrix.md`、`src/hosts/conversation-rollback.js`、`test/conversation-rollback.test.js`；真实账号/模型/真人确认后置，不得把模拟写成已实测。
- **Phase 4B 结论：** 新增 `src/hosts/paired-rollback.js`、`test/paired-rollback.test.js`（7 项）与 `docs/host-paired-rollback.md`：`planPairedRollback` 把真实 core `previewRevert` 和 15 个宿主 route 合成只读计划；`executePairedRollbackSimulation` 在 `confirm(plan)` 门后提交真实 core `reviewRevert` 文件交易，再运行**模拟** host 对话步骤（`continue-brief` 会用 core `resumeContext` 生成 brief）。拒绝确认不改状态，漂移/缺失边界 fail closed，文件提交后对话失败会返回 `fileApplied:true`、`fileReverted:true`、`forkDecisionId`、`revision`、`CONVERSATION_ROLLBACK_FAILED`，可只重试对话步骤。仍无真实 host 适配器；DSH 尚未接入该通用模块。Phase 4C 已补持久化 journal（见下条）。
- **Phase 4C 结论：** 新增 `src/hosts/paired-rollback-journal.js`，日志 `.agent-beat/host/paired-rollback.json`（仅状态/id/boundary/revision/transactionId/errorCode，不保存会话原文或文件字节；core 锁 + temp+rename；路径安全校验）。状态 `prepared → files-reverted → completed`、`conversation-failed` 可重试、`failed`。`executePairedRollbackSimulation` 已接入 journal 并返回 `rollbackId`/`journalStatus`；`resumePairedRollbackSimulation` 可在 prepared 时从 committed revert 事务对账后只重试对话（不再回退文件），completed 幂等，`continue-brief` 自动 resumeContext。`paired-rollback.test.js` 现 8 项（新增“文件事务已提交、日志仍 prepared”的崩溃窗口）。仍无真实 host adopt、真实强杀或真实适配器；journal 是确定性模拟的崩溃窗口，不是独立进程 kill。
- **Phase 4D 结论：** 新增 surface 门控：`getConversationSurfaceSupport`；`planConversationRollback`/`simulateConversationRollback` 接受 `surface`；DSH headless→brief、Claude cli→rewind / vscode→fork、Antigravity cli→rewind / app→fork、Kiro ide/cli→fork；未知 surface fail closed（`UNSUPPORTED_CONVERSATION_SURFACE`），无 surface map 宿主走 `host-default`。`planPairedRollback` 透传 `surface`/`capabilityScope`，journal record 持久化 `surface` 并在 resume 沿用以做同一 surface 对话模拟。矩阵文档 §2.1 有版本备注（不自动检查二进制版本）。conversation 7 项、paired 9 项。
- **Phase 4E 结论（已完成，历史快照）：** `parseHostVersion`/`compareHostVersions` 与可选 `hostVersion` 版本门控：Kiro IDE `fork-at-anchor` <1.4.215 被移除，auto 回退 continue-brief 并带 `HOST_VERSION_BELOW_MINIMUM` 警告，显式 fork 返回 `CONVERSATION_MODE_UNSUPPORTED`；Kiro CLI 不受该 IDE gate。`hostVersion` 透传 conversation、paired plan/execute、journal record/resume。新增 `scripts/conversation-host-probes.js` 只读 `--version`/`--help`：本机实测 Claude Code 2.1.327 有 `--fork-session/--resume/--continue`、Codex CLI 0.177.4 有 `fork/resume` 子命令（只支持 CLI fork-latest 观测）；parser 3 项测试。**尚未自动把探测结果写入 plan。** 随后新增 `scripts/verify-claude-conversation.js`（`npm run verify:claude-conversation`，需 `CLAUDE_BIN`）：真实 `claude.exe` 2.1.327 + 本地 mock Anthropic 端点、隔离 HOME/config 下，`--session-id` 首轮后 `--resume <id> --fork-session` 成功；新 session id、第二请求含首轮 token、原会话文件只含首轮而 fork 文件含两轮。这是真实 CLI 的 **CLI fork-latest** 隔离验证（mock 模型），不是真实账号/模型，也不证明交互 `/rewind` 或 VS Code fork；仍未接 durable adapter/adopt/强杀。**Codex CLI fork-latest 随后也隔离实测：** `scripts/verify-codex-conversation.js`（`npm run verify:codex-conversation`，需 `CODEX_BIN`）用真实 Codex 0.177.4 + 本地 mock Responses API：`codex exec --json` 首 thread 后 `codex exec fork <thread> --json`，新 thread id、第二 input 含首轮+次轮 token（inputItems 7→9）；首 `.jsonl` 只有首轮，fork `.jsonl` 只有次轮但 `session_meta.payload.forked_from_id` 指向首 thread 且有 `forked_from_ordinal_exclusive`。仅 CLI fork-latest，mock 模型，无真实账号/模型。**共享边界：** 新增 `src/hosts/cli-fork-adapters.js`（`getCliForkAdapter` / `buildCliForkArgs` / `parseCliForkOutput` / `validateForkResult`），两份真实 CLI 验证脚本已改用其 builder/parser 并重跑 `ok:true`；`test/cli-fork-adapters.test.js` 5 项。模块纯函数、不 spawn，尚未接入 `planPairedRollback`/journal/adopt。当前全量 255/255、Node20 255/255、check 134 JS、pack 111、verify-package ok。**Adopt 状态机：** journal 新增 `conversation-pending` 与 record `adopted`：真实对话步骤前 `beginPairedRollbackConversation`，崩溃/未知结果后 `resume` 返回 `PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT` 不重跑；外部 child id 通过 `adoptPairedRollbackConversation` 认领 completed（同 child 幂等、child==source 拒绝）。当时只做宿主无关接口；随后新增 `paired-rollback-cli.js`（`executePairedRollbackCli`，export `./paired-rollback-cli`）：fork-latest 计划→confirm→真实 core reviewRevert→pending→共享 CLI builder→parse child id→completed。失败/超时/输出不可解析保持 pending，返回 `CLI_FORK_TIMEOUT`/`CLI_FORK_PROCESS_FAILED`/`CLI_FORK_OUTPUT_INVALID`，必须显式 adopt；`test/paired-rollback-cli.test.js` 3 项注入进程输出（Claude 成功/Codex 成功/失败 pending→adopt）。**真实 Claude/Codex CLI paired 端到端随后跑通（mock 模型）：** 新增 `scripts/verify-claude-paired-rollback.js`（`npm run verify:claude-paired`）和 `scripts/verify-codex-paired-rollback.js`（`npm run verify:codex-paired`）。真实 fixture + 隔离 HOME/config 或 CODEX_HOME：confirm saw fork-latest → core reviewRevert revision 6→7 → pending → 真实 CLI fork → completed not-adopted → 原文件 original。Claude 13 项检查、Codex 14 项检查全 true（source session 不变、fork 继承、journal child 一致）。两脚本随后各在第二个 fixture 跑“真实 CLI fork 成功、runProcess 回报 timedOut”的结果丢失路径：`executePairedRollbackCli` 返回 `CLI_FORK_TIMEOUT` 且 journal pending，捕获真实 child id 后 `adoptPairedRollbackConversation` → completed/adopted:true，adopt 不改 ledger revision、source 不变、resume already；Claude/Codex 各 8 项 adopt 检查全 true，整体分别 21/22 项全 true。**Claude 子进程崩溃/重启：** 两个 paired e2e 脚本的第三 fixture 都用独立 Node 子进程 `verify-paired-crash-child.js` 运行 executePairedRollbackCli；子进程在真实 CLI fork 输出捕获后 `process.kill(process.pid,'SIGKILL')`（Windows exit code 1）。父进程读到 journal pending，以捕获的真实 child id adopt → completed/adopted:true；ledger 不变、source 不变、resume already；两个脚本各新增 9 项 crash 检查全 true（Claude 整体 30、Codex 整体 31 项全 true）。**OpenCode 能力探测：** `scripts/conversation-host-probes.js` 新增 `parseOpenCodeCliObservations` 与可选 `OPENCODE_BIN`；本机 `opencode 1.19.6` 的 `run --help`（走 stderr）观测 `--fork`、`--session`、`--format json`，输出 CLI fork-latest 观测。**随后真实 OpenCode paired e2e 成功：** 新增 `scripts/verify-opencode-paired-rollback.js`（`npm run verify:opencode-paired`，需 `OPENCODE_BIN`）：隔离 HOME/XDG + 本地 mock chat-completions，`opencode run --format json --model mock/mock-model` 建来源 session，`executePairedRollbackCli(host:'opencode')` 经 reviewRevert → pending → `run --session <source> --fork <next>` → completed；`ok:true` / 16 项检查（source export 2 条不变，child export 4 条两轮，revision 6→7，原文件恢复，journal/adopt 状态正确）。`cli-fork-adapters.js` 增 OpenCode builder/parser；OpenCode profile 现声明 rewind-at-anchor + fork-latest（**只 CLI fork-latest，mock 模型**）。adapter 测试 +1，总 251；conversation-probes 仍 4。**随后 OpenCode 也加结果丢失 adopt（7 项）与独立子进程 SIGKILL 重启 adopt（8 项），均 true；OpenCode 脚本整体 31 项。****Phase 5 后续：** 新增 `src/hosts/session-evidence.js`（export `./session-evidence`）：Claude 实际读 `<sessionId>.jsonl`；Codex 校验 rollout `session_meta.id` 与 `forked_from_id`；OpenCode 校验 export `info.id` 与 messages。三份 paired e2e 增加 child-session evidence 检查后，Claude 成功 14 / 整体 31、Codex 成功 15 / 整体 32、OpenCode 成功 17 / 整体 32。`test/session-evidence.test.js` 3 项；当前全量 **255/255**、134 JS、pack 111。仍 mock 模型，无真实账号/模型；Claude parentLinked 未验证（格式无稳定字段）。**随后外部终止/锁超时验收：** crash helper 新增 `AGENT_BEAT_PAIRED_CRASH_MODE=external`（写捕获输出后 READY，父进程 `child.kill()`，实测 SIGTERM/code null）；Claude 第四 fixture 11 项 externalKillChecks 全 true，Claude 整体 14+8+9+11=42 项全 true；journal pending→捕获 child id→adopted:true，ledger/source 不变。锁超时/清理复用 `test/lock.test.js` 11/11 全过（本轮重跑，无核心锁改动）。**Gemini CLI 0.73.0 探测：** `parseGeminiCliObservations` + `GEMINI_BIN`（bundle/gemini.js 经 Node）观测 `--resume`/`--session-file`/`--session-id`/`--list-sessions`，无 `--fork`/`--rewind` flag；profile 仍文档 rewind-at-anchor，未跑模型/交互 /rewind。Kiro/Antigravity 本机无 CLI（kiro-cli npm 0.0.1 placeholder）标 unavailable。conversation-probes 5 项，总 255。
- 本轮 `.git` 元数据又丢失过两次（12:25、13:30 本地）；已按最小方式重建。**根因未确证**：逐项复现 Node24/20 测试、npm pack/verify-package、DSH 8 profiles+webprobe、Junction 清理、11 个 DSH 脚本、面板 UI 都未重现；无进程级审计，不能把猜测写成事实。已新增 `scripts/git-metadata-guard.js` 与 `npm run git-metadata:check|snapshot|repair`，当前 `.git/agent-beat-guard/metadata/` 有 snapshot。调查详情见 [Phase 3D 报告](../docs/phase-3d-git-forensics-and-codex-plan-audit.md)。不要直接 `git reset/clean`，先运行 check。
- DSH 是 **0.3.0-rc.2**；安装目录 `D:\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`，其 Electron Node 24.22.3 / Electron 44.11.5。项目 Node 24.22.1 / npm 11.19.1；版本 `0.1.0-alpha.0`、MIT、ESM、`engines.node >=20`。
- DSH 测试 home 用完会被删除（`.dsh-work`、本轮调查留下的 `.dsh-cwdtest` 均已清理）。可用 `setup:dsh-test-profiles` 重建；不要把测试 home 当作日常 home。`.tmp-dsh-inspect.mjs` 等临时辅助已清理。

## 1. 项目一句话

agent-beat 是本地决策账本：保存 AI 辅助任务中推荐的选项、实际选择、证据、事实变化、文件快照、待办和回退/改选历史。CLI、stdio MCP、回环实时面板和宿主适配器共享 `.agent-beat/ledger.json`；core 不依赖宿主或 MCP SDK。

```text
本地终端 CLI / stdio MCP / loopback 面板 / 宿主 hook
                         │
                         ▼
             core：gate、决定、证据、产物、回退、授权
                         │
                         ▼
              .agent-beat/ledger.json
                         │
        ┌────────────────┼─────────────────┐
        ▼                ▼                 ▼
   DSH adapter      Claude Code        Codex hook
   write/edit/      Write/Edit         apply_patch
   apply_patch + 会话分支
```

## 2. 现在实际实现了什么

### 2.1 Core、账本与安全边界

- 账本 schema **v3**；v1/v2 只读兼容，`migrate` 有显式升级预览+apply。本轮**没有**改 schemaVersion 或迁移格式。
- 单写者锁、心跳、`expectedRevision`；写后校验哈希和备份、崩溃恢复/隔离、本地快照/回退/改选分支均在。
- 人工确认通道 `local-terminal` / `local-panel`；`dsh-command` 仅可用于 revert transaction（`REVERT_CONFIRMERS`），不能用于普通 decide 确认。
- 本轮扩展：`authorizeAuto` 接受 `local-panel`（默认仍 terminal），delegation active/schema 校验都用 `LOCAL_CONFIRMERS`，grant 审计 actor 取实际 confirmer；`apply_patch` 共享解析器已对齐 DSH 0.3 状态机（heredoc/前导空格 hunk 内容/无 hunk 拒绝等）。
- 30 分钟/5 次限定自动授权，只覆盖之后的新提案且不授权文件 I/O；MCP 不能创建/扩大授权。

### 2.2 DSH host（核心新增）

- 默认 guardTools：`write`、`edit`、`apply_patch`；pre-execute + sync guard + post-execute 自动 prepare/record/verify；已提交决定在**目标集合恰好等于决定整组**时自动准备（单目标或 `apply_patch` 多目标整组）；部分/组外仍拒；已 prepared 整组可复用（进程内 Map 快速路径 + `.agent-beat/host/dsh/anchors.json` 中 `leases[]` 的跨 adapter 文件租约；5min TTL/死 PID 可回收）。
- 路径安全：`workingDirectory.ensure()` 后用 DSH `ctx.fs.resolve`/`processPath` 解析（含 `~/`），claim 绑定 cwd，guard 检测 cwd 变化/目录消失；deep ledger root 无层数上限；目录 `.agent-beat/host/host/dsh` 逐段拒绝 junction；post-execute 对 error/partial/cancelled/replay 不 record/不 anchor；`artifactOperation` replay 不再冒充本次成功。
- 行配置：`root`、`scopeId`、`guardTools`、`mcpServerName`（默认 `agentbeat`）、`blockUncoveredWrites`（默认 false）。严格模式在**有 ledger 的项目内**对已知未覆盖工具 `pwsh`/`pwsh_persistent`/`bash`/`bash_persistent`/`terminal_open|send|signal|close`/`workflow`/`run_code`/`str_replace_editor` 的 pre+guard 返回 `UNSUPPORTED_TOOL`。这仅是已知名单保守边界，不是 OS 沙箱；默认不覆盖 shell。
- `.agent-beat/host/dsh/anchors.json`（宿主私有）：
  - `anchors[]`：已登记 guarded write 的 `decisionId/sessionId/eventSeq/tool/callId/artifactId/recordedAt`，同产物不可改绑。
  - `creationAnchors[]`（Phase 3C，3D B8 扩展）：决策 origin 锚点——成功的 `mcp__<mcpServerName>__beat_plan` 创建调用位置；若决策不是本会话创建，则第一次成功的 DSH `beat_next` 提问/展示调用位置也可以记录。字段没有 artifactId；只接受 `structuredContent.ok === true`、有 `decision.id` 且事件 callId+name 匹配的 post-execute（`beat_next` 的 `decision:null` 不写）。同一决定最多一条：已有 `beat_plan` 创建锚点时后续 `beat_next` 不能重绑，冲突 fail closed。`previewDshBranch` 返回 `creationAnchor`/null；`tool` 字段区分 `beat_plan`/`beat_next`。
  - 旧的无 `creationAnchors` 文件仍可读；写入会带空数组。仍缺：fork 决定自身的创建锚点、按创建锚点直接分支。
- 源会话人类命令（Web/Desktop 有 `sessionController`+`sessionQuery`；headless 只能预览/返回 unavailable）：`/agent-beat preview <id>`、`/agent-beat branch <id> [confirm]`、`/agent-beat branch <id> adopt <child>`；`ctx.inject(['commands'])` 可选注册。
  - 预览做 live `observeSession` 校验（当前 agent 的 session==anchor、cwd 项目内、eventSeq 的 `tool/call` 的 callId/name）；CLI `dsh-branch --id` 仍只读且不做宿主验证。
  - `confirm`：`reviewRevert`（`confirmedBy:'dsh-command'`，仅 revert）→ 核心文件回退 + fork 决定 → `ctx.sessionController.fork({sessionId, atSeq: anchor.eventSeq})`；记录 `.agent-beat/host/dsh/branches.json`（prepared/rolled-back/forking/forked/fork-failed/failed）。
  - 重试识别唯一 revert transaction，不重复回退；`forking` 不自动重试 -> `DSH_BRANCH_AMBIGUOUS`；`adopt` 校验 seeded child/cwd/inheritedEventCount==parentEventSeq+1/前缀 tool/call 后再 attach+标 forked。**文件与会话是两个持久提交，不是原子事务**；崩溃窗口需要 adopt。
- 验证：真实 Web UI + mock 模型 + 隔离 workspace 的 `/agent-beat branch d-0001 confirm` 通过（18 checks；anchor eventSeq16，childInherited17，文件 v1 恢复，子会话持久化+workspace membership，`test/dsh-branch` 6/6）；真实 flow `beat_plan` 创建锚点通过（eventSeq22/callId msg_plan）；真实 strict shell pwsh 被拒；真实 path-safety (`~/` + deleted cwd restore) 10 checks；官方 fs-patch parser 差分 7 组一致；host/apply-patch 原套件也重跑通过。
- 限制：真实模型/凭据/真人确认、`userQuestions`/`approval` 产品接入未做；远端 exec host 仅拒绝；artifact lease 已经持久化（锚点文件内 `leases[]`，同 core 锁），两个独立 OS 进程阻塞/释放、TTL 到期回收、强杀持 lease 子进程后的 PID dead 回收已有单测；但还没做 DSH 操作执行中真实断电/重启后的回收演练。shell/PTC/外部进程默认仍不保证；没有强杀/断电/两个分支并存的矩阵。

### 2.3 本地实时面板（Phase 3C 新增）

入口 `bin/agent-beat-panel.js --root <project> [--scope]`；只绑 127.0.0.1、随机端口、#token 一次性换取内存 HttpOnly+SameSite=Strict cookie、Host/Origin/CSP 检查、轮换会话。所有写入端点还需当前 `expectedRevision` 和确认短语。

新增 `src/panel/writes.js` 与 5 路由：

| 端点 | 短语 | 语义 |
|---|---|---|
| `/api/decision-create` | `plan <expectedRevision>` | 白名单字段 `planDecision`；可被有效授权自动采用；只创建决定，不改文件 |
| `/api/decision-custom` | `custom <id>` | `reviewDecision` 保存 author 自定义原文草稿（不提交）；可选 `changes` 再补差分（`changesOrigin:model-relayed`，`origin:author`）；无差分不可确认 |
| `/api/decision-cancel` | `cancel <id>` | 取消提案，receipt `cancelled`+`local-panel` |
| `/api/auto-grant` | `grant <kind>` | 用 `local-panel` 调 authorizeAuto；kind/paths/entity/key 与期限 30m/5 次 |
| `/api/auto-revoke` | `revoke auto` | 撤销当前范围授权 |

- 旧 `/api/decision-apply`（现有选项或草稿）、`/api/revert-preview`、`/api/revert-apply` 保留；state/timeline/health/preview 只读。
- `live.html`/`app.js`/`app.css` 增加 JSON 创建表单（模板按钮）、自动授权表单/撤销、详情内“自定回答与结构化差分”折叠框、取消按钮；旧 UI 文案已更新。
- 测试：`test/panel-live.test.js` **15 项**（新增 5）；`npm run verify:panel-ui` 旧 13 checks 通过；新 `npm run verify:panel-ui-writes` 7 checks 全真（无头 Chrome 经真实 DOM 表单/按钮/window.prompt 自动化）：customSavedViaUi、customDraftConfirmedViaUi、cancelViaUi、autoGrantViaUi、createViaUiWithAutoGrant、autoRevokeViaUi、autoStateRefreshed。
- 仍是本地会话确认通道、不是身份证明；旧 reader 可能拒绝 `local-panel` grant；UI 创建表单是 JSON 文本框（技术用户向），不是可视化选项编辑器；没有任意 shell 或命令端点。

### 2.4 其他宿主（本轮未新增）

- Claude Code：真实 CLI + mock 端点的 MCP/Skill、Write/Edit gate、单目标 Pre 自动 prepare + Post record；无 Bash、多目标或真实模型。
- Codex：PreToolUse `apply_patch` gate（真实 CLI + mock Responses）；无自动 snapshot、无 Bash，`/hooks` 信任 UI 未验。
- 这些宿主未在本轮（Phase 3B/3C）重新实测；修改共享 `apply-patch.js` 后 `npm test`（含 codex-hook）通过。

## 3. 验证入口

```powershell
npm test                       # 255/255
npm run check                  # 134 JS
npm run git-metadata:check      # read-only HEAD/config/index check
npm run git-metadata:snapshot   # save recovery snapshot (run after legitimate git config/index changes)
npm run verify:panel-ui        # 13 checks (old)
npm run verify:panel-ui-writes # 7 checks (new)
$env:DSH_TEST_HOME='D:\Agent\.dsh-work'
node scripts/setup-dsh-test-profiles.js   # 8 isolated headless profiles; refuses overlapping user DSH_HOME
node scripts/verify-dsh-host.js
node scripts/verify-dsh-guard.js
node scripts/verify-dsh-mcp-skill.js
node scripts/verify-dsh-flow.js          # now checks creationAnchorRecorded
node scripts/verify-dsh-question.js
node scripts/verify-dsh-apply-patch.js   # exact multi-target group now auto snapshots+records
node scripts/verify-dsh-fork.js
node scripts/verify-dsh-path-safety.js   # tilde + workingDirectory.ensure
node scripts/verify-dsh-patch-parser.js  # 7 differential cases vs official parsePatch
node scripts/verify-dsh-web-branch.js    # creates its own isolated web home/profile + Chrome
node scripts/verify-dsh-strict-shell.js  # strict profile: pwsh blocked before writing
```

DSH script env 还需 `DSH_INSTALL_DIR` 与 `DSH_NODE_EXECUTABLE`。Web branch 脚本会自建临时 web profile、Chrome 用户目录和 mock，不要把它的 web profile 当作 `setup` 的 headless profiles。临时 home 用完可删；不要动用户日常 `D:\data\dsh\home`。`.dsh` profile 的 node_modules/agent-beat 是指向 repo 根的 Junction；我们实测 PowerShell/Node 递归删除临时 home 不跟随它，但若你手工清理，优先删除 Junction 本身而不是用会跟随链接的旧工具。

### Phase 3D 结论（2026-12-15）

对照 `handoff/dsh` C0–C6 和 V1–V6：软件功能/隔离证据已达到（真实账号/模型和真人条件除外）；V7 只部分达到（5 MiB 边界、CLI 冷启动、宿主时延）；POSIX、作者三次真实任务、Gemini/豆包、三宿主真实任务矩阵、DSH 文件/会话原子恢复、全 shell 覆盖仍未达到；DSH artifact 文件租约已持久化，两个独立 OS 进程阻塞/释放、TTL 到期与强杀持 lease 子进程后的 PID dead 回收单测已过；DSH 操作中真实断电/重启后的回收尚未实机演练。**原计划的全量验收不能声称通过。** 详见 Phase 3D 报告。`.git` 根因未确证：已加 guard snapshot，后续若再缺失先 `npm run git-metadata:check` 并保全现场后 `repair`；不要直接再次 init 而丢掉证据。追加验证：`test/panel-live.test.js` 的跨入口 smoke 让真实 stdio MCP `beat_plan`/`beat_next` 后 CLI `status/show`、MCP `beat_status`、认证 panel `/api/state` 都看到 revision 2 的 d-0001/q-0001；另一个项目仍为 0。`docs/development-plan.md` 的 CLI/MCP/面板一致性收尾项已据此勾选；B9 的事务阶段故障注入项、B10 的独立安装/文档一致项与 B11 的自动模式/改选程序化验收 trace 也已勾选；当前 255/255、134 JS。B11 只替代程序化 trace，不替代作者三项真实任务——后者与 POSIX 仍是未勾选收尾项。3D B8 另补 `beat_next` 首次提问锚点：只在本会话没有 `beat_plan` 创建锚点时记录，`decision:null` 不写，已有创建锚点不可被后续 `beat_next` 重绑；`creationAnchors` 字段名保留，`tool` 区分来源。

## 4. 未完成与风险（写功能前先看）

1. 真实 DSH 模型/账号、真人确认、POSIX 全套、真实仓库 pilot 仍未验证。UI 点击/输入/命令都是自动化脚本。
2. 文件回退 + DSH fork 非原子：崩溃窗口、adopt 之后两个分支并存、强杀/断电未覆盖。artifact lease 已经是持久文件租约（5min TTL/死 PID），两个独立 OS 进程阻塞/释放、TTL 到期与强杀持 lease 子进程后的 PID dead 回收已测；还没有做真实断电/重启后的回收。分支日志目前存在 `.agent-beat/host/dsh/branches.json`，私有不外传。
3. fork 决定自身创建锚点未做；按创建锚点直接分支入口未做；`beat_plan` 若用户自行改 `mcpServerName` 需同步配置。`beat_next` 首次提问锚点已在 3D B8 实现，但仍只是 `creationAnchor` 只读证据，不绕过 live `sessionQuery`。
4. `blockUncoveredWrites` 是**可选已知工具名单**，默认 false；未知工具、外部进程、网络、多路插件等仍可绕过。任何文档不要写成默认全工具覆盖。
5. 面板 create/custom 是 JSON 表单；自定义无差分时故意不可确认；`local-panel` grant 是新值，旧 reader 可能拒绝；认证通道不是身份证。面板不提供任意代码/命令执行。
6. DSH `get`/claim 仍是进程内存；artifact lease 现在持久化在 `anchors.json` 的 `leases[]`（ownerId/pid/hostname/expiresAt；5min TTL/死 PID 回收）。post-execute error/partial 处理只保证不误记；有强杀持 lease 子进程的 PID dead 回收测试，无真实断电/重启演练。
7. **对话回退（Phase 4–5，更新）**：DSH 有宿主自有分支路径；Claude Code / Codex CLI / OpenCode 的 CLI `fork-latest` 已用真实 CLI + mock 模型隔离验证并接入 paired journal/adopt；其余宿主/模式仍为官方文档能力 + 模拟 contract（Phase 4 原文的“只有 DSH 是真实路径”仅描述当时状态）。`paired-rollback.js` 能预览真实 core 文件回退与 15 宿主对话 route、并在确认后走真实 core 文件交易 + 模拟对话，但没有真实宿主适配器，也没有通用持久化联合 journal/强杀重试-adopt；DSH 仍走自有 branch-action，不经过该模块。`continue-brief` 来自 core resumeContext，不是模型记忆。
8. 仍未 commit/push/tag；先让用户审阅。`AGENTS`/其他仓库不要改。

## 5. 推荐后续顺序

**当前最高优先（Phase 4C）：** 给通用配对加持久化 journal / 重启恢复 / 重试-adopt 状态机并测强杀；然后为 Claude Code、Antigravity、Kiro、OpenCode 等有官方原生能力的宿主做真实隔离适配器（真实账号/模型/真人仍后置）；补 host × surface × 版本矩阵。以下为 Phase 3D 仍有效的顺序：
1. **可靠性与迁移验收**：在隔离副本补强杀/断电/两个分支并存恢复演练；做 DSH 操作执行中真实断电/重启后的 artifact lease 回收实验（两 OS 进程、TTL 到期与强杀子进程 PID dead 已测）；POSIX 重跑 Node 20/24 全套。
2. **交互与真实环境（可用时）**：真实 DSH 模型、真实终端/Web 确认；评估 `userQuestions`/`approval` 能否接入普通 decide；不要把自动 click/prompt 当真人。
3. **锚点补全**：fork 决定创建锚点、按创建锚点直接分支只读查询/校验接口；为 DSH 源会话确认/普通决定命令定义安全边界。`beat_next` 提问锚点已完成（B8）。
4. **覆盖范围**：在可配置的策略下扩大 shell/PTC/external 写入的覆盖或做更强 OS 沙箱；多目标自动快照对 Claude/Codex 仍为人工或未支持（本轮仅 DSH）。
5. **面板 UX/宿主**：可视化选项和差分编辑、补充权限/过期 UI、更多宿主（Gemini/豆包等）、打包发布检查。

## 6. 新对话开场提示（可复制）

```text
我们在 D:\Agent 工作区继续开发独立开源项目 agent-beat（项目根 D:\Agent\agent-beat）。
请先读 handoff/NEXT-CONVERSATION.md、README.md、handoff/dsh/progress.md 以及 docs/phase-3b-dsh-branch-execution.md、docs/phase-3c-anchors-boundaries-panel-writes.md、docs/phase-3d-git-forensics-and-codex-plan-audit.md、docs/host-conversation-rollback-matrix.md、docs/host-paired-rollback.md，然后运行 npm test / npm run check 确认基线（最近为 235 测试、134 JS）。

约束：不要访问或修改 novel-beat / novel-kit；不要 git reset/clean 或覆盖未提交文件；不读取真实凭据；DSH 验证只用隔离 home/profile + mock 模型，不改日常 desktop profile。当前工作树全部未提交，需用户审阅后自行决定是否提交。

请先报告你看到的实际代码/测试与文档是否一致，再按剩余风险和我的新需求建立目标与时间线继续开发。不要把自动点击、mock 模型或 dsh-command 当作真人/真实模型验证。
```
