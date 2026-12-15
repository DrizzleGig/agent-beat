# agent-beat · Phase 2 报告：DSH 宿主适配、第一条硬闸与 MCP/Skill 隔离试用

> 后续更新（2026-12-15）：DSH 已升级到 0.3.0-rc.2，重新验证、`apply_patch` 写门禁与决策会话锚点见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)。本报告保留 0.2.2-rc.5 当时的证据与边界。

2026-12-15。DSH 版本 **0.2.2-rc.5**，Windows x64，Node v24.22.1。核心仍不导入 DSH API；宿主代码只在 `src/hosts/dsh/`、`dsh/cordis.patch.yml` 和包的 DSH 导出中。MCP/Skill 试用使用 DSH 自带的 MCP 客户端和 Skill provider，也不进入核心。DSH 原生会话分叉和交互决策的进一步 API 探索见 [DSH 原生会话分叉与交互决策探索](dsh-native-fork.md)。

**结论：第一条硬闸已在真实 DSH headless 进程的工具体系中跑通，pre-execute 拒绝、同步 guard 拒绝和确认后的自动快照/登记都分别实测；同一轮还验证了 DSH 自带 MCP 客户端能发现十个 `mcp__agentbeat__beat_*` 工具、DSH Skill provider 能发现并加载随包 Skill，并成功执行只读 `beat_status`。** 但模型响应由本地模拟的 Messages 接口生成，人工确认由隔离测试脚本在 DSH 进程外调用核心确认通道模拟；**真实模型、真实人工操作的来源和 GUI 插件页仍未验证**；真实 DSH Web UI 的 `userQuestions` 卡片与选项提交已由自动点击探针跑通，但点击者是测试脚本而不是真人。本地面板的受控决定确认与回退已在 [1D 报告后续补充](phase-1d-report.md) 中验证（仅已有选项/草稿和已预览回退），不属于本 DSH 试验。不能据此把整个阶段 2 标为完成。

## 交付

| 位置 | 内容 |
|---|---|
| `src/hosts/dsh/index.js` | DSH 子路径插件 `agent-beat/dsh`。只注册 `tools/pre-execute`、`tools.guard`、`tools/post-execute`，不注册人工确认入口 |
| `src/core/sync.js` | 同步只读门禁 `gateProjectSync` / `readLedgerSync`：每次重新读取账本、复核项目根和恢复日志，再调用共享的 `evaluateGate` |
| `src/core/paths.js`、`src/domains/code/operations.js` | 同步路径校验与操作检查，和异步 gate 使用同一套路径/操作规则 |
| `src/core/messages.js` | 可脱敏的核心错误码消息；MCP 与 DSH 共用 |
| `dsh/cordis.patch.yml`、`locale/*.json`、`icon.svg`、`src/hosts/dsh/locale/*` | DSH bundle 元数据、子路径插件条目、原始图标和英中说明 |
| `scripts/verify-dsh-host.js` | 可选端到端隔离宿主检查（真实 DSH headless 进程 + 本地模拟 Messages API） |
| `scripts/verify-dsh-guard.js` | 可选同步 guard 拒绝验证；需要测试 profile 加装一个只在测试环境使用的故障注入插件 |
| `scripts/dsh-guard-mutator/` | 上述故障注入插件的源码；不进入 npm 包，不安装到日常 profile |
| `scripts/verify-dsh-mcp-skill.js` | 可选 DSH MCP/Skill 隔离试用（真实 DSH headless + 本地模拟 Messages API） |
| `scripts/verify-dsh-flow.js` | 可选 Skill + MCP `beat_plan`/`beat_next`/`beat_decide` + 外部确认 + guard 写入 + 自动产物登记的集成流程（模拟模型） |
| `examples/dsh-mcp.patch.yml` | 在 DSH profile 中插入 agent-beat MCP 连接的示例 patch |
| `scripts/verify-dsh-fork.js`、`scripts/dsh-fork-probe/` | 可选 DSH 原生 SessionStore fork 探针；只用于隔离测试 profile |
| `scripts/verify-dsh-question.js`、`scripts/dsh-question-probe/` | 可选 `userQuestions.askTimed` 无客户端探针；只用于隔离测试 profile |
| `scripts/verify-dsh-web-question.js` | 可选真实 DSH Web UI `userQuestions` 回答探针（自动 Chrome 点击，临时隔离 home/profile，mock 模型） |
| `docs/dsh-native-fork.md` | DSH 原生会话分叉、回滚与交互决策 API 的探索记录（未接入产品） |
| `test/gate-sync.test.js`、`test/dsh-adapter.test.js` | 4 + 6 项新增测试 |

### 插件运行方式

1. **发现项目**：从会话有效工作目录向上寻找 `.agent-beat/ledger.json`；也可在 bundle 行配置显式 `root`。`scopeId` 默认 `default`，`guardTools` 默认 `['write','edit']`。
2. **pre-execute（异步）**：先读当前账本并执行共享 gate。若结果是 `ARTIFACT_REQUIRED` 且只对应一个已提交、单目标的决定，由核心准备写前快照；已有 prepared 产物时复用其操作号。多目标决定或已有 recorded 产物会拒绝，不会伪造部分基线或重复使用产物。
3. **guard（同步，最终拒绝层）**：重新读取账本并复核项目身份、恢复日志、路径和 gate；只有门禁本身放行，或 pre-execute 留下的 claim 与本调用、路径、scope 和当前 revision 全部一致时才放行。它不替代异步快照校验。
4. **post-execute**：对本次调用产生的文件执行核心 `record`，随后调用核心 `verifyDecision`；未观察到变化时尝试 `abort`。记录/核验失败会留在账本中供人工检查，不吞掉宿主工具自身的结果。
5. **确认边界**：插件不调用 `approval`、`userQuestions` 或任何 approve/grant API；DSH 内仍没有可信人机确认通道，确认必须在 DSH 进程外通过独立终端或已认证本地面板完成（面板只能确认已有选项/草稿或已预览回退）。写前快照只在决定已经由人工提交之后才自动准备。

### 当前覆盖边界

- 只覆盖 DSH 的 `write` 和 `edit` 工具（可配置）。**`pwsh` 和外部进程写入不在保证范围内**。
- 自动快照目前只支持**单目标**的已提交决定。多目标决定会得到 `ARTIFACT_REQUIRED` 拒绝；不会用单文件快照假装覆盖整组。
- 插件假设 DSH `write/edit` 的 `file_path` 按会话工作目录解析；实际 DSH 试验使用相对路径 `report.txt`，绝对路径和 `edit` 只由单元测试覆盖。
- claim 仅保存在进程内 `WeakMap`，没有 DSH 专用的持久执行回执。pre-execute 与 post-execute 之间被强杀时，已准备但未登记的产物会留在账本中，下一条 gate 会要求人工处理；这符合保守降级，但未做故障注入实测。
- DSH 的 `approval`、原生用户提问、会话分叉和对话回滚尚未接到 agent-beat；核心仍保持宿主无关。

## 隔离宿主试验

### 环境

- 用户日常 DSH profile 未修改；凭据未读取、未复制。只用临时 `DSH_HOME` 下的测试 profile `agentbeat-test`。
- 用 DSH 自带 headless 默认 profile 创建初始 profile，再运行 `dsh plugin --profile agentbeat-test add D:\Agent\agent-beat`。安装结果是到本地 checkout 的 `link:`，profile 的 `dsh.profile.bundles` 自动包含 `agent-beat`。
- 测试 profile 只额外禁用了 `session-title-llm`，避免无谓的标题生成模型请求干扰模拟模型计数。
- 运行 DSH CLI 时使用安装的 Electron 可执行文件并设置 `ELECTRON_RUN_AS_NODE=1`；移除 `DSH_PROFILE`、`DSH_PROFILE_DIR`、`DSH_SESSION_ID`，只保留临时 `DSH_HOME`。
- 本地模拟 Messages API 只监听 `127.0.0.1` 随机端口；通过 `DEEPSEEK_BASE_URL` 和 `DEEPSEEK_API_KEY=agent-beat-test-key` 指向它。它没有访问真实 DeepSeek 服务，也不包含真实密钥。

### 流程

1. 临时项目初始化账本，写入有效证据；通过核心规划一个未确认的高风险 `api` 决定，目标为 `report.txt`。
2. 启动 DSH headless 任务。模拟 Messages API 在第一次模型请求中返回 `write` 工具调用（`toolu_1`，写 `report.txt`）。
3. 真实 DSH 工具管线调用 agent-beat 插件。第一次 `tool_result` 为错误，结构化 code 与文本都来自 `PENDING_DECISIONS`；文件未写入。
4. 第二个模型请求到达模拟服务时，**测试脚本**（DSH 进程外）通过核心测试通道 `reviewDecision` 确认该决定，随后模拟模型返回第二个 `write` 工具调用（`toolu_2`）。
5. 插件重新读取外部更新后的账本，自动准备单目标快照，同步 guard 放行；DSH 完成写入。post-execute 登记并核验文件，账本出现状态为 `recorded` 的 `dsh-...` 操作产物。
6. 第三个模型请求返回结束文本 `DONE`，DSH 进程退出 0。

### 实测证据

运行：

```powershell
$env:DSH_TEST_HOME = '<隔离的 DSH_HOME>'
node scripts/verify-dsh-host.js
```

结果：`ok: true`，子进程退出 0；三个主代理模型请求；第二次和第三次请求带有工具结果。

第一次工具结果（截取）：

```json
{"type":"tool_result","callId":"toolu_1","status":"error","result":"Error: agent-beat PENDING_DECISIONS: Related writes are blocked by pending decisions. [d-0001]","error":{"name":"agent-beat","code":"PENDING_DECISIONS","reason":"agent-beat PENDING_DECISIONS: Related writes are blocked by pending decisions. [d-0001]"}}
```

第二次工具结果为 `completed`，文件内容为 `confirmed write\n`；账本中该决定为 `committed`，产物为 `recorded`（本次实测 revision 6）。测试同时校验 `sawDeniedToolResult`、`sawSecondWriteAfterExternalConfirmation`、`fileWritten`、`artifactRecorded`、`decisionCommitted` 全部为真。

这也覆盖了“外部更新后同一会话不能继续使用旧判断”：第一次调用被拒后，DSH 进程外确认决定，第二次调用在同一宿主进程内重新读取了新账本并被放行。**但这里的“外部确认”是测试通道，不是用户真实操作终端。**

### 同步 guard 直接拒绝验证

上面的 `verify-dsh-host` 拒绝来自 pre-execute。为单独验证最终同步 guard，另建隔离 profile `agentbeat-guard`，只在其中增加一个测试专用插件（源码 `scripts/dsh-guard-mutator/`，安装为 profile 内的 `agent-beat-guard-mutator` 并加入该 profile 的 `cordis.patch.yml`）：它包在 `tools/pre-execute` 外，等 `next()` 返回 `allow` 后、pipeline 进入 guard 前，在账本中添加一个针对 `guard-probe.txt` 的待确认决定。该插件不是 agent-beat 产品代码，也没有写入包或用户 profile。

运行：

```powershell
$env:DSH_TEST_HOME = '<隔离的 DSH_HOME>'
node scripts/verify-dsh-guard.js
```

结果：`ok: true`，子进程退出 0。测试插件记录 `preExecuteDecision: {"kind":"allow"}`；随后真实 DSH guard 返回拒绝，工具结果为：

```json
{"type":"tool_result","callId":"toolu_guard","status":"error","result":"Error: agent-beat PENDING_DECISIONS: Related writes are blocked by pending decisions. [d-0001]"}
```

`guard-probe.txt` 未创建，账本中只有新加入的 `d-0001`（`proposed`），没有产物；校验 `preExecuteWasAllow`、`guardDeniedTheWrite`、`fileNotWritten`、`pendingDecisionStillOpen`、`noArtifactCreated` 全为真。这说明 guard 确实在真实 DSH pipeline 中执行，并因重新读取到的新账本而拒绝；但这是运行时故障注入，不是自然竞态样本。

### DSH MCP 与 Skill 隔离试用

另建隔离 profile `agentbeat-mcp-skill`，只验证真实模型会用到的 MCP 连接和 Skill 发现：

- 从 headless 默认 profile 创建 profile，并在 `cordis.patch.yml` 插入 `@deepseek-ai/dsh-mcp-client` 行：`serverName: agentbeat`、`transport: stdio`，通过 DSH 的 Node/Electron 可执行文件启动 `<checkout>/bin/agent-beat-mcp.js --root <临时项目>`。
- 把仓库内的 `skills/agent-beat/SKILL.md` 复制到 `<临时项目>/.dsh/skills/agent-beat/SKILL.md`，由 DSH 文件系统 Skill provider 扫描发现。
- 通用配置模板见 `examples/dsh-mcp.patch.yml`；测试 profile 只是把 `<checkout>` 和 `<临时项目>` 替换成当前路径。
- 运行 `node scripts/verify-dsh-mcp-skill.js`（本地模拟 Messages API 驱动 agent loop）。实际结果 `ok: true`，DSH 子进程退出 0，三次主代理请求。

实测观测：

- 第一次请求的工具列表包含 `skill` 和全部十个 `mcp__agentbeat__beat_*` 工具。
- 首轮消息中出现了 `<available_skills>` 目录并包含 `agent-beat`。
- 模拟模型调用 `skill {name: "agent-beat"}` 后，工具结果包含 `<skill_content name="agent-beat">` 和仓库 Skill 的完整正文。
- 随后调用 `mcp__agentbeat__beat_status`，工具结果为 `{"ok":true,"revision":0,"schemaVersion":3,...}`。
- 校验 `skillToolExposed`、`allTenMcpToolsExposed`、`skillCatalogSeen`、`skillLoaded`、`mcpStatusResultSeen` 全为真。

该试用证明了 DSH 0.2.2-rc.5 的 MCP 客户端、工具命名空间和文件系统 Skill provider 能发现并加载本仓库的 Skill；但**模型仍是本地模拟**，而且只实际调用了只读的 `beat_status`，没有在 DSH 中通过 MCP 调用 `beat_plan`、`beat_decide`、`beat_artifact` 或走完整写入链。

### Skill + MCP + guard 集成流程（模拟模型）

另建隔离 profile `agentbeat-flow`（headless + agent-beat bundle + `@deepseek-ai/dsh-mcp-client`），项目含有效证据和 `.dsh/skills/agent-beat/SKILL.md`。运行 `node scripts/verify-dsh-flow.js`；使用真实 DSH headless 进程和本地模拟 Messages API：

1. 模拟模型先加载 `skill { name: "agent-beat" }`。
2. 模型调用 `mcp__agentbeat__beat_plan`，为 `report.txt` 提交一个高风险提案（`NO_ACTIVE_GRANT`）。
3. 模型调用 `mcp__agentbeat__beat_next` 预留确认请求，再调用 `mcp__agentbeat__beat_decide` 以 `source: "model-relayed"` 转述选项 `a`（只保存草稿，不能确认）。
4. 测试脚本（DSH 进程外）通过核心测试通道 `reviewDecision` 确认决定，然后模拟模型调用 DSH `write` 写入 `report.txt`。
5. agent-beat DSH guard 自动准备单目标写前快照并放行；DSH 完成写入后，post-execute 登记并核验产物。

本次实测 `ok: true`，子进程退出 0，六个主代理请求：

- `skillCatalogSeen`、`skillLoaded`、`planToolExposed`、`nextToolExposed`、`decideToolExposed`、`writeToolExposed`、`planResultSeen`、`nextToolCompleted`、`decideToolCompleted`、`requestAuditSeen`、`draftAuditSeen`、`externalConfirmationApplied`、`decisionCommitted`、`artifactRecorded`、`fileWritten`、`decisionVerified`、`sequenceCompleted` 全部为真。
- 账本：revision 8；决定 `d-0001` 为 `committed` / `resolvedBy: human`；产物为 `dsh-...` 且状态 `recorded`。
- 该流程证明了 Skill、MCP `beat_plan`/`beat_next`/`beat_decide` 写路径、外部确认、DSH guard 自动快照和写后登记可以在同一个真实 DSH 进程中串起来；**模型仍是模拟，人工确认是测试通道**，不能把它当作真实模型或真实终端验收。

### `userQuestions` 无客户端探针

为验证“没有 DSH UI/客户端时，交互问题不会被误当成已确认”，新增测试专用 profile 插件 `scripts/dsh-question-probe/` 和脚本 `scripts/verify-dsh-question.js`。插件在真实 `tools/post-execute` waterfall 中调用 `ctx.userQuestions.askTimed`，传入当前 live agent、工具 `callId`、一个问题和一个 300 ms 超时，只记录结构信息（不写回答文本或会话正文）。测试 profile `agentbeat-question-probe` 是隔离 headless profile，另禁用 `session-title-llm`。

复现需把 `scripts/dsh-question-probe/` 作为包放进隔离 profile 的 `node_modules`，并在该 profile 的 `cordis.patch.yml` 插入插件行；环境要求为 `DSH_TEST_HOME`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`，脚本拒绝把测试直接跑在用户 `DSH_HOME` 上。

本次实测 `ok: true`，DSH 子进程退出 0，两个主代理请求，`write` 工具执行并写入文件。探针标记：

```json
{
  "ok": true,
  "tool": "write",
  "agentPresent": true,
  "callIdPresent": true,
  "elapsedMs": 307,
  "pending": true,
  "answerCount": 0
}
```

两次运行中 `elapsedMs` 分别为 307 ms 和 301 ms。这证明在没有连接 DSH 客户端/UI 的 headless 环境中，`askTimed` 按预期超时并返回 `pending`，不会自动回答，也不会被脚本当成人工确认。它**没有**验证真实 DSH UI 能回答、回答来源是否可信、并发会话或模型能否诱导回答；适配器仍不把 `userQuestions` 接入人工确认路径。

### 真实 DSH Web UI 回答探针（自动点击）

为验证真实 DSH Web UI 能显示并提交 `userQuestions`，新增可选脚本 `scripts/verify-dsh-web-question.js`。脚本需要 `DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE` 和本机 Chrome/Edge，自己创建临时 DSH home、从默认 `web` profile 生成隔离 profile、安装测试专用 question probe 插件，并生成只指向临时工作区的 `workspace.json`；它不会使用日常 profile、用户工作区或真实凭据。脚本启动本地 mock Messages API 和 DSH web server，用 Chrome DevTools 自动操作真实页面：

1. 在 Web UI 中选择隔离工作区并发送一个任务；
2. mock 模型返回 `write` 工具调用；
3. 测试插件在 post-execute 中调用 `userQuestions.askTimed`；
4. Web UI 显示问题卡片，测试脚本自动选择 `Confirm probe` 并点击提交；
5. `askTimed` 返回答案，写文件完成，mock 模型收到带 tool_result 的第二次请求。

本次 `ok: true`，全部检查为真：

- `webUiRendered`、`modelReady`、`questionCardShown`、`writeToolExposed`、`noAutoAnswerBeforeClick`、`answerClicked`、`askTimedResolved`、`selectedConfirmProbe`、`fileWritten`、`modelReceivedToolResult`、`handlerCompleted`。
- 两个主代理请求：第一次没有 tool_result，第二次有 tool_result。
- 标记：`timeoutMs: 60000`、`elapsedMs: 44`、`pending: false`、`answerCount: 1`、`answers[0] = { id: "confirm", selected: ["Confirm probe"] }`；点击前没有 marker 文件。
- 文件内容为 `web question probe\n`；mock 处理器无错误。

边界：这是**真实 Web UI + 自动点击**，不是真人操作；页面操作依赖 DSH 0.2.2-rc.5 的中文 UI 标签，模型是本地 mock。它证明 UI 回答通道存在并能把所选选项送回 `askTimed`，但没有证明回答来源是真人、真实用户不会误点、并发会话/模型诱导下的行为，也没有把 `userQuestions`/`approval` 接入 agent-beat。无客户端时仍按上一节返回 `pending`。

复现：准备好 DSH 安装环境与 Chrome/Edge 后运行 `npm run verify:dsh-web-question`；脚本拒绝使用真实凭据，并会在结束时清理临时 home、profile 和浏览器数据。

## 已运行的身份与验证

- `npm test`：**177 通过 / 0 失败 / 0 跳过**（其中新增 4 项同步 gate 测试、6 项 DSH 适配器单元测试、1 项面板只读回退预览测试、1 项面板健康检查测试、1 项面板受控回退测试、2 项面板受控决定确认测试、6 项 Claude Code hook 单元测试和 5 项 Codex apply_patch hook 单元测试，见 [1D 报告后续补充](phase-1d-report.md)）。
- `npm run check`：**95 个 JavaScript 文件**语法检查通过。
- `npm pack --dry-run --ignore-scripts --json`：**91 个文件**；包含 DSH bundle patch、根 locale/icon、`src/hosts/dsh/` 子路径入口、说明、DSH MCP 示例、原生分叉探索记录、面板预览/决定确认模块、Claude Code hook（`src/hosts/claude.js`、`bin/agent-beat-claude-hook.js`）和 Codex hook（`src/hosts/codex.js`、`bin/agent-beat-codex-hook.js`）。
- `node scripts/verify-package.js`：`ok: true`；`dshBundleEntryIncluded: true`、`dshEntryLoadable: true`；十个 MCP 工具仍通过官方客户端双协议验证。
- `node scripts/verify-dsh-host.js`：`ok: true`（见上）。
- `node scripts/verify-dsh-guard.js`：`ok: true`（真实 DSH 同步 guard 拒绝，见上）。
- `node scripts/verify-dsh-mcp-skill.js`：`ok: true`（真实 DSH MCP 客户端 + Skill provider，见上）。
- `node scripts/verify-dsh-flow.js`：`ok: true`（真实 DSH headless 中 Skill + MCP `beat_plan`/`beat_next`/`beat_decide` + 外部测试通道确认 + guard 自动快照/登记流程，见上）。
- `node scripts/verify-dsh-fork.js`：`ok: true`（真实 DSH headless 中 SessionStore 原生 fork 探针，见 [探索记录](dsh-native-fork.md)）。
- `node scripts/verify-dsh-question.js`：`ok: true`（真实 DSH headless 中 `userQuestions.askTimed` 无客户端超时返回 pending，见上）。
- `node scripts/verify-dsh-web-question.js`：`ok: true`（真实 DSH Web UI 中问题卡片与选项由自动点击提交，`askTimed` 返回所选选项，见上）。
- `git diff --check` 无输出；本轮新增文本文件无 BOM、无 CRLF。

## 未验证与风险

- **真实模型未验证**：隔离 DSH_HOME 没有模型凭据；直接运行普通 headless 任务得到 `MISSING_CREDENTIAL`。本轮没有复制用户凭据。MCP/Skill 试用由本地模拟 Messages API 驱动；只读试用只调用了 `beat_status`，集成流程已调用 `beat_plan`/`beat_next`/`beat_decide` 写路径，但外部确认是测试通道而非真实终端。
- **真实用户终端/面板确认未与 DSH 联调**：DSH 宿主内拒绝后，本报告的确认动作由测试脚本完成；独立终端的 `agent-beat decide` 和本地面板确认都在 DSH 之外验证过，但没有与这条 DSH 调用链合并成真实用户操作。`userQuestions` 已通过无客户端 pending 和真实 Web UI 自动点击两条探针，但回答者仍是自动化脚本，不能声明为真人确认。
- **GUI 安装/展示未验证**：只用 `dsh plugin add` 安装，并通过 `--dump-config` 看到 `agent-beat/dsh` 行；Plugin Manager 页面、图标和详情页未做视觉验证。
- **工具覆盖有限**：`pwsh`、外部脚本、编译器、Git 操作和任意本地进程都不受该插件约束；任何能直接写文件或调用这些工具的执行器仍可绕过。
- **DSH 其他模式**：未测试 PTC/嵌套调用、并发写同一文件、沙箱/审批交互、插件热更或卸载。同步 guard 拒绝是用测试专用插件注入版本变化验证的；没有在真实用户/外部进程的自然竞态下复现。原生会话 fork 已做低层 API 探针（见 [探索记录](dsh-native-fork.md)），但尚未接入 agent-beat 决策树、未验证 UI 分叉和新 Agent 继续运行；`approval`/`userQuestions` 未接入，`userQuestions` 已用无客户端 pending 和 Web UI 自动点击探针验证 plumbing，真实真人回答与来源仍未验证。
- **持久回执**：目前只有操作号绑定和账本内 artifact 状态，没有写入“宿主调用 ID”的持久 schema 字段；异常终止后的自动恢复策略仍待做故障注入。
- 当前完整测试集在 Windows 上已用 Node 20.20.2 与 24.22.1 各跑通 177 项（`npx -y node@20 --test` 与 `npm test`）；POSIX 未复测；5 MiB gate 性能边界仍如 1C 报告所述。DSH 宿主探针本身运行在 DSH 安装的 Electron Node 上，不是 Node 20。Claude Code hook（含单目标自动快照/登记）的真实 CLI + mock 模型验证见 [1D 报告](phase-1d-report.md)；Codex apply_patch hook 的真实 CLI + mock Responses API 试验和单元测试见同一报告。

## 下一步

1. 在隔离 profile 中接入可用的真实模型（或用户明确授权复制的隔离凭据）复跑 MCP + Skill + guard 组合，记录真实模型工具调用和账本。
2. 用真实交互终端在 DSH 调用之间完成确认，验证实际的拒绝→人工确认→放行路径；当前模拟流程已通过 MCP 调用 `beat_plan`/`beat_next`/`beat_decide`，仍待真实模型复测。
3. 设计整组多目标产物在宿主连续单文件调用中的绑定/登记方案；不要把多目标自动准备伪装成单文件快照。
4. 评估把 `pwsh`/shell 工具和 DSH 文件服务的写意图纳入单调拒绝，或明确在 UI 文档中声明不可覆盖边界。
5. 继续探索 DSH 原生 `userQuestions`、会话分叉与对话回滚事件，并保持核心不导入宿主 API；继续用真实 DSH UI 验证真人回答来源和并发行为（自动点击的 UI 通道已验证），本地面板不属于 DSH 内确认。
