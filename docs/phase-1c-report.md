# agent-beat · Phase 1C 交付报告：MCP、Skill 与通用上下文

2026-12-14 · [开发方案](development-plan.md) · [接口与恢复设计](phase-1-contract.md) · [1B 报告](phase-1b-report.md) · [自动模式与决策树](decision-tree.md)

**1C 已完成。** 本轮交付通用上下文编译、`compile` CLI、绑定项目根的 stdio MCP 服务、十个工具、随包 Skill、可复现的隔离安装检查与性能测量。核心仍然没有宿主或 MCP SDK 依赖；SDK 只在 `src/mcp/` 适配层和测试中使用。原始 115 项测试保留，未删除断言或加入跳过。

## 先看结果

- **四个只读工具**：`beat_status / beat_list / beat_compile / beat_gate`，重复调用不写账本。A、B 两个项目的常驻进程、外部 CLI 写入后的版本可见性、跨范围与目录联接隔离均有真实子进程测试。
- **六个写入与操作工具**：`beat_plan / beat_next / beat_decide / beat_artifact / beat_verify / beat_revert`。它们可以记录提案、请求、草稿、写前快照、写后登记和回退预览；**不能授予授权、确认人工选择、执行回退、abort 或执行任意命令**。
- **官方客户端实测**：`@modelcontextprotocol/server` 与 `@modelcontextprotocol/client` 2.5.0。旧协议路径协商 `2025-11-25`，新路径经 `server/discover` 协商 `2026-07-28`；安装包入口也用同一客户端验证。
- **真实交互终端补充实测**：通过 MCP 提出并预留 `d-0001`，在独立 PTY 终端运行 `decide --id d-0001`，输入 `1`、`yes` 后版本 4；CLI 与 MCP `beat_compile` 都读到同一事实。`npm run demo`、`npm run demo:auto`、`npm run demo:fork` 也在该 TTY 中跑通。
- **自动化结果**：`npm test` 146/146 通过；`npm run check` 语法检查 60 个 JS 文件；`git diff --check` 无输出；打包试装通过。
- **仍在范围外**：真实宿主（Codex、Claude Code、DSH 等）的工具拦截、实时面板、原生会话分叉；本轮只有官方 MCP SDK 客户端与本地终端证据。仅 Node 24.22.1 实测；Node 20 与 POSIX 未在本轮重跑。

## 最短演示

在本地交互终端：

```powershell
Set-Location 'D:\Agent\agent-beat'
npm run demo:fork
```

依次输入 `auto`、`revert d-0001`、`2`、`yes`。仍是在临时项目里运行、退出后清理。

在宿主中连接 MCP 时，由用户启动并把项目根作为唯一参数传入：

```json
{
  "mcpServers": {
    "agent-beat": {
      "command": "node",
      "args": ["<绝对路径>/agent-beat/bin/agent-beat-mcp.js", "--root", "<已初始化的项目根>"]
    }
  }
}
```

宿主配置文件的格式和 Skill 加载方式由宿主决定；本轮没有修改或实测任何宿主的日常配置。不写宿主配置也可以先用自动化检查：

```powershell
npm run verify:package
```

## 实际工具表

所有工具只绑定启动时的一个 `--root`，不接受 `root` 或其他切换参数。成功结果带 `revision`；已知工具的错误（包括参数模式校验）都返回 `isError: true` 与字段白名单结构，保留业务 `code` 与可用的 `revision`。相对目标路径和必要 ID 会出现；绝对项目根、异常栈、锁令牌、快照字节、原始请求对象和授权令牌不会出现。

| MCP 工具 | 输入（实际校验） | 核心与效果 | 边界 |
|---|---|---|---|
| `beat_status` | `scopeId?` | `statusFromLedger` 的筛选视图 | 只读 |
| `beat_list` | `scopeId?`, `status?` | `listDecisionsFromLedger`，同一账本快照带 revision；保留 CLI/core 的数组契约 | 只读 |
| `beat_compile` | `scopeId?` | `compileLedgerContext`，同一份已校验账本；标记当前事实、待办、问题和产物状态 | 只读；当前核验失败只降级状态，不冒充通过 |
| `beat_gate` | `scopeId?`, `tool?`, `path?`, `paths?`, `operationId?` | `gateProject` 含真实路径检查与写前绑定 | 只读；`allowed: false` 是正常结果 |
| `beat_plan` | 必填 `expectedRevision`；`title/question/options`，可选 `scopeId/kind/risk/evidence/paths/dependsOn` | `planDecision` | 不能授权、扩大范围或代批；合法自动授权下可由 core 立即采用 |
| `beat_next` | `scopeId?`, `expectedRevision?` | `nextDecision`，预留或复用请求 | 可能写请求；禁止轮询；读取不等于展示 |
| `beat_decide` | `id`, `optionId?`, `customText?`, `changes?`, `source?`（仅 `model-relayed`）, `expectedRevision?` | `decideDecision`，只保存转述草稿 | 永远不确认；拒绝身份/审批字段 |
| `beat_artifact` | `id`, `operationId`, `phase: prepare\|record`, `checks?`, `expectedRevision?` | `artifactOperation` | 不提供 `abort`、强制覆盖或写文件 |
| `beat_verify` | `id` | `verifyDecision` | 只读复核 |
| `beat_revert` | `id`, `fork?`, `expectedRevision?` | `previewRevert` | 只预览；不执行回退、不建新路径 |

`beat_plan` 比 CLI 更严格地要求 `expectedRevision`：响应丢失后的重试会得到 `REVISION_CONFLICT`，不会重复创建提案或二次扣减用户授权。其他可能重试的写入由请求复用、草稿幂等和 `operationId` 基线去重处理；未引入跨所有工具的通用操作回执。

## 通用上下文编译

新增 [src/core/compile.js](../src/core/compile.js)，公开入口 `compileContext(root, { scopeId })` 只读取一次账本；`compileLedger` 负责纯转换。CLI `compile` 与 MCP `beat_compile` 共用该入口。

输出字段为 `project / scopeId / revision / facts / obligations / pending / outputs`：

- `facts` 只包含所选范围及其必要上游的 active 事实，保留实际 JSON 值、`valueType`、来源决定和 `sourceKind`。
- `obligations` 只包含 open 待办，保留状态；已豁免、已完成、已退役事实和未选方案不出现。
- `pending` 单列未决问题、选项和是否已有草稿；不返回转述草稿正文。
- `outputs` 区分 `missing / prepared / recorded / verified / check-failed`。每次公开编译都会重新核验已登记产物；只有本次核验成功才是 `verified: true`，写后条件失败标为 `check-failed`，不当作可用结果。

## 绑定、信任与隔离

- 启动必须显式给 `--root`。`bindProject` 校验真实路径、账本结构、项目身份和持久化根路径；未初始化、错误路径或损坏账本直接拒绝，不会向父目录寻找项目。
- 每次调用重新读取根路径、项目 ID 和 `project.root`，不使用账本缓存；路径被替换时返回 `PROJECT_CHANGED`，账本被其他项目的副本替换时拒绝。
- stdout 只由官方 SDK 写协议消息，诊断走 stderr；SDK 的 logger 被改写为脱敏固定文本。不提供任意 shell、终端按键、锁、初始化、迁移或恢复工具。
- 输入对象全部严格拒绝未知字段；错误映射表固定每条消息，只透传有限的 ID 和版本字段。工具读/写边界测试覆盖：模型传 `root`、伪造 `source`、审批字段、`apply/confirm/force`、`phase:"abort"`。
- 同一系统用户下拥有 shell 或文件写权限的进程仍可绕开协议；本地 MCP 客户端不是人机身份证明。未接入宿主拦截前，`beat_gate` 仍是本地判定，不是强制拦写。

## 依赖、协议与打包

- 运行时依赖：`@modelcontextprotocol/server@2.5.0`（Apache-2.0）、`zod@4.6.7`（MIT）；开发/集成测试：`@modelcontextprotocol/client@2.5.0`（Apache-2.0）。锁文件 [package-lock.json](../package-lock.json) 记录解析结果。
- 旧协议客户端握手版本 `2025-11-25`；新协议客户端在 `versionNegotiation: { mode: "auto" }` 下经 `server/discover` 得到 `2026-07-28`。这只证明与这两个官方 SDK 客户端路径互通，不证明 Codex、Claude Code、DSH 等宿主已经加载或升级。
- [Skill](../skills/agent-beat/SKILL.md) 随 `files` 交付；它只教流程，不能提升服务权限。`package.json` 新增 `agent-beat-mcp` 入口并把 `skills` 加入打包清单。
- `npm pack --dry-run --ignore-scripts --json` 最终列出 62 个文件，核对了新入口、Skill、`src/mcp/`、`src/core/compile.js` 和文档；`test/`、`handoff/`、交接文档 `docs/DSH-handoff-*.md`、`node_modules/` 和 `.agent-beat/` 不进入包。
- `node scripts/verify-package.js` 实际打包、安装到临时目录，并从已安装的 `bin/agent-beat-mcp.js` 连接官方客户端；结果包含 10 个工具、两个协议版本、`beat_status` revision 0 与 Skill 存在。未全局安装，未改动日常宿主配置。[测试](../test/package.test.js) 也检查清单与打包范围。

## 验证命令与结果

### 自动化

| 命令 | 实际结果 |
|---|---|
| `node handoff/dsh/check.mjs` | 起手时 72/72 一致、`changed=[]`、`unavailable=[]`；完成开发后同一清单为 `identical=62`、`changed=10`（全部是本轮有意修改）、`unavailable=0`。未修改 1b 清单 |
| `npm run check` | 语法检查 60 个 JS 文件，退出 0 |
| `npm test` | **146 通过 / 0 失败 / 0 跳过**（Node v24.22.1，Windows x64） |
| `git diff --check` | 无输出；另外用脚本检查了新增文件的 LF、无 BOM |
| `npm pack --dry-run --ignore-scripts --json` | 通过；新增入口、Skill 与依赖在包内，测试与交接材料不在包内 |
| `node scripts/verify-package.js` | `ok: true`；两个协议路径、十个工具、Skill 和 revision 0 均通过 |

新增测试文件：

- [test/compile.test.js](../test/compile.test.js)（9 项）：空项目；待审草稿；普通提交；改选后的多版本事实；跨范围同名事实；产物五态；CLI `compile`；旧账本拒绝；只读不变。
- [test/mcp-connection.test.js](../test/mcp-connection.test.js)（8 项）：两个协议版本；工具清单与严格 schema；错误/未初始化根；传入 `root` 与未知字段；关闭、退出与重连；外部 CLI 写后常驻进程读；A/B 隔离；跨范围；目录联接；坏账本不转成放行。
- [test/mcp-decisions.test.js](../test/mcp-decisions.test.js)（6 项）：计划/预留/转述/独立确认的契约；非法身份；请求过期与取消；自定义草稿；并发重复；自动授权丢失响应后的重试。
- [test/mcp-artifacts.test.js](../test/mcp-artifacts.test.js)（5 项）：prepare/record 重放；带 operationId 的 gate；缺基线；漂移/过期/检查失败；回退预览只读；运行中恢复与隔离。
- [test/package.test.js](../test/package.test.js)（3 项）：清单、Skill 契约与打包范围。

原有的 115 项测试全部保留并且仍通过；以上新增项合计 31 项，另加 `test/mcp-fixture` 已移到 `scripts/`，避免被测试运行器误计为测试。

### 真实交互会话（补充证据，不是自动化测试）

2026-12-14 在本机 PTY（stdin/stdout/stderr 都是 TTY）中：

1. 用官方客户端连接包内 MCP 入口，向一个临时项目调用 `beat_plan`（revision 1，`d-0001/proposed`）和 `beat_next`（`q-0001/pending`，revision 2）。
2. 在 TTY 中运行 `node bin/agent-beat.js decide --id d-0001 --root <临时项目>`，输入 `1` 和 `yes`；CLI 报告版本 4。
3. `status/show` 显示 `committed / resolvedBy=human / chosen.optionId=a / origin=author / confirmedBy=local-terminal`，`repo.api/version = 2 active`；随后另一 MCP 进程 `beat_compile` 读到同一 revision 4 与同一事实。
4. 同一 TTY 中依次运行 `npm run demo`（选 1、`yes`）、`npm run demo:auto`（`auto`）、`npm run demo:fork`（`auto`、`revert d-0001`、`2`、`yes`）均完成；fork 示例最终显示两种商品 40 件与 60 件，原路线保留。

自动化 MCP 测试中的人工确认调用的是内部测试通道 `reviewDecision` 的模拟回调；上述 TTY 记录才是真实独立终端证据。两者分开记录，不把自动化回调当成人机认证。

### V1–V7 对照

| 组 | 状态 | 证据或缺口 |
|---|---|---|
| V1 协议 | 通过 | 官方 SDK 客户端连接真实子进程，两个协议版本、工具列表、调用、错误参数、未知工具、退出/重连；启动错误不混入 stdout。用请求过期与测试硬超时覆盖等待路径；未注入服务端挂起以制造协议级超时 |
| V2 隔离 | 通过 | 两个绑定根互不影响；传入 `root` 被拒；目录联接 `UNSAFE_PATH`；账本/根身份变化 `PROJECT_CHANGED`；结果不泄露绝对根、异常栈或原始回执 |
| V3 一致性 | 通过 | CLI 写后常驻 MCP 读到新 revision；MCP 草稿 CLI `show` 可见；并发创建与转述；自动提案重试不重复扣减授权；四只读工具重复调用账本逐字节不变 |
| V4 人工与自动 | 通过 | 自动匹配、伪造来源/身份、过期、取消、自定义草稿、证据过期/并发均有自动化；真实独立 PTY 中的 MCP 提案→CLI 确认与三个 demo 另列于上 |
| V5 依据与产物 | 通过 | 引文/哈希/JSON 断言/Node 语法检查仍由既有测试覆盖；MCP 侧覆盖缺夹具、显式错误码、产物五态、漂移、证据过期与 `CHECK_FAILED` |
| V6 恢复与历史 | 通过 | 运行中的常驻服务在 `RECOVERY_REQUIRED` 与 `PROJECT_QUARANTINED` 时不返回旧放行；回退预览不落盘；实际回退在测试通道完成；真实 TTY 的 fork demo 保留旧节点与总账事实版本 |
| V7 速度 | 部分达标 | 1 KB/1 MB 的 `beat_gate` 满足 50 ms 目标；5 MB 两轮测量在边界波动，首轮 p95 超标、复跑 p95 达标但 core 有一次 50 ms 左右越界（见下表）；一次性 CLI 固有冷启动超过目标；没有超时或错误；宿主耗时未测 |

## 性能测量

环境：Windows 10.0.22631 x64，12th Gen Intel i5-1240P，16 逻辑 CPU，16 GiB 内存，Node v24.22.1，命令 `node scripts/bench.js`。每档账本实际大小与样本量如表；每次调用完整读取并校验收到的账本，没有缓存授权或索引。CLI 是每次新开进程的冷启动。

`beat_gate`（毫秒）：

| 账本实际大小 | 样本 | core p50 / p95 / max | 常驻 MCP p50 / p95 / max | 一次性 CLI p50 / p95 / max | >50 ms 次数（core / MCP / CLI） | 超时 |
|---|---|---|---|---|---|---|
| 1,144 B（约 1 KB） | core 30 / MCP 30 / CLI 20 | 3.08 / 5.72 / 5.91 | 3.51 / 7.80 / 8.55 | 131.59 / 145.25 / 145.63 | 0 / 0 / 20 | 0 |
| 1,048,576 B（1 MiB） | core 30 / MCP 30 / CLI 20 | 9.52 / 15.95 / 17.99 | 12.11 / 14.46 / 15.65 | 138.93 / 151.96 / 153.64 | 0 / 0 / 20 | 0 |
| 5,242,880 B（5 MiB） | core 30 / MCP 30 / CLI 20 | 36.05 / 47.19 / 50.91 | 38.83 / 44.69 / 49.37 | 170.99 / 184.56 / 188.54 | 1 / 0 / 20 | 0 |

快照耗时单列（`beat_artifact prepare`，包含账本提交；每次新建临时项目）：

| 目标文件 | 样本 | p50 / p95 / max（ms） | >50 ms | 超时 |
|---|---|---|---|---|
| 1 MiB | 10 | 272.74 / 298.74 / 298.74 | 10 | 0 |
| 5 MiB | 5 | 294.54 / 310.87 / 310.87 | 5 | 0 |

同一天、同一机器以相同样本复跑过一轮（未改代码或样本量）。5 MiB 的首轮结果是 core p95 58.94 ms、常驻 MCP p95 55.60 ms，各 30 次中有 3 次超过 50 ms；第二轮上表显示 p95 已低于 50 ms，但 core 仍有 1 次超过 50 ms，最大值约 50.9 ms。两轮均无超时。结论：1 KB 与 1 MiB 的常驻 MCP `beat_gate` 稳定在 50 ms 内；**5 MiB 处于目标边界并受运行波动影响，不能宣称稳定达标**。一次性 CLI 的冷启动在所有档都超过 50 ms，这是流程启动成本而不是 gate 计算本身。快照包含刷盘、读回验证与账本提交，通常明显高于 gate；宿主侧还必须单独报告其包含快照的总时延。若 5 MiB 目标必须严格达成，下一步应设计与账本版本绑定的只读索引，并在索引过期、恢复或隔离时回退到完整校验；本轮没有实现索引，也没有用过期授权换速度。

## 未验证、限制与下一步

- **未接入真实宿主**：Codex、Claude Code、DSH 等的配置、Skill 发现、工具列表与拦截都未在本轮实测；只有官方 MCP SDK 客户端和本地 TTY。不能用本报告声称任何宿主已经支持自动拒绝写入。
- **未做原生拦截**：`beat_gate` 仍是按前检查建议；真正执行前拦截、一次认领和 fail-closed 语义要在宿主适配阶段验证。当前没有对话回退或原生会话分叉；`beat_compile` 只提供新会话上下文。
- **环境缺口**：只在 Node 24.22.1、Windows x64 重跑；Node 20.19.5、POSIX 权限/锁/路径行为与真实断电未再测。5 MiB gate p95 未达到 50 ms 目标。
- **输入边界**：MCP 工具 JSON 参数有严格 schema 与长度/枚举限制；`beat_plan` 额外要求版本绑定。服务端对每次工具调用设置 `maxToolInputElements` 上限，但不承诺防御同一账户下任意进程绕过协议。
- **数据边界**：MCP 不返回原始快照、绝对根、锁、完整请求对象；相对文件路径、事实值、证据哈希和摘录会出现在必要的结果里。`.agent-beat` 仍需隐私保护，快照没有自动清理策略。
- **交接顺序**：下一步按 [开发方案](development-plan.md) 做 1D 面板与宿主软闸试用，再进入阶段 2 的 DSH 测试 profile 硬闸；后续可在宿主能力核实后探索原生工具拦截、交互式决策、会话分叉与对话回退，核心继续保持宿主无关。每次宿主能力都以真实配置、真实调用和文件前后哈希为证据。
