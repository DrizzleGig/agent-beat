# agent-beat · Phase 3A 报告：DSH 0.3.0-rc.2 兼容、apply_patch 门禁与决策会话锚点

2026-12-15。DSH **0.3.0-rc.2**，Windows x64。宿主探针通过安装的 DSH Electron Node（24.22.3，Electron 44.11.5）运行；仓库测试用 Node 24.22.1。核心没有导入 DSH API；宿主代码仍只在 `src/hosts/dsh/`、`dsh/cordis.patch.yml` 和包导出中。上一阶段报告见 [Phase 2 DSH 报告](phase-2-dsh-host.md)，原生分叉 API 的早期探索见 [dsh-native-fork.md](dsh-native-fork.md)。

**结论：现有 DSH 适配器在 0.3.0-rc.2 的隔离 headless 环境中通过重新验证；新增对 0.3 默认开启的 `apply_patch` 工具的本地写入门禁；实现了“已登记写入决定 → DSH session id + tool/call 事件序号”的宿主侧锚点，以及只读的 `dsh-branch` 分支预览。** 模型仍是本地 mock，确认仍是 DSH 进程外的测试通道；未接入真实 UI 的 `session/fork`，未把文件回退与会话分叉配对执行，未做真实模型、真实终端或真实 Web 账户验证。

> **后续状态（Phase 3B / 3C）：** 本报告的“尚未接入 fork/配对”是 Phase 3A 时点。Phase 3B 已实现并隔离实机验证 `/agent-beat branch <id> confirm` 的宿主内锚点校验、核心 `dsh-command` 回退交易、`ctx.sessionController.fork`、分支日志/重试/adopt，并修复了本报告之后的独立审查问题（`~/`、cwd、账本深度、测试隔离、partial/replay、目录 junction、parser 对齐等）；Phase 3C 再补 MCP 创建锚点、多目标整组自动快照、可选严格外部工具边界和面板写入。详见 [Phase 3B 报告](phase-3b-dsh-branch-execution.md) 与 [Phase 3C 报告](phase-3c-anchors-boundaries-panel-writes.md)。

## 1. DSH 0.3.0-rc.2 的升级影响

只读核对了安装版 `@deepseek-ai/dsh@0.3.0-rc.2` 的升级指南和源码：

| 变化 | 对 agent-beat 的影响 | 本次处理 |
|---|---|---|
| `@deepseek-ai/dsh-tool-fs` 的 `applyPatch` 默认跟随 `edit`，默认会提供 `apply_patch` 工具 | 原适配器只 guard `write`/`edit`，会在新版本上漏掉一个默认写入工具 | 默认 `guardTools` 加入 `apply_patch`；解析补丁中的全部目标，包含移动两端；使用共享 gate 的结构化 patch 目标。单目标自动快照仍保守；多目标自动准备继续拒绝。 |
| `ctx.sessions.fork` 已移除；现在通过 `readonlyView()`/Session data 的 `fork(childId, { at })` 得到子数据，再经 `prepare`、`flush`、`enter`、`announce` 发布，或交给 `ctx.agents.createFromData` | 旧的 `verify-dsh-fork` 低层探针失败（`sessions.fork is not a function`） | 更新为 `source.readonlyView().fork(...)` + `prepare/flush/enter/announce`，隔离实测通过；旧的 0.2 结果没有当作 0.3 结果复用。 |
| `ctx.sessionController.fork` 的 UI/Remote 路径仍在，源码使用 `sessionQuery.observeSession`、`data.fork`、`ctx.agents.createFromData` 和 workspace attach | 仍是未来 UI 分支的正路；本次没有接产品 | 未调用、未验证 UI 分支、workspace 绑定或子 Agent 继续运行。 |
| `tool/call` 事件在工具发起阶段先写入 Session；事件序号是 `seq`，`tool/result` 在之后追加 | 给了锚点记录一个稳定的 `session id + event seq` 来源 | 在 DSH `post-execute` 中从 `exec.agent.session` 读取事件，按 `callId` 找到 `tool/call` 的 `seq`。 |
| 执行主机（exec-host）可能是非本地目标；`exec.host` 非空 | 本地路径/本地快照校验不适用于远程主机 | guard 对带非空 `exec.host` 的受保护调用返回 `UNSUPPORTED_TOOL`，保守拒绝；远程主机没有实测。 |

现有 `tools/pre-execute`、`tools.guard`、`tools/post-execute` 钩子仍可用；`verify:dsh-host`、`verify:dsh-guard`、`verify:dsh-mcp-skill`、`verify:dsh-flow`、`verify:dsh-question`、`verify:dsh-web-question` 均已在 0.3.0-rc.2 隔离环境中重新通过。

## 2. apply_patch 写入门禁

- `src/hosts/dsh/index.js` 默认 `guardTools` 变为 `['write', 'edit', 'apply_patch']`。配置了 `guardTools` 时仍只覆盖列表中的工具，使用默认配置不需要修改项目。
- 新增 [src/hosts/apply-patch.js](../src/hosts/apply-patch.js)：从 `*** Add File` / `*** Update File` / `*** Move to` / `*** Delete File` 提取全部路径并生成 `{ action: 'create' | 'write' | 'delete' | 'move', path, to? }` 目标；格式不合法、空目标、无对应 Update 的 Move、空路径都 fail closed。Codex adapter 也复用了这个解析器，并保留原有导出的兼容包装。
- `pre-execute` 用 `tool: 'patch'` 与结构化目标调用共享 gate；删除和移动按破坏性操作直接拒绝（共享 gate 在 committed decision 之前也返回 `DECISION_REQUIRED`，当前没有经 DSH 的授权路径），任一目标被 pending 决定阻塞都拒绝。`write`/`edit` 原有路径保持不变。
- 单目标已提交决定仍可自动 prepare；之后用 `tool: 'write'` 和整组路径加 `operationId` 复核写前快照。已经在终端/MCP 准备过的整组产物可以被恰好覆盖该组的 `apply_patch` 复用；**多目标自动 prepare 没有实现**，仍返回 `ARTIFACT_REQUIRED` 和“单目标”的原因。不会拿单文件快照假装覆盖整组。
- 带非空 `exec.host` 的受保护调用按 `UNSUPPORTED_TOOL` 拒绝，不尝试本地路径或远程快照。
- 限制未变：`pwsh`、`workflow`/PTC 程序、外部进程和其他未配置工具不在保证范围内；`apply_patch` 的 DSH 真实解析/落盘由下面的隔离 CLI + mock 试验验证，但真实模型未验证；多目标自动快照仍是缺口。

### 验证

- `test/dsh-adapter.test.js`：新增/扩展的单元测试覆盖 pending apply_patch、确认后的单目标自动 prepare/record、多目标自动准备拒绝、删除与移动两端、损坏补丁、预 prepared 整组产物复用、非本地 exec host 拒绝。该文件现有 **11 项**通过。
- 新增 `scripts/verify-dsh-apply-patch.js`（`npm run verify:dsh-apply-patch`）：真实 DSH 0.3.0-rc.2 headless + 隔离 `agentbeat-test` profile + 本地 mock Messages，`ok: true`，7 个主代理请求，**11 项检查全部为真**：
  - `apply_patch` 工具确实暴露；
  - 待确认的 Update patch 返回 `Error: agent-beat PENDING_DECISIONS: ... [d-0001]`，文件仍未改、没有产物；
  - 测试通道确认后，同一会话再次 Update patch 成功，`target.txt` 变为 `v2\n`，产物记为 `recorded`，锚点记录 `tool: apply_patch`、`callId: toolu_patch_2`、`eventType: tool/call`，session id 与最终 `final` 事件一致；
  - 已提交的多目标决定的 Add/Update patch 被拒为 `ARTIFACT_REQUIRED`，`a.txt`/`b.txt` 未创建，仍只有第一份产物；
  - 移动目标上有 pending 决定时，Move patch 因两端检查返回 `PENDING_DECISIONS`，目标未创建、源文件未改；
  - 无 pending 的 Delete patch 被共享 gate 以 `DECISION_REQUIRED` 拒绝，文件保留；
  - 无 pending 的新增 patch 被放行，`allowed.txt` 写出。
- 模型是 local mock；确认来自 DSH 进程外的核心测试通道，不是真人或真实终端；这是隔离 CLI 验证，不是真实模型任务。

## 3. 决策与 DSH 会话锚点

### 存储合同

宿主侧锚点保存在 `.agent-beat/host/dsh/anchors.json`（位于账本目录内、不进 Git）。它不属于账本 schema，核心不读取它；`.agent-beat` 已经是私有目录。

```json
{
  "schemaVersion": 1,
  "projectId": "proj_...",
  "updatedAt": "2026-12-15T...",
  "anchors": [
    {
      "decisionId": "d-0001",
      "sessionId": "session-...",
      "eventSeq": 22,
      "eventType": "tool/call",
      "tool": "write",
      "callId": "toolu_2",
      "artifactId": "dsh-...",
      "recordedAt": "2026-12-15T..."
    }
  ]
}
```

- 只有 `post-execute` 里 `artifactOperation` 成功登记（`recorded`/`verified`）且能读到同一调用的 `tool/call` 事件时才写入锚点。pending、被拒、无变化 abort、记录失败或未登记时不写锚点。
- 通过 `exec.agent.session.id` 和 `readEvents()` 中 `data.callId === exec.callId` 的 `tool/call` 事件取得 session id 与事件序号；不猜测位置，不从文件名或操作号反推会话。
- `recordDshAnchor` 使用核心写锁，在锁内重新读账本，校验决定、产物归属和状态；按 `decisionId + artifactId` 幂等 upsert。锚点文件无效、项目不符、重复或被指向符号链接/项目外时 fail closed，损坏字节不会被覆盖。
- 同一决定的不同产物不会共用锚点；预览只匹配当前未 aborted/reverted 的产物。找不到、已过期、损坏或有多个候选分别返回 `DSH_ANCHOR_NOT_FOUND` / `DSH_ANCHOR_STALE` / `DSH_ANCHOR_CORRUPT` / `DSH_ANCHOR_CONFLICT`。

### 只读预览：`agent-beat dsh-branch --id <decisionId> [--json]`

- 入口在 [src/cli/main.js](../src/cli/main.js)，逻辑在 [src/hosts/dsh/anchors.js](../src/hosts/dsh/anchors.js)。它读取当前账本和锚点，调用核心 `previewRevert(root, { id, fork: true })`，返回：
  - `anchor`（session id、eventSeq、tool/call、callId、artifact id）；
  - `boundary`（DSH 的 `atSeq` 为包含边界，`copiedParentEventCount = eventSeq + 1`，只是根据 DSH 的包含语义计算的预览值）；
  - `branch`（`forkDecisionId`、`planHash`、将撤回的决定、文件前后镜像、事实与待办）；
  - `previewOnly: true`、`applied: false`、`checks.sessionInspected: false` 和 `warnings: ['DSH_SESSION_NOT_INSPECTED']`。
- 它**不**打开 DSH 会话、不调用 `ctx.sessionController.fork`、不创建分支决定、不写文件、不改账本/锚点。命令输出的警告明确说明 DSH 会话与事件尚未在宿主内复核。
- 预览期间若账本 revision 改变返回 `REVISION_CONFLICT`；pending 决定等核心阻塞仍由 `previewRevert` 的原有检查报出。
- JSON 输出包含 `planHash` 与文件镜像，方便后续把“预览 → 确认 → 执行”绑定起来；目前没有执行端。

### 验证

- 新增 [test/dsh-anchors.test.js](../test/dsh-anchors.test.js) **4 项**：缺失锚点拒绝/记录前不可伪造、记录校验与幂等、只读预览前后字节一致、过期/损坏/不属于本项目的锚点 fail closed 且不覆盖损坏字节，以及 `dsh-branch` CLI 的 JSON 预览和缺少 `--id` 的退出码。
- `test/dsh-adapter.test.js` 新增真实适配路径的锚点单元测试：只有写后登记成功才写锚点；`session id`、`tool/call` 序号、callId、artifactId 对齐；预览不改账本或锚点。
- `verify:dsh-host` 在真实 DSH 0.3.0-rc.2 写入流程后新增 `sessionAnchorRecorded`、`branchPreviewReady`、`branchPreviewReadOnly` 检查；实测 `ok: true`，锚点 `eventSeq = 22`、`callId = toolu_2`、`sessionMatchesFinal = true`，预览 `forkDecisionId = d-0002`，恢复文件 `report.txt`，会话未复核警告存在。
- `verify:dsh-flow` 在同一 Skill → MCP → 外部确认 → DSH write 流程后新增 `sessionAnchorRecorded` 检查，实测 `ok: true`，锚点 `eventSeq = 37`、`artifactMatches = true`、`sessionMatchesFinal = true`。
- `verify:dsh-apply-patch` 也断言 `apply_patch` 写入的锚点，见上节。

### 尚未验证/未实现

- 没有接入真实 DSH UI 的 `session/fork`（`ctx.sessionController.fork` 或客户端 Remote），没有验证 workspace 绑定、新 Agent 继承、子会话持久化；锚点的 `boundary` 只是按 DSH 文档的包含语义计算，**没有**在真实 UI/控制器上按这个边界实际 fork。
- 文件回退与对话分叉仍未配对执行：`dsh-branch` 只是两边各自的只读预览。没有事务、顺序、冲突或失败恢复实现；不能把预览当作已回退或已分支。
- 还没有把 MCP `beat_plan`/`beat_next` 的创建/提问事件映射到会话；锚点只在已登记的 guarded write 之后产生。没有写入的决定或纯状态现状决定没有锚点；fork 出来的新决定在它自己的写入登记前也没有独立锚点。
- 会话/事件是否仍存在于 DSH 存储、是否属于同一工作区，本次没有在预览时校验；`sessionInspected: false` 是如实标记。如果 DSH 清除或迁移了会话，需要后续接入 `sessionQuery`/`sessionData` 的校验。
- 锚点只覆盖本地执行主机；远程 exec host 直接拒绝。`pwsh`、PTC/workflow 程序、外部进程仍不覆盖。真实模型、真实终端确认、真人 UI 确认仍未验证。

## 4. 本轮验证记录

运行环境：Windows x64；项目 Node v24.22.1；DSH 0.3.0-rc.2 的隔离 `DSH_TEST_HOME`（`D:\Agent\.dsh-isolated` 及重新用 setup 脚本建立的 `D:\Agent\.dsh-isolated-2`）；所有 DSH 验证使用 mock Messages 模型和临时目录，不读取或复制真实凭据，不改日常 `desktop` profile。

| 命令 | 结果 |
|---|---|
| `npm test` | **186 通过 / 0 失败 / 0 跳过**；原 177 项加 9 项新增/扩展（`test/dsh-anchors.test.js` 4 项，`test/dsh-adapter.test.js` 从 6 增至 11 项） |
| `npm run check` | 通过；**100 个 JavaScript 文件** |
| `npx -y node@20 --test` / `npx -y node@20 scripts/check.js` | Node **20.20.2**：**186/186**、100 个 JS 语法检查通过；Node 24.22.1 的 `npm test` 同为 186/186 |
| `npm pack --dry-run --ignore-scripts --json` | **94 个文件**（新增打包的 `src/hosts/apply-patch.js`、`src/hosts/dsh/anchors.js`、本报告；脚本与测试仍不进入包） |
| `node scripts/verify-package.js` | `ok: true`、`packageFiles: 94`；安装包内 Skill/面板/DSH bundle 入口均包含，`dshEntryLoadable: true`，官方 MCP 客户端旧/新协议调用十个工具通过 |
| `npm run verify:panel-ui` | `ok: true`（无头 Chrome 13 项面板检查仍通过；本轮未改面板） |
| `node scripts/verify-dsh-host.js` | `ok: true`，9 项检查（新增锚点、只读预览及预览前后字节不变） |
| `node scripts/verify-dsh-guard.js` | `ok: true`（同步 guard 在真实 DSH 工具管线内重新读账本并拒绝） |
| `node scripts/verify-dsh-mcp-skill.js` | `ok: true`（DSH 自带 MCP 客户端发现十个工具、Skill 加载、`beat_status`） |
| `node scripts/verify-dsh-flow.js` | `ok: true`（Skill → MCP plan/next/decide → 外部测试确认 → DSH write → 自动登记/核验 + 会话锚点） |
| `node scripts/verify-dsh-question.js` | `ok: true`，无客户端时 `askTimed` 约 312 ms 返回 `pending: true`、`answerCount: 0` |
| `node scripts/verify-dsh-web-question.js` | `ok: true`，真实 DSH Web UI 的自动点击探针在 0.3.0-rc.2 仍通过（`elapsedMs: 119`，33 个工具，含 `write`）；点击者是脚本不是真人 |
| `node scripts/verify-dsh-fork.js` | `ok: true`（更新为 0.3 SessionData API；父会话 seqAtFork=18、最后事件 `session/title` seq 17，子会话 `inheritedEventCount=18`、`seq=22`、`isSeeded=true`、`liveLookup=true`，`ownEvents` 从带 `inherited: true` 的 `session/end-seed` 开始，后接合成 `tool/result`、`step/end`、`turn/end`，`parentSession=null`） |
| `node scripts/verify-dsh-apply-patch.js` | `ok: true`，7 个主请求，11 项检查全部通过（见第 2 节） |
| `node scripts/setup-dsh-test-profiles.js` | 在第二个隔离 `DSH_TEST_HOME` 上创建 6 个 headless 测试 profile；随后 host/guard/fork/mcp-skill/flow/question 均通过；只在测试 home 内安装测试插件，拒绝等于用户 `DSH_HOME` 的路径 |

复现顺序：先设置隔离的 `DSH_TEST_HOME`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`，运行 `node scripts/setup-dsh-test-profiles.js` 建立测试 profiles，再运行各 `verify:dsh-*`。`verify:dsh-web-question` 自己建临时 web profile，不需要上述 profile。`npm run verify:dsh-*` 的 DSH profile 准备以前是手动步骤，本轮新增 setup 脚本；脚本只在给定隔离 home 内工作。

## 5. 改动文件

- 新增：`src/hosts/apply-patch.js`、`src/hosts/dsh/anchors.js`、`scripts/verify-dsh-apply-patch.js`、`scripts/setup-dsh-test-profiles.js`、`test/dsh-anchors.test.js`、`docs/phase-3-dsh-session-anchors.md`。
- 修改：`src/hosts/dsh/index.js`（apply_patch、锚点写入、非本地 exec host 拒绝）、`src/hosts/codex.js`（复用解析器）、`src/core/messages.js`（新安全错误码）、`src/cli/args.js`、`src/cli/main.js`（`dsh-branch`）、`dsh/cordis.patch.yml`、`src/hosts/dsh/locale/*.json`、`package.json`（验证与 setup 脚本）、`test/dsh-adapter.test.js`、`test/package.test.js`、`scripts/verify-dsh-host.js`、`scripts/verify-dsh-flow.js`、`scripts/verify-dsh-fork.js`、`scripts/dsh-fork-probe/index.js`。
- 文档：本报告、`docs/dsh-native-fork.md`、`docs/architecture.md`、`docs/development-plan.md`、`README.md`、`handoff/dsh/progress.md`、`handoff/NEXT-CONVERSATION.md`（以及 1D 报告的后续入口）。

## 6. 下一步

1. 把只读锚点预览接到真实 DSH UI/`sessionController.fork`：先在隔离 Web/headless 中验证按锚点边界 fork 的实际效果、workspace 绑定和子 Agent 继续运行，再设计可恢复的“文件回退 + 会话分叉”配对。当前没有执行端，不能把预览当作已完成分叉。
2. 在宿主内复核锚点：用 `sessionQuery`/`sessionData` 检查 session 仍存在、`eventSeq` 仍指向对应 `tool/call`、工作区一致；把 `sessionInspected` 变成真实校验结果而不是提示。
3. 把 MCP 创建决定/提问位置纳入锚点（需要解析 MCP 工具调用结果并处理失败/重试）；为 fork 出来的新决定补独立锚点。
4. 继续多目标自动快照、`pwsh`/PTC/外部写入边界；真实 DSH 模型、真人确认仍不在本轮通过范围内。
