# agent-beat · Phase 4B：文件回退 + 对话回退统一配对（预览与模拟执行）

> 本页保留各阶段的接口与实测记录。1.0.0 会核验宿主记录、消息边界和分叉事务。操作前请看[改选和对话恢复](execution-and-results.md#conversation-recovery)，尤其是响应丢失时的认领条件。

2026-12-15 晚。前置：[Phase 4A 主流 Agent 对话回退矩阵](host-conversation-rollback-matrix.md)、[conversation-rollback.js](../src/hosts/conversation-rollback.js)。本阶段把 core 的**真实文件/事实回退**与 15 个宿主的**对话回退契约**放到同一份计划和一次受控执行里，明确“谁先做、不能做时怎么拒绝、做完文件后宿主步骤失败时留下什么状态”。真实账号、模型、真人确认后置；本轮不增加任何真实宿主 API 调用。

## 1. 实现

新增 [paired-rollback.js](../src/hosts/paired-rollback.js)（导出 `./paired-rollback`）：

### `planPairedRollback(root, {host, decisionId, session, atMessageId, strategy='auto'})`

只读联合预览，不改文件、账本、会话或 anchors：

1. 调 core `previewRevert(root, {id: decisionId, fork: true})`，得到真实的文件、事实、义务、受影响决定、Git 暂存区摘要、`revision`、`ledgerHash`、`planHash`、`forkId`；
2. 调 `planConversationRollback(host, {session, atMessageId, strategy})`，按宿主能力选 `fork-at-anchor` / `rewind-at-anchor` / `continue-brief`；
3. 返回 `previewOnly:true`、`applied:false`、`requiresConfirmation:true` 的单份计划：
   - `file`：core 计划（文件影响、事实、待办、决定）
   - `forkDecisionId`、`planHash`、`revision`
   - `conversation`：模式、边界、是否保留原会话、是否必须开新会话、fallback 警告
   - `steps`：先 `files`（有确认要求），再 `conversation`（rewind → `rewind-in-place`；其余 → `new-conversation`）
   - `warnings`（如 `HOST_FORK_IS_LATEST_ONLY`、`NEW_CONVERSATION_WITH_BRIEF`）
4. 宿主无法执行请求的对话模式时返回 `ok:false`、`code:'CONVERSATION_MODE_UNSUPPORTED'`、`steps:[]`、`applied:false`，同时保留只读文件计划供显示；不写入任何状态。若文件漂移/证据变化，core 的 `ARTIFACT_DRIFT` 等安全错误直接抛出，不返回可执行联合计划；缺失消息边界则 `CONVERSATION_BOUNDARY_NOT_FOUND`。

### `executePairedRollbackSimulation(root, {host, decisionId, session, atMessageId, strategy, confirm, brief, confirmedBy})`

**仅在本地测试/受控 CLI 通道使用**。`confirm(plan)` 是人工门；没返回 `true` 时 `applied:false, canceled:true`，账本和文件不变。确认后：

1. 调真实 core `reviewRevert(root, {id, fork:true, expectedRevision: plan.revision, expectedHash: plan.planHash}, ...)`，走 core 的快照、漂移、写前验证、写锁、事务和故障恢复；成功后得到 transaction id、`forkId` 和新 revision。
2. 若对话模式是 `continue-brief` 且没给 brief，自动调用 core `resumeContext(root,{id:forkDecisionId})` 生成便携上下文。
3. 调 `simulateConversationRollback(host, ...)` 模拟宿主的 fork / rewind / brief；**绝不调用真实宿主**。返回 `conversation.resultSession` 及边界。
4. 对话步骤失败/抛错时返回明确的“文件已完成、对话未完成”状态：`ok:false`、`applied:false`、`fileApplied:true`、`fileReverted:true`、`forkDecisionId`、新 `revision`、`code` 及 `conversationError`。调用方可以只重试对话步骤，**不能再次回退文件**。目前没有跨进程持久化联合日志（这是下一步真实接作要补的）。

## 2. 测试

新增 [paired-rollback.test.js](../test/paired-rollback.test.js) 7 项，全部通过：

1. 使用真实 core pair 项目（两个文件可回退、fact 可回退）遍历 15 个宿主做联合预览；核对 revision/planHash/forkId 来自 core，`file.files` 为 2、`file.facts` 为 1、步骤顺序 files→conversation、会话边界正确、执行前账本/文件字节完全不变。
2. 宿主没有请求的对话模式时返回结构化非执行结果（Codex 请求 `fork-at-anchor` → `CONVERSATION_MODE_UNSUPPORTED`）；Codex 自动路径为 `continue-brief` 且带 `HOST_FORK_IS_LATEST_ONLY` 警告。
3. 文件漂移与缺失会话边界 fail closed，账本保持不变。
4. 确认后的模拟：确认回调先于任何写入；真实 core 回退会还原 `接口.txt`、删除 `new.md`、生成 fork decision；随后模拟 Claude `fork-at-anchor` 复制 m1..m2；返回 revision+1、原 forkId 一致。
5. 拒绝确认时账本/文件不变。
6. `gemini-cli` 走 `rewind-at-anchor`；`cursor` 自动走 `continue-brief`，core `resumeContext` 自动生成 brief 内容（decisionId 为 forkId、`awaitingReview:true`）。
7. 人为让文件提交后的宿主步骤失败（host mismatch）：返回 `CONVERSATION_ROLLBACK_FAILED`、`fileApplied:true`、`fileReverted:true` 和可用 forkId/revision；此时重试仅调用 conversation 步骤即可成功，文件保持已回退。

## 3. 当前验证

- `npm test` **232/232**（Node 24.22.1）；Node 20.20.2 **232/232**；`npm run check` **119 JS**。
- `npm pack` **105 文件**、`verify-package` `ok:true`（packageFiles 105，dshEntryLoadable true）；`git diff --check`、`git-metadata:check` 复核通过。
- 业务代码只新增 `paired-rollback.js` 和测试/文档；没有改 DSH 既有执行路径，也没有真实宿主 API 调用或凭据访问。

## 4. 仍未完成（严格边界）

- 执行中的对话步骤仍是**模拟器**；Claude Code/Codex/... 真实宿主适配器尚未实现（见 [Phase 4A 矩阵](host-conversation-rollback-matrix.md) 与 `real-host-adapters`）。
- 联合流程最初没有持久化 journal；**Phase 4C 已补通用 journal、文件已提交后的状态恢复和只看日志的对话重试**，见第 5 节。仍未实现真实宿主“已创建但未绑定子会话”的 adopt 语义、跨进程真实强杀和锁超时恢复。
- 目前没有把 DSH 的真实 `branch-action` 接到这个通用模块，DSH 仍走自己的 `/agent-beat branch` 路径。统一层是否重构吸收它需后续决定。
- `continue-brief` 自动生成的 brief 来自 core `resumeContext`，不包含真实模型记忆；`fork-at-anchor` 的宿主 UI 触发与结果验证、宿主 surface/版本门控也仍待做。
- 真实账号/模型/真人确认、POSIX 与作者任务体验仍未验证并按用户要求后置，不能由模拟测试替代。

## 5. Phase 4C：持久化配对 journal 与恢复

新增 [paired-rollback-journal.js](../src/hosts/paired-rollback-journal.js)，日志位于 `.agent-beat/host/paired-rollback.json`。它只保存 id、宿主、决策/会话/消息边界、模式、状态、revision、transactionId、errorCode 等**状态字段，不保存会话原文和文件字节**。写入沿用 core writer lock 与临时文件 + rename；读取校验 schema/projectId/记录字段，目录/文件为链接时 fail closed。

- 状态机：`prepared` → `files-reverted` → `completed`，或 `files-reverted` → `conversation-failed`（之后可 retry 到 `completed`）；文件步骤失败可标 `failed`。
- `executePairedRollbackSimulation` 现在在确认前依旧不写日志。确认后第一步写入 `prepared`（含 preview 的 forkId/planHash/baseRevision），真实 `reviewRevert` 成功后写 `files-reverted`（revision、transactionId），模拟对话成功/失败写 `completed` / `conversation-failed`。返回值带上 `rollbackId` 与 `journalStatus`。
- `resumePairedRollbackSimulation(root,{rollbackId, session?, brief?})`：
  - `completed` → `{ok:true, already:true}`，不再触碰文件或会话；
  - 若日志停在 `prepared`（进程死在 reviewRevert 返回后、mark 之前）：读 ledger 找到与该 forkId/decisionId 对应的 committed revert 事务后，先把日志推进到 `files-reverted`，再只重试对话步骤；找不到事务则 `PAIRED_FILES_NOT_REVERTED`；不再次调用 `reviewRevert`；
  - `files-reverted` / `conversation-failed` 需要调用方传入会话（`PAIRED_SESSION_REQUIRED` 否则）；`continue-brief` 会重新用 core `resumeContext` 生成 brief；成功写 `completed` 并存 `childSessionId`，失败写 `conversation-failed` 与错误码；
  - 日志缺失/损坏/状态冲突均有结构化错误（`PAIRED_ROLLBACK_JOURNAL_CORRUPT` 等）。
- 测试 `test/paired-rollback.test.js` 现在 8 项：原 7 项之外新增“文件事务已提交、日志仍是 prepared”的崩溃窗口：直接调用 `beginPairedRollback` + `reviewRevert` 但不推进日志，随后 `resumePairedRollbackSimulation` 只补对话、不再回退文件且 revision 不变；原有成功路径也断言 `journalStatus:completed`、记录字段、completed 重入幂等（`already:true`）。

验证：`npm test` **235/235**（Phase 4D surface gating 后）、Node 20 **235/235**、check **120 JS**、pack **106**、verify-package ok。**边界：** 这是确定性模拟崩溃窗口，不是独立 OS 进程强杀；当时还没有真实宿主“fork 可能已发生但未确认”的 adopt 状态机，也没有日志超时/人工清理命令；真实宿主适配器仍未做。

## 6. Phase 4E：conversation-pending 与显式 adopt

为真实宿主“对话副作用可能已发生但结果还没写回日志”的窗口增加了一条宿主无关的失败关闭路径：

- 新增 journal 状态 `conversation-pending`，record 增加布尔字段 `adopted`（初始 `false`）。
- `beginPairedRollbackConversation(root, id)`：在调用真实宿主对话步骤**之前**，将 `files-reverted` / `conversation-failed` 推进到 `conversation-pending`，清空旧 `childSessionId`、`errorCode`、`adopted=false`。同一状态重入幂等；其他状态返回 `PAIRED_ROLLBACK_STATE_CONFLICT`。
- 已知成功/失败仍可用 `markPairedRollbackConversation(ok, childSessionId, errorCode)`；现在允许从 `conversation-pending` 写入。
- `adoptPairedRollbackConversation(root, id, {childSessionId})`：当进程在宿主调用期间崩溃/响应丢失，调用方用外部证据（宿主确认存在的 child session id）把 pending 记录认领为 `completed`，设置 `adopted:true` 与 `childSessionId`。同一 child 重入幂等；`childSessionId === record.sessionId` 返回 `PAIRED_ROLLBACK_CHILD_NOT_NEW`；不匹配/不允许的状态失败关闭。
- `resumePairedRollbackSimulation` 遇到 `conversation-pending` 不再重试宿主步骤：返回 `{ok:false,status:'conversation-pending',code:'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT'}`；文件 ledger revision 不变。existing 纯模拟路径仍从 `files-reverted` 直接模拟并写 completed，未强制经过 pending。
- 测试 `test/paired-rollback.test.js` 现在 **11 项**：新增“pending 后 resume 不得重跑副作用；拒绝 child==source；adopt 成功且幂等；completed 后 resume 返回 already”。当前 `npm test` **246/246**、Node20 246/246、check **126 JS**、pack **107**、verify-package ok。
- 边界：这是**宿主无关的 adopt 接口/状态机**，尚未接入真实 Claude/Codex CLI 的执行结果；真实宿主 child id 证据、订阅/订阅文件校验与真实 OS 强杀、锁超时清理仍待做。当前真实 CLI fork-latest 验证脚本没有把结果写进此 journal。

## 7. Phase 4E：CLI paired 编排接入

新增 [paired-rollback-cli.js](../src/hosts/paired-rollback-cli.js)，package export `./paired-rollback-cli`。`executePairedRollbackCli(root, input)` 只做 **CLI fork-latest**：

1. `planPairedRollback(..., {strategy:'fork-latest', surface:'cli'})`，非 fork-latest 计划直接拒绝；
2. `confirm(plan)` 人工确认门；
3. 用真实 core `reviewRevert` 提交文件交易；
4. `beginPairedRollbackConversation` 把 journal 写成 `conversation-pending`；
5. 调 `buildCliForkArgs`（Claude Code 或 Codex CLI），默认 `spawn` 本地 executable；支持注入 `runProcess`（测试/宿主封装）；
6. 进程成功且输出可解析、child 与 source 不同 → `markPairedRollbackConversation(ok:true, childSessionId)` → `completed`；
7. 超时/退出失败/输出不可解析/child==source → 保持 `conversation-pending`，返回 `CLI_FORK_TIMEOUT` / `CLI_FORK_PROCESS_FAILED` / `CLI_FORK_OUTPUT_INVALID` / `CLI_FORK_NOT_NEW`；不会自动重试，需 `adoptPairedRollbackConversation`。

测试 [paired-rollback-cli.test.js](../test/paired-rollback-cli.test.js) **3 项**：Claude 成功路径（运行中 pending、真实文件 ledger 变化、completed 记 child）、Codex JSONL 成功路径、失败进程保持 pending 后显式 adopt。当前 `npm test` **249/249**、Node20 249/249、check **128 JS**、pack **108**、verify-package ok。

**边界：** 编排测试的进程输出是注入的；真实 CLI harness（Claude/Codex）已分别验证 builder/parser 和 fork-latest 行为，但没有用真实 CLI 对完整 paired/journal 流程做端到端测试；仍无真实账号/模型、真实 child-session 证据校验、真实 OS 强杀或锁超时。

## 8. Phase 4E：真实 Claude/Codex CLI 的 paired 端到端实测

新增：

- [verify-claude-paired-rollback.js](../scripts/verify-claude-paired-rollback.js) / `npm run verify:claude-paired`（需 `CLAUDE_BIN`）
- [verify-codex-paired-rollback.js](../scripts/verify-codex-paired-rollback.js) / `npm run verify:codex-paired`（需 `CODEX_BIN`）

两者都在真实 agent-beat pair fixture + 隔离 CLI HOME/config 或 CODEX_HOME + 本地 mock 模型端点上调用 `executePairedRollbackCli`，不是注入进程输出。实际结果均 `ok:true`：

- confirm 返回的计划 `conversation.mode === 'fork-latest'`；
- 真实 core `reviewRevert`：ledger revision **6 → 7**，fixture 的 `接口.txt` 回到 original；
- journal：`status:'completed'`、`adopted:false`、child id 与解析结果一致；
- Claude 2.1.327：14 项检查全 true，原 session 文件前后字节不变，fork 文件含两轮，第二次请求含首轮+次轮；
- Codex 0.177.4：15 项检查全 true，源 session 文件前后字节不变，fork session 首行 `forked_from_id` 指向 source 且有 `forked_from_ordinal_exclusive`，第二请求 inputItems 7→11 且含两轮 token；
- 两次的 source/child session id 均不同，原会话未被改写。

追加的 **真实 fork + 模拟结果丢失 + adopt** 场景（每个脚本各 8 项检查全 true）：

- 真实 CLI fork 已执行并产生 child id，但 `runProcess` 包装器向编排层回报 `timedOut:true`（确定性模拟，不是实际超时或强杀）；
- 编排返回 `CLI_FORK_TIMEOUT`，journal `conversation-pending`，`adopted:false`、`childSessionId:null`；
- 使用捕获到的真实 child id 调 `adoptPairedRollbackConversation` → `completed`、`adopted:true`、child 匹配；
- adopt 前后 ledger revision 不变，source session 文件字节不变，后续 `resume` 返回 `already:true`；
- 两个脚本整体分别 21 项 / 22 项检查全 true。

**边界：** 仍是 mock 模型，不是真实账号/模型/真人；只验证 fork-latest，不是任意锚点回退；该 adopt 场景是“真实 fork 后有结果但编排被告知丢失”，不是实际 CLI 超时。

## 9. Phase 4E：Claude/Codex 真实子进程崩溃/重启后的 adopt

[verify-claude-paired-rollback.js](../scripts/verify-claude-paired-rollback.js) 与 [verify-codex-paired-rollback.js](../scripts/verify-codex-paired-rollback.js) 的第三个 fixture 都启动独立 Node 子进程 [verify-paired-crash-child.js](../scripts/verify-paired-crash-child.js)。子进程运行 `executePairedRollbackCli`，在真实 Claude/Codex CLI fork 返回并写出捕获输出后调用 `process.kill(process.pid,'SIGKILL')`（Windows 实测 exit code 1、无 stdout result）。

父进程在“重启”后：

- 从 journal 读到 `conversation-pending`、`adopted:false`、`childSessionId:null`
- 从遗留的捕获输出读出真实 child id
- `adoptPairedRollbackConversation` → `completed`、`adopted:true`、child 匹配
- ledger revision 不变，source session 文件字节不变，`resume` 返回 `already:true`

两个脚本各新增 9 项 crash 检查全 true：Claude 整体 31 项（14 成功 + 8 结果丢失 + 9 子进程崩溃），Codex 整体 32 项（15 + 8 + 9）检查全 true。仍 mock 模型；真实断电/外部 OS PID 级强杀及锁超时未验证。

## 10. Phase 4E：OpenCode CLI 1.19.6 fork-latest paired 实测

新增 [verify-opencode-paired-rollback.js](../scripts/verify-opencode-paired-rollback.js) 和 `npm run verify:opencode-paired`（需 `OPENCODE_BIN`）。隔离 HOME/XDG + 本地 mock OpenAI-compatible chat-completions 服务（配置仅存在临时目录），真实 `opencode.exe` 1.19.6：

- `opencode run --format json --model mock/mock-model <首轮>` 建来源 session
- `executePairedRollbackCli(host:'opencode')`：真实 core reviewRevert → pending → `opencode run --format json --session <source> --fork <次轮>` → 顶层 `sessionID` → completed
- `ok:true` / 17 项检查：来源导出 2 条消息仅含首轮；fork 后来源导出与之前完全一致；child 导出 4 条含首轮+次轮；请求含两轮 token；journal completed/adopted:false、child 一致；revision 6→7、fixture 文件回到 original

`cli-fork-adapters.js` 新增 OpenCode builder/parser；`CONVERSATION_HOSTS` 的 OpenCode profile 现声明 **rewind-at-anchor + fork-latest**（CLI surface）。同一脚本还有：

- 第二 fixture：真实 OpenCode fork 成功，runProcess 回报 `timedOut:true`（结果丢失），journal pending 后用捕获的真实 child sessionID adopt 成功；**7 项 adopt 检查全 true**；
- 第三 fixture：独立 Node 子进程 `verify-paired-crash-child.js` 在真实 fork 输出捕获后 SIGKILL 自终止，父进程读 pending 并 adopt；**8 项 crash 检查全 true**；
- OpenCode 脚本整体 17 + 7 + 8 = **32 项检查全 true**。

**只验证 CLI fork-latest（mock 模型）**，没有验证 `/undo`/交互 Revert/UI；没有真实账号/模型/真人；无锁超时或外部 PID 强杀（子进程为自终止 SIGKILL，Windows exit code 1）。

## 11. Phase 5：父进程外部终止与锁超时验收

- `verify-paired-crash-child.js` 新增 `AGENT_BEAT_PAIRED_CRASH_MODE=external`：在真实 fork 的输出写盘后打印 `READY_FOR_EXTERNAL_KILL` 并等待；父进程看到 ready 后调用 `child.kill()`（Windows 实测 exit signal SIGTERM、code null）。随后 journal 仍 pending；父进程用捕获的真实 child id 和 `verifyClaudeSessionFile` 证据 adopt → completed/adopted:true，ledger 不变、source 不变、resume already。
- Claude e2e 第四 fixture 的 `externalKillChecks` 11 项全 true；Claude 整体现在 14+8+9+11=**42 项全 true**（当时 Codex 32、OpenCode 32 未加外部终止场景；见 §12 追加）。
- 锁超时/清理沿用已有 [lock.test.js](../test/lock.test.js) 11/11 全过（本轮重跑）：覆盖 held-lock `LOCK_TIMEOUT`、stale lock 双 contender 恢复、live child 过期心跳不被抢占、child 被 kill 后锁可回收；未修改核心锁。
- 仍 mock 模型；父进程 `child.kill()` 是外部终止，不等于系统断电或真实外部 PID 运维场景。

## 12. 接手后追加：Codex / OpenCode 外部终止 adopt

- `verify-codex-paired-rollback.js` 与 `verify-opencode-paired-rollback.js` 各新增第四 fixture：独立 Node 子进程运行真实 CLI fork，把捕获输出写盘后打印 `READY_FOR_EXTERNAL_KILL` 并等待；父进程看到 ready 后 `child.kill()`（本机 `SIGTERM`），journal 保持 `conversation-pending`。
- 父进程从捕获输出解析真实 child id；Codex 用 `verifyCodexSessionFile` 校验 `session_meta.id` 与 `forked_from_id`，OpenCode 用 `opencode export <child>` + `verifyOpenCodeSessionExport` 校验。`adoptPairedRollbackConversation` 后 completed/adopted:true，ledger revision 与 source session 未变，`resume` 返回 `already:true`。
- 两份脚本各新增 11 项 `externalKillChecks` 全 true：Codex 整体 15+8+9+11=**43 项**、OpenCode 17+7+8+11=**43 项**、Claude 14+8+9+11=**42 项**（均为真实 CLI + 本地 mock 模型）。
- 这补齐了三宿主的外部父进程终止覆盖，但仍不是断电/POSIX/运维级强杀，也不改变 UI rewind/fork 等未验证边界。

## 13. 接手后追加：`paired` CLI 检查与显式 adopt

- 新增本地 CLI 命令 `agent-beat paired [--id <rollbackId>] [--json]`：只读列出 `.agent-beat/host/paired-rollback.json` 中的日志记录（可按 id 过滤）；不修改账本或日志。`conversation-pending` 记录会在人类输出中提示下一步 adopt 命令。
- 显式恢复入口：`agent-beat paired --adopt --id <rollbackId> --child <childSessionId> [--json]` 调用 `adoptPairedRollbackConversation`。调用方必须先核对真实 child 会话；该命令只把日志认领为 `completed/adopted:true`，不会重跑文件回退或宿主对话，不改 ledger revision；同 child 幂等，不同 child 报状态冲突，child==source 仍由 journal 拒绝。
- `--child` 必须与 `--adopt` 一起使用；缺少 `--id`/`--child` 返回 `INVALID_INPUT`（退出码 5），未知 rollback id 返回 `PAIRED_ROLLBACK_NOT_FOUND`（退出码 3）。新增 `test/paired-cli-command.test.js` 覆盖列表、单条查看、人类输出提示、显式 adopt、幂等与冲突。
