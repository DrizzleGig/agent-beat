# Phase 5 接手跟进报告：小修复、小重构与外部终止覆盖

日期：2026-12-15。真实账号、真实模型、真人确认继续后置；本轮不提交、不推送、不打 tag，只动 `D:\Agent\agent-beat`。

## 接手基线

- `npm run git-metadata:check`：`ok:true`、`missing:[]`；HEAD `9cc84b1`。
- `npm test`：**255/255**；`npm run check`：**134 个 JavaScript 文件**（仅语法检查）。
- `git status --short`：**20 modified + 89 untracked 条目（默认折叠显示）、0 staged**；全部未提交。接手前的现场未做任何 reset/clean/覆盖。

## 1. 代码审查小修复（F7–F10，含 F3）

- **F7 legacy journal 兼容**：`paired-rollback-journal.js` 的 `validateRecord` 对 schemaVersion 1 的旧记录补默认值 `surface:null`、`hostVersion:null`、`adopted:false` 后再做严格字段校验；未知字段或缺少其他核心字段仍判 `PAIRED_ROLLBACK_JOURNAL_CORRUPT`。这样 Phase 4C/4D 写过的日志不会升级即损坏，新写入的记录仍带完整字段。
- **F8 读取无副作用**：journal 读取路径不再调用 `ensureJournalDir`；目录缺失时直接返回空日志，不创建 `.agent-beat/host`。只有写路径调用 `ensurePrivateDirectory(..., {create:true})`。回归测试断言 `readPairedRollbacks`/`getPairedRollback` 前后 host 目录都不存在。
- **F9 Claude 会话证据严格化**：`verifyClaudeSessionFile` 现在要求 basename 精确等于 `<sessionId>.jsonl`（不再接受 `xabc.jsonl` 之类后缀命中）、文件非空、每个非空行是 JSON 对象、且至少一条记录的 `sessionId` 与参数一致；空文件、坏 JSON、错误 sessionId 都返回 `SESSION_EVIDENCE_INVALID`。真实 Claude Code 2.1.327 + mock 端点的 paired e2e（含成功、丢失结果、自终止、父进程外部终止四个 fixture）在新校验下仍为 42/42 全 true。
- **F10 hostVersion 统一校验**：`getConversationSurfaceSupport` 对所有宿主解析并校验 `hostVersion`，不再只对带 `versionGates` 的宿主生效；Claude 等非门控宿主传 `not-a-version` 现在也抛 `INVALID_INPUT`，合法值仍规范化回显（如 `Claude Code 2.1.327` → `2.1.327`）。
- **F3 模式白名单去重**：journal 的 mode/strategy 校验改为从 `CONVERSATION_ROLLBACK_MODES` 派生，不再和维护在 `conversation-rollback.js` 的枚举分开硬编码。

新增/扩展测试：`test/paired-rollback.test.js`（legacy journal + 只读无副作用，1 项）、`test/session-evidence.test.js`（精确文件名与反例）、`test/conversation-rollback.test.js`（非门控宿主 hostVersion 校验）。全量由 255 增至 **256 项**。

## 2. 小重构（F1/F2/F4）

- **F1 私有 JSON store**：新增 `src/hosts/private-json-store.js`，统一目录链检查/创建、root 边界判断、符号链接/联接点拒绝、只读不建目录、临时文件 + fsync + lock.assertOwned 后 rename 与临时文件清理。`dsh/anchors.js`、`dsh/branches.js`、`paired-rollback-journal.js` 改用它；读取路径保留各自 `DSH_ANCHOR_CORRUPT` / `DSH_BRANCH_CORRUPT` / `UNSAFE_PATH` 错误码，写入路径保持 `UNSAFE_PATH`。读路径不会创建状态目录。
- **F2 配对文件回退 helper**：`paired-rollback.js` 新增并导出 `commitPairedFileRevert`，合并 `beginPairedRollback` → `reviewRevert` → 失败标记 → `markPairedRollbackFiles` 的重复流程；`executePairedRollbackSimulation` 与 `executePairedRollbackCli` 共用它，对话步骤仍是各自负责（模拟 vs 真实 CLI）。
- **F4 host error helpers**：新增 `src/hosts/host-errors.js`，共享 `safeCode` / `reasonText` / `normalizedScope`；Claude、Codex、DSH 适配器改为引用；`claude.js`/`codex.js` 原有 re-export 保留，hook bin 不受影响。

未在本轮做的审查项：F5（入口 `--root` 解析）、F6（视图投影）、F11（大函数拆分）、F12 的其余历史文档漂移、F13/F14。

## 3. 功能：Codex / OpenCode 外部父进程终止后的 adopt 覆盖

此前只有 Claude paired e2e 有“父进程按 PID 外部终止子进程 → journal 保持 `conversation-pending` → 外部 child 证据 → adopt → completed”的第四 fixture。本轮在下列两份脚本中补齐同一场景（复用 `scripts/verify-paired-crash-child.js` 的 `AGENT_BEAT_PAIRED_CRASH_MODE=external`）：

- `scripts/verify-codex-paired-rollback.js`：第四 fixture 用真实 Codex CLI 建立 source thread → 子进程执行真实 `codex exec fork` 并写盘捕获输出后打印 `READY_FOR_EXTERNAL_KILL` → 父进程 `child.kill()`（本机 `SIGTERM`）→ 读取 pending journal、从捕获输出解析真实 child、用 `verifyCodexSessionFile({codexHome, sessionId, parentSessionId})` 校验 `session_meta` 与 `forked_from_id` → adopt → 复核 ledger revision/source 文件不变、resume 返回 `already:true`。新增 **11 项 `externalKillChecks`**。
- `scripts/verify-opencode-paired-rollback.js`：第四 fixture 同样以真实 OpenCode CLI fork、捕获输出、父进程终止后 adopt；child 证据使用 `opencode export <child>` + `verifyOpenCodeSessionExport`，并核对 source 导出前后一致。新增 **11 项 `externalKillChecks`**。

本机实测（均为真实 CLI + 本地 mock 模型端点，隔离 HOME/config，无真实账号/模型/真人）：

| 宿主 / CLI 版本 | 成功 | 结果丢失 adopt | 自终止 SIGKILL crash | 父进程外部终止 adopt | 合计 |
|---|---:|---:|---:|---:|---:|
| Claude Code 2.1.327 | 14 | 8 | 9 | 11 | **42/42 true** |
| Codex CLI 0.177.4 | 15 | 8 | 9 | 11 | **43/43 true** |
| OpenCode 1.19.6 | 17 | 7 | 8 | 11 | **43/43 true** |

边界：`child.kill()` 是父进程对子进程的终止，不是系统断电/重启或运维级 OS PID 强杀；仍未做 POSIX 验证；Claude `parentLinked` 仍为 `null`（其格式无稳定父字段）；OpenCode 仍只验证 CLI `fork-latest`，不是 `/undo`/交互 Revert；Codex/OpenCode 仍不覆盖任意早期锚点回退。

## 4. 验证

- `npm test`：**256/256**（Node 24.22.1）
- `npm run check`：**136 个 JavaScript 文件**
- `npm pack --dry-run --ignore-scripts --json`：**114 文件**；`node scripts/verify-package.js`：`ok:true`、`packageFiles:114`、`dshEntryLoadable:true`
- `npm run git-metadata:check`：`ok:true`；`git diff --check`：通过
- `node scripts/verify-claude-paired-rollback.js`（CLAUDE_BIN，mock Anthropic）：42 项全 true
- `node scripts/verify-codex-paired-rollback.js`（CODEX_BIN，mock Responses）：43 项全 true
- `node scripts/verify-opencode-paired-rollback.js`（OPENCODE_BIN，mock chat-completions）：43 项全 true

## 5. 仍未完成 / 不声称完成

- 真实账号、真实模型、真人确认；真实 API 调用。
- Antigravity、Kiro 真实适配器；Gemini 真实 e2e（仅 help/version 探测，无 fork/rewind 实测）；Gemini/Cline/Roo 等仍为文档矩阵 + 模拟。
- Claude UI `fork-at-anchor`（VS Code per-message fork）、交互 `/rewind`；OpenCode `/undo`/交互 Revert；任何 UI 级验证。
- Codex/OpenCode 现已有父进程外部终止 e2e，但无断电、POSIX、运维级强杀；真实锁故障注入未新增。
- Claude `parentLinked`；版本自动探测结果自动注入 plan；除 Kiro IDE 外其他版本 gate；F5/F6/F11 等剩余维护项；DSH 的 `branch-action` 尚未并入通用 paired 层。
- 本轮全部改动仍未提交、未推送。接手时 `git status --short` 为 20 modified + 89 untracked 折叠条目；完成后为 20 modified + 90 untracked（新增 `docs/phase-5-followup.md` 单独显示；两个新 src 文件位于已折叠的未跟踪 `src/hosts/` 内），0 staged，HEAD 仍为 `9cc84b1`。

## 6. 第二轮追加（同日）：F5/F6 与 hostProbe 注入 plan

- **F5 入口 `--root` 解析**：新增 `src/cli/root-option.js`，MCP `src/mcp/main.js` 与面板 `src/panel/main.js` 共用 `consumeRootOption`；保留 MCP 支持 `--` 而面板只支持 `--scope` 的既有语义。新增 `test/root-option.test.js` 1 项覆盖两种入口、重复/空 root、help 与 `--` 差异。
- **F6 视图投影**：新增 `src/core/views.js`，导出 `changeView` / `draftView` / `autoView`，MCP `service.js` 与面板 `state.js` 共用。投影继续是精确字段白名单（不 spread 输入；`paths` 复制），新增 `test/views.test.js` 1 项验证 secret 字段不泄漏与数组复制。
- **功能：`hostProbe` 注入 plan**：`getConversationSurfaceSupport` / `planConversationRollback` / `simulateConversationRollback` 现在接受可选 `hostProbe` 对象（即 `scripts/conversation-host-probes.js` 产出的 `{ host, surface, version, ... }` 形状）。未显式给 `hostVersion` 时，匹配 host 且 surface 兼容的 probe 版本会被解析并注入计划（例如 Kiro IDE `1.4.214` 自动走 continue-brief + `HOST_VERSION_BELOW_MINIMUM`）；显式 `hostVersion` 优先；host/surface 不匹配抛 `INVALID_INPUT` fail closed；probe 的 `version:null` 不猜测版本。结果新增 `hostVersionSource`（`hostVersion` / `hostProbe` / `null`）。`hostProbe` 透传 `planPairedRollback`、`executePairedRollbackSimulation`、`executePairedRollbackCli` 与模拟对话步骤；解析后的 `hostVersion` 写入 paired journal，resume 继续使用记录中的版本。
- 这是纯数据注入：规划本身不启动子进程、不登录；调用方仍需先自行探测（仓库脚本 `node scripts/conversation-host-probes.js` 或提供同形状对象）。新增 2 项测试（conversation-rollback、paired-rollback）。
- **第二轮最终验证**：`npm test` **260/260**；`npm run check` **140 JS**；`npm pack --dry-run --ignore-scripts --json` **116 文件**；`node scripts/verify-package.js` `ok:true`、`packageFiles:116`、`dshEntryLoadable:true`；`npm run git-metadata:check`、`git diff --check` 通过；三宿主 paired e2e 复跑均 `ok:true`（Claude 42、Codex 43、OpenCode 43 项 checks，仍为真实 CLI + mock 模型）。`git status --short` 为 **20 modified + 94 untracked、0 staged**（新增 `src/cli/root-option.js`、`src/core/views.js`、`test/root-option.test.js`、`test/views.test.js`），HEAD `9cc84b1`，仍未提交/未推送。

## 7. 第三轮追加（同日）：`paired` CLI 检查与显式 adopt

- 新增 `agent-beat paired [--id <rollbackId>] [--json]` 只读日志查看；新增 `agent-beat paired --adopt --id <rollbackId> --child <childSessionId> [--json]` 显式恢复入口，调用既有 `adoptPairedRollbackConversation`，不会重跑文件回退/宿主对话，也不改 ledger revision；同 child 幂等、不同 child 状态冲突、child==source 由 journal 拒绝。
- CLI 参数解析增加 `paired` 的 `id/adopt/child` 标志与布尔 `adopt`；`--child` 未配合 `--adopt`、缺少 `--id`/`--child` 返回 `INVALID_INPUT`（退出码 5），未知 rollback id 返回 `PAIRED_ROLLBACK_NOT_FOUND`（退出码 3）。新增 `test/paired-cli-command.test.js` 1 项。
- **第三轮验证**：`npm test` **261/261**（新增 1 项 CLI 测试）；`npm run check` **141 JS**；`npm pack --dry-run` **116 文件**；`node scripts/verify-package.js` `ok:true`、`packageFiles:116`、`dshEntryLoadable:true`；`git-metadata:check`、`git diff --check` 通过；`git status --short` 为 **20 modified + 95 untracked、0 staged**（新增 `test/paired-cli-command.test.js`），HEAD `9cc84b1`。三宿主 paired e2e 上一轮已复跑全 true（本轮只改 CLI 包装与文档，未改执行路径）。

## 8. 第四轮追加（同日）：conversation-probes 进入可发布包

- 将 `scripts/conversation-host-probes.js` 的宿主探测解析与 `probeLocalConversationHosts` 迁入 [conversation-probes.js](src/hosts/conversation-probes.js)，并新增 package export `./conversation-probes`；脚本保留为薄包装并 re-export 全部解析器，兼容仓库内旧命令和现有测试。
- `test/conversation-probes.test.js` 增加 1 项：确认脚本包装与 package 源模块导出同一函数；`test/package.test.js` 断言 manifest 暴露 `./conversation-probes`。探测仍只读取本地 `--version`/`--help`，不登录、不调用模型、不读凭据。
- **第四轮验证**：`npm test` **262/262**；`npm run check` **142 JS**；`npm pack --dry-run` **117 文件**；`node scripts/verify-package.js` `ok:true`、`packageFiles:117`、`dshEntryLoadable:true`；`git-metadata:check`、`git diff --check` 通过；脚本包装以不存在 CLI 路径运行返回 `ok:true`（5 unavailable），说明入口兼容。`git status --short` 仍为 **20 modified + 95 untracked、0 staged**（新源文件位于已折叠的未跟踪 `src/hosts/` 内），HEAD `9cc84b1`，仍未提交/未推送。

## 9. 第五轮追加（同日）：GitHub/npm 发布前就绪

- 新增 `scripts/release-check.js` 与 `npm run release:check -- [--json]`：离线只读审计 package 元数据（name/version/license/repository/files/engines 等）、git HEAD/分支、工作树修改/未跟踪/暂存数量、remote 配置；**不 commit、不 push、不 tag、不 publish、不联网、不读凭据**。新增 `test/release-check.test.js` 1 项验证干净/脏工作树、remote、repository、files、private 等分支。
- 新增 `docs/release-checklist.md`：记录发布前阻断项与获得用户明确授权后的建议顺序（补 repository → commit → remote/push → tag → npm publish）。当前审计结果 **NOT READY**，阻断项：`MISSING_REPOSITORY`、`WORKTREE_NOT_CLEAN`（20 changed + 182 untracked with `-uall`）、`NO_GIT_REMOTE`；警告：`PRERELEASE_USE_DIST_TAG`、`MISSING_HOMEPAGE/BUGS/AUTHOR`。
- 已通过 `npm view agent-beat version dist-tags --json` 读取公开占位包信息：`0.0.1` 为当前 `latest`；本仓库 `0.1.0-alpha.0` 是 prerelease，建议 `npm publish --tag alpha` 以免意外移动 latest。本轮**未执行** commit/push/tag/publish。
- **第五轮验证**：`npm test` **263/263**；`npm run check` **144 JS**；`npm pack --dry-run` **118 文件**；`node scripts/verify-package.js` `ok:true`、`packageFiles:118`、`dshEntryLoadable:true`；`git-metadata:check`、`git diff --check` 通过；`git status --short` 为 **20 modified + 97 untracked、0 staged**（新增 `docs/release-checklist.md`、`test/release-check.test.js` 等显示条目；`scripts/release-check.js` 位于已折叠的未跟踪 `scripts/` 内），HEAD `9cc84b1`。

## 10. 发布执行结果（2026-12-15）

- 用户授权发布后：新增公开 GitHub 仓库 <https://github.com/DrizzleGig/agent-beat>（默认分支 `main`），远程 `origin` 已配置；本地提交 `dee7e02`（首发布）与 `ddd2609`（npm bin 规范化修复）并推送。
- tag `v0.1.0-alpha.0` 指向 `ddd2609`；GitHub prerelease 已创建：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.1.0-alpha.0>。
- npm 发布：`agent-beat@0.1.0-alpha.0`，官方 registry，显式 `--tag alpha`；`latest` 保持占位 `0.0.1`，`alpha` → `0.1.0-alpha.0`。npm 账号登录由用户浏览器会话完成，未读取/保存 token。
- Registry 安装复核：全新临时目录安装成功，五个 bin 链接存在，安装后的 CLI `--help` 与 `init` 退出 0，`agent-beat/conversation-probes` 与 `agent-beat/conversation` 导入成功。
- 发布后工作树保持干净；`docs/release-checklist.md` 记录完整发布结果。真实账号/模型/真人确认等边界未改变。

## 11. 第六轮 CLI 拆分（已回退）

- 曾把 [src/cli/main.js](src/cli/main.js) 拆为 main/io/commands 三个文件；后续评估认为它没有修复缺陷或性能问题，只是中性可维护性重构，且没有具体维护痛点。按用户标准（收益与成本相当就不做）已回退到拆分前的单文件实现，保留原 CLI 行为。
- 拆分引入的 `src/cli/io.js`、`src/cli/commands.js` 已移除；CLI 相关测试全部通过。

## 12. 第七轮开发（同日，发布后）：paired 提交后真实子进程崩溃恢复测试

- 新增 [test/paired-recovery.test.js](test/paired-recovery.test.js)：独立 Node 子进程先 `beginPairedRollback` 写 prepared 日志，再调用真实 core `reviewRevert(..., fork:true)`，在 `ledger-committed` 阶段（count 2）执行 `process.exit(73)` 终止，模拟“文件交易已提交但 journal 尚未推进”的进程级崩溃窗口。
- 父进程按现有恢复测试做法老化已死亡 worker 的 lock heartbeat，确认 `readLedger` 报 `RECOVERY_REQUIRED`，调用 `recoverProject` 得到 `committed`，然后确认 journal 仍为 `prepared`，调用 `resumePairedRollbackSimulation` 完成对话步骤：日志变为 `completed`、事务 id/revision 对上、账本 revision 不再变化（不重复回退文件），原文件字节恢复、新建文件消失。
- 这是对既有 in-process prepared 窗口测试的独立进程/锁回收集成加固；没有新增生产 API 或修改核心锁。全量 `npm test` 由 263 增至 **264/264**；`npm run check` **147 JS**；`npm pack` 仍 120 文件。

## 13. 第八轮（同日，发布后）：回退中性 CLI 拆分、跨平台 CI 与 POSIX 验证

- 重新评估 CLI 拆分：没有修复缺陷，也没有性能收益，只带来中性的可维护性收益；按用户标准已回退 `src/cli/main.js` 到单文件实现并移除 `src/cli/io.js`、`src/cli/commands.js`。264/264 测试、145 JS 语法检查通过。
- 新增 [.github/workflows/ci.yml](.github/workflows/ci.yml)：在 `windows-latest` 和 `ubuntu-latest` 上分别以 Node 20、24 运行 `npm ci`、`npm run check`、`npm test`，并在 windows-latest/Node 24 上运行 `npm run verify:package`。
- GitHub Actions run `49528994062`（head `aa6cabb`）**成功**：四个矩阵任务全部 success，包含 `ubuntu-latest` 的 Node 20 与 Node 24 全量 264 项测试。开发计划中 POSIX 验证项据此勾选。
- Node 20 的测试运行成功；CI 仅提示 actions runner 对 Node 20 action runtime 的弃用告警（不影响测试结果）。真实账号/模型/人工作业与作者三项真实任务体验验收仍是人工边界。

## 14. 稳定版 0.1.0 发布（2026-12-15）

- `package.json` / `package-lock.json` 提升到 `0.1.0`；README 改为当前稳定版安装说明（`npm install -g agent-beat`）。
- 发布前最终验证：`npm test` **264/264**；`npm run check` **145 JS**；`npm pack --dry-run` **118 文件**；`verify:package` `ok:true`/`packageFiles:118`/`dshEntryLoadable:true`；GitHub Actions release commit 的 Windows/Ubuntu × Node 20/24 全部 success。
- 提交 `09192c9 release: v0.1.0`（GitHub main 同步）；tag `v0.1.0` → `09192c9`；GitHub 正式 release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.1.0>。
- npm 发布：`agent-beat@0.1.0` 到官方 registry，`--tag latest`；发布后 `latest: 0.1.0`、`alpha: 0.1.0-alpha.0`。npm 的 Security Key 2FA 由用户在 Edge 窗口完成（第一次授权链接过期，重新发起后成功）。
- Registry 复验：全新临时目录 + fresh cache 安装成功，5 个 bin 齐全，CLI `--help` / `init` 退出 0，`agent-beat/conversation-probes` 导入成功。
- 开发计划中代码级 POSIX 检查项已勾选；剩余需人工的“作者三项真实任务体验验收”与真实账号/模型/真人确认继续明确后置。详细发布记录见 `docs/release-checklist.md`。

## 15. 评审后修复（同日，0.1.0 发布后）：null 状态 fail-open 与 stale claim

- **F-01 私有状态 `null` 误判为缺失**：`readPrivateJson` 改为返回 `{found, data}` 契约；anchors/branches/journal 仅在 `found:false` 时使用空结构，JSON 字面量 `null` 会进入各自的 validator 并按 `DSH_ANCHOR_CORRUPT` / `DSH_BRANCH_CORRUPT` / `PAIRED_ROLLBACK_JOURNAL_CORRUPT` 失败关闭。新增 [test/private-json-store.test.js](test/private-json-store.test.js) 回归测试。
- **F-02 stale-lock recovery claim 残留**：`src/core/lock.js` 在创建 recovery claim 遇到 EEXIST 时，只清理 mtime 已超过同一 `staleMs` 的过期 claim 并重试一次；新鲜 claim 仍会阻止抢占。新增 `test/lock.test.js` 用例验证“过期 claim 可回收、新鲜 claim 仍阻塞”。
- **F-03（prepared 且没有 committed revert transaction 的重试/放弃语义）** 留作单独状态机/CLI 设计，不在本次 bugfix 中仓促决定。
- 验证：`npm test` **266/266**；`npm run check` **146 JS**；`npm pack --dry-run` **118 文件**；`verify:package` 通过。该提交位于已发布 `0.1.0` 之后，尚未提升版本或重新发布。

## 16. 0.1.1 补丁发布（2026-12-15）

- 发布 `903c339 release: v0.1.1`；tag `v0.1.1`；npm `latest` → `0.1.1`（`alpha` 保持 `0.1.0-alpha.0`）。包含上节 F-01/F-02 修复；提交经 GitHub API 推送，npm 发布经用户在 Edge 的 Security Key 2FA 确认。

## 17. 0.2.0 开发中（2026-12-15）

- **恢复语义 F-03**：`abandonPairedRollback` 仅允许放弃 `prepared`/`failed` 且 ledger 无对应 committed revert transaction 的记录；删除该记录后可安全重试同一确定性操作编号。CLI 新增 `paired --abandon --id <rollbackId>`，列出 prepared/failed 记录时给出提示。新增 journal/CLI 回归测试。
- **DSH fork 决定创建锚点**：`executeDshBranch` 在 core revert transaction 确认后，用源锚点 session/eventSeq/tool/callId 为 `forkDecisionId` 记录 `creationAnchors`，补足 fork 决定没有 `beat_plan` 调用来源的缺口；`test/dsh-branch.test.js` 增加断言。
- 当前工作树验证：`npm test` **268/268**、`npm run check` **146 JS**、pack 118、verify-package ok。其余 0.2.0 项仍待继续。

## 18. 0.2.0 开发中：面板可视化选项与差分编辑

- `src/panel/live.html` 新增“可视化选项与差分编辑”区域：标题/问题/类型输入、选项行（id、标签、动作、推荐、保持现状、理由）及每个选项的差分行（实体、键、from、to、证据 id），可添加/移除选项与差分；“从 JSON 载入”“应用到 JSON”在表单与既有 JSON 之间转换。
- `src/panel/app.js` 新增可视化表单构建/校验/合并逻辑：非保持现状选项要求至少一条差分，选项 id 不变时保留原 JSON 中其他字段（costs/outcomes 等）；应用后仍走既有“创建决定”确认短语与服务器校验，不绕过任何权限边界。
- `src/panel/app.css` 增加可视化编辑器样式。既有 `verify:panel-ui` 与 `verify:panel-ui-writes` 浏览器检查通过；全量 268/268 测试、146 JS、pack/verify-package 通过。

## 19. 0.2.0 开发中：按创建锚点直接分支

- `previewDshBranch` 在决定没有写锚点时回退到 `creationAnchors`（`anchorSource: 'creation'`、`artifactId: null`）；有写锚点时保持原校验路径（stale/conflict 规则不变）。
- DSH branch journal 允许 `artifactId: null`（来自创建锚点的分支没有写入产物）；branch-action 仍以创建锚点为源事件校验/分叉，并为 fork 决定记录自身创建锚点；命令预览文本标注创建锚点来源。
- 新增 dsh-branch 测试：选择无文件变化的已提交决定、记录 creation anchor 后可 preview 且可实际执行 DSH branch，验证 forkCalls、branch.artifactId=null 与 fork 创建锚点。全量 **269/269**、146 JS、pack/verify-package 通过。

## 20. 0.2.0 收束：DSH paired 适配、维护债评估

- 新增 package export `./dsh/paired`（`src/hosts/dsh/paired-host.js`）：`executePairedRollbackDsh` / `adoptPairedRollbackDsh` 把 DSH host branch-action 的 live ctx 执行/认领结果适配成通用 paired 结果契约（host、applied/fileApplied、rollbackId、journalStatus、conversation.sourceSessionId/childSessionId 等）。DSH 仍需要宿主 live ctx 并使用自身 anchors/branches journal；共享的 conversation contract/路由保持既有边界，不伪造宿主无关的 ctx 队列。
- 维护债评估：公共导出审计得到一批导出名，但多数属于 package API/DSH bundle 入口或为后续扩展保留，未做破坏性删除；F11 的大型函数拆分按此前结论不做纯外观/中性大改，保留为后续有具体维护痛点时再拆；F13 的可选宿主验证脚本保持独立，不把其 harness 强行合并进 core；新增功能均补回归测试（当前 **270/270**、147 JS、pack 119）。
- 0.2.0 将包含：0.1.1 的评审修复、paired abandon 恢复语义、DSH fork 创建锚点与 creation-anchor 分支、DSH paired 结果适配、面板可视化选项/差分编辑。

## 21. 0.2.0 发布（2026-12-15）

- 发布提交 `b93ab89 release: v0.2.0`；tag `v0.2.0`；GitHub release 已创建；npm `latest` → `0.2.0`（`alpha` 保持 `0.1.0-alpha.0`）。发布说明：评审修复、paired abandon、DSH fork/creation anchor/paired adapter、面板可视化编辑。
- 发布前验证：**270/270** 测试、**147** JS 语法检查、**119** 文件 pack、`verify:package` 通过、`git diff --check` 通过。
