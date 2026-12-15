# agent-beat 新对话交接与代码审查（2026-12-15）

本文件是给**同一工作区新开对话**的第 0 份阅读材料：先介绍项目现状和功能，再给出完整代码审查的首次清单与二次核对结果。详细历史证据仍见 `docs/phase-*.md` 与 `handoff/NEXT-CONVERSATION.md`；若文档之间冲突，以当前代码和重新运行的结果为准。

> **接手进展（2026-12-15，追加）：** 新对话已完成接手基线（255/255、134 JS）；第一轮处理 F7–F10（含 F3 去重），抽取 F1/F2/F4 共享实现，并在 Codex/OpenCode paired e2e 中补齐父进程外部终止 adopt 覆盖；第二轮处理 F5/F6 并实现 `hostProbe` 注入 conversation/paired plan；第三轮新增 `agent-beat paired` 日志检查与显式 `--adopt` CLI 入口；第四轮把 conversation-probes 迁入 src 并以 `./conversation-probes` package export 暴露；第五轮新增离线 `npm run release:check` 与 GitHub/npm 发布清单；后续已发布 `0.1.0-alpha.0`，回退中性 CLI 拆分、新增崩溃恢复测试与 Windows/Ubuntu CI；现已发布稳定 `agent-beat@0.1.0`（GitHub release + npm latest）。当前 `npm test` **264/264**、`npm run check` **145 JS**；详见 [Phase 5 接手跟进](../docs/phase-5-followup.md)。下文 F1–F14 的复核结果仍是接手时快照（F5/F6/F7–F10 已在后续修复）。

## 0. 新对话开场提示（可直接复用）

> 你是接手 agent-beat 的新 agent。工作区 `D:\Agent`，项目根 `D:\Agent\agent-beat`，只动这个项目，禁止访问或修改 `novel-beat` / `novel-kit`。请先读 `handoff/CODE-REVIEW-2026-12-15.md`、`handoff/NEXT-CONVERSATION.md`、`docs/phase-5-report.md`、`docs/phase-4e-report.md`、`docs/host-conversation-rollback-matrix.md`、`docs/host-paired-rollback.md`。注意所有开发改动都**未提交、未推送**（20 个 tracked 修改 + 89 个 untracked，0 staged），不要 `git reset`/`git clean`/覆盖未提交文件；之前的 `.git` 曾丢过 HEAD/config/index，先运行 `npm run git-metadata:check`，再用 `npm test` 和 `npm run check` 确认基线。真实账号、真实模型和真人确认继续后置；不要读取或复制真实凭据，不要改用户日常 DSH profile。第一次接触时先复述当前边界、未完成项，并运行一次基线；后续按代码审查报告的建议决定是否先做几项小重构再继续功能。

## 1. 一分钟结论

- 这是一个**本地决策账本 + 人工确认 + 写入/回退/宿主适配**的独立工具，不是只服务 DSH 的插件。core 无运行时外部依赖；MCP/CLI/panel/Skill 与三个宿主 hook、DSH 原生分支、三个外部 CLI 的 fork-latest 分层存在。
- 现阶段有 **255 个测试通过**（Node 24.22.1 与 Node 20.20.2 同为 255/255）；`npm run check` 是 134 个 JS 的**语法检查**；`npm pack` 111 文件、`verify-package` ok。可选真实 CLI harness 的最新记录：Claude 42 项检查、Codex 32 项、OpenCode 32 项全 true，全部用本地 mock 模型。
- **代码不是典型“屎山”**：分层清楚、没有循环 import、所有 src 模块都被引用、测试覆盖整体较好。需要先知道的是几处**局部复制粘贴**、**两个巨型函数**、**若干证据/兼容性边界缺陷**和**文档漂移**。建议不推翻重写，先做小范围去重和文档收口。
- 真实账号/真实模型/真人确认、其他宿主（Antigravity/Kiro/Gemini 等）真实适配、UI 级 rewind、外部强杀所有宿主、真实断电/锁超时清理仍未完成。不要把 mock 端到端测试说成真实用户验证。

## 2. 当前基线和仓库状态

- 包：`agent-beat@0.1.0-alpha.0`，MIT，ESM，`engines.node >=20`；ledger schema v3。
- 依赖：`@modelcontextprotocol/server@2.5.0`、`zod@4.6.7`（另有 dev 的 `@modelcontextprotocol/client@2.5.0`）；`npm ls --depth=0` 干净。`npm audit` 因当前 npm mirror 的 advisories 端点 404 **未能执行**，不要写成“已审计无漏洞”。
- 当前目录：约 `src` 63 个 JS（含面板资源等）、`test` 35 个测试文件、`scripts` 41 个文件（可选实验/验证脚本多）、`docs` 30 个文档；`node_modules` 被 gitignore。
- `git log` 最近提交仍是 `9cc84b1 docs: clarify gate vs ask and exit codes`（之前只有 Phase 0 的 3 个提交）；当前 `git status --short`：**20 modified + 89 untracked、0 staged**。不要假定有可回滚的提交。
- `.git` 曾丢过 HEAD/config/index，原因未确认；`npm run git-metadata:check` 当前 ok，guard snapshot 在 `.git/agent-beat-guard/metadata/`。不要直接重新 init 丢证据。
- 验证基线（本次审查重新运行）：
  - `npm test`：**255/255**
  - `npm run check`：**134 JavaScript files**（只是 `node --check`；见 `scripts/check.js`）
  - `npm pack --dry-run --ignore-scripts --json`：**111 文件**
  - `node scripts/verify-package.js`：`ok:true`、`packageFiles:111`、`dshEntryLoadable:true`
  - `git diff --check`、`git metadata check`：通过
  - `npm run check` 无 lint/typecheck；没有 CI 配置（根目录无 `.github`）；`test` 没有跳过/only。
- Coverage（`node --test --experimental-test-coverage`）：全仓 **line 88.68% / branch 78.25% / funcs 92.11%**。低覆盖热区（不是“坏代码”的直接证据，但接手后务必知道）：`src/cli/history.js` 19.35%、`src/cli/review.js` 43.38%、`src/cli/main.js` 59.06%、`src/hosts/paired-rollback-cli.js` 63.16%、`src/hosts/dsh/command.js` 72.52%、`bin/agent-beat-claude-hook.js` 61.67%、`bin/agent-beat-codex-hook.js` 73.47%；`src/hosts/dsh/branch-action.js` 80.16、`src/panel/server.js` 81.86。

## 3. 功能与代码现状（按层）

### 3.1 Core：决策、证据、账本与恢复

入口 `src/core/index.js`（package `"."`）只导出部分公共 API；`src/cli`、`src/mcp`、`src/panel`、`src/hosts` 通过直接 import 使用其余模块。

- **数据与校验**：`schema.js`（645 行；SCHEMA_VERSION 3；decision status、risk、options/changes/evidence 规范化、ledger hash 和 lineage 校验）、`timeline.js`（timeline 保持性与 confirmer 允许列表）、`migration.js`（v1/v2 只读预览/显式升级）。
- **持久化与并发**：`ledger.js`（atomic write、备份、revision、mutateLedger、recoverProject、migrate）、`lock.js`（跨进程写锁 + heartbeat；5s 等锁、60s stale、15s heartbeat；只回收 dead local owner 且过期）；`transaction.js`（事务阶段/recovery/quarantine）、`snapshots.js`（SHA-256 快照、本地目录/路径安全、独占写、git state）。
- **决策与审阅**：`decisions.js`（plan/get/list/status/verify/gate/fact history；共享 risk-based policy gate）、`requests.js`（next request、draft、本地确认 reviewDecision；`decideDecision` 不批准决定）、`delegations.js`（有限范围自动授权/撤销；最多 5 次/30 分钟，覆盖低/中风险且需唯一推荐）、`policy.js`（风险分类与 gate）、`evidence.js`（文件 hash、quote、JS 语法、JSON 断言）、`paths.js`、`domains/code/operations.js`（路径/操作风险）。
- **上下文、产物与回退**：`artifacts.js`（prepare/record/verify/abort；file snapshots）、`compile.js`（给新对话的 active facts/obligations/pending/output context）、`graph.js`（parent/affected/decision tree、`resumeContext`）、`rollback.js`（`previewRevert`、`reviewRevert`；文件/事实/义务/产物与 fork decision 交易）。
- **运营**：`project.js`（explicit root 绑定/项目身份一致）、`store.js`（resolve root、doctor）、`sync.js`（host sync guard 只读 gate）、`messages.js`（脱敏错误文案）、`errors.js`、`ids.js`。所有模块均有引用；import graph 无环。
- **关键不变量**（来自 `docs/architecture.md` 与代码）：没有人工/授权不会提交新决定；committed decision 必须有 requestId；facts 只来自 committed decisions；写入修订号一次；audit 不可改；正常读校验 ledger hash；host gate 永远不是第二 policy engine，不批准决定；MCP 不能 apply abort/revert；同一个决定不能重绑 creation anchor。

### 3.2 对外入口

- **CLI**（`src/cli/main.js`，`bin/agent-beat.js`）：命令 `init/status/list/show/plan/next/decide/auto/history/artifact/verify/tree/revert/resume/compile/dsh-branch/recover/gate/doctor/migrate/help`。退出码 0 成功、2 gate 拒绝、3 冲突/状态错误、4 pending recovery/quarantine、5 用法错误。`decide` 人工交互才确认，flags 仅作建议/草稿。
- **MCP**（`src/mcp`，`bin/agent-beat-mcp.js`）：10 个工具：`beat_status/list/compile/gate/plan/next/decide/artifact/verify/revert`。stdio，项目 root 在启动时显式绑定、工具不接受根目录；MCP 不确认决定、不 apply revert/abort、不执行命令；错误信封脱敏。可读 `src/mcp/service.js` 589 行。
- **Live panel**（`src/panel`，`bin/agent-beat-panel.js`）：loopback-only，一次性 URL fragment token 换 HttpOnly SameSite=Strict in-memory session；Host/Origin/CSP/rotate；GET state/timeline；POST 包括 `decision-apply/create/custom/cancel/auto-grant/auto-revoke/revert-preview/revert-apply/health`。所有写端点需要精确短语和 expectedRevision（revert 还要 planHash）。严格说写操作是 controlled writes，不只是只读面板；`app.js` 约 992 行原生 DOM 前端。Phase 3C 之后新增 create/custom/cancel/auto 等受控写入。
- **Skill**：`skills/agent-beat/SKILL.md`，只是流程指导，不能提高权限/强制写入。
- **bin**：5 个入口（主 CLI、MCP、panel、Claude hook、Codex hook）。

### 3.3 宿主写入门禁 / 自动快照

- **DSH 适配器**（`src/hosts/dsh/index.js` 583 行；`anchors.js` 543；`branches.js` 310；`branch-action.js` 373；`command.js` 131；`dsh/cordis.patch.yml`）：DSH 0.3.0-rc.2 的 `apply(ctx, config)` 插件；guard write/edit/apply_patch；同步 final guard；可选 `blockUncoveredWrites` 命名列表（pwsh/bash/workflow/run_code 等；不是 OS sandbox）；host-specific anchors + `creationAnchors` (beat_plan/beat_next) + `leases[]` (5 min TTL，dead PID 可回收，core writer lock)。`/agent-beat preview/branch confirm/adopt` 命令通过真实 Web UI + mock 模型验证；file revert 和 session fork 仍是两个独立 durable commit；branch journal 状态 `prepared/rolled-back/fork-failed/forking/forked/failed`。
- **Claude Code hook**（`src/hosts/claude.js`，`bin/agent-beat-claude-hook.js`）：Write/Edit 共享 gate；`--auto-prepare` 单目标 deterministic operation id 的 pre-snapshot + paired post record/abort；不批准决定、不覆盖 Bash、不自动处理多目标/手工准备。真实 Claude 2.1.327 的 MCP/Skill/hook 隔离 mock 试验记录在 Phase 2/3；real account/model 后置。
- **Codex hook**（`src/hosts/codex.js`，`bin/agent-beat-codex-hook.js`）：只覆盖 PreToolUse `apply_patch`（Add/Update/Delete/Move 两端 target，all-target gate，显式 deny JSON）；不 prepare/record，不覆盖 Bash。真实 Codex 0.177.4 + mock Responses 已测 add/delete/move/mixed、允许 add、missing-ledger fail closed；`--dangerously-bypass-hook-trust` 仅测试用。

### 3.4 对话回退 / 通用配对 / 真实 CLI 适配（Phase 4–5）

- `src/hosts/conversation-rollback.js`（373 行）：15 个宿主 profile（id/name/supports/surfaces/versionGates/note），4 个模式：`fork-at-anchor`、`rewind-at-anchor`、`fork-latest`、`continue-brief`。`auto` 顺序 fork-at-anchor > rewind-at-anchor > continue-brief；fork-latest 只能显式且边界为最后一条。`getConversationSurfaceSupport(host,{surface,hostVersion})` 做 surface 门控 + 可选版本 gate；Kiro IDE fork-at-anchor <1.4.215 被移除；未知 surface fail closed；`parseHostVersion/compareHostVersions`。宿主能力由 2026-12-15 官方文档采样，`docs/host-conversation-rollback-matrix.md` 有完整表。当前声明：fork-at-anchor `dsh,claude-code,antigravity,kiro`；rewind-at-anchor `claude-code,gemini-cli,antigravity,opencode,cline,roo-code`；fork-latest `claude-code,codex-cli,antigravity,opencode`；所有 15 有 continue-brief 兜底。
- **真实 CLI 实证**：`cli-fork-adapters.js` 提供 Claude Code（`--resume <id> --fork-session` / JSON `session_id`）、Codex CLI（`exec fork --json ... <thread> <prompt>` / JSONL `thread.started.thread_id`）、OpenCode（`run --format json --session <id> --fork` / JSONL `sessionID`）的 builder/parser。`SESSION-EVIDENCE` 模块（`session-evidence.js`）做 child 存在证据：Claude 扫 config 下 `<id>.jsonl`；Codex 检查 rollout `session_meta` 的 id/forked_from_id；OpenCode 检查 parsed export `info.id`/messages。**Claude/Codex/OpenCode 的 `--version` 与 fork-latest 均真 CLI + 本地 mock 模型验证；只是 fork-latest，不是 UI `/rewind` 或 per-message fork**。
- **配对与恢复**：`paired-rollback.js` 的 `planPairedRollback` = 真实 core `previewRevert` + conversation plan（只读）；`executePairedRollbackSimulation` = confirm gate → 真实 `reviewRevert` 文件交易 → 模拟 conversation。`paired-rollback-cli.js` 的 `executePairedRollbackCli` 用真实 CLI 替代模拟步骤。
- **Journal**：`.agent-beat/host/paired-rollback.json` 只存 ids/状态/边界/版本/错误码，不存对话原文/文件字节；core writer lock + temp+rename；状态 `prepared → files-reverted → conversation-pending → completed` / `conversation-failed` (可重试) / `failed`；`adopted` 字段；`resumePairedRollbackSimulation` 从 ledger committed revert 事务对账并只重试对话；`beginPairedRollbackConversation`/`adoptPairedRollbackConversation` 处理 ambiguous side effect（adopt 同 child 幂等，child==source 拒绝）。读取/状态校验代码 `validateRecord` 要求记录字段齐全（含新增的 `surface`,`hostVersion`,`adopted`）。
- **E2E 脚本**：`verify-claude-conversation.js`、`verify-codex-conversation.js`、`verify-claude-paired-rollback.js`、`verify-codex-paired-rollback.js`、`verify-opencode-paired-rollback.js`、helper `verify-paired-crash-child.js`（支持 self-SIGKILL 或 external mode）。最近结果：
  - Claude 2.1.327：成功 14 + 结果丢失 adopt 8 + 自终止 9 + 父进程外部 `child.kill()` 11 = **42 全 true**。
  - Codex 0.177.4：成功 15 + 结果丢失 8 + 自终止 9 = **32 全 true**。
  - OpenCode 1.19.6：成功 17 + adopt 7 + 崩溃 8 = **32 全 true**。
  - 均 mock 模型、无真实账号；`lock.test.js` 11/11 通过（锁超时/stale/live child 过期心跳/child 终止后回收），未改核心锁。
- **本地探测**：`scripts/conversation-host-probes.js` 支持 `CLAUDE_BIN`（2.1.327）、`CODEX_BIN`（0.177.4）、`OPENCODE_BIN`（1.19.6）、`GEMINI_BIN`（0.73.0，经 Node 跑 bundle）。Gemini 0.73.0 help 只观测 resume/session-file/session-id/list-sessions，无 fork/rewind flag；Kiro/Antigravity 本机无 CLI（`kiro-cli` npm 0.0.1 placeholder），未探测。DSH 包在 asar 中，当前 probe 读不到版本。

### 3.5 测试/脚本/文档地图

- 35 个 `test/*.test.js`：core、CLI、MCP、panel、DSH adapter/branch/anchors、Claude/Codex hook、conversation rollback、paired rollback/journal/CLI、session evidence、probes、git metadata guard、migration 等。重点大测试：`test/panel-live.test.js` 927 行、`test/dsh-adapter.test.js` 825、`test/mcp-decisions.test.js` 375、`test/paired-rollback.test.js` 346。
- 41 个 `scripts` 包含可选真宿主/浏览器验证（需 `CLAUDE_BIN`/`CODEX_BIN`/`OPENCODE_BIN`/`GEMINI_BIN`/`DSH_TEST_HOME` 等环境）与内部 fixture；`npm test` **不会自动运行** 这些真实 CLI/浏览器脚本。`verify:package` 会打包安装并以官方 MCP client 连接验证；`verify:panel-ui*` 需要本机 Chrome/Edge。
- 文档：最新 `docs/phase-4e-report.md`、`docs/phase-5-report.md`（功能/证据/边界）；`docs/host-conversation-rollback-matrix.md`（15 宿主 + 官方来源）；`docs/host-paired-rollback.md`（paired/journal/adopt/真实 CLI 证据）；`docs/development-plan.md`；`README.md`；`handoff/NEXT-CONVERSATION.md`；`handoff/dsh/progress.md`（历史追加，很长）。`docs/architecture.md` 是较早分层说明，仍停在 Phase 1–3，不含新模块。

## 4. 当前未完成 / 不应当声称完成

- 真实账号、真实模型、真人确认（用户明确后置）；没有运行真实 API。
- Antigravity、Kiro、Gemini 的真实适配器；Gemini 只做了 help/version 探测；Kiro/Antigravity 本机无 CLI。
- Claude/VS Code 的 fork-at-anchor、交互 `/rewind`；OpenCode `/undo`/交互 Revert；任何 UI 级验证。
- 外部父进程终止只做了 Claude；Codex/OpenCode 只有自终止 SIGKILL/结果丢失；没有真实 OS PID 运维级强杀/断电。
- 真实锁超时清理/故障注入未新增（只是复用 `lock.test.js` 11/11）；child id 的正文/文件级更严格证据仍可加强；Claude parentLinked 未验证（`null`）。
- 版本自动探测结果不自动注入 plan；除 Kiro IDE gate 外其他版本要求仍为文档备注。
- 所有 `docs`/`handoff` 内嵌的阶段性数字是历史快照，文档存在漂移（见 F12）；本轮审查未改功能代码。

## 5. 代码审查首次候选问题（先列举）

审查方法：全文件行数/目录清点；import graph/Tarjan 环检测；排除 import/注释后的 5 行 hash 重复块扫描（src 全量，另加 scripts）；读取热点模块；`node --test --experimental-test-coverage`；针对可疑行为用临时夹具复现。无代码改动。

| ID | 初判级别 | 位置 | 初次判断 |
|---|---|---|---|
| F1 | 中 | `src/hosts/dsh/anchors.js:143-303`、`src/hosts/dsh/branches.js:113-211`、`src/hosts/paired-rollback-journal.js:104-158` | DSH 两个 JSON 状态文件的 `loadFile/insideRoot/ensureDirectory/writeFileAtomic` 近乎复制；paired journal 又复制原子写/目录安全模式。原子写/路径安全检查漂移风险。 |
| F2 | 中 | `src/hosts/paired-rollback.js:114-190`、`src/hosts/paired-rollback-cli.js:69-152` | 两个执行器重复了 confirm→beginPairedRollback→reviewRevert→失败标记→markFiles 整段流水，只有对话步骤不同。 |
| F3 | 低 | `src/hosts/paired-rollback-journal.js:65,68,191,194` | 模式/策略白名单硬编码数组重复（且与 `CONVERSATION_ROLLBACK_MODES` 的枚举分开维护），易漂移。 |
| F4 | 低 | `src/hosts/claude.js:17-27`、`src/hosts/codex.js:14-24`、`src/hosts/dsh/index.js:71-81` | `safeCode`/`reasonText`（以及 `normalizedScope` 两处）复制粘贴；安全文案白名单逻辑可能漂移。 |
| F5 | 低 | `src/mcp/main.js:20-45`、`src/panel/main.js:6-50` | `--root/--root=` 解析循环复制；两入口手动手写。`--` 对 panel 支持不同，已有轻微语义差异。 |
| F6 | 低 | `src/mcp/service.js:35-44,142`、`src/panel/state.js:13-20,85` | `draftView`、auto 状态投影重复；MCP 与 panel 的 JSON 可能出现字段差异。 |
| F7 | 中（若存在旧 journal） | `src/hosts/paired-rollback-journal.js:20-26,54-84` | `SCHEMA_VERSION` 仍为 1，但 `RECORD_KEYS` 新增 `hostVersion`/`adopted` 且严格要求全部字段；Phase 4C/4D 格式的旧 journal 可能被直接判 corrupt。 |
| F8 | 低 | `src/hosts/paired-rollback-journal.js:122-139,169-172` | 读日志 `readPairedRollbacks` → `loadJournal` 调 `ensureJournalDir`，可能读操作会创建 `.agent-beat/host` 目录（有副作用）。 |
| F9 | 中/低 | `src/hosts/session-evidence.js:42-50` | `verifyClaudeSessionFile` 仅以 `endsWith(sessionId + '.jsonl')` 找文件，不校验 path 分隔/正文行；空文件或 `xabc.jsonl` 可能被当成 session 证据。 |
| F10 | 低 | `src/hosts/conversation-rollback.js:176-197` | `hostVersion` 只有带 `versionGates` 的宿主才解析/拒绝无效值；无 gate 宿主（如 Claude）会把 `not-a-version` 原样回显。 |
| F11 | 中（结构） | `src/hosts/dsh/index.js:103-565`（createHostAdapter 约 460 行）、`src/cli/main.js:184-504`（runCommand 约 320 行）、`src/panel/server.js:177-463`、`src/panel/app.js` 992 行、`src/mcp/service.js` 589 行、`src/core/schema.js` 645 行 | 多个单函数/单文件体量大，职责集中；修改容易牵一发动全身。属可维护性热点，不等于现有 bug。 |
| F12 | 中（交接） | `README.md:64,279`、`handoff/NEXT-CONVERSATION.md:18`、`docs/architecture.md`（56 行） | 文档存在过期陈述：README 仍说“native conversation branching 未验证/仅 DSH host enforcement”，NEXT 仍标 Phase 4E“进行中”，architecture 无 Phase 4/5 模块；文档行极长（NEXT 最长行 5491 字符、progress 4500）。新接手者易误判现状。 |
| F13 | 低（测试维护） | `scripts/verify-dsh-*.js` 9 份、`scripts/verify-{claude,codex,opencode}*.js` 等 | 测试/验证脚本大量复制 mock server、SSE/SSE helper、子进程等待、check 汇总；5 行 hash 扫描至少 80 组（只取前 80），多数在 scripts。测试逻辑重复。 |
| F14 | 低（清理候选） | 见下 | 24 个导出符号没有在自己文件外的文本引用；有些是合理公共 API/宿主注入（如 `inject`），不能一删了之。 |

## 6. 二次核对（逐条重读/复现后的结论）

| ID | 复核方法 | 复核结果 | 级别/建议 |
|---|---|---|---|
| F1 | W=10 重复块扫描：src 只有 2 组 ≥10 行，其中一组正是 anchors↔branches；逐行对照 `loadFile/ensureDirectory/writeFileAtomic`；检查差异只在错误文案/文件路径/missingOk 文案 | **确认**。shared safety 逻辑（路径解析、symlink、目录创建、fsync+rename、同一 writer lock 断言）大量重复；没有发现行为冲突，但 3 处安全路径需要同步维护。 | 中，后续抽 `core/private-json-store.js`（或 `hostStateFile`）共用；在抽前不要改安全策略。 |
| F2 | 并排读两个函数，从 confirm 到 markFiles 对照；两者 tests 皆过，后一步一个模拟、一个真实 CLI | **确认**。这不是误报；是 `planPairedRollback` 两种执行模式的流程复制。没有立即 bug，但文件回退/错误映射修复必须改两处。 | 中，可抽 `commitPairedFileRevert`（入 plan、confirm、journal、reviewRevert 返回 record+fileResult），或一个策略参数。 |
| F3 | `Select-String` 找字面量；对照 `CONVERSATION_ROLLBACK_MODES` | **确认**（4 处数组）。当前枚举一致。无测试覆盖“新增模式忘记 journal”的场景。 | 低，直接从 `conversation-rollback.js` 引 `CONVERSATION_ROLLBACK_MODES` 构造 Set。 |
| F4 | 三文件逐行相同 block（W=5 重复扫描 + 源码）；`safeCode` 3x、`reasonText` 3x | **确认**。只影响文案/错误码一致性，不影响当前运行；DSH 的 denial 仍需要自己的包装。 | 低，抽 `src/hosts/host-errors.js`（至少 safeCode/reasonText/normalizedScope）。 |
| F5 | W=10 扫描的首个源码重复组；逐段对比 | **确认**。MCP 的 parseServeArgs 与 panel 的 parsePanelArgs 复制了 root 部分；panel 多 scope，MCP 支持 `--`。无现有测试失败。 | 低，可抽 `parseRootOption`，但两入口语义不同要保留 `--`/scope 差异。 |
| F6 | 源码对照 `draftView`/auto 两段完全同构；W=5 扫描命中 | **确认**。如今两处一致，但任何字段增加需双方同步；不是误报。 | 低，可把纯投影放 `src/core/views.js` 或共享 helper；注意 MCP 输出白名单是安全边界，抽时别扩大字段。 |
| F7 | 构造 Phase4C/4D 形状（无 `hostVersion`/`adopted`）的 `schemaVersion:1` 记录，`readPairedRollbacks` 实测抛 **PAIRED_ROLLBACK_JOURNAL_CORRUPT**；工作区无 `.agent-beat` 真实 journal | **确认存在格式升级兼容问题**；影响限于之前版本写过的 journal。当前 repo 没有实际旧 journal，未造成现网/测试失败。 | 中（对升级者）：bump `schemaVersion`+迁移，或旧记录缺 `hostVersion`/`adopted` 时按旧值补默认（hostVersion=null, adopted=false），并加 legacy 测试。 |
| F8 | 临时 initLedger 后调用 `readPairedRollbacks`：`.agent-beat/host` 从不存在变存在（`{before:false,after:true}`） | **确认**。读取接口有文件系统副作用，可能让“只读检查/预览”意外创建 host 目录。 | 低，`loadJournal` 读时不要 `ensureJournalDir`，只在写路径建。 |
| F9 | 临时 config 中仅放空 `xabc.jsonl` 调 `verifyClaudeSessionFile({configDir,sessionId:'abc'})`：返回 `{ok:true,bytes:0,lineCount:0,relativePath:'xabc.jsonl'}` | **确认**。目前只在 e2e 里用作辅助检查，没有进入 adopt 授权门；但 evidence 工具可能被未来调用者当真。 | 中/低，改精确文件名（basename===`${id}.jsonl`）、要求 `lineCount>0`、最好校验 JSONL 首行/记录含 sessionId；同时加反例测试。 |
| F10 | 运行 `planConversationRollback('claude-code',{surface:'cli',hostVersion:'not-a-version'})`，得到 `hostVersion:'not-a-version'`；Kiro 同参数抛 `INVALID_INPUT` | **确认**参数校验不一致。当前只有 Kiro gate 依赖版本，无实际错误决策。 | 低，所有 host 同一入口校验或明确文档“只有 gated 宿主解析”。 |
| F11 | 用函数边界/文件行数复核：dsh index createHostAdapter 103→565，CLI runCommand 184→504，app.js 992 行；coverage：`main.js`59.06%、`paired-rollback-cli.js`63.16%、`dsh/command.js`72.52% 等 | **确认结构热点**；但不是功能缺陷，不赞成“重写成屎山/new framework”这种大改；应保持测试后用抽取小步走。 | 中（长期维护）；先抽共享 helper，再按改动触碰逐步拆，不急于大规模重构。 |
| F12 | 重新读 README :64/:279、NEXT :18、architecture 全文；对照 phase4e/5 报告 | **确认文档漂移**。README 已有 Phase4/5 新段落，但旧段落未同步；NEXT 的“Phase 4E 结论（进行中）”与已完成的报告矛盾；architecture 未列新增模块。文档是主要交接入口，风险中。 | 中；建议先用本报告 0 节和新 Phase 报告做入口，后续统一状态词和链接（不要全量重写历史）。 |
| F13 | W=5 扫描 + 逐文件看：9 个 DSH verify 重复 SSE/mocks；Claude/Codex/OpenCode harness 重复 server 启动、runChild、检查汇总；前 80 行扫描只是快照 | **确认测试脚本重复**。这有利于各脚本独立运行但维护成本高；不是生产代码缺陷，本轮不建议大统一而破坏“各脚本独立”。 | 低；可在新改动时提 `scripts/lib/host-harness.js`，先保留旧脚本可运行。 |
| F14 | 扫描 export 名字在 src/bin/scripts/test 的引用（非自身文件）列出 24 个；逐一看用途：`inject` 是 DSH 插件 loader 需要的导出（不能删）；`createHostAdapter` 可能是 API；`ACTIONS/DOMAINS/...` 是 public-ish constants | **部分确认/降级**。是“未见外部使用的导出”而非明确死代码；不能机械删，至少公共 API 要确认。 | 低，后续 lint/逐项确认才清理。 |

### 二次核对后的总体判断

1. **没有发现会立刻破坏主流程的高危缺陷**：当前 255 测试、package/MCP 验证通过，核心回退测试与 journal/adopt 状态机一致。
2. **可交接，但不建议直接继续大规模扩展而不先处理低成本债务**：优先 F7（journal 兼容）、F8/F9（读取副作用/证据误接受）、F2/F1（执行/状态文件重复）以及 F12（文档）中与本轮要动的代码直接相关的部分。
3. **“屎山”判断要克制**：核心代码有清楚边界、错误码、注释与测试；更像是长期快速迭代留下的重复和文档堆积，而不是无结构代码。不要整库重写；按测试保护的小重构更合适。

## 7. 建议的下一步（供新对话选择）

1. 先确认上表低风险修复是否要做：F7 legacy journal 兼容 → F8 read-only → F9 evidence strictness → F10 hostVersion validation。它们改动小、可加回归测试。
2. 若继续功能：Antigravity/Kiro 真实适配器或 Gemini 真实 e2e（均为 mock model）、Codex/OpenCode 父进程外部终止场景、真实锁超时/断电故障注入、UI fork/rewind 的可行性探索。
3. 重构顺序（只有确定继续开发才做）：抽取私有 JSON store/atomic write → 抽 paired file-revert helper → host error helpers → 视图/参数 helper → 最后再评估大函数拆分。每一步都重跑 255+ 测试。
4. 不要把现有文档中的旧计数当作当前基线：以本报告 `npm test 255/255`、`check 134 JS`、`pack 111`、`worktree 20 modified + 89 untracked` 为准；验证后如有变更需更新。
5. 真实账号/模型/真人确认继续后置；任何 e2e 用 mock 模型必须如实标注；不要提交/推送/打 tag，除非用户明确要求。
