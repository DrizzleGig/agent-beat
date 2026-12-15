# agent-beat · Phase 3B 报告：问题审查、DSH 真实会话分支执行与回退配对

> **后续状态：** 本报告的 201/201、110 JS 是 Phase 3B 检查点。之后的 [Phase 3C](phase-3c-anchors-boundaries-panel-writes.md) 已补 MCP 创建锚点、整组多目标自动快照、可选 `blockUncoveredWrites` 外部写入边界和面板创建/自定/取消/自动授权写入；[Phase 3D](phase-3d-git-forensics-and-codex-plan-audit.md) 又把 DSH artifact lease 持久化到 `anchors.json` 的 `leases[]`，并补 CLI/MCP/panel 跨入口 smoke 与 `beat_next` 首次提问锚点。Phase 3D 后当前回归为 219/219、115 JS。本报告关于多目标/创建锚点/面板/lease 仍待补的段落保留为 3B 时点。

2026-12-15。DSH **0.3.0-rc.2**，Windows x64，项目测试 Node 24.22.1；DSH 宿主进程使用其打包 Electron Node。基于 Phase 3A 的 `dsh-branch` 只读预览继续实现。

**结论：完成了一次独立问题审查并修复了 3 个可绕过路径门禁的 P1 问题及并发/解析器/测试隔离问题；实现了 DSH 会话内的人类命令 `/agent-beat branch <id> confirm`，把只读锚点预览推进为“核心文件回退 + `ctx.sessionController.fork` 会话分叉”的配对执行，并加入宿主内锚点校验、分支日志、失败重试与 adopt 恢复。真实 DSH Web UI + 本地 mock Messages 模型 + 隔离 workspace 的自动化流程通过：命令通过真实 composer 输入并提交，账本、文件、子会话、workspace membership 与持久化全部核实。** 模型是 mock，UI 输入是脚本模拟而不是真人；没有验证真实模型、真实凭据或真人意图；跨动作不是原子事务，详见边界。

## 1. 问题审查与修复

独立审查（只读，不接触真实凭据）发现以下问题；全部有回归测试或隔离实机验证。

| 编号 | 问题 | 修复与证据 |
|---|---|---|
| P1-1 | DSH 0.3 的本地文件系统会把前导 `~`/`~/`（Windows `~\`）展开到用户 home，旧适配器用 Node `path.resolve` 把它误当项目内路径，可绕过 gate 写入项目外 | `preExecute` 现在调用 DSH 自己的 `ctx.fs.resolve(path, { cwd })` 并用 `processPath(target)` 计算受检路径；没有 fs 服务的纯测试回退显式拒绝 home 前缀。`test/dsh-adapter.test.js` 覆盖 fallback 与 DSH-like resolver；`verify:dsh-path-safety` 的真实 DSH 场景返回 `UNSUPPORTED/UNSAFE_PATH`（实际 `UNSAFE_PATH`），临时 home 未生成目标。 |
| P1-2 | DSH 工具体在解析相对路径前调用 `workingDirectory.ensure()`，cwd 消失时会恢复原始项目；旧适配器只读 `get()`，会校验错误目录路径 | `preExecute` 先 `await workingDirectory.ensure(agent, signal)` 并用返回 cwd；claim 绑定 cwd 和预解析 gate input；guard 重新检查 cwd 未变且目录存在，否则 `DSH_CWD_CHANGED`。单测 + `verify:dsh-path-safety` 实机（先移到子目录，删目录，下一写入应恢复原项目并被 pending 决定拒绝）均通过。 |
| P1-3 | 向上发现账本只查 12 层，深层 cwd 静默当作非 agent-beat 项目放行 | `ledgerRoot` 不再限制层数，并让非 ENOENT 的 stat 错误按候选项目保守处理。新增 14 层深的 cwd 单测。 |
| P1-4 | 验证脚本的“隔离 home”只做大小写敏感字符串 `resolve()` 比较；大小写别名/junction 可以改到真实 `DSH_HOME` | 新增 `scripts/dsh-test-home.js`：realpath 最近存在祖先、Windows 大小写折叠、拒绝与 `DSH_HOME`/`DSH_PROFILE_DIR` 相互包含或别名；全部 DSH 验证脚本和 setup 脚本改用该 helper。新增 `test/dsh-test-home.test.js`（alias/junction/重叠）。 |
| P2-5 | post-execute 忽略 `result.isError`；`apply_patch` 的部分失败/取消是 `isError:false`，会被当完整成功登记并锚定 | `result.isError === true` 时不 record，尝试 abort（仅文件未变时能成功）；`apply_patch` 的 `value.cancelled`/任一 operation 非 `completed` 同样不 record；`artifactOperation` 返回 `replay:true` 时不 verify/不写锚点。新增三种结果的单测。 |
| P2-6 | 并发调用可共享 prepared artifact；replay 被当成本次成功并覆盖已有锚点 | 适配器增加进程内 artifact lease（同一 operationId 只允许一个受保护调用，guard 拒绝或 post-execute 后释放）；`recordDshAnchor` 对同一 `(decisionId, artifactId)` 的不同 session/event/call 返回 `DSH_ANCHOR_CONFLICT`，不覆盖。新增单元测试与冲突测试。**跨进程**的 prepared artifact 共享没有持久租约（见边界）。 |
| P2-7 | 锚点目录只检查最末层 realpath：中间 junction 可把数据写进项目内其他目录；指向项目外时会先 `mkdir` 再失败 | 读和写都逐段检查 `.agent-beat` → `host` → `host/dsh` 是非符号链接/非 junction 的目录；缺失段在确认父目录真实路径后才逐层 `mkdir`，不再递归创建。锚点与分支日志都使用此检查。新增 junction 单测，确认没在目标外创建文件。 |
| P2-8 | 自写 apply_patch 解析器与 DSH 0.3 官方语法不一致：heredoc 包装被拒、Update hunk 内前导空格的伪造头部被当新目标、无 hunk Update 被接受 | 重写为带状态机的目标解析：支持 `<<EOF`/`<<'EOF'`/`<<"EOF"` 包装、Update 的 `trimEnd` 头部识别、Move-to 只能在 hunk 前、hunk 内容/空 hunk 校验、header-like 内容不产生目标。新增单测；`verify:dsh-patch-parser` 与安装版 `@deepseek-ai/dsh-fs-patch` 的 `parsePatch` 对 7 组样例逐项对比全部相同。 |
| P3-9 | `DSH_ANCHOR_CONFLICT` 在 preview 里不可达；`artifact.status === 'verified'` 不存在 | `readDshAnchors` 允许多个同键锚点，preview 真正返回 `DSH_ANCHOR_CONFLICT`；`recordDshAnchor` 仅在 `recorded` 产物后允许，并拒绝改绑。补测试。 |
| P3-10 | Phase 3A 报告把 Delete/Move 写成“单独授权”，实际共享 gate 对 destructive 操作始终返回 `DECISION_REQUIRED`，没有经 DSH 的授权路径 | 已修正 Phase 3A 报告与 README 的措辞：当前 DSH 本地对 Delete/Move 保守拒绝，不声称可授权；本阶段没有新增破坏性操作授权路径。 |

审查还确认 `.git` 是正常目录、无 junction/reparse point/额外 hooks、`git fsck --full --strict` 通过，未发现仓库元数据残留风险。

## 2. DSH 人类命令与配对执行

### 命令

在 DSH 的源会话中（Web/Desktop profile 挂载了 `sessionController`；headless profile 没有它，只能预览/拒绝执行）：

```text
/agent-beat preview <decisionId>                 # 只读预览 + 宿主内锚点校验
/agent-beat branch <decisionId>                 # 只读预览，提示仍需 confirm
/agent-beat branch <decisionId> confirm          # 配对执行
/agent-beat branch <decisionId> adopt <childSessionId>  # 恢复不确定/attach 失败的分叉
/agent-beat help
```

命令通过 `ctx.inject(['commands'], ...)` 可选注册，不要求 profile 一定存在命令服务；它不是模型工具。`input.attachments` 设为 false。`src/hosts/dsh/command.js` 负责解析和 UI 结果；命令返回 `{kind:'success'|'error', text}`，错误只暴露白名单 code/safe message，并给出 confirm/adopt 的恢复提示。

### 宿主内锚点校验

`validateDshAnchorInHost`（`src/hosts/dsh/branch-action.js`）通过 `ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })` 读取 live/prepared observation：

- 当前 `agent.session.id` 必须是锚点的 `sessionId`（只能在源会话里执行分支）；
- 会话 header.cwd 必须在当前项目 root 内；
- `observation.cursor >= anchor.eventSeq`，`observation.data.readEvents(eventSeq, eventSeq+1)` 返回的事件必须是 `tool/call`，且 `data.callId === anchor.callId`、`data.name === anchor.tool`；
- 只在短读租约内检查，用完 dispose；只读，不改 DSH 会话。

### 回退与会话分叉

1. `previewDshBranch` 读取核心 `previewRevert({ id, fork: true })`，得到 `forkDecisionId`、`planHash`、文件/事实/待办计划。
2. 写入 `.agent-beat/host/dsh/branches.json` 的 `prepared` 分支记录（id、原决定、期望 fork 决定、源会话/事件、工具/call/产物、planHash、baseRevision）。
3. 调用核心 `reviewRevert`，带 `expectedRevision`/`expectedHash` 绑定刚才的预览；确认通道是新加的 **`dsh-command`**。它只允许用于 revert transaction（`REVERT_CONFIRMERS`），不用于普通决定确认；回退后会 supersede 原决定、恢复文件字节、创建新的 fork 决定和交易审计（`confirmedBy: dsh-command`）。`dsh-command` 是新值，旧版本 reader 可能拒绝。
4. 调用 `ctx.sessionController.fork({ sessionId: anchor.sessionId, atSeq: anchor.eventSeq })` —— 这是 DSH UI `session/fork` 背后的 Host 服务路径。它创建新 live Agent、复制到 anchor 的包含前缀、来源会话保留；DSH 把子会话加入源会话所在的 workspace。成功后把子会话 id 与 `inheritedEventCount` 记入分支日志（`forked`），子会话出现在 workspace 并持久化。

文件回退先于会话分叉：如果分叉失败，文件已安全回到原状态、原决定 superseded、fork 决定 proposed；源会话仍可继续（但文件较早），输出明确要求重试。分支日志状态：

| status | 含义 |
|---|---|
| `prepared` | 已计划，尚未确认核心回退 |
| `rolled-back` | 核心交易已提交（原决定 superseded + fork 决定 proposed），会话尚未分叉 |
| `forking` | 已取得分叉执行权，结果不确定（可能在调用中崩溃） |
| `fork-failed` | 分叉调用抛错；可再次 confirm（只重试 fork）或 adopt 已创建的子会话 |
| `forked` | 子会话已创建并登记 |
| `failed` | 回退前失败（计划变化/冲突等），可重新开始 |

- **重试**：原命令再次输入（源会话）；状态 `fork-failed`/`rolled-back` 会跳过文件回退（核对账本中的唯一 revert transaction），只重试 `sessionController.fork`。日志和核心 revision 证明没有重复回退。
- **adopt**：`forking`/`fork-failed` 时可用 `/agent-beat branch <id> adopt <childSessionId>` 认领已存在的子会话。校验子会话 `isSeeded`、cwd 等于源会话、`inheritedEventCount === parentEventSeq + 1`、继承前缀中同一 `tool/call` 的 callId/name 匹配；若 workspace 缺少该子会话会尝试 `attachSession`；再转为 `forked`。`forked` 重复 adopt 相同 id 幂等。
- `forking` 状态下再次 `confirm` **不会盲目重复 fork**，而是返回 `DSH_BRANCH_AMBIGUOUS` 并提示检查 session 列表后用 adopt。
- 失败/不确定时不删除原文件、不自动清理子会话；由用户重试或 adopt。

### 仍不是原子事务

核心回退（本地文件+账本）与 DSH 分叉（宿主会话存储）是两个独立提交点，没有分布式事务。已经实现的是**持久日志 + 可重试 + adopt + 不重复回退**；不是“任何故障后自动完成两边”。崩溃窗口（分叉返回后、日志更新前）会留下未登记的子会话，需要 `adopt <childSessionId>`。跨进程 artifact lease、真实终止/停电注入、自动会话清理仍未验证/未实现。

## 3. 验证

| 命令 | 结果 |
|---|---|
| `npm test` | **201/201** 通过；0 失败、0 跳过 |
| `npm run check` | **110 个 JavaScript 文件** |
| `node scripts/verify-dsh-web-branch.js` | **ok:true**，18 项 checks 全部为真；真实 DSH Web UI（无头 Chrome CDP）输入 `/agent-beat branch d-0001 confirm` 并执行：anchor eventSeq=16、源 session `session-…`，回退后 `report.txt` 恢复为 `v1\n`，原决定 superseded，transaction `confirmedBy: dsh-command`、`forkId: d-0002`；branch 记录 `forked`、`childInheritedEventCount: 17`；子 session 在 DSH home 持久化并在 workspace.json 中，页面/模型为本地 mock |
| `node scripts/verify-dsh-path-safety.js` | **ok:true**；真实 DSH：`~/agent-beat-tilde-probe.txt` 被 `UNSAFE_PATH` 拒绝且临时 home 未生成文件；session 移到 sub 后删目录，下一写入被 `workingDirectory.ensure` 恢复到 root 并被 pending `file.txt` 以 `PENDING_DECISIONS` 拒绝，`file.txt` 不存在、`setup.txt` 正常写入、决定仍 proposed、0 artifacts |
| `node scripts/verify-dsh-patch-parser.js` | **ok:true**；共享解析器与安装版 `@deepseek-ai/dsh-fs-patch.parsePatch` 的 7 组样例（含 heredoc、前导空格外形头部、无 hunk、hunk 后 Move、header-like add 内容）结果一致 |
| `node scripts/verify-dsh-host.js` / `verify-dsh-apply-patch.js` | 本轮修复后再次 `ok:true`（真实 DSH headless + mock；host 含 anchor/branch preview 检查，apply_patch 11 checks） |

复现需设置隔离 `DSH_TEST_HOME` 和 DSH 安装环境；先 `node scripts/setup-dsh-test-profiles.js`（现在创建 7 个测试 profile，包括 `agentbeat-path-probe`），再运行对应脚本。Web 分支探针自建临时 web home/profile 并用被禁用的 LLM 标题和本地 mock；不碰日常 `desktop` profile。

### 本次新增的测试文件

- `test/dsh-branch.test.js`：6 项（成功执行；fork 失败后仅重试 fork；attach 失败 adopt；forking 状态不盲目重试；锚点事件失配 fail closed；命令 confirm/preview/adopt 文本与重复执行拒绝）
- `test/dsh-test-home.test.js`：隔离 home 的精确/嵌套/大小写/junction/profile 重叠拒绝
- `test/dsh-adapter.test.js` 新增：home 前缀/DSH-like fs resolver 绕过、ensure 恢复+cwd 变化 guard、>12 层账本发现、isError/partial/replay、artifact lease/abort 释放等
- `test/dsh-anchors.test.js` 新增：artifact anchor 不可改绑、重复锚点 conflict、中间 junction fail closed
- `test/codex-hook.test.js` 新增：heredoc / Update hunk 前导空格外形头部 / 无 hunk 无效等解析回归

## 4. 改动文件

- 新增：`src/hosts/dsh/branches.js`、`src/hosts/dsh/branch-action.js`、`src/hosts/dsh/command.js`、`scripts/verify-dsh-web-branch.js`、`scripts/verify-dsh-path-safety.js`、`scripts/verify-dsh-patch-parser.js`、`scripts/dsh-parser-compare.mjs`、`scripts/dsh-test-home.js`、`scripts/dsh-path-probe/`（测试专用）、`test/dsh-branch.test.js`、`test/dsh-test-home.test.js`、本报告。
- 修改：`src/hosts/dsh/index.js`（DSH fs.resolve、ensure/claim cwd、lease、error/partial/replay 处理、命令注册、深层 ledger root）、`src/hosts/dsh/anchors.js`（逐段目录检查、锚点不可改绑、冲突可诊断）、`src/hosts/apply-patch.js`（状态机）、`src/core/timeline.js`（`dsh-command` only revert）、`src/core/messages.js`（新安全码）、`test/dsh-adapter.test.js`、`test/dsh-anchors.test.js`、`test/codex-hook.test.js`、`test/package.test.js`（后续）、`scripts/setup-dsh-test-profiles.js`（7 profiles）、全部 `verify-dsh-*.js` 的隔离 home 检查、`package.json`。
- 文档：本报告；`docs/phase-3a` 的 Delete/Move 措辞修正；随后同步 README、架构、开发计划、dsh-native-fork、progress/NEXT。

## 5. 尚未完成/边界

- **自动化命令不是真人**：Web UI 命令通过 CDP 自动输入并提交；没有验证真人意图、`userQuestions`/`approval` 接入或真实模型；真实模型/账号验证仍按用户指示暂缓。
- **跨动作非原子**：没有自动补偿/清理；崩溃窗口需要 adopt；没有强杀/断电/并发 session 的故障注入；`forking` 状态会阻止自动重试。
- 命令只在存在 `sessionController` 的 DSH profile 中执行；headless（没有该服务）的 `branch confirm` 返回 `DSH_SESSION_FORK_UNAVAILABLE`，只能预览。跨多个 DSH 进程的 artifact lease 仍是内存级；同一 prepared artifact 的跨进程共享仍有理论窗口（replay/锚点冲突已 fail closed，不重复记录）。
- 仍只映射已登记 guarded write 的锚点；MCP `beat_plan` 创建位置还没有映射；branch 的 `forkDecisionId` 还没有按 `dsh-branch`/会话锚点展示；多目标自动快照、`pwsh`/PTC/外部进程未覆盖。
- 面板创建决定/自由输入/取消/自动授权仍待实现（本阶段未动面板）；POSIX、真实仓库 pilot、`verify:claude-host`/`verify:codex-*` 本轮未重跑。
