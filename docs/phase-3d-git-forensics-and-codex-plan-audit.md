# agent-beat · Phase 3D：`.git` 元数据反复丢失的调查 & Codex 早期计划范围审计

2026-12-15 晚（本轮接续 Phase 3B/3C）。本报告分两部分：A 是 `.git` 反复缺失的证据、排除项、结论和 guard；B 是按 `handoff/dsh/01-baseline.md`、`02-read.md`、`03-write.md`、`04-acceptance.md`（C0–C7）及 `docs/development-plan.md` 核对当前功能范围。

## A. `.git` 元数据反复丢失

### A1 已确认事实

- `2026-12-15 12:08:16`（本地；session log UTC `04:08:16`）仓库起点 `git status` 正常：20 个 tracked modified、原有 72 个 tracked 文件和新文件都在。
- 第一次发现失效 `12:25:55`：`git status`/`git diff --check` 都报 `fatal: not a git repository`。此时 `.git` 仅剩 `objects/`、`refs/`（以及其内的 refs/heads/main 等子目录内容）；`HEAD`、`config`、`index` 全缺，`logs/` 也不存在。工作树中的 docs/src 等文件仍在。
- `12:26:28` 用 surviving refs/objects 做最小恢复：`git init --initial-branch=main --template=`（不写模板），`git read-tree HEAD`。`git rev-parse HEAD` 得 `9cc84b1…`，之后 `git fsck --full` 通过，worktree 未改。原 remote/暂存区信息不能从此恢复（repair 前 `.git/config`/index 已不存在）。
- 恢复后 `12:33:50`（status 93 行）、`12:51:06`（HEAD `9cc84b1`，status 93 行，`FSCK=0`、`DIFF_CHECK=0`）两次检查正常。
- 第二次发现失效 `13:30:15`：同样 `not a git repository`；`13:30:22` 的列表显示 `.git` 再次只剩 `objects` 和 `refs`。第二次按同一最小方式恢复于 `13:30:41`，`git fsck --full --strict` 通过，status 回到 97 行（20 个 tracked 修改 + 77 个 untracked）；截至本报告写入时（晚于 14:30）再次检查仍正常。
- 两次丢失后 **worktree 内容、refs/objects 均未被破坏**；Git 历史可读，缺的是每个仓库顶层的运行时/元数据文件。没有观察到 `.git` 被整体删除（objects/refs 一直在）。

### A2 排除项与复现尝试（均有实际执行）

在当前恢复后的仓库上逐项复现并比对 `HEAD/config/index` 的 SHA-256，均未再丢失：

| 嫌疑 | 实验 | 结果 |
|---|---|---|
| Node 24/20 测试 | `npm test`；当前 `npx -y node@20 --test` | 通过，hash 不变。第一轮 12:30 重跑 Node20 后 `git diff --check` 也返回 0（repo 正常） |
| npm 打包/安装 | `npm pack --dry-run --ignore-scripts --json`；`verify-package.js` | 通过，hash 不变 |
| DSH profile 安装 | `setup-dsh-test-profiles`（8 个 profile）+ `webprobe` web profile；确认 profile 中 `node_modules/agent-beat` 是指向仓库根目录的 Junction | 仅创建不丢。随后检查 reparse point：共 5–6 个，全部指向 repo 根（非 `.git`） |
| 删除含 Junction 的临时 home | PowerShell `Remove-Item -Recurse -Force` 与 Node `fs.rm(...recursive)`，分别对新建 home、跑完 11 个 DSH 脚本后的 home 再删；另有独立小型 junction 对照 | 目标 repo 文件及 `.git/HEAD/config/index` 均保留。两种删除都不跟随这些 Junction；所以已知清理脚本不是根因 |
| 11 个真实 DSH 隔离脚本 | 按 host/guard/mcp-skill/flow/question/apply-patch/fork/path-safety/patch-parser/strict-shell/web-branch 顺序执行，每个后查三个文件 | 全部通过，逐个 hash/存在性不变 |
| 面板 UI 检查 | `verify:panel-ui`（13 checks）与 `verify:panel-ui-writes`（7 checks，真实 Chrome/CDP） | 通过，hash 不变 |
| DSH headless 以 repo 为 cwd | 用 `agentbeat-test` profile、DEEPSEEK_BASE_URL 指向本机关闭端口、在 repo cwd 启动；`STATUS=1 TRANSPORT`，再查 `.git` | 无变化（早期一次 04:12 的 guard profile 同 cwd 运行被怀疑；无法证明它删除过 `.git`，复制仓库中重跑也未复现） |
| Git 只读调用、代码搜索 | `git fsck`、`git status`、`git diff --check`；搜索项目所有 `.js` 对 `.git` 的删除/写操作 | 项目代码没有删除 `.git` 或调用 `git clean/reset` 的逻辑；只读命令不会删元数据（`gitState` 亦用 `GIT_OPTIONAL_LOCKS=0` + `core.fsmonitor=false`） |
| 系统清理/杀毒 | 任务计划中无指向此 repo 的清理任务；Defender Operational 13:00–13:35 只有周期健康事件，`Get-MpThreatDetection` 无记录 | 没有发现外部安全软件删除记录（也可能只是未启用相应审计） |

补充：第一轮 12:25 前的会话中确有大量 DSH profile 创建/试跑及一个可能触发 guard profile 的尝试；第二轮 12:51–13:30 之间有 DSH/面板/打包/测试等。逐项复现以上行为后均未再触发。我们曾检查会话压缩事件：发生在 13:10（本地 05:10 UTC）左右，与两次失效没有直接同时发生。

### A3 结论（根因）

**没有找到可复现、可归因到本项目代码或 DSH 验证流程的根因。** 证据支持“环境级/外部进程在某个时点移除了 `.git` 顶层文件，留下 objects/refs”，但当前没有可用的进程级文件审计（非管理员、Security 4663 未开启、USN journal 访问被拒），不能把猜测写成事实，也不能把“未复现”说成“已根治”。

现有强证据：
- 项目源码及其已运行的命令没有删除 `.git` 的路径；所有高嫌疑的操作（DSH profile/junction 清理、两个 Node 版本测试、打包、面板/Chrome、11 个 DSH 脚本）在复现测试中都不改 `HEAD/config/index`。
- 丢失形态精确为 `.git` 顶层运行时文件缺失，objects/refs/worktree 完好；这不是普通仓库损坏，也不像 `git` 自己运行会留下的结果。
- 时间窗口：第一次 `12:08:16`–`12:25:55`；第二次 `12:51:06`–`13:30:15`。42 分钟后当前仍未见第三次。

后续如果再次出现，第一手证据应是：精确时刻、`.git` 剩哪些项、正在运行的任务/进程、是否有人/其他工具在并发改仓库。不要在没有证据时删除 refs/objects 或重做工作树。

### A4 已加的可验证 guard

新增 `scripts/git-metadata-guard.js`（测试专用/开发辅助，不进包）和 `test/git-metadata-guard.test.js`（3 项）：

- `check`：确认 `.git` 目录、三个顶层普通非空文件存在，`git rev-parse --git-dir` 正常；只读。
- `snapshot`：把当前 `HEAD/config/index` 复制到 `.git/agent-beat-guard/metadata/`（在 `.git` 内，非 refs、不进 worktree；包含 manifest）；当文件完好时才写。
- `repair`：若三文件中部分缺失，先从 snapshot 原样恢复；无 snapshot 时用最小重建（`git init --initial-branch=main --template=` + `git read-tree HEAD`）。不读/写任何 worktree 文件。snapshot 恢复可保留 staged index；无 snapshot 的 fallback 只能恢复 HEAD 的 unstaged index（原 staged 差异不能凭空恢复）。
- npm 入口：`npm run git-metadata:check | snapshot | repair`。当前已执行 snapshot；该快照就是本次复制的 3 文件（HEAD/config/index，仓库当前无 remote；随后 worktree 的改动不改 index，如有暂存/remote 变更需要重新 snapshot）。
- guard **不能阻止**外部删除，只缩短发现时间并提供恢复；真正的根因还需要更底层的文件审计/环境调查。guard 也不替代日常备份和用户对 Git remote/staging 的确认。

## B. Codex 早期计划（C0–C7）与 `docs/development-plan.md` 审计

> 来源：`handoff/dsh/01-baseline.md`（C0 与原有功能定位）、`02-read.md`（C1–C3）、`03-write.md`（C4–C6）、`04-acceptance.md`（V1–V7 与 C7）、`docs/development-plan.md`（0A–4 阶段、收尾清单）。这些文档的“通过”原本只宣称当时实测，不自动代表 Phase 3B/3C 后的全量范围。

### B1 总回答

**按“软件功能 + 隔离/自动化证据”看，Codex 交接的第一版核心范围（C0–C6）已经达到并有多项后续扩展；按原计划的全量验收（C7 V1–V7 + 收尾清单 + 三个真实任务 + 后续宿主）看，尚未全部达到。** 未达到项主要是环境/真实用户条件（POSIX、真实账号模型、作者真实任务体验）和明确保留的覆盖边界（shell/全 OS、分支原子事务），不是把已实现功能写成“失败”。

### B2 C0–C6、V1–V7

| 项 | 当前判断 | 证据/边界 |
|---|---|---|
| C0 基线 | 已达到 | 早期报告 72 文件校验、基线 115；本轮中每次改后全量测试；当前 219/219、check 115 JS。Git 元数据丢失问题见 A（不是功能验收） |
| C1 通用上下文、事实/待办/分支树 | 已达到 | `compileLedgerContext`、`decisionTree`、`resume`，`test/compile.test.js`、`test/rollback.test.js` 等既有；`phase-1c-report` 记录 V1–V6 通过 |
| C2 stdio MCP / 官方客户端 | 已达到 | 10 工具、旧/新协议、错误/隔离/重连，`phase-1c-report` V1–V3；`verify-package` 隔离安装和真实客户端调用 |
| C3 只读 MCP 工具 + 常驻一致性 | 已达到 | `beat_status/list/compile/gate`；同项目 CLI/MCP 读同一 revision，两项目隔离，见 1C 报告 V3 |
| C4 提案/请求/转述/自动授权 | 已达到 | `beat_plan/next/decide` 只写待审/草稿，不制造人工回执；限定 30 分钟/5 次授权；V4 通过 |
| C5 产物、核验、回退预览 | 已达到 | `beat_artifact/verify/revert` 只预览；本地回退/隔离恢复在 CLI/测试通道；DSH 后回退配对扩展见 3B |
| C6 Skill + 打包入口 | 已达到 | Skill、MCP/Panel/DSH 入口和 `files`；`npm pack` 101 个文件、`verify-package` `packageFiles:101`、`dshEntryLoadable:true`；真实宿主 Skill 加载用 mock 验证 |
| C7 V1 协议 | 通过（1C 记录） | 官方 SDK 旧/新协议、工具列表、错误、重连；没有注入服务端挂起的协议级超时 |
| C7 V2 隔离 | 通过（1C 记录） | 两项目隔离、root 参数拒绝、junction、不泄露根/快照；DSH 0.3 另加路径/测试 home 边界 |
| C7 V3 一致性 | 通过（1C 记录） | CLI→常驻 MCP、MCP 草稿→CLI、并发、重试授权不重复；面板另由 ledger 校验 |
| C7 V4 人工与自动 | 通过（1C 记录） | 自定原文/差分、取消、过期/伪造拒绝；真实人操作没有验证（自动点击≠真人） |
| C7 V5 依据与产物 | 通过（1C 记录） | 证据过期、写后断言、重放/缺基线、未知字节隔离 |
| C7 V6 恢复与历史 | 通过（1C 记录） | 故障注入 6 个阶段、恢复不先改第一文件对、Git 暂存区保留、隔离阻止旧放行 |
| C7 V7 速度 | **部分** | 1 KB/1 MB 的 gate 在 50 ms 内；5 MB 边界波动、CLI 冷启动高出目标；宿主耗时未测（见 1C 报告） |

### B3 `docs/development-plan.md` 的后续阶段

- **0A/0B/本地 1A/1B**：已完成并有回归。
- **1C（上下文+MCP+Skill）**：已完成，V1–V6 通过；V7 部分；官方客户端/隔离安装已验证。
- **1D 面板 + Claude/Codex 宿主通道**：
  - 面板原有确认/回退完成，并在 Phase 3C 补了创建决定、自定回答/差分、取消、限定自动授权/撤销；`test/panel-live` 15 项、两个 Chrome checks 通过。
  - Claude Code 2.1.327 真实 CLI + mock 端点：MCP/Skill、Pre/Post 写门禁、单目标自动快照/登记；**无真实账号/模型任务**，无 Bash/多目标覆盖。
  - Codex 0.177.4：配置/Skill 发现、真实 CLI + mock Responses 的 PreToolUse `apply_patch` gate（add/delete/move/mixed 被拒、allowed add、缺账本 fail closed）；**gate-only，不准备/登记产物、不自动快照、不覆盖 Bash**；`/hooks` 交互信任和真实 Codex 模型任务未验证。
- **DSH 2/3A**：0.3.0-rc.2 隔离复验、write/edit/apply_patch 门禁；3A 锚点+只读预览；**3B** `sessionQuery` live 校验、`dsh-command` 文件回退 + `sessionController.fork` 配对、分支日志/重试/adopt，真实 Web UI+mock 通过；**3C** `beat_plan` 创建锚点、整组多目标快照、可选 shell 名单边界、面板写入。真实 DSH 模型/真人仍未验证，UI 自动化不是真人。
- **Phase 3 第二宿主/跨宿主一致性**：Codex/Claude 只有各自隔离 mock 证据；跨宿主同一项目互操作和 Gemini/豆包没有完成。
- **Phase 4**：Gemini/豆包发现、可复现安装文档、五宿主矩阵没有开始；本轮只做了 npm 包验证，无发布/签名/tag/推送。

### B4 收尾清单（原 `development-plan` 第 88–95 行）逐项

| 清单项 | 状态 | 说明 |
|---|---|---|
| 0A/0B/1A/1B 测试，Node 20/24 | 满足 | 当前 Node 24/20 全量通过（见最终验证；Node 20 对新增 guard 后的完整数字同此） |
| POSIX 路径/锁/字节还原 | **未验证** | 当前机是 Windows；WSL 不可用/无发行版，无法代替 |
| CLI/MCP/面板同一状态、双项目隔离 | 满足（Phase 3D 追加 B7 单一 smoke） | 新增 `test/panel-live.test.js` 尾项：MCP `beat_plan`/`beat_next` 后 CLI `status/show` 与认证面板 `state` 同为 revision 2 / `d-0001` / `q-0001`；第二个项目 MCP/CLI 仍为 revision 0，原项目不变 |
| 每个事务阶段故障注入、恢复一致 | 满足（B9 补齐 `replacing` 1） | `test/recovery.test.js` 11 个崩溃点覆盖 prepared/snapshot/staged/replacing 0/1/replaced-unlogged 1/2/artifact-replaced 1/2/ledger-committed/committed；每个点恢复后再次 recover 为 clean；lease 的强杀子进程/PID dead 已测（B6）；DSH 文件回退+会话 fork 的强杀矩阵仍缺 |
| 独立安装/文档一致 | 满足（B10 复核） | `verify-package`：101 文件包在临时目录安装，CLI `init`、Skill、Panel/DSH 入口、10 个 MCP 工具、两条协议路径和 revision 0 全过；文档入口/架构/账本/策略/宿主/迁移/安全说明经复核并已有 3D 后续注记 |
| 自动模式与改选验收 | 程序化验收 trace 满足（B11）；作者真实体验另列未完成 | 五项验收逐条对应既有自动化与隔离证据：自动来源/历史、取消不改字节、fork 保留原路线与独立结果复用、预览后手改冲突、续做上下文/DSH fork 失败/adopt；不把开发者自测写成作者体验 |
| 作者三个真实任务体验验收 | **未完成** | 无真实用户意见；不能拿 mock 结果当作用户意见 |

### B5 当前仍未达到/未做的事（按优先级）

1. 真实 DSH/Claude/Codex 账号+模型任务、真人确认与真实界面质疑未验证（用户已暂缓真实账号项）；自动化点击/输入不算真人。
2. POSIX 未验证；当前环境无 Linux/WSL。
3. DSH 文件回退+会话 fork 非原子；两个分支并存、强杀/断电未覆盖；`forking` 状态需人工 adopt。artifact lease 已持久化（B6）；两个独立 OS 进程阻塞/释放、TTL 到期回收、**强杀持有 lease 的本地子进程后 PID dead 回收**均已测；尚未做 DSH 操作中真正断电/长时间 TTL 等待的回收演练。
4. shell/PTC/外部进程默认仍不保证；`blockUncoveredWrites` 是可选已知名单，非 OS 沙箱；`str_replace_editor` 等只是被可选拒绝而未提供正常路径自动快照。
5. `beat_next` 首次提问锚点已由 B8 补上；fork 决定自身创建锚点、按创建锚点直接分支未做；fork 后子决定要等再次写入才有自己的写锚点。
6. 面板创建/自定义是 JSON 文本框；自动授权的 UI 是技术向表单；未提供可视化选项/差分编辑；身份证明仍只到 local authenticated channel。
7. `.git` 根因未确证（A）；guard 是缓解，不是根治；当前 snapshot 只含已重建的 config（无 remote）。
8. 真实开发仓库 20 decisions/3 reverts 体验验收、5 MiB 边界稳定 50ms、故障/性能复测未完成。

## C. 现在的结论与建议

- “第一版可用产品 + DSH 硬闸 + 会话分支 + 面板扩展”的软件功能已落地并有隔离/模拟验收证据；不能把它表述为已经满足原计划全量 C7/宿主矩阵。
- 下一步最可落地（不依赖真实账号/POSIX）：a) 用单一 smoke 固定 CLI/MCP/panel 同状态已完成（B7）；b) DSH 分支强杀/崩溃恢复（lease 强杀子进程/TTL/跨进程已测，尚待真实断电演练）；c) fork 决定自身锚点与按创建锚点直接分支（`beat_next` 提问锚点已做，B8）；d) 可视化面板书写；e) 如果环境允许，再补 Linux/真实模型/真人任务与 Gemini/豆包。
- 对 `.git`：保留 `git-metadata-guard` snapshot，下一轮开始前先 `npm run git-metadata:check`；若再缺失先采集现场（时间、目录项、运行进程），不要直接再 init。

### B6 Phase 3D 追加：DSH artifact lease 持久化

- `.agent-beat/host/dsh/anchors.json` 现在还有可选 `leases[]`：`operationId / ownerId / pid / hostname / claimedAt / expiresAt`。`claimDshArtifactLease` 与 `releaseDshArtifactLease` 通过 core 写锁和安全锚点目录读写；同一 operation 的另一个 owner 得到 `ARTIFACT_CONFLICT`，同一 owner 幂等；TTL 5 分钟，或本机 PID 已死可被回收。只释放自己的 lease，不误删另一个 owner。
- 每个 `createHostAdapter` 有独立 `ownerId`；原来的进程内 Map 保留为快速路径。lease 在整个 `postExecute` 最终化（record/abort/anchor）后由 `finally` 释放；guard 拒绝会异步触发释放。
- 新单测：两个 adapter 对同一 prepared artifact，第二个 pre-execute 被 `ARTIFACT_CONFLICT` 拒绝，首个记录后 lease 清空；另一个测试启动**独立 OS 子进程** claim 后保持 stdin 存活，父进程 claim 得 `ARTIFACT_CONFLICT`，子进程释放后父进程可 claim；还有一项把 TTL 设为 5ms 后另一 owner 可回收；另有**强杀持 lease 子进程**后 parent 立即（PID dead）成功 claim 的测试。实际 DSH host/apply-patch 等 11 个隔离脚本在改动后再次全部通过；当前 `npm test` **219/219**、check **115 JS**、Node 20 **219/219**。
- 边界：未做 DSH 操作执行中真正断电/重启或等待 5 分钟 TTL 的实机演练（TTL 逻辑已用短 TTL 测；PID dead 已测）；不适用于共享目录跨主机并发。

### B7 Phase 3D 追加：CLI/MCP/panel 跨入口一致性 smoke

- `test/panel-live.test.js` 新增 1 项端到端 smoke：真实 stdio MCP 子进程 `beat_plan` → `beat_next` 产生待审决定 d-0001 和请求 q-0001 后，CLI `status --json`、CLI `show --id d-0001 --json`、MCP `beat_status`、认证后的实时面板 `/api/state` 都看到同一 revision（2）。另建一个项目并启动独立 MCP 服务：它和 CLI 都仍是 revision 0，而原项目仍为 2（双项目隔离）。
- `docs/development-plan.md` 的收尾清单“CLI、MCP、面板在同一项目看到相同的决策状态、证据与 revision。两个项目并行操作互不影响”已据此勾选 `[x]`。该项在 B7 之前分别由 1C V3、MCP 常驻测试与 panel-live 分块覆盖，但没有单一 smoke；现在有单一证据。
- 全量回归：`npm test` **219/219**，Node 20 **219/219**，`npm run check` **115 JS**。B7 本身只新增测试，没有改动生产行为；`.git` 元数据检查正常。

### B8 Phase 3D 追加：`beat_next` 首次提问锚点

- `recordCreatingCall` 现在接受成功的 DSH MCP `beat_plan` 或 `beat_next` 调用；仍要求 `structuredContent.ok === true`、有 `decision.id` 和匹配的 `tool/call` 事件（callId + name）。`beat_next` 返回 `decision: null` 时不产生锚点；只存在于 CLI 或上一会话、在本会话由 `beat_next` 首次展示的决定，可以把 `creationAnchors` 记在本次 `beat_next` 的 `tool/call` 上。
- `creationAnchors` 字段名保持不变（避免破坏旧文件）；语义扩展为“确定的 origin anchor”：同一决定最多一条，已有 `beat_plan` 创建锚点时后续 `beat_next` 不会重绑（冲突在 optional-evidence 层被吞掉，原锚点字节不变）。`previewDshBranch` 继续返回 `creationAnchor`，可由 `tool` 区分 `beat_plan`/`beat_next`；它仍是只读证据，不是分支执行入口。
- 测试：`test/dsh-adapter.test.js` 新增 `beat_next` 首问锚点/idempotency/无 decision 不写测试；原 `beat_plan` 测试追加“后续 `beat_next` 不覆盖创建锚点”断言。`npm test` **219/219**、Node20 **219/219**、check **115 JS**；真实 `verify-dsh-flow` 更新后重跑 `ok: true`、`creationAnchorRecorded: true`。
- 仍未做：fork 决定的自身创建锚点；按锚点直接分支的入口；`dsh-branch` 仍要求已登记写入锚点做执行边界。`beat_next` 提问锚点目前只是 `creationAnchor` 返回的 host 证据，不绕过 `sessionQuery` 的 live 校验。

### B9 Phase 3D 追加：事务故障注入补齐 `replacing` 1

- 对照 `src/core/transaction.js` 的全部 checkpoint，`test/recovery.test.js` 原有崩溃点缺第二个文件的 `replacing` 1（第一文件已替换、开始替换第二文件前）。补上该 case 后，现有 11 个 crash case 覆盖 `prepared`、`snapshot`、`staged`、`replacing` 0/1、`replaced-unlogged` 1/2、`artifact-replaced` 1/2、`ledger-committed`、`committed`。
- 每个 case 在子进程 `process.exit(73)` 后验证 `RECOVERY_REQUIRED`，再由 `recoverProject` 得到磁盘状态对应的 restored/committed、第二次 recover 为 `clean`，并核对文件字节、ledger revision 与事务数量。`replacing` 1 新 case 通过。
- 因此 `docs/development-plan.md` 收尾清单的“每个事务阶段都有故障注入记录，恢复后再次启动结果一致”已勾选 `[x]`。本轮全量 **219/219**、Node 20 **219/219**、check **115 JS**。
- 边界保留：这是核心事务的阶段注入，不等于 DSH 文件回退 + 会话 fork 跨两个提交点的强杀/断电矩阵，后者仍未完成。

### B10 Phase 3D 追加：独立安装与文档一致性复核

- 重新运行 `node scripts/verify-package.js`：`ok: true`、`packageFiles: 101`，临时目录安装成功；`skillIncluded`、`panelEntryIncluded`、`dshBundleEntryIncluded`、`dshEntryLoadable` 均真；10 个 MCP 工具（`beat_status/list/compile/gate/plan/next/decide/artifact/verify/revert`）可发现；旧/新协议路径（2025-11-25 / 2026-07-28）和 revision 0 通过；stderr 为空。安装包不需要仓库内文件，也不要求 DSH/Claude/Codex 插件才能使用核心 CLI/MCP（宿主适配器是可选入口）。
- 对照复核的文档入口：README 的运行/开发说明，`docs/architecture.md`、`docs/ledger-schema.md`、`docs/policy.md`、`docs/phase-2-dsh-host.md`、`docs/phase-3-*.md`、`docs/dsh-native-fork.md`、`docs/decision-tree.md`、迁移/恢复报告及 `handoff/**`；3C 后过时的“无持久 lease / 无 beat_next 锚点 / 未勾选同状态与故障注入”等表述已由 3D 后续注记、B6–B9 和收尾清单更新覆盖。历史阶段报告保留为其时点记录，不再当作当前状态。
- 因此 `docs/development-plan.md` 收尾清单“独立安装和运行无需其他插件。安装指南、架构、账本、策略、宿主、迁移与安全说明匹配已实现行为”勾选 `[x]`。
- 仍未完成：POSIX 实机验证、作者三个真实任务体验验收、真实账号/模型/真人确认，以及自动模式与改选的完整人类体验验收；不把本次开发者和 mock 自测写成这些真实环境已通过。

### B11 Phase 3D 追加：自动模式与改选验收 trace

将 [decision-tree.md](decision-tree.md) 的五项验收逐条映射到已有自动化证据；这是**程序化验收 trace**，不是作者真实任务体验（后者仍是单独未勾选的收尾项）。

1. **自动模式、运行后保留来源与计数**：`test/auto.test.js` 的 “automatic choices retain recommendation, delegation and typed fact history without inventing a user question” 验证 `resolvedBy=policy`、有效 `delegationId`、`request.origin=policy`、`confirmedBy=null`、无 `ask` 审计、`auto-choice=2`、推荐/实际/类型事实历史；该账本由 `readLedger` 从磁盘重新读出。`test/auto.test.js` 的自动授权过期、限次、替换与 `test/panel-live.test.js` 的 `local-panel` 自动授权 UI 流覆盖来源和次数。
2. **从结果/树定位并只读探索；取消不改文件**：`test/decisions.test.js` 的 “interrupted or deferred review leaves the gate closed, explicit cancellation releases it” 验证 deferred/cancel 门禁与释放；`test/panel-live.test.js` 的 “the panel cancels an open decision only with the current revision and typed phrase” 验证取消需当前 revision+确认短语；预览/状态从不落盘的事实由 `test/rollback.test.js` 的 preview 断言和 panel 的只读预览测试覆盖。
3. **选 B/自定义 C 追加分支，保留原路线与独立结果**：`test/auto.test.js` 的 “forking an automatic choice waits for a human, and the old grant cannot override status quo” 验证 fork 后等待人、旧自动授权不覆盖；`test/rollback.test.js` 的 “a re-edited file and a dependent fact are rolled back together, independent work stays” 验证被依赖事实一并回退、独立决定和事实保留；`test/compile.test.js` 的 “after a fork only the active fact and the new pending question appear” 验证 fork 后新上下文只显示活动事实与待定问题；`factHistory` 序列 `[2,3,4]` 保留旧分支事实。
4. **预览后手改文件再确认必须冲突，不覆盖**：`test/rollback.test.js` 的 “missing registration, stale evidence and irreversible decisions refuse a rollback”、 “a permission change counts as drift even when the file hash matches” 与 `test/artifacts.test.js` 的 drift/record 检查验证预览后文件/证据/权限/版本变化被拒绝，保留未知字节与人工改动。
5. **原生分叉、新对话续做与会话启动失败三种结果**：`test/rollback.test.js` 的 `resumeContext` 断言待选时 `awaitingReview:true`、选择后输出/事实/义务正确且不泄露被淘汰事实；`test/dsh-branch.test.js` 的 “a failed DSH fork leaves the file revert committed and retry only repeats the session fork”、 “a child created before an attach failure can be adopted without repeating rollback or fork” 与 “a persisted forking state is never blindly retried and can be resolved by adopt” 验证文件已回退但 fork 失败/不确定时的状态和只重试 fork/adopt，不重复回退。

结论：第 96 行收尾项作为**程序化验收 trace** 可以勾选 `[x]`；作者三项真实任务（第 97 行）与 POSIX 实机验证（第 92 行）仍未完成，不能由本节替代。全量回归本轮未改代码，仍为 **219/219**（Node24/20）、check 115 JS。

### B12 Phase 3D 收束（2026-12-15 晚）

**可落地范围已完成。** 对照 `docs/development-plan.md` 的 8 项收尾清单：6 项 `[x]`（Node 20/24 与当前测试集、CLI/MCP/面板同状态、事务全阶段故障注入、独立安装/文档一致、自动模式/改选程序化验收、基础 0A–1B）；2 项未勾选均为明确不可由当前环境/代理替代的项：**POSIX 实机**（无 Linux/WSL 环境）与**作者三项真实任务体验**（必须由作者本人完成）。代码级 C0–C6 / V1–V6 的软件与隔离证据达到；C7 V7 速度和真实账号/模型/真人确认仍按前文标注未验证，不声称原计划的全量真实宿主验收已通过。

本轮按审计优先级补的可落地缺口闭环：
- `.git` 取证与 guard（A/B 前段）：根因**未能确证**（非管理员、无进程级审计；所有可重放操作均未复现），已最小恢复数据并加 check/snapshot/repair 与 3 项测试；这属于“尽可能修复”，不写成根治。
- DSH artifact lease 持久化与 4 项反例测试（B6）；CLI/MCP/认证面板跨入口 smoke（B7）；`beat_next` 首次提问锚点（B8）；事务全部 11 个 checkpoint 的故障注入（B9）；独立安装与文档一致性复核（B10）；自动模式/改选程序化验收 trace（B11）。
- 仍未做/仅列为后续候选且未冒充完成：fork 决定自身锚点、按创建锚点直接分支入口、DSH 文件回退+会话 fork 的强杀/断电/双分支并存矩阵、真实断网/断电后的 lease 回收演练、真实模型/真实账号、面板完全可视化写入；这些不是本轮收束的前置条件，保留在各节“仍未做/边界”中。

最终可复核状态：`npm test` **219/219**、Node 20.20.2 同 **219/219**、`npm run check` **115 JS**、`npm pack` **101 文件**、`verify-package` **ok:true**、`git fsck --full --strict`/`git diff --check`/`git-metadata:check` 通过；工作树 20 tracked modified + 79 untracked，未提交/未推送；临时 DSH home 已清理。`.git` 的 `HEAD/config/index` 当前正常，恢复快照在 `.git/agent-beat-guard/metadata/`。