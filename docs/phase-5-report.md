# Phase 5 报告：真实适配器证据强化与恢复边界

日期：2026-12-15。真实账号、真实模型、真人确认继续后置。
状态：Phase 5 可落地范围已收束；未验证能力在“边界与后续”列明。

## 结论

- 为 Claude Code、Codex CLI、OpenCode 的 paired e2e 增加了独立的 **child-session 文件/导出级 evidence**，不再只依赖编排返回的 id。
- 增加父进程按 PID 外部终止 Claude 子进程后的 pending→adopt 端到端验收（11 项检查全 true）。
- 复用并重跑核心锁超时/stale 恢复测试 `test/lock.test.js` **11/11**（本轮未改核心锁）。
- 探测 Gemini CLI 0.73.0 的 help/version（`GEMINI_BIN`）：有 `--resume` / `--session-file` / `--session-id` / `--list-sessions`，没有 `--fork` / `--rewind` flag；未声称真实 fork/rewind 适配。Kiro / Antigravity 本机无 CLI，未探测；`kiro-cli` npm 仅 0.0.1 placeholder。
- 所有真实 CLI 测试仍使用本地 mock 模型，无真实账号或模型调用。

## 子会话证据

新增 [session-evidence.js](../src/hosts/session-evidence.js)（package export `./session-evidence`）：

- `verifyClaudeSessionFile({configDir, sessionId})`：扫描隔离 config 下实际 `<sessionId>.jsonl`，返回路径/字节/行数；Claude 格式未暴露稳定 parent 字段，`parentLinked:null`。
- `verifyCodexSessionFile({codexHome, sessionId, parentSessionId})`：读 rollout 首行 `session_meta`，要求 `payload.id === child`、给 source 时 `forked_from_id` 匹配，并返回 `forked_from_ordinal_exclusive`。
- `verifyOpenCodeSessionExport({exported, sessionId})`：校验 parsed export 的 `info.id` 与 `messages`。

[test/session-evidence.test.js](../test/session-evidence.test.js) 3 项，用真实临时文件/导出对象验证。

三份 paired e2e 的成功检查各增加 `childSessionEvidence`：

| 宿主 / 版本 | 成功 | 结果丢失 adopt | 自终止 SIGKILL adopt | 父进程外部终止 adopt | 当前总检查 |
|---|---:|---:|---:|---:|---:|
| Claude Code 2.1.327 | 14 | 8 | 9 | 11 | **42 全 true** |
| Codex CLI 0.177.4 | 15 | 8 | 9 | — | **32 全 true** |
| OpenCode 1.19.6 | 17 | 7 | 8 | — | **32 全 true** |

## 外部终止与锁

- [verify-paired-crash-child.js](../scripts/verify-paired-crash-child.js) 支持 `AGENT_BEAT_PAIRED_CRASH_MODE=external`：子进程真实 fork 输出写盘后输出 `READY_FOR_EXTERNAL_KILL` 等父进程；父进程 `child.kill()`（Windows 实测 signal `SIGTERM`、code `null`）。
- Claude 第四 fixture：journal 保持 `conversation-pending`，父进程从捕获输出取真实 child id，并用 `verifyClaudeSessionFile` 证据校验后 `adoptPairedRollbackConversation` → completed/adopted:true；ledger 与 source session 不变，resume already。11 项 `externalKillChecks` 全 true。
- 核心锁未改动；重跑已有 [lock.test.js](../test/lock.test.js) 11/11，覆盖 held lock timeout、stale 双 contender 恢复、live child 过期心跳不抢占、child 终止后回收等。

## 下一批宿主探测

[conversation-host-probes.js](../scripts/conversation-host-probes.js) 新增 `parseGeminiCliObservations` + `GEMINI_BIN`：

- Gemini CLI **0.73.0**（bundle/gemini.js 经 Node）：help 含 `--resume`/`--session-file`/`--session-id`/`--list-sessions`，无 `--fork`/`--rewind` flag。profile 仍按文档声明 `rewind-at-anchor`，交互 `/rewind` 未实测。
- Kiro / Antigravity：本机 `Get-Command` 无 CLI；`npm view kiro-cli` 返回 0.0.1 placeholder。未探测、未声称适配。
- `test/conversation-probes.test.js` 5 项全过。

## 验证基线

- `npm test`：**255/255**
- Node 20.20.2：**255/255**
- `npm run check`：**134 JS**
- `npm pack --dry-run --ignore-scripts --json`：**111 文件**
- `node scripts/verify-package.js`：`ok:true`、`packageFiles:111`、`dshEntryLoadable:true`
- `git diff --check`、`git-metadata:check`：通过
- 工作树：20 modified + 89 untracked，未提交、未推送

## 边界与后续

- 外部父进程终止只为 **Claude** 加了 e2e；Codex/OpenCode 仍为自终止 SIGKILL/结果丢失场景。
- 外部终止不是系统断电/运维级真实 PID 强杀；锁验收复用现有测试，未新增核心锁故障注入。
- 仍为 mock 模型；没有真实账号/模型/真人。
- Claude `parentLinked` 未验证（格式无稳定字段）；Claude UI rewind/fork-at-anchor、OpenCode 交互 Revert 等 UI 能力未验证。
- Gemini CLI 只做了 help/version 探测，没有 run/模型调用；无 `--fork`/`--rewind` 观测，profile 未更改。
- Antigravity/Kiro 等仍只有文档矩阵 + 模拟。

## 接手后追加（2026-12-15）

- Codex / OpenCode paired e2e 也补上了父进程按 PID 外部终止（`child.kill()` → `SIGTERM`）后从 `conversation-pending` 读取真实 child 并 adopt 的第四 fixture，各 11 项 `externalKillChecks` 全 true；Codex 整体 43/43、OpenCode 43/43、Claude 42/42。
- Codex child 证据用 `verifyCodexSessionFile`（含 `forked_from_id` 校验）；OpenCode 用 `opencode export` + `verifyOpenCodeSessionExport`；均核对 ledger revision 与 source session 未变，completed 后 resume 为 already。
- 仍为真实 CLI + 本地 mock 模型；父进程 `child.kill()` 不是断电/POSIX/运维级强杀；真实账号、真实模型、真人确认仍后置。
- 同时完成审查报告 F7–F10 小修复与 F1–F4 小重构，详见 [Phase 5 接手跟进](phase-5-followup.md)。
