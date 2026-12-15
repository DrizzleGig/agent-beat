# Phase 4E 报告：宿主 CLI 探测、版本门控与隔离真实 fork-latest 适配

日期：2026-12-15。真实账号、真实模型、真人确认继续后置。
状态：Phase 4E 可落地范围已收束；未验证能力在本报告“边界与后续”中明确列出。

## 结论

Phase 4E 在 Phase 4 的模拟矩阵之上完成了可落地的隔离验证：

- 为 **Claude Code、Codex CLI、OpenCode** 增加了真实 CLI 的 `fork-latest` 命令构造、输出解析、paired/journal 编排和隔离端到端验证。三者的模型都是本地 mock，**不是真实账号/模型/真人**。
- 增加了可选的本地 `--version` / `--help` 探测：Claude Code 2.1.327、Codex CLI 0.177.4、OpenCode 1.19.6。探测不登录、不调用模型。
- 增加了 `hostVersion` 版本门控（Kiro IDE `fork-at-anchor` 低于 1.4.215 被移除）；仍只有这一条具体版本 gate 进入代码，其他版本要求仍只是文档备注。
- journal 增加 `conversation-pending`/`adopted` 与显式 adopt API，真实 CLI 的成功、结果丢失后 adopt、独立子进程 SIGKILL 后重启 adopt 均有隔离端到端验证。
- `executePairedRollbackCli` 把 `fork-latest` 接入统一 paired 契约：真实 core 文件回退 → journal pending → CLI → completed，未知结果必须 adopt、不自动重试。

这**不是**“所有主流宿主都已真实适配”的声明：Antigravity、Kiro、Gemini、Cline、Roo 等仍只有文档矩阵 + 模拟；Claude 的 UI fork-at-anchor / 交互 `/rewind`、VS Code per-message fork、OpenCode 的交互 Revert 尚未验证。

## 文件

- [cli-fork-adapters.js](../src/hosts/cli-fork-adapters.js)：3 个宿主（`claude-code`、`codex-cli`、`opencode`）的 fork-latest builder/parser；纯函数，不 spawn、不登录。
- [paired-rollback-cli.js](../src/hosts/paired-rollback-cli.js)：`executePairedRollbackCli`，paired 文件交易 + CLI 对话步骤。
- [paired-rollback-journal.js](../src/hosts/paired-rollback-journal.js)：`conversation-pending`、`adopted`、`adoptPairedRollbackConversation`、`beginPairedRollbackConversation`。
- [conversation-rollback.js](../src/hosts/conversation-rollback.js)：surface 门控、OpenCode `fork-latest` 声明、Kiro版本 gate、hostVersion 路由。
- [conversation-host-probes.js](../scripts/conversation-host-probes.js)：只读 CLI 探测，支持 `CLAUDE_BIN`、`CODEX_BIN`、`OPENCODE_BIN`。
- 验证脚本：[verify-claude-conversation.js](../scripts/verify-claude-conversation.js)、[verify-codex-conversation.js](../scripts/verify-codex-conversation.js)、[verify-claude-paired-rollback.js](../scripts/verify-claude-paired-rollback.js)、[verify-codex-paired-rollback.js](../scripts/verify-codex-paired-rollback.js)、[verify-opencode-paired-rollback.js](../scripts/verify-opencode-paired-rollback.js)、[verify-paired-crash-child.js](../scripts/verify-paired-crash-child.js)。
- 详细矩阵与证据：[host-conversation-rollback-matrix.md](host-conversation-rollback-matrix.md)、[host-paired-rollback.md](host-paired-rollback.md)。

## 端到端证据（均为 mock 模型）

| 宿主 / 版本 | 脚本 | 成功路径 | 结果丢失 adopt | 子进程崩溃 adopt | 全部检查 |
|---|---|---:|---:|---:|---:|
| Claude Code 2.1.327 | `verify-claude-paired-rollback.js` | 14 | 8 | 9 | **31 全 true** |
| Codex CLI 0.177.4 | `verify-codex-paired-rollback.js` | 15 | 8 | 9 | **32 全 true** |
| OpenCode 1.19.6 | `verify-opencode-paired-rollback.js` | 17 | 7 | 8 | **32 全 true** |

（Phase 5 后每个成功路径各增加 1 项 child-session evidence 检查。）

共同断言包括：真实 core `reviewRevert` 成功、ledger revision 6→7、journal completed/adopted:false、child id 与 CLI 解析一致、fixture 文件回到 original、source session 文件/导出未被改写、fork 继承首轮（Claude/Codex 的 fork 文件或 OpenCode 导出）。Claude/Codex 的结果丢失场景用 `runProcess` 回报 `timedOut:true`；崩溃场景由独立 Node 子进程在真实 fork 输出捕获后 `SIGKILL` 自终止（Windows exit code 1）。OpenCode 同样覆盖结果丢失与子进程崩溃。

本地探测结果（仅 help/version，不启动交互或模型）：

- Claude Code 2.1.327：`--help` 含 `--fork-session` / `--resume` / `--continue`
- Codex CLI 0.177.4：顶层 help 含 `fork` / `resume`
- OpenCode 1.19.6：`run --help`（stderr）含 `--fork` / `--session` / `--format json`
- DSH 包在 asar 中，当前探测脚本读不到它的 `package.json`，标记 unavailable

## 验证基线

- `npm test`：**254/254**
- Node 20.20.2：**254/254**
- `npm run check`：**134 JS**
- `npm pack --dry-run --ignore-scripts --json`：**110 文件**
- `node scripts/verify-package.js`：`ok:true`、`packageFiles:110`、`dshEntryLoadable:true`
- `git diff --check`、`git-metadata:check`：通过
- 工作树：20 modified + 88 untracked，未提交、未推送

## 边界与后续

- **未验证**：真实账号/模型/真人、外部 OS PID 强杀或断电、真实锁超时清理、child id 文件级证据校验。
- **未验证的真实宿主能力**：Claude fork-at-anchor（VS Code per-message）、交互 `/rewind`；Codex 任意早期点回退；OpenCode `/undo` 与交互 Revert；Antigravity/Kiro/Gemini/Cline/Roo 等真实适配器。
- 版本自动探测结果尚未注入 plan（调用方需传 `hostVersion`）；除 Kiro 外没有其他已编码版本 gate。
- 这些缺口在 handoff 中保留为后续任务，不应在对外文案中省略。
