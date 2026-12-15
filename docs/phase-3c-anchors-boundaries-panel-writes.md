# agent-beat · Phase 3C 报告：MCP 创建锚点、多目标快照、外部写入边界与面板受控写入

> Phase 3C 检查点为 209/209 测试、113 JS。之后的 [Phase 3D](phase-3d-git-forensics-and-codex-plan-audit.md) 增加 git 元数据 guard、审计文档，把 DSH artifact lease 持久化到 `anchors.json` 的 `leases[]`，并补 CLI/MCP/panel 跨入口 smoke 与 `beat_next` 首次提问锚点（B6–B8）；当前为 219/219、115 JS。本报告中把 artifact lease 写成进程内/未持久化、把 `beat_next` 锚点列为未做的段落是 3C 时点；真实模型/真人/POSIX/原子分支等剩余边界仍未变。

2026-12-15。在 [Phase 3B](phase-3b-dsh-branch-execution.md) 之后继续完成剩余可落地设计。

**结论：** 在 DSH 适配器中补上了 `beat_plan` 的**创建锚点**（与写入产物锚点分开保存）；允许**整组目标恰好匹配**的已提交决定由 DSH `apply_patch` 自动准备/登记多目标快照；新增可选 `blockUncoveredWrites` 保守边界并在真实 DSH `pwsh` 场景验证；本地实时面板新增**创建决定、自定回答/差分、取消提案、自动选择授权/撤销**，带当前 revision、确认短语和 `local-panel` 审计。**209/209** 测试、**113** 个 JS 文件；新增真实 DSH 探针 `verify:dsh-strict-shell`，面板 UI 新脚本 `verify:panel-ui-writes` 7 项全真。真实模型、真人操作、真实账号/POSIX 与强杀矩阵仍未验证；文件/会话回退仍不是原子事务。

## 1. MCP 创建锚点

**问题：** Phase 3A/3B 的锚点只覆盖“已登记 guarded write”的 `tool/call`；MCP `beat_plan` 创建的问题本身没有映射，无法知道那个决定从哪次 DSH 会话调用出现。

**实现：**

- `.agent-beat/host/dsh/anchors.json` 现在可以有一个可选的 `creationAnchors` 数组（老的四字段文件仍可读；空文件写入时带空数组）。每个创建锚点记录 `{ decisionId, sessionId, eventSeq, eventType: 'tool/call', tool, callId, recordedAt }`。
- DSH 适配器在无 guarded claim 的 post-execute 路径上检查 **`mcp__<mcpServerName>__beat_plan`**（`mcpServerName` 新配置，默认 `agentbeat`）。必须是 `result.isError !== true`、`structuredContent.ok === true`、有 `decision.id`（或同形的 text JSON），且当前账本里确有该决定；然后从 `exec.agent.session.readEvents()` 找到这次 `callId` + `tool` 的 `tool/call` 事件并记录。错误/其他工具/伪造 payload 不会写。
- 同一决定最多一个创建锚点；重复同锚点幂等，换 session/event/call 返回 `DSH_ANCHOR_CONFLICT`，不覆盖。仅 `decisionId` 存在即可（创建时通常还是 proposed；也可能由自动授权直接 committed）。
- `readDshAnchors` 结果包含 `creationAnchors`；已有写入锚点的只读预览 `previewDshBranch` 现在额外返回 `creationAnchor`（无则 `null`，重复冲突 fail closed）。`creationAnchors` 与写入 `anchors` 是两套语义：创建锚点没有 `artifactId`。
- 真实隔离 flow 验证：mock 模型经 DSH MCP 调用 `beat_plan`，`verify-dsh-flow` 新增 `creationAnchorRecorded` 检查通过；`eventSeq: 22`、`tool: mcp__agentbeat__beat_plan`、`callId: msg_plan`、sessionId 与 final 事件一致。写入锚点检查仍通过（`eventSeq` 在原流程里另计）。

**仍未做：** `beat_next` “提问/展示”锚点、fork 决定的独立创建锚点尚未实现；CLI 只读预览仍要求有写入锚点才会返回；创建锚点目前是 origin/审计证据，不是分支执行入口。

## 2. 多目标自动快照

- 旧逻辑只允许 `decision.paths.length === 1 && targets.paths.length === 1` 并自动 prepare，其余 `ARTIFACT_REQUIRED`。
- 新逻辑要求 `decision.status === 'committed'` 且 **决定目标集合与本次操作目标集合按 pathKey 完全相等**（无序），才自动用 `artifactOperation prepare` 生成覆盖全部决定路径的快照。部分目标、组外目标、`write` 仅命中多目标决定中的一个文件仍拒绝；恰好覆盖整组的已 prepared 产物继续可复用。
- DSH `apply_patch` 多目标（如一次 Add 两个文件）现在自动 snapshots 整个目标组、记录并核验；真实 `verify-dsh-apply-patch` 的 `multiTargetAutoSnapshotRecorded` 检查通过（两个文件内容、artifact files=2、status=recorded）。
- 单目标仍然自动；`delete`/`move` 仍因共享 gate 的 destructive 检查而被拒绝（这轮没有新增 DSH 的 destructive 授权路径）。
- 相关单测更新/新增：整组允许，部分组/组外拒绝，复用已 prepared 整组，准备失败/错误结果仍不 record。

## 3. 外部写入边界：显式可选 `blockUncoveredWrites`

DSH 的 `write`/`edit`/`apply_patch` 已被准确门禁；`pwsh`、`bash`、持久化终端、`workflow`、PTC `run_code`、`str_replace_editor` 等可以绕过精确路径解析。**默认**沿用既有约定：这些工具不保证，且文档明确说明。新增行配置：

```yaml
- id: agent-beat
  config:
    blockUncoveredWrites: true
```

开启后，**在能找到 `.agent-beat/ledger.json` 的项目内**，上述已知未覆盖工具（`pwsh`、`pwsh_persistent`、`bash`、`bash_persistent`、`terminal_open`、`terminal_send`、`terminal_signal`、`terminal_close`、`workflow`、`run_code`、`str_replace_editor`）的 pre-execute 与同步 guard 都返回 `UNSUPPORTED_TOOL`。项目外找不到账本的会话不受影响；`write` 等已覆盖工具仍按原门禁工作。已有路径边界仍生效：DSH `fs.resolve` 的 `~/` 展开、`workingDirectory.ensure` 恢复的 cwd、junction/越界路径、非本地 `exec.host`。

**这是已知工具名的保守清单，不是 OS 沙箱。** 未知/新增工具、同一用户外部进程、子进程直接写文件、网络/其他插件写入仍可能绕过。默认 `false`，因此不能把它当作全工具覆盖声明。真实 DSH 验证 `verify:dsh-strict-shell` 使用启用该配置的隔离 `agentbeat-strict` profile：mock 模型发 `pwsh` 命令写 marker，pre-execute 被 `UNSUPPORTED_TOOL` 拒绝，marker 文件不存在，ledger revision 0，子进程退出 0；`pwshToolExposed: true` 证明确实暴露并被拦。单测 `test/dsh-adapter.test.js` 覆盖 11 个名称、允许的 write 与默认配置仍放行 shell。

## 4. 面板受控写入

新增 `src/panel/writes.js` 与 5 条认证 write 路由（仍需 loopback Host、同源 Origin、会话 cookie、当前 `expectedRevision`、精确确认短语）：

| 端点 | 确认短语 | 行为 |
|---|---|---|
| `POST /api/decision-create` | `plan <expectedRevision>` | 白名单字段创建新决定（`planDecision`；不接受任意 scope）；可被当前有效自动授权按核心逻辑直接采用 |
| `POST /api/decision-custom` | `custom <id>` | 先 `reviewDecision(...{type:'custom'}, 'local-panel')` 保存 **author** 草稿（不提交）；带 `changes` 时再用 `decideDecision` 补成结构化差分（`changesOrigin:model-relayed`，`draft.origin` 仍是 `author`）；不提交，需之后 `decision-apply useDraft:true` |
| `POST /api/decision-cancel` | `cancel <id>` | `reviewDecision` 取消提案，记录 request.status=cancelled、confirmedBy=local-panel 与审计 |
| `POST /api/auto-grant` | `grant <kind>` | 调 `authorizeAuto` 并传 `local-panel` 通道；最多 5 次/30 分钟，限定 kind/paths/entity/key，高风险路径与破坏性动作不可授权 |
| `POST /api/auto-revoke` | `revoke auto` | 调用 `revokeAuto` 撤销当前范围有效授权 |

核心调整：`LOCAL_CONFIRMERS` 现在同时用于授权回执校验；`authorizeAuto` 接受第三个可选 `confirmedBy` 参数（默认仍 `local-terminal`），`activeGrant` / schema `validateHistory` 接受 `local-panel`，`grant` 审计 actor 使用实际 confirmer。旧 reader 可能不认识这个新值。

面板前端 `live.html` / `app.js` / `app.css` 增加：

- “创建新决定”JSON 表单（带模板/恢复模板），点击后用 `window.prompt` 展示 `plan <revision>` 短语；
- “自动选择授权”表单（kind、paths JSON、entity、key）与撤销按钮，当前有效授权仍显示在页首；
- 未决决定详情中“自定回答与结构化差分”折叠框（原文、差分 JSON），保存后仍要单独点“确认当前草稿”；
- “取消提案”按钮，带 `cancel <id>` 短语；
- 所有新写入使用统一 `submitMutation` 处理 401/403/同源失败安全显示，成功后加载最新账本。

## 5. 验证

| 命令 | 结果 |
|---|---|
| `npm test` | **209/209** 通过，0 失败、0 跳过 |
| `npm run check` | **113 个 JavaScript 文件** |
| `node scripts/verify-dsh-flow.js` | **ok:true**；新增 `creationAnchorRecorded:true`（eventSeq 22，callId `msg_plan`），原写入锚点/整合流程均通过 |
| `node scripts/verify-dsh-apply-patch.js` | **ok:true**；`multiTargetAutoSnapshotRecorded:true`，原 pending/apply/delete/move/add/锚点检查均通过 |
| `node scripts/verify-dsh-strict-shell.js` | **ok:true**；真实 DSH + strict profile：`pwsh` 被 `UNSUPPORTED_TOOL` 拒绝，marker 未生成，ledger 不变 |
| `node scripts/verify-dsh-path-safety.js` | 之前在本轮修复后通过（`~/` + workingDirectory.ensure 10 checks） |
| `node scripts/verify-dsh-patch-parser.js` | 之前在本轮通过（7 组与官方 parsePatch 一致） |
| `node scripts/verify-dsh-web-branch.js` | Phase 3B 通过（真实 Web UI 输入 `/agent-beat branch d-001 confirm`，18 checks） |
| `npm run verify:panel-ui` | **ok:true**，13 项旧 UI 检查全真（未回归） |
| `npm run verify:panel-ui-writes` | **ok:true**，7 项新 UI 检查全真：`customSavedViaUi`、`customDraftConfirmedViaUi`、`cancelViaUi`、`autoGrantViaUi`、`createViaUiWithAutoGrant`、`autoRevokeViaUi`、`autoStateRefreshed` |

`test/panel-live.test.js` 新增 5 项（创建/自定差分+确认/无差分待补/取消/自动授权+自动采用+撤销）加上旧 10 项，共 **15 项**。`test/dsh-adapter.test.js` 新增 MCP 创建锚点（1）与 strict boundary（1）；`test/dsh-anchors.test.js` 新增创建锚点独立/幂等/不可改绑/preview 可见与重复 conflict。

## 6. 文件

- 新增：`src/panel/writes.js`、`scripts/verify-panel-ui-writes.js`、`scripts/verify-dsh-strict-shell.js`、本报告。
- 修改：`src/hosts/dsh/anchors.js`（`creationAnchors` schema/record/validate/preview、独立冲突）、`src/hosts/dsh/index.js`（`mcpServerName`、`recordCreatingCall`、多目标整组 prepare、`blockUncoveredWrites` 可选边界）、`src/panel/{server.js,app.js,live.html,app.css}`、`src/core/{delegations.js,schema.js}`（local-panel 自动授权通道）、`test/{dsh-adapter,dsh-anchors,panel-live}.test.js`、`scripts/{verify-dsh-flow,verify-dsh-apply-patch}.js`、`scripts/setup-dsh-test-profiles.js`（8 profiles，含 strict）、`package.json`（新 verify 入口）、docs/handoff 后续更新。

## 7. 剩余边界

- 真实模型/真实凭据/真人确认仍未验证；Web UI 与面板的可点击脚本是自动化输入，不是人的意图证明。`userQuestions`/`approval` 仍未接入普通确认路径。
- 文件回退与会话 fork 仍非原子；崩溃窗口、两个分支并存、强杀/断电/真实多进程未验证；跨进程 artifact lease 未持久化。
- 创建锚点只覆盖 `beat_plan` 成功结果，未覆盖 `beat_next`、自动授权产生或 fork 决定的创建位置；不提供按创建锚点直接分支的命令。
- `blockUncoveredWrites` 是可选已知名单，不是全工具/OS 边界；默认 `false` 下 shell/PTC/外部写入仍不保证。远端 exec host 仅保守拒绝，未做真实远端验收。
- 面板没有任意命令入口，没有身份证明；`local-panel` 授权是新的 schema 确认值（旧 reader 可能拒绝）；确认短语是为了减少误触/强制复核，不是身份认证。面板 JSON 表单面向技术用户，尚无不依赖 JSON 的可视化选项编辑器。
- POSIX、Node 20 全套重跑、真实开发仓库 pilot、性能与发布 tag/推送仍未完成；当前工作树未提交，先由用户审阅。
