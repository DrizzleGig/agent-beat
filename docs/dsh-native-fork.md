# DSH 原生会话分叉与交互决策探索

2026-12-15（初版基于 DSH 0.2.2-rc.5；同日 Phase 3A 在 DSH 0.3.0-rc.2 重验并实现只读锚点，见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)；Phase 3B 实现并实机验证分支命令，见 [Phase 3B 报告](phase-3b-dsh-branch-execution.md)；Phase 3C 添加 MCP 创建锚点、多目标整组快照和严格外部工具边界，见 [Phase 3C 报告](phase-3c-anchors-boundaries-panel-writes.md)）。**状态：决策→DSH 会话锚点、只读 `dsh-branch` 预览已实现；Phase 3B 已实现 `/agent-beat branch <id> confirm`：宿主内 `sessionQuery` 校验、核心 `dsh-command` 文件回退、`ctx.sessionController.fork` 配对和可重试/adopt 分支日志，并在真实 Web UI + 本地 mock 模型中自动化通过。低层 fork 探针已在 0.3 SessionData API 上重跑。Phase 3C 的记录写入锚点之外还记录了成功的 `beat_plan` 调用位置。文件回退与会话分叉仍非原子事务；`beat_next`/fork 决定自身锚点、两个分支并存/崩溃恢复矩阵、真实模型与真人确认尚未完成；Web UI 自动点击/输入不是真人回答。**

> **Phase 3D 追加：** 已补上 `beat_next` 首次展示决定时的提问锚点（`creationAnchors` 中 `tool` 为 `beat_next`；已有 `beat_plan` 创建锚点时不可重绑），并补 CLI/MCP/认证面板跨入口 smoke、DSH artifact lease 持久化；见 [Phase 3D 报告](phase-3d-git-forensics-and-codex-plan-audit.md) B6–B8。本文关于 `beat_next` 锚点未做的段落是 Phase 3C 时点；fork 决定自身锚点、按锚点直接分支、分支强杀矩阵仍未做。

## 结论

DSH 已经提供原生的会话分叉能力，但没有发现“原地回退当前会话并删除后续历史”的公开通道。分支是**从某个事件位置复制一段前缀到新会话**，来源会话保持不变。对 agent-beat 来说，对话分叉和文件系统回退是两条必须协调、不能混为一谈的操作：

- DSH 的会话分叉只复制对话事件和会话元数据；它**不会复制工作区文件**。
- agent-beat 已有分支/回退只处理账本和文件字节，不包含 DSH 会话历史。
- 要把两者接起来，需要把 agent-beat 的决策节点或文件操作映射到 DSH 会话 ID 和事件序号。Phase 3A 已实现“已登记写入决定 → session id + `tool/call` 事件序号”的宿主锚点与只读 `dsh-branch` 预览（见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)）。Phase 3B 新增源会话人类命令 `/agent-beat branch <id> confirm`：先由 `sessionQuery` 复核 live 锚点，再提交核心 `dsh-command` 回退交易，然后用 `ctx.sessionController.fork` 在锚点边界创建子会话；`.agent-beat/host/dsh/branches.json` 记录并支持重试/adopt（见 [Phase 3B 报告](phase-3b-dsh-branch-execution.md)）。顺序是“先回退文件、再 fork 会话”，两者仍是分开的持久提交，不是原子事务。

## 已核对的宿主 API

### 1. 会话存储层的原生分叉

> **0.3.0-rc.2 更新：** 这里的旧低层重载 `ctx.sessions.fork(source, boundary, childId)` 已移除。现在用 `source.readonlyView().fork(childId, { at })` 得到子 Session data，再 `ctx.sessions.prepare(childData, { mode: 'create' })`、`await childData.flush()`、`enter`、`announce` 发布（或交给 `ctx.agents.createFromData`）。`scripts/verify-dsh-fork.js` 已按 0.3 API 更新并重新通过；详见 Phase 3A 报告。下面保留 0.2.2-rc.5 的 API 记录。

`@deepseek-ai/dsh-session` 的 `ctx.sessions.fork(source, boundary?, childSessionId?)`：

- `source` 是 live `Session` 或会话 ID。
- `boundary` 是**包含**在子会话中的源事件序号；省略时使用源会话最后一条事件。空会话可以 fork 出空子会话。
- 精确复制源事件前缀。若切在打开的 turn/step 中，子会话会补上 fork 专用的合成工具结果、步骤结束和回合结束事件；已关闭的步骤不变。
- 返回一个独立的 live `Session`。`inheritedEventCount` 只统计复制的前缀，不包含 fork 追加的合成结束事件。
- README 明确说这条 Host API 不做来源关系记录（`parentSession` 用于子代理的直接创建者；普通 fork 子会话没有 `parentSession`）。

### 2. UI/会话控制器的 fork 路径

读取 `@deepseek-ai/dsh-api-session-controller` 的源码可见，客户端会话分叉走的是另一条路径：

- 客户端 UI 的“分支”按钮调用 session controller 的 `session/fork` 命令，默认边界是 `latestCompletedPrefixBoundary`（最新已完成 turn 及其独立的尾部事件），不接受没有完成 turn 的会话作为默认分叉点；显式 `atSeq` 可以是更早的任意存在事件，包括打开的 turn 内的位置。
- 代码用 `buildForkSeed(source.events, boundary)` 构造 `session/end-seed` 及 fork 合成事件，然后通过 `ctx.agents.create({ sessionId, seed, inheritedEventCount, meta: { cwd, isSeeded, agentPreset }, setup })` 创建**新 Agent**，使用源会话的 cwd 和 preset，再把子会话加入源会话所在的 workspace（`workspace.attachSession`）。`forkWorkspace` 只是查找并复用原 workspace，不复制文件。
- UI 源事件显示 fork 出来的子会话没有 `parentSession`；客户端可通过 `ctx.sessions.fork({ sessionId, atSeq, increaseTitle, onCreated })` 打开子会话。这是客户端/远程控制通道，和插件里直接调用 `ctx.sessions.fork`（SessionStore）不是同一个 API。
- 客户端文档同样说明：fork 精确复制所选前缀，来源会话不变。没有在已检查的代码/文档中发现原地 rewind/回滚当前会话的公开接口。

### 3. 交互式决策服务

- `ctx.approval.request(req)` 是工具权限审批服务：只返回 `allowed-once` / 拒绝 / 取消 / 不可用，不是多选决定，也不能表达“选择 a 还是 b”。它要求一个已打开的 turn，并将问答写入会话审计。
- `ctx.userQuestions.ask(request)` 是面向用户的问答 waterfall，可返回结构化选择和自定义文本。它要求传入普通 live Agent 的精确实例，拒绝显式 subagent caller；没有 UI answerer 时 `askTimed` 返回 `pending`。隔离 headless 探针已在真实 `tools/post-execute` 中以当前 live agent 和 `callId` 调用 `askTimed(300 ms)`，无客户端时约 301–307 ms 返回 `pending`、无答案（见下文）。另有一个真实 DSH Web UI 自动点击探针：Web UI 显示问题卡片，测试脚本点击选项并提交后 `askTimed` 返回 `{ pending:false, answers:[...selected...] }`。这使它成为候选的宿主真人通道，但**并非已证明的 agent-beat 确认通道**：仍需验证真人回答的来源、自动 answerer 的行为、并发会话和模型是否能诱导答案。
- 当前 DSH 适配器不调用 `approval` 或 `userQuestions`，DSH 内仍没有可信人机确认通道；决定确认在 DSH 进程外通过独立终端或已认证本地面板完成（面板仅支持已有选项/草稿和已预览回退）。

## 真实 DSH 探针

为验证会话存储层的原生 API，新增一个只用于隔离 profile 的测试插件和检查脚本；它们不在产品包内，也不会安装到日常 profile。

- `scripts/dsh-fork-probe/`：测试 profile 插件，在真实 `tools/post-execute` waterfall 返回后调用 `ctx.sessions.fork`，只把结构信息写入临时项目的 `.fork-probe.json`，不写入会话正文。
- `scripts/verify-dsh-fork.js`：启动真实 DSH headless 进程，使用本地模拟 Messages API 驱动一次 `write` 工具调用和一次结束文本；测试 profile 为 `agentbeat-fork-probe`。
- 复现时需在隔离 headless profile 中把 `scripts/dsh-fork-probe/` 作为包 `agent-beat-fork-probe` 放进 profile 的 `node_modules`，并在该 profile 的 `cordis.patch.yml` 插入同名插件行；测试 profile 另禁用了 `session-title-llm` 以减少无关的标题模型请求。
- 运行：`DSH_TEST_HOME=<隔离 DSH_HOME> node scripts/verify-dsh-fork.js`。

0.2.2-rc.5 时实测 `ok: true`，DSH 子进程退出 0：

```text
父会话 seqAtFork=17，最后事件为 seq 16 的 tool/call
子会话 inheritedEventCount=17，isSeeded=true，liveLookup=true，parentSession=null
子会话 ownEvents:
  seq 17 session/end-seed
  seq 18 tool/result（fork 合成）
  seq 19 step/end（fork 合成）
  seq 20 turn/end（fork 合成）
子会话最终 seq=21
```

这验证了：真实 DSH 进程中可以直接调用 SessionStore 的 fork；打开的工具调用边界会生成 fork 专用合成结束事件；子会话会出现在 live session store 中。它**没有**验证 UI 的 `session/fork` RPC、workspace 绑定、子会话在新 Agent 中继续运行、Child 是否持久化，或子会话在 UI 中打开。

### 0.3.0-rc.2 复测（SessionData fork）

`scripts/dsh-fork-probe/` 和 `scripts/verify-dsh-fork.js` 已改为在 `tools/post-execute` 中调用 `source.readonlyView().fork(childId, { at: lastEvent.seq })`，然后 `sessions.prepare(childData, { mode: 'create' })`、`await childData.flush()`、`sessions.enter(child)`、`sessions.announce(child)`。在隔离 `DSH_TEST_HOME` 的 headless profile 中实测 `ok: true`：父会话 `seqAtFork=18`、最后事件为 `session/title` seq 17；子会话 `inheritedEventCount=18`、`seq=22`、`isSeeded=true`、`liveLookup=true`、`parentSession=null`；子会话自有事件从带 `inherited: true` 的 `session/end-seed`（seq 18）开始，随后是合成 `tool/result`（19）、`step/end`（20）、`turn/end`（21）。这与旧记录不同：0.3 的父会话最后事件是 `session/title`，边界由探针显式取该事件 seq。它仍**没有**验证 `ctx.sessionController.fork`、UI `session/fork`、workspace 绑定或新 Agent 继续运行。

同一轮还重跑了 `ctx.userQuestions.askTimed` 无客户端探针（300 ms 超时，约 312 ms 返回 `pending: true`、无答案）和真实 DSH Web UI 自动点击探针（`pending:false`、选中 `Confirm probe`、约 119 ms）；后者仍是自动脚本点击。详见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)。

### userQuestions 无客户端探针

- `scripts/dsh-question-probe/`：测试 profile 插件，在真实 `tools/post-execute` waterfall 返回后调用 `ctx.userQuestions.askTimed`，传入当前 live agent 和一个 300 ms 超时，只记录结构信息（不写回答文本）。源码位于隔离 profile 的 `node_modules/agent-beat-question-probe`，不进入产品包。
- `scripts/verify-dsh-question.js`：启动真实 DSH headless + 本地模拟 Messages API，测试 profile 为 `agentbeat-question-probe`；profile 另禁用 `session-title-llm`。
- 运行：`DSH_TEST_HOME=<隔离 DSH_HOME> npm run verify:dsh-question`，需要 `DSH_INSTALL_DIR` 和 `DSH_NODE_EXECUTABLE`，并已把测试插件放入隔离 profile。
- 本次实测 `ok: true`，子进程退出 0，两次主代理请求，`write` 写入文件；标记 `agentPresent=true`、`callIdPresent=true`、`elapsedMs=307`、`pending=true`、`answerCount=0`。没有连接 DSH 客户端/UI 时，它不会自动回答，也没有被脚本当作确认。
- 这仍**没有**验证回答是否来自真人、并发会话或模型诱导；当前 DSH 适配器仍不把 `userQuestions` 接入 agent-beat 确认路径。

### 真实 DSH Web UI 自动点击探针

- `scripts/verify-dsh-web-question.js`：自行创建隔离 DSH home、从默认 `web` profile 生成临时 profile、安装测试专用插件、写入只指向临时工作区的 `workspace.json`，启动本地 mock Messages API 和真实 DSH Web server，再用 Chrome DevTools 自动操作页面。
- 流程：在真实 Web UI 发送任务 → mock 模型返回 `write` 工具调用 → 插件在 post-execute 调用 `askTimed(60000 ms)` → Web UI 显示“agent-beat probe”问题卡片 → 测试脚本点击 `Confirm probe` 和“提交” → `askTimed` 返回选择 → 写文件完成 → mock 模型收到 tool_result 并回复 DONE。
- 本次实测 `ok: true`：Web UI 渲染、模型就绪、问题卡片显示、点击前无 marker、点击提交、`askTimed` 解析为 `pending:false`、`answerCount:1`、`answers[0].selected=["Confirm probe"]`、文件写入、mock 收到两次请求（第二次有 tool_result）、处理无错误。标记 `elapsedMs` 为 44 ms（自动点击）；无客户端 headless 探针仍返回 `pending`。
- 边界：点击由自动化脚本完成，不是真人；问题标签和 UI 选择器依赖 DSH 0.2.2-rc.5 的中文 Web UI。它证明 UI 通道 plumbing，不证明真人确认、真实凭据或 `approval` 集成；脚本结束后清理临时 home/profile 和浏览器数据。

## 对 agent-beat 的设计影响

1. **节点映射（已实现宿主校验与执行）。** 决策需要和 DSH 会话/事件位置关联，不能只记录 agent-beat 的决定树节点。映射由宿主适配层产生，核心保持宿主无关：Phase 3A 在 `.agent-beat/host/dsh/anchors.json` 保存“已登记写入决定 → session id + `tool/call` seq”的锚点，`agent-beat dsh-branch --id` 只读合并核心 fork 文件预览。Phase 3B 的源会话命令通过 `sessionQuery.observeSession` 检查源 session、cwd、事件序号和 `tool/call` 的 callId/name；CLI 预览仍不做宿主检查。Phase 3C 另在 `anchors.json` 的 `creationAnchors` 中记录成功的 MCP `beat_plan` 调用位置（真实 flow 已验）；`dsh-branch` 预览会带出该创建锚点。仍缺：`beat_next` “提问”锚点、fork 决定自身锚点与按创建锚点直接分支的入口。
2. **文件和会话必须成对处理。** DSH 的分支共享同一个工作目录。用户从旧决策节点开始新分支时，如果 agent-beat 不把文件恢复到该节点之前的版本，新对话会带着“未来”文件状态继续；反过来只回文件而分叉错会话也会不一致。未来流程需要明确顺序、人工确认和失败恢复。
3. **UI 路径优先。** 产品级分支应复用 DSH 的 `session/fork` UI/远程路径，让新会话真正有 Agent 和 workspace；直接调用 `ctx.sessions.fork` 只适合做 Host 探针或低层实验。
4. **交互式确认需要单独验收。** `userQuestions.ask` 返回宿主 UI 的回答，但必须用真实 DSH UI 实测，并证明没有界面时不会误认为已确认；不能仅凭 API 存在就把 DSH 聊天回答接入 agent-beat 的人工确认。

## 下一步

- ~~设计并实现 decision/branch → DSH 会话 ID 与事件序号的宿主侧映射；先做只读预览，不自动回退文件。~~（Phase 3A 已实现已登记写入决定的锚点；Phase 3C 实现成功的 MCP `beat_plan` 创建锚点。仍缺 `beat_next` 提问位置和 fork 决定自身锚点。）
- ~~用 `sessionQuery`/`sessionData` 在宿主内复核锚点的 session/eventSeq；实现“文件回退 + 会话分叉”的顺序与失败恢复。~~（Phase 3B 已实现 `sessionQuery` 校验、`dsh-command` 回退交易、`sessionController.fork`、分支日志重试/adopt，并在真实 Web UI + mock 模型下通过。仍非原子事务：崩溃窗口需要 adopt，未验证两个分支并存或真实强杀。）
- 在真实 DSH UI 中继续用真人回答评估 `userQuestions.ask` 是否可作为 agent-beat 确认通道（自动点击的 UI plumbing 已验证）；在此之前继续使用独立终端或已认证本地面板确认。DSH 分支命令目前是专用人类命令，尚未把普通 decide/confirm 流程接到 `userQuestions`/`approval`。
- 用隔离项目测试 agent-beat 文件回退与 DSH 对话分叉的配对流程，包括失败、重启和两个分支并存；在此之前 `dsh-branch` 的输出明确是只读预览，`sessionInspected: false`，不能当作已分支或已回退。
