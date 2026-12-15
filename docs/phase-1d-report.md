# agent-beat · Phase 1D 报告：实时面板（含受控决定确认与回退）与宿主试用

> 后续更新（2026-12-15）：DSH 已在 0.3.0-rc.2 隔离重验，并新增 `apply_patch` 写门禁与只读决策会话锚点预览，见 [Phase 3A 报告](phase-3-dsh-session-anchors.md)。之后的 [Phase 3B](phase-3b-dsh-branch-execution.md) 与 [Phase 3C](phase-3c-anchors-boundaries-panel-writes.md) 又增加源会话分支执行/回退配对，以及面板创建决定、自定回答/差分、取消、自动授权与撤销；本报告中“面板仍不能创建决定/自由输入/取消/自动授权”等表述保留为当时阶段记录，当前功能以 Phase 3C 报告和 README 为准。

2026-12-15 · [开发方案](development-plan.md) · [1C MCP 报告](phase-1c-report.md) · [决策树设计](decision-tree.md) · [架构](architecture.md)

**本地实时面板已完成并通过测试；Claude Code 的 MCP/Skill 宿主通道、PreToolUse Write/Edit 写门禁及单目标自动快照/登记已用真实 CLI + 模拟模型验证；Codex 0.177.4 的 PreToolUse apply_patch 写门禁已用真实 CLI + 本地 mock Responses API 隔离验证，另有 5 项单元测试；真实 Claude 账号/模型任务与 Codex 真实任务按用户指示暂缓，可信真实宿主确认尚未完成。** 面板只监听 `127.0.0.1` 的随机端口，启动凭据一次性兑换会话，所有数据请求重验绑定项目和当前账本；页面展示生效事实、开放待办、待确认问题、证据、选项、写前/写后文件与产物核验状态。状态、时间线、预览和健康检查是只读的；待处理决定可在输入确认短语后，由面板确认已有选项或已保存草稿，请求记录 `local-panel` 确认通道；已提交决定可在核对预览摘要后由面板执行受控回退，交易同样记录 `local-panel`。面板仍不能创建决定、接受自由输入或取消、自动授权或执行任意命令。自动化测试、无头 Chrome 实测和打包检查都已完成。真实 Claude 模型任务与 Codex 真实任务按用户指示暂缓，详见“宿主试用”。

## 面板使用

```powershell
Set-Location 'D:\Agent\agent-beat'
node bin/agent-beat-panel.js --root 'D:\path\to\project' [--scope default]
```

终端会打印一个只出现一次的本地链接，形式为：

```text
http://127.0.0.1:<随机端口>/#token=<一次性凭据>
```

在浏览器打开该链接。凭据位于 URL fragment（不会随 HTTP 请求发送，也不进入访问日志），页面脚本把它 POST 给 `/api/session` 后会立刻从地址栏移除，换成 HttpOnly + SameSite=Strict 的会话 cookie。每次页面刷新会重新读取账本并按 revision 更新；页面顶部显示范围、revision 和最近刷新时间。已提交决定的“回退与改选”区会先生成只读预览；确认执行时需在浏览器弹窗输入 `revert <决定编号>`，且服务端会核对当前会话、预览中的 `planHash` 和 `expectedRevision`。待处理决定的“确认决定”区为每个已有选项和已保存草稿提供按钮，确认时需分别输入 `decide <决定编号> <选项编号>` 或 `decide <决定编号> draft`。也可以继续使用独立终端的 `agent-beat decide` / `agent-beat revert` 命令。按 `Ctrl+C` 停止面板。自动化检查可使用：

```powershell
node scripts/verify-panel-ui.js
```

它需要本机 Chrome 或 Edge；会新建临时项目与临时浏览器配置，用 DevTools Protocol 确认首屏渲染、证据/选项可见、`<img onerror>` 形式的决定文本只作为文字显示，以及外部写入后页面轮询到 revision 2 和待确认草稿。

## 面板看见什么

- **生效事实**：当前范围及其必要上游的 active 值，保留类型、来源决定和来源范围。
- **开放待办**：`open` 义务、状态和到期字段。
- **待确认问题**：问题、选项、推荐理由、待办、风险、证据（含逐字引文文本）与待确认草稿；页面只展示，不提供批准按钮。
- **决策树与详情**：沿用离线决策树的节点数据，并显示真正生效的选项、选项代价/结果/能验证/风险、文件 before/after 哈希和最近一次产物核验状态（`missing / prepared / recorded / verified / check-failed`）。
- **产物状态**：项目级产物列表、当前问题、失败检查或漂移原因。

数据由 [src/panel/state.js](../src/panel/state.js) 在同一份已校验账本上构建：先 `compileLedgerContext` 重新核验已登记产物，再由 `decisionTreeFromLedger` 生成节点，并补入该决定的草稿和证据原文。返回结果不包含绝对项目根、`ledgerHash`、快照字节、锁、令牌、请求原始对象或回执哈希。

## 安全边界

| 边界 | 实现 |
|---|---|
| 网络 | 仅 `127.0.0.1` 随机端口；请求来源必须为回环地址；`Host` 必须等于实际 `127.0.0.1:<port>` |
| 启动凭据 | 32 字节随机值，只放在 URL fragment；默认 10 分钟内有效；只可兑换一次；重放拒绝 |
| 会话 | 32 字节随机会话 ID，仅在内存；`HttpOnly; SameSite=Strict; Path=/; Max-Age`；默认 30 分钟过期；`/api/session/rotate` 可轮换并立即作废旧会话 |
| 请求来源 | 所有 `/api/*` POST 必须带精确同源 `Origin` 和 `application/json`；没有 CORS 允许头；静态页面不包含数据 |
| 静态资源 | 只提供固定的 `live.html / app.js / app.css`；拒绝路径穿越和其他文件；资源全部在本地，无外链、无内联脚本 |
| CSP/响应头 | `default-src 'none'`、`script-src 'self'`、`style-src 'self'`、`connect-src 'self'`、`base-uri 'none'`、`form-action 'none'`、`frame-ancestors 'none'`、`object-src 'none'`；`nosniff`、`no-referrer`、`X-Frame-Options: DENY`、`Cache-Control: no-store` |
| 数据新鲜度 | 每次 `/api/state` 重新调用共享 `loadBoundLedger`；路径/项目身份变化、损坏、待恢复或隔离都返回安全错误码，不返回旧树或旧事实 |
| 安全输出 | 页面全部用 `textContent` 创建动态文本，不使用 `innerHTML`、`eval` 或外部 URL；API JSON 对 `< > &` 和行分隔符转义；异常不返回栈 |
| 写权限 | 状态/时间线/预览/健康端点不写账本；受控决定确认 `POST /api/decision-apply` 和受控回退 `POST /api/revert-apply` 要求会话、同源和确认短语，分别绑定 `expectedRevision` 与预览的 `planHash`，并记录 `local-panel`。面板只能确认已有选项或已保存草稿；不能创建决定、接受自由输入/取消、自动授权、运行任意命令或执行其他写入 |
| 凭据落盘 | 启动凭据和会话只在进程内存中；不写 `.agent-beat`、Git、日志文件或 MCP 输出 |

面板没有日志记录器，也不记录请求 URL；启动时终端只打印一次带 fragment 的本地入口。测试覆盖未认证、坏 Host、跨源、非 JSON、错路径、过期、轮换、项目替换、损坏账本和重放；同时对照比较请求前后账本字节。 

## 验证结果

执行时间 2026-12-15；Node v24.22.1；Windows 10.0.22631 x64。

| 命令 | 结果 |
|---|---|
| `npm run check` | 通过；语法检查 69 个 JS 文件 |
| `npm test` | **151/151 通过**，0 失败、0 跳过；新增 [test/panel-live.test.js](../test/panel-live.test.js) 5 项 |
| `node scripts/verify-panel-ui.js` | Chrome 158.0.8127.108 无头实测 `ok: true`，首屏、待确认问题、证据/选项、脚本化文本安全与轮询刷新全部通过 |
| `npm pack --dry-run --ignore-scripts --json` | 通过；最终 72 个文件；新增面板入口、`src/panel/` 与新脚本进入包，测试与交接材料仍被排除 |
| `node scripts/verify-package.js` | 隔离打包安装后仍能启动 MCP 入口；检查包含已安装的 `bin/agent-beat-panel.js`，`panelEntryIncluded: true` |

`test/panel-live.test.js` 覆盖：

1. 静态资源只返回本地文件；CSP/响应头；错误 Host、错误路径、未认证会话、错误 Origin、错误 Content-Type 被拒；凭据一次性兑换、重放拒绝、会话 cookie 属性；四工具读取的 `state` 内容与产物 `verified`；跨源、错误 Host、账本只读；会话轮换后旧 cookie 失效。
2. 外部在运行期间新增一个待确认决定后，第二次 `state` 返回新的 revision 和待确认节点；带 `<script>`、`<img onerror>` 的标题、选项和依据文本在 API 中仍作为数据返回，原始 `<` 被 JSON 转义。
3. 注入时钟验证启动凭据过期和会话过期；轮换后旧会话失效；过期后返回 `INVALID_TOKEN / SESSION_INVALID`。
4. 运行中替换为另一个项目的账本返回 `PROJECT_CHANGED`；恢复后损坏账本返回 `LEDGER_CORRUPT`；错误响应不包含 `tree` 或 `context`。
5. 面板 CLI 缺少 `--root`、未知参数、重复 `--scope` 都退出 2 且不向 stdout 输出数据。

## 后续补充：只读回退影响预览（Phase 2 面板）

2026-12-15 后续开发新增。此小节记录预览加入时的只读状态；后续受控回退见后文“受控回退”小节。

- 新端点 `POST /api/revert-preview`，使用与 `/api/state` 相同的回环、Host、Origin、会话和 JSON 检查。请求只接受 `id`、`fork`、`expectedRevision`；调用核心 `previewRevert`，不写账本。未知字段、错误类型返回 `INVALID_INPUT`，版本不一致返回 `REVISION_CONFLICT`，其他不可预览状态返回 422 安全错误包。
- 响应为 `previewOnly: true`、`applied: false`，包含受影响决定、文件前后镜像、事实和开放待办；不包含项目根、`ledgerHash`、`planHash`、Git 内部状态或快照字节。`fork: true` 只预览改选分支和下一个决定编号，不创建决定。
- 页面在已提交决定的详情中显示“预览回退”和“预览改选分支”按钮，结果区展示影响摘要和独立终端命令；**该预览步骤本身没有执行回退的按钮**。新增 [src/panel/preview.js](../src/panel/preview.js)，并扩展 `server.js`、`app.js`、`app.css`。
- `test/panel-live.test.js` 现有 6 项测试：新增的一项验证认证、跨源拒绝、参数校验、正常与改选预览、版本冲突，以及请求前后账本和文件字节不变，预览响应不含根路径、账本/计划哈希和 Git 内部字段。
- `node scripts/verify-panel-ui.js` 的 Chrome 158 无头检查新增 `previewOffered`、`previewRendered`，确认按钮导航到“预览回退”并渲染只读影响摘要和终端命令，且脚本化文本仍未执行。
- 该预览步骤本身只读；当时面板仍没有受控回退入口。后续时间线、健康检查和受控回退见后文补充。

### 最近时间线（同轮补充）

- `panelStateFromLedger` 现在附带 `timeline`：取账本审计的最后 80 条并按新到旧返回，每条只有 `{ id, at, action, decisionId, title }`。不包含 actor、原始 target/reason、请求或操作回执、根路径和哈希。
- 页面新增“最近时间线”只读区域，按动作标签显示本地时间、决定 ID 和标题；有时间线条目指向决定时，点击可选中该决策节点。
- `test/panel-live.test.js` 在现有面板状态测试中增加时间线断言：数组存在、包含 `commit` 与 `artifact-record`，且每条恰好只有上述五个字段。
- `node scripts/verify-panel-ui.js` 增加 `timelineVisible` 检查，确认首屏时间线显示“初始化项目”和“提出决定”，并与时间线中脚本化标题的安全渲染一起通过。

### 健康检查（同轮补充）

- 页面头部新增“健康检查”按钮，调用 `POST /api/health`；端点沿用回环、Host、Origin、会话和 JSON 检查，重新验证绑定项目后调用核心 `doctor`。
- 响应只返回 `{ healthy, checks: [{ name, ok }] }`；`doctor` 的绝对路径、锁 pid/hostname、备份位置和具体 detail 不下发给浏览器。
- 新增面板测试验证：健康响应的检查项恰好只有 `name`/`ok` 字段、不含项目路径/`pid`/`hostname`；未认证 401、跨源 403；把备用账本替换为非法 JSON 后 `healthy` 变为 false 且 `backup` 检查失败。
- `test/panel-live.test.js` 现有 **7 项**测试；Chrome 无头检查新增 `healthRendered`，点击按钮后显示中文检查项和“通过”，并继续验证脚本不会执行。时间线、预览、健康检查都仍是只读接口。

### 受控回退（Phase 2 面板）

2026-12-15 后续开发新增。面板现在可以**执行**回退，但只有一条经过二次确认的受控路径；它仍不能创建决定、自由输入/取消、自动授权或运行任意命令（受控决定确认见下一节）。

- 核心 `reviewRevert` 增加可选确认通道参数，`applyPlan` 把该值写入 `transactions[].confirmedBy` 和审计 actor；`REVERT_CONFIRMERS` 允许 `local-terminal`（CLI）和 `local-panel`（本地面板）。`timeline.js` 的时间线校验接受这两个值。这是 v3 内的新确认通道，没有改动 schemaVersion；旧版本只接受 `local-terminal`，会拒绝含 `local-panel` 的新交易，使用前需升级。
- `panelRevertPreview` 现在返回 `planHash`（仍不返回项目根、`ledgerHash`、Git 内部或快照字节）。新增 `panelRevertApply` 与 `POST /api/revert-apply`：要求会话、同源 Host、预览的 `expectedRevision` 和 `planHash`、以及精确确认短语 `revert <id>`。它在核心内调用 `reviewRevert(..., 'local-panel')`；可选的 `fork` 预览会先恢复文件，再创建新的待选择决定。响应只返回 revision、forkId、transactionId 等摘要。
- 页面详情区从“只读预览”扩展为“回退与改选”：预览后提供“确认并执行回退/改选分支”按钮，点击时用浏览器 prompt 要求输入 `revert <id>`；成功后清除预览并刷新账本，失败显示安全错误。仍保留独立终端命令作为替代入口。
- 状态/时间线/预览/健康检查仍是只读端点；本回退小节新增的写入端点是二次确认的 `/api/revert-apply`（受控决定确认见下一节）。没有自动授权、shell 或任意写入端点。面板的 `local-panel` 是本地会话确认通道，不是身份证明；拥有任意本地执行权限的进程仍可绕过协议，这与独立终端的威胁边界相同。
- 新增面板测试覆盖：错误确认短语、错误 `planHash`、旧 revision、无会话和跨源均不改变账本/文件；正确请求后交易 `confirmedBy: local-panel`，旧决定 superseded，改选分支为 proposed，原始文件按快照恢复、新建文件被删除，之后面板状态仍可读取。
- 测试：`test/panel-live.test.js` 8/8；Chrome 无头检查执行一次受控回退并验证 `applyReverted`、`applyRestoredFile`（文件恢复、交易确认为 `local-panel`）。
- 最终状态见下一节“受控决定确认”末尾；面板仍不能创建决定、自由输入/取消、自动授权或运行任意命令。

### 受控决定确认（Phase 2 面板）

2026-12-15 后续开发新增。面板现在可以在本地确认**已有待处理选项**或**已保存草稿**；这是独立终端之外的 `local-panel` 确认通道，仍不是身份证明。

- 核心 `reviewDecision` 增加可选确认通道参数：默认仍为 `local-terminal`；`local-panel` 也可用于人工决定回执，写入 `requests[].confirmedBy` 和审计 actor。`schema.js` 的人工回执校验接受 `local-panel`。它只确认已有选项或已保存草稿，不接受新自定原文、差分、取消或自动授权指示。
- 新增 [src/panel/decide.js](../src/panel/decide.js) 与 `POST /api/decision-apply`。请求要求会话、同源 Host、当前 `expectedRevision`、以及精确短语 `decide <id> <optionId>` 或 `decide <id> draft`；端点调用核心 `reviewDecision(..., 'local-panel')`。它不会创建决定或生成变更，只是把用户确认回执写入账本。
- 页面在未提交决定详情中渲染“确认决定”区：每个已有选项和当前草稿各有一个按钮；确认时浏览器 prompt 要求输入上述短语，成功后刷新账本。仍保留独立终端 `agent-beat decide` 命令作为替代入口。
- 没有改变 `schemaVersion`；旧版本若只接受 `local-terminal` 作为人工回执，会拒绝含 `local-panel` 的请求和交易，使用前需升级。
- 新增面板测试验证：无会话/跨源/错误短语/旧 revision 不提交；正确确认选项后请求 `confirmedBy=local-panel`、`origin=author`、决定 committed；确认已转述草稿后 `usedDraft=true`、`origin=model-relayed`、决定 committed。两种确认都没有改变目标文件（文件写入仍由产物登记/实际写入负责）。
- `test/panel-live.test.js` 现有 **10 项**测试；Chrome 无头检查新增 `decisionConfirmed`，在真实页面点击选项按钮、输入确认短语并核对已消费回执为 `local-panel`。浏览器检查现有 **13 项**。
- 当前状态：`npm test` **177/177**、`npm run check` **95 个 JS**、`npm pack` **91 个文件**。面板已具备决定确认（仅已有选项/草稿）、预览、时间线、健康检查和受控回退；创建决定、自由输入/取消、自动授权和其他写操作仍未进入面板。

## 宿主试用（1D 验收项）

| 宿主 | 本机状态 | 结论 |
|---|---|---|
| Claude Code | `claude --version` 为 **2.1.327**；`claude auth status` 返回 `{"loggedIn":false,"authMethod":"none"}` 并退出 1；没有 `ANTHROPIC_API_KEY` 或 `CLAUDE_CODE_OAUTH_TOKEN` | 已用真实 Claude Code CLI + 本地 mock Anthropic Messages API（临时隔离 HOME/config、dummy key）验证 MCP 10 工具发现、`beat_status` 调用、Skill 加载、PreToolUse Write/Edit 写门禁（pending 决定时 exit 2 拒绝）及 Pre/Post 单目标自动快照/登记（`claude-...` 产物 recorded）；仍未做真实 Claude 账号/模型任务。没有修改用户配置或启动登录流程 |
| Codex CLI | `Get-Command codex` 无全局入口；已用 `npx -y @openai/codex@0.177.4` 获取并运行 **0.177.4** | 真实任务按用户指示暂缓。已用临时 `CODEX_HOME`/项目自动验证 `codex mcp add`、`codex mcp list`、Skill 发现和 `debug prompt-input` 中的 agent-beat Skill 与 `mcp__agentbeat` 命名空间；`apply_patch` PreToolUse gate 已用真实 Codex CLI + 本地 mock Responses API 验证：pending 的 add/delete/move/mixed 补丁被拒绝、无 pending 的 add 被放行、账本缺失 fail closed；另有 5 项单元测试；使用 `--dangerously-bypass-hook-trust`，未验证 `/hooks` 交互信任流程。 |
| DSH | 当前运行的 Desktop DSH 为 **0.2.2-rc.5**；隔离测试 profile 使用同一版本；未修改 daily `desktop` profile、插件或配置 | 隔离 profile 中的宿主适配、MCP/Skill、第一条硬闸、集成流程和 UI 自动点击探针见 [DSH 宿主报告](phase-2-dsh-host.md)；均使用本地模拟模型，真实模型/真实终端确认待补 |

因此 **1D 的代码、配置、安装示例和隔离/mock 验证已补齐，但真实账号/模型验收仍不能标为已验证**：Claude Code 的 MCP/Skill 宿主通道、PreToolUse 写门禁与单目标自动快照/登记已用真实 CLI + 模拟模型验证，真实 Claude 账号/模型任务、Codex 真实任务、可信用户提问和真实宿主内人工确认仍缺证据。宿主版本、配置、工具调用和拒绝记录没有伪造。**用户已于 2026-12-15 指示：Codex/Claude 的真实账号与额度受限的宿主实测暂缓，当前以代码设计与实现、配置示例和隔离/mock 验证验收；不得把这些结果表述为真实模型宿主支持。** 1D 之后完成的 DSH 隔离宿主硬闸验证见 [DSH 宿主报告](phase-2-dsh-host.md)；同一报告还记录了 DSH 隔离 profile 中真实 MCP 客户端发现十个工具、DSH Skill provider 发现并加载随包 Skill 的结果。两者都使用本地模拟 Messages 模型，不改变上表对真实模型和真实宿主人机确认的结论。真实账号/模型实测已按用户指示暂缓。

### Claude Code 安装示例（已用真实 CLI + 模拟模型验证）

Claude Code 的项目级 stdio 配置（文件放在临时项目根，不修改日常配置；`agentbeat` 是下面验证使用的 server 名）：

```json
{
  "mcpServers": {
    "agentbeat": {
      "command": "node",
      "args": ["<绝对路径>/agent-beat/bin/agent-beat-mcp.js", "--root", "<临时项目根>"]
    }
  }
}
```

项目级 Skill 可按该宿主的 Skill 目录约定放置；本仓库提供 [skills/agent-beat/SKILL.md](../skills/agent-beat/SKILL.md)。启动时使用宿主自己的 MCP 配置文件与参数，不要复制用户凭据到临时目录。得到可用登录后，再运行一个小任务并记录：宿主版本、配置摘要、MCP 工具调用、是否出现可信用户提问、是否实际拦截或仅依赖 Skill、文件前后哈希与未验证范围。

Claude Code 支持 PreToolUse 写入门禁，并可选地通过 PreToolUse + PostToolUse 配对实现**单目标自动快照准备/登记**。下面的完整配置（路径按本机替换；不要修改日常配置，测试时用隔离设置和项目）：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"<绝对路径>/agent-beat/bin/agent-beat-claude-hook.js\" --root \"<临时项目根>\" --phase pre --auto-prepare"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"<绝对路径>/agent-beat/bin/agent-beat-claude-hook.js\" --root \"<临时项目根>\" --phase post"
          }
        ]
      }
    ]
  }
}
```

Pre 命令读取 hook JSON，把 `Write`/`Edit` 的 `file_path` 映射为项目相对路径并调用共享 gate；不允许时向 stderr 写安全原因并以退出码 2 拒绝。没有 `--auto-prepare` 且没有 Post 配对时，它仍是 gate-only：不批准决定、不自动准备/登记产物，也不覆盖 Bash。启用自动模式后，Pre 路径可为**单目标已提交决定**用确定性的 `session_id` + `tool_use_id` 操作编号准备快照；pending、多目标、越界或损坏账本仍拒绝。Post 路径只查找该确定性产物：文件确实变化则登记，未变化则 abort；它静默运行，不让已完成的工具因为 observer 报错而失败。手动准备或多目标产物不会被 Post 路径自动登记；如果 Pre 已准备但宿主后续权限流程拒绝写入，Post 不会运行，产物可能保持 prepared 供恢复。真实账号/模型的 hook 行为没有验证；本地 mock 模型宿主试验和单元测试见下节。

Codex 0.177.4 的配置与模型可见 prompt-input 检查见后面的 Codex 小节；没有运行真实 Codex 任务。

### Claude Code CLI 宿主试用（真实 CLI + 模拟模型）

后续新增 [scripts/verify-claude-host.js](../scripts/verify-claude-host.js)：使用真实 Claude Code **2.1.327** 原生 CLI，在临时隔离 HOME/config 和独立项目内运行，`ANTHROPIC_API_KEY` 是测试 dummy key，`ANTHROPIC_BASE_URL` 指向本地模拟 Anthropic Messages API。项目里有初始化的 agent-beat 账本、`.claude/skills/agent-beat/SKILL.md` 和显式 MCP 配置（server 名 `agentbeat`，命令使用当前 Node 与 `bin/agent-beat-mcp.js --root <项目>`）；不读取用户 Claude 配置或真实凭据。

- **MCP 试验**：用 `--bare --mcp-config ... --strict-mcp-config --allowedTools mcp__agentbeat__beat_status` 运行。第一次 API 请求的工具列表含全部十个 `mcp__agentbeat__beat_*`；mock 模型返回 `beat_status` 的 tool_use，Claude Code 启动真实 agent-beat MCP server 并调用；第二次请求包含 tool_result，解析后的状态为 `{ ok: true, revision: 0, schemaVersion: 3, project: { name: "project", domain: "code" } }`。输出为 `CLAUDE_MCP_DONE`。
- **Skill 试验**：去掉 `--bare`，加 `--allowedTools Skill` 运行。Claude Code 的工具列表包含 `Skill`；第一次请求的上下文中出现 `agent-beat` 的 Skill 列表，但还没有完整 Skill 正文；mock 模型返回 `Skill { skill: "agent-beat" }` 的 tool_use；第二次请求的 tool_result 含 [SKILL.md](../skills/agent-beat/SKILL.md) 正文（`keeps the important choices behind an AI-assisted task`），输出 `CLAUDE_SKILL_LOADED`。
- **PreToolUse hook 试验**：普通模式加 `--settings` 加载上面的 hook，项目先创建一个目标为 `blocked.txt` 的 pending 决定；mock 模型返回 `Write` tool_use。hook 运行 [bin/agent-beat-claude-hook.js](../bin/agent-beat-claude-hook.js)，以退出码 2 把 `agent-beat PENDING_DECISIONS` 写入 stderr；Claude Code 的 tool_result 为 `is_error:true`，`blocked.txt` 未创建，账本决定仍为 `proposed`，输出 `CLAUDE_HOOK_DONE`。该设置里的 `matcher` 为 `Write|Edit`，证明该 matcher 能命中真实 `Write` 工具。
- **自动快照/登记试验（Trial D）**：Trial C 后，测试脚本以**核心测试通道**（不是真实人类）确认同一个决定；再用 `--phase pre --auto-prepare` 和 `--phase post` 的 Pre/Post 设置运行。mock 模型返回 `Write` tool_use 创建 `blocked.txt`；Pre hook 用 `claude-...` 操作编号自动准备单目标快照并允许，真实 Claude `Write` 写入文件，Post hook 把产物登记为 `recorded`；输出 `CLAUDE_AUTO_RECORD_DONE`，文件内容与 mock 内容一致。这验证了真实 Claude Code hook 生命周期中的自动准备和登记，但决定确认仍是测试通道。
- `node scripts/verify-claude-host.js`（需要 `CLAUDE_BIN`）返回 `ok: true`；所有检查为真：`mcpRunExited`、`mcpAllToolsDiscovered`、`mcpToolResultReceived`、`mcpStatusOk`、`mcpFinalText`、`skillRunExited`、`skillCatalogSeen`、`skillToolResultReceived`、`skillBodyLoaded`、`skillFinalText`、`hookRunExited`、`hookToolResultError`、`hookReasonSeen`、`hookFileBlocked`、`hookDecisionStillPending`、`hookFinalText`、`autoRecordRunExited`、`autoRecordToolResultOk`、`autoRecordFileWritten`、`autoRecordArtifactRecorded`、`autoRecordFinalText`。
- 另有 [test/claude-hook.test.js](../test/claude-hook.test.js) **6 项**：pending gate、malformed/outside path、prepared artifact 绑定后放行、自动准备 + Post 登记、Post 未变化时 abort + 多目标自动准备拒绝、CLI 退出码与静默。hook 适配代码在 [src/hosts/claude.js](../src/hosts/claude.js)，新入口为 `agent-beat-claude-hook`。
- **限制**：模型是本地 mock，没有真实 Claude 登录/真实模型/真实 API；MCP、Skill、hook 门禁和自动快照/登记是分开的试验，没有在同一任务中同时完成 MCP + Skill + 写拦截。自动模式仅支持单目标已提交决定；手动准备或多目标产物不会被 Post 自动登记；hook 只覆盖 `Write`/`Edit`，不覆盖 Bash/外部写入；不批准决定。Pre 已准备但宿主后续权限流程拒绝写入时，Post 不会运行，产物可能保持 prepared。未测试 Claude Code 工具权限弹窗、宿主内真实人工确认、真实仓库任务或真实网络。

### Codex CLI 配置与模型可见输入检查（无账号）

Codex CLI **0.177.4** 没有全局 PATH 入口，但可用 `npx -y @openai/codex@0.177.4` 运行。用户已指示真实 Codex 账号/额度受限的实测暂缓；以下只做代码/配置层验证：

- 在临时 `CODEX_HOME` 中执行 `codex mcp add agentbeat -- node <绝对路径>/bin/agent-beat-mcp.js --root <临时项目根>`，生成的配置含 `[mcp_servers.agentbeat]` 的 `command`/`args`；`codex mcp list` 显示该 server 为 enabled。
- 将 [SKILL.md](../skills/agent-beat/SKILL.md) 放在项目的 `.agents/skills/agent-beat/SKILL.md`；Codex 的 `debug prompt-input` 输出中，`<skills_instructions>` 的可用 Skill 列表列出了 `agent-beat`，工具输入中出现延迟命名空间 `mcp__agentbeat` 及 agent-beat 服务说明。
- 同一次检查还显示 Codex 会扫描项目的 `.codex/skills`、`$CODEX_HOME/skills` 和用户级 `.agents/skills`；`.claude/skills` 未被 Codex 识别。本环境设置 HOME/USERPROFILE 后仍观察到用户级 Skill 根；完整隔离还需不同用户或 Codex 配置。
- 新增 [scripts/verify-codex-config.js](../scripts/verify-codex-config.js) 与 `npm run verify:codex-config`（需要 `CODEX_BIN`），将上述 `mcp add`、`mcp list`、Skill 安装和 `debug prompt-input` 检查自动化；实测 `ok: true`，`skillCatalogSeen`、`mcpNamespaceSeen`、`mcpServerAdded`、`mcpServerRegistered` 等检查均为真。脚本不调用 Codex 模型/API。
- **未做**：Codex 账号/真实模型 API 请求、真实模型任务、实际 MCP tool call、Skill 加载后的执行；真实 CLI 的 `apply_patch` hook 已用本地 mock Responses API 验证（见下节），但 `/hooks` 交互信任流程仍未验证。

### Codex PreToolUse apply_patch hook（真实 CLI + mock Responses API 隔离验证）

Codex **0.177.4** 的功能列表中 `hooks` 为 stable；[官方 hooks 文档](https://developers.openai.com/codex/hooks/)与[同版本源码](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/events/pre_tool_use.rs)说明 file edit 通过 `apply_patch` 触发 `PreToolUse`，hook 输入的 `tool_input.command` 是补丁文本，canonical `tool_name` 为 `apply_patch`，显式拒绝使用 `hookSpecificOutput.permissionDecision: "deny"`（也支持退出码 2）。

- 新增 [src/hosts/codex.js](../src/hosts/codex.js) 与 [bin/agent-beat-codex-hook.js](../bin/agent-beat-codex-hook.js)：解析 `*** Add File`、`*** Update File`、`*** Delete File`、`*** Move to` 标记；移动同时检查源和目标，任何目标被共享 gate 阻塞（含 pending、缺少 prepared artifact、越界路径、损坏账本）就输出安全拒绝原因；无阻塞时不输出。
- 它不批准决定、不自动准备/登记快照，也不覆盖 Bash；提交决定后仍须通过 MCP/CLI 准备产物。Codex 非托管 hook 需要 `/hooks` 审阅信任；隔离自动化可按宿主文档使用 `--dangerously-bypass-hook-trust`。
- 新增 [test/codex-hook.test.js](../test/codex-hook.test.js) **5 项**：补齐/更新/删除/移动路径解析，按任一目标拦截（含 move 两端）、混合补丁、非法/越界补丁、prepared artifact 绑定后放行、无账本时 fail closed，以及 CLI 输出显式 deny JSON 与静默放行。
- 新增 [scripts/verify-codex-hook.js](../scripts/verify-codex-hook.js) 与 `npm run verify:codex-hook`（需要 `CODEX_BIN`）：真实 Codex 0.177.4 `exec`、隔离 `CODEX_HOME`/HOME/项目、本地 mock Responses provider 和 bundled 模型中支持 `apply_patch` 的 `gpt-6.3-astra`。试验已覆盖：
  - pending 的 Add File：真实 PreToolUse hook 输出显式 deny，第二次 mock 请求收到 `Command blocked by PreToolUse hook: agent-beat PENDING_DECISIONS ... [d-0001]`，目标文件未创建，决定仍 `proposed`；
  - pending 的 Delete File、Update File + Move to（检查源和目标）、以及 Add+Update+Delete 混合补丁：全部被真实 hook 拒绝；文件保持原状，目标没有出现或消失；
  - 无 pending 的 Add File：hook 放行，Codex 成功创建 `allowed.txt`，tool output 为成功结果；
  - 账本缺失：hook fail closed（`NOT_INITIALIZED`），目标未创建。
  - 每个场景均检查真实 `apply_patch` tool call 出现、`hook: PreToolUse` 运行且未显示 `Failed`、最终 mock 文本以及文件前后状态；`ok: true`。pending 决定由核心测试辅助创建，并在场景之间用测试通道取消，不是真实人类操作；试验使用 `--dangerously-bypass-hook-trust` 与 mock 模型，不是真实账号/模型任务。
- **验证中发现的宿主细节**：Codex 在 Windows 上用 `cmd.exe /C` 执行 hook 命令；在命令里给可执行文件和 `--root` 路径加引号会导致 hook 在运行前失败，未加引号的空格分隔命令成功。README 已注明使用无空格路径；含空格的路径需使用外层包装脚本。该细节来自真实 CLI 试验。
- 配置片段见 README；hook 协议按 Codex 0.177.4 生成的输入/输出 JSON Schema 和官方 hooks 文档实现。**未做**：`/hooks` 交互信任/启用流程；真实 Codex 模型/账号任务；Apply Patch 的 allowed/denied 行为目前只由真实 CLI + mock Responses API 验证，没有真实模型生成。

## 下一阶段

1. 真实 Codex/Claude 账号或额度受限的实测按用户 2026-12-15 指示暂缓；当前继续以代码、配置示例、隔离 CLI 与 mock 验证补全宿主设计。若后续账号条件恢复，再用真实 Claude 账号/模型与 Codex 可执行文件补做脱敏任务记录。
2. 阶段 2 以 DSH 测试 profile 验证第一条硬闸：先通过隔离配置接入 MCP，再核实 `tools.guard`、`tools/pre-execute`、`approval` / `userQuestions` 的真实同步/异步边界，确认能否在用户选择前拒绝、外部更新后同一会话是否失效，以及会话分叉/回退能依赖哪些持久事件。核心继续不导入宿主 API。[DSH 宿主报告](phase-2-dsh-host.md) 已记录隔离 profile + 本地模拟 Messages 模型的 MCP/Skill 发现、pre-execute/guard 拒绝和自动快照验证；真实模型与真实交互终端仍待补。
3. 面板的影响预览、时间线、健康检查、已有选项/草稿的受控决定确认和二次确认受控回退已实现；面板创建决定、自由输入/取消、自动授权和其他写操作仍未实现，不能把页面显示当作自动批准。
4. Windows Node 20.20.2/24.22.1 的当前完整测试已通过 177 项；POSIX、真实断电或宿主钩子异常关闭仍未复测；5 MiB gate 性能仍处于 50 ms 边界。
