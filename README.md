# agent-beat

**Review the choices behind an AI-assisted task.** Keep the original options, the recommendation, the actual choice and the history of what changed in a local decision ledger.

agent-beat is an independent open-source project inspired by [novel-beat](https://github.com/DrizzleGig/dsh-novel-beat). It has its own code, data, tests and release cycle. It runs without access to that project or its data.

[回退与改选](docs/phase-1b-report.md) · [MCP、Skill 与上下文编译](docs/phase-1c-report.md) · [实时面板与宿主试用](docs/phase-1d-report.md) · [DSH 宿主硬闸（隔离验证）](docs/phase-2-dsh-host.md) · [DSH 0.3 兼容、apply_patch 与会话锚点](docs/phase-3-dsh-session-anchors.md) · [DSH 分支执行与配对](docs/phase-3b-dsh-branch-execution.md) · [MCP 创建锚点、边界与面板写入](docs/phase-3c-anchors-boundaries-panel-writes.md) · [Git 取证与 Codex 计划审计](docs/phase-3d-git-forensics-and-codex-plan-audit.md) · [主流 Agent 对话回退矩阵](docs/host-conversation-rollback-matrix.md) · [离线示例](src/panel/tree.html) · [自动模式与决策树](docs/decision-tree.md) · [开发方案](docs/development-plan.md) · [开源项目对照](docs/open-source-research.md) · [架构](docs/architecture.md)

## Try it

Requires Node.js 20 or newer. The current release is `agent-beat@0.5.0` on npm (`npm install -g agent-beat`); the previous prerelease remains on the `alpha` dist-tag. CI runs the full suite on Windows and Ubuntu with Node 20 and 24; from the repository root in a local interactive terminal, run one of the examples. Each creates its own disposable project. It records decisions without installing drivers or editing your working project.

```powershell
npm run demo
npm run demo:auto
npm run demo:fork
```

The first example offers two alternatives and a custom answer. The second shows the exact scope of an optional delegation. Type `auto` to grant it in the example. The output traces the selected fact back to its decision and grant. Choose a number or `C` for a custom answer during manual review. Press Enter to defer or use `X` to cancel a proposal. A second prompt asks for `yes` before saving.

The third example groups sales by product ID. Enter `auto`, review the incorrect grouping, type `revert d-0001` to restore the original report, then enter `2` and `yes`. The new route keeps `00127` and `127` separate. Both routes are visible even though the workspace has only one active version. Open the [read-only example](src/panel/tree.html) directly in a browser for a related four-node scenario.

## Use from an MCP client

The package now includes a stdio MCP adapter and a [Skill](skills/agent-beat/SKILL.md). Install the dependencies once, initialize the project with the CLI, and let the host start the adapter against that explicit root. The server never searches parent directories or switches projects.

```powershell
npm install
node bin/agent-beat.js init --root 'D:\path\to\project'
```

A generic stdio host entry (adapt the format and paths to your host):

```json
{
  "mcpServers": {
    "agent-beat": {
      "command": "node",
      "args": ["<absolute-path-to-agent-beat>/bin/agent-beat-mcp.js", "--root", "<absolute-path-to-initialized-project>"]
    }
  }
}
```

The adapter exposes ten tools. It does not expose root switching, initialization, ledger migration/recovery, automatic grants, decision approval, revert execution, abort, lock handling or arbitrary commands.

| Tool | Purpose |
|---|---|
| `beat_status` | Read revision, project counts/outputs and the current scope's pending question. |
| `beat_list` | List decision rows and revision from one verified snapshot. |
| `beat_compile` | Compile active facts, open obligations, pending questions and output states for a new conversation. |
| `beat_gate` | Check a declared operation, including its full target group and optional prepared `operationId`. Never performs the write. |
| `beat_plan` | Record a proposal. It requires `expectedRevision`; an existing user grant may resolve a low/medium recommendation automatically. |
| `beat_next` | Reserve or reuse the review request and return the card. This may write, so it is not a polling endpoint. |
| `beat_decide` | Relay an option, custom answer or structured changes as a **draft only**. It cannot confirm. |
| `beat_artifact` | `prepare` the pre-write baseline or `record` the resulting files for the same operation. It never performs the edit. |
| `beat_verify` | Recheck evidence and registered outputs against the workspace. |
| `beat_revert` | Preview affected decisions, files, facts and obligations. It never applies the revert. |

Point the host's Skill loader at [skills/agent-beat/SKILL.md](skills/agent-beat/SKILL.md). The Skill teaches the proposed/confirm/prepare/gate/record/verify flow and how to handle refusals; it does not enforce anything and cannot raise the server's permissions. Skill discovery and loading formats are host-specific and were not tested here.

Human confirmation, automatic grants, actual reverts and abort remain in the independent local terminal. For example, the user runs `agent-beat decide --id d-0001` in a TTY; `beat_decide` only records what the model says the user answered. A custom answer first stores text, then structured changes; it still waits for human review. Approval fields, fabricated sources/identities and unknown MCP fields are rejected. Known tool errors use `isError: true` with a redacted `{ ok: false, error: { code, message, details? }, revision? }` envelope.

See the [Phase 1C report](docs/phase-1c-report.md) for the exact trust boundary, protocol versions and measurements. `npm run verify:package` packs the project, installs it into a temporary directory and connects the official MCP client to the installed entry. Official SDK clients and isolated mock-model host trials exercise the DSH adapter, Claude Code hooks, Codex hooks, and the Claude Code / Codex CLI / OpenCode CLI `fork-latest` paths; real-model Codex/Claude/DSH use, native in-host human confirmation, and UI-level rewind/fork remain unverified or pending. See the [Phase 4E report](docs/phase-4e-report.md), [Phase 5 report](docs/phase-5-report.md) and the latest [follow-up](docs/phase-5-followup.md).

## Live panel: decision confirmation, read-only views and controlled revert

Start a loopback-only panel for one initialized project and scope from a local terminal:

```powershell
node bin/agent-beat-panel.js --root 'D:\path\to\project' --scope default
```

The terminal prints a one-time link such as `http://127.0.0.1:<random-port>/#token=<secret>`. The token is in the URL fragment, not the query string, and is exchanged once for an HttpOnly, SameSite=Strict in-memory session cookie. The page then removes the fragment. It polls the current ledger and shows active facts, open obligations, pending questions, options, evidence text, files, drafts and current output verification states. Static assets are served locally under a strict CSP; the server checks loopback binding, Host and Origin, expires credentials, and can rotate the session. State, timeline, preview and health are read-only. Controlled write endpoints now cover decision creation, confirmation of an existing option or saved draft, a custom answer/diff draft, cancellation, bounded automatic-choice grant/revoke and revert application. The panel never runs a shell or arbitrary command. Press `Ctrl+C` to stop.

Open decisions show a **确认决定** section with a button for each existing option and, when present, the saved draft. Confirming a choice requires the exact phrase `decide <id> <optionId>` (or `decide <id> draft` for the saved draft) in a browser prompt. `POST /api/decision-apply` requires the session, Origin/Host and `expectedRevision`, invokes core `reviewDecision` with the local-panel channel, and records `local-panel` as `request.confirmedBy`. It only replays an existing option or stored draft. The additional panel write endpoints are:

- `POST /api/decision-create` (phrase `plan <expectedRevision>`) creates a structured decision from a JSON body (`title`, `question`, `kind`, `options`, `evidence`, `paths`, ...). The panel is bound to one scope; it does not open a shell or write files.
- `POST /api/decision-custom` (phrase `custom <id>`) saves an **author** custom answer; optional `changes` attach a structured diff. It never commits the decision. A draft without a diff remains non-confirmable until changes are added, then the usual `decide <id> draft` confirmation path commits it.
- `POST /api/decision-cancel` (phrase `cancel <id>`) cancels an open decision.
- `POST /api/auto-grant` (phrase `grant <kind>`) grants the bounded auto-choice scope (kind, paths, entity/key; at most 5 choices or 30 minutes; no high-risk paths). `POST /api/auto-revoke` (phrase `revoke auto`) revokes it.
These require the authenticated loopback session, same-origin Host/Origin, the current `expectedRevision` and the exact confirmation phrase. `local-panel` is now also accepted for grant receipts; older readers may reject it.

Committed decisions offer an impact preview in the browser: the "预览回退" and "预览改选分支" buttons call `POST /api/revert-preview`, which uses the same core `previewRevert` as the CLI/MCP preview and shows affected decisions, files, facts and obligations plus the terminal command. Preview never applies a change. It requires the same session/Origin/Host checks, returns `REVISION_CONFLICT` when the displayed revision is stale, and omits the project root, ledger hash, snapshot bytes and Git internals; it returns `planHash` as the binding for a possible apply.

Applying is a separate **controlled revert** action (`POST /api/revert-apply`). After preview, the user must enter the exact phrase `revert <id>` (the browser asks through a prompt). The request must match the session, the previewed `planHash` and `expectedRevision`, and the phrase; an optional fork preview creates a new pending decision after restoring the files. Core records `local-panel` as the confirming channel in the revert transaction. The same operation can still be performed in an independent terminal.

`local-panel` is a new confirmer value within ledger schema v3. Older agent-beat builds that accept only `local-terminal` may reject a ledger containing a `local-panel` request or transaction receipt; upgrade readers before using those panel confirmations on a working project.

The page also shows a sanitized **recent timeline** built from the ledger audit log (latest 80 entries): action, local time, decision id and decision title. Actor identity, request/operation receipts, project-root paths and ledger/snapshot hashes are omitted; clicking a decision entry selects that node. The timeline itself remains read-only.

The header's **健康检查** button calls `POST /api/health` on demand and shows pass/fail results for the project directory, metadata directory, ledger file, writer lock, ledger integrity, scopes, pending decisions and backup. The response carries only check names and booleans; paths, PIDs, hostnames and check details stay server-side.

`npm run verify:panel-ui` runs an optional headless Chrome/Edge render check, including decision confirmation, preview, health and a controlled revert. `npm run verify:panel-ui-writes` covers the new UI flows: custom answer/diff and draft confirmation, cancel, auto grant/revoke, and creating a matching decision that the active grant adopts. All are automated browser inputs, not a human proof. See the [Phase 1D report](docs/phase-1d-report.md) and [Phase 3C report](docs/phase-3c-anchors-boundaries-panel-writes.md) for the boundary and tests.

## DSH host adapter (experimental)

The package is also a DSH bundle for DSH **0.3.0-rc.2** (the earlier 0.2.2-rc.5 trial is kept in the [Phase 2 report](docs/phase-2-dsh-host.md); the current work is in the [Phase 3A report](docs/phase-3-dsh-session-anchors.md), [Phase 3B report](docs/phase-3b-dsh-branch-execution.md), [Phase 3C report](docs/phase-3c-anchors-boundaries-panel-writes.md), [Phase 3D report](docs/phase-3d-git-forensics-and-codex-plan-audit.md) and [Phase 6 report](docs/phase-6-dsh-one-click.md) [Phase 7 report](docs/phase-7-dsh-workbench.md) and [Phase 8 parity audit](docs/phase-8-workbench-parity.md)). 0.5.0 completes the native DSH right-sidebar decision workbench to match the original Codex offline decision-tree instance: search, file filter, route/depends-on navigation, original-vs-fork comparison, option/custom-answer cards, file hashes/artifact status, evidence hashes, and the read-only re-selection impact note with command hint, alongside the three-column layout, auto-mode state and real fork preview. The only entry is the `Agent Beat 决策树` card on the right sidebar's `开始` guide page; the header quick button has been removed. In 0.3.0+, installing the bundle through DSH Plugin Manager is sufficient: the bundle registers the write guard, the ten native `beat_*` tools, the packaged `agent-beat` Skill, and the `/agent-beat tree [scopeId]` read-only decision-tree/automatic-mode view. No per-project MCP connection or manual Skill copy is needed for those capabilities. Install the published bundle or checkout through DSH Plugin Manager; keep using an isolated profile for test-script trials. The path used here is `dsh plugin --profile agentbeat-test add "<checkout>"` after creating a headless profile with `dsh --profile agentbeat-test --from-default-profile headless --dump-config`. This installation has no `dsh` shim, so those commands are run by invoking the installed `lib/bin.js` with the DSH Electron executable and `ELECTRON_RUN_AS_NODE=1`. For the test scripts, `npm run setup:dsh-test-profiles` creates the eight isolated test profiles under `DSH_TEST_HOME`; it refuses to target the user's `DSH_HOME`. The shared guard also rejects case aliases, junctions and nested overlaps.

In an initialized project, the `agent-beat/dsh` row follows the session working directory to `.agent-beat/ledger.json`. DSH `write`, `edit` and `apply_patch` calls are checked against the current ledger before dispatch. Before path resolution it calls DSH's `workingDirectory.ensure()` and resolves targets through the host's own `ctx.fs.resolve` (including home-prefix expansion); the guard checks the claimed cwd and ledger revision again. A pending high-risk gate is denied; after a human commits the decision outside DSH (independent terminal or the authenticated local panel), the first matching write or exact multi-target `apply_patch` group gets a prepared snapshot and is recorded and verified after execution. `apply_patch` checks every target, including both ends of a move; delete and move are refused as destructive by the shared gate (there is no DSH authorization path yet), and an already prepared artifact for the exact patch target group can be reused by one live call; active-call exclusion is an in-process map plus a file lease in `anchors.json` (5-minute TTL or dead local PID reclaim). Failed, cancelled or partial tool results are never recorded as complete artifacts. A multi-target `apply_patch` can auto-prepare an artifact only when its target set exactly matches the committed decision's path set; partial or extra targets are refused. Guarded calls with a non-local DSH execution host are refused. The plugin never approves a decision. By default `pwsh`, PTC/workflow programs and other uncovered tools are not protected; the optional row config `blockUncoveredWrites: true` refuses a named list of known write-capable uncovered tools (`pwsh`, `bash`, persistent terminal, `workflow`, `run_code`, `str_replace_editor`) inside a ledger project. That is a conservative named-list fence, not an OS sandbox. Optional row config also includes `root`, `scopeId`, `guardTools` (default `['write', 'edit', 'apply_patch']`) and `mcpServerName` (default `agentbeat`). A separate isolated test-only fault-injection profile also proved that the synchronous guard denies a write when a pending decision arrives after pre-execute allowed. Optional `verify:dsh-path-safety`, `verify:dsh-patch-parser`, `verify:dsh-strict-shell` and `verify:dsh-web-branch` checks use real DSH for tilde/cwd races, the installed fs-patch parser, the strict shell fence and in-session branch execution.

After a guarded write is recorded, the adapter stores a host-side anchor in `.agent-beat/host/dsh/anchors.json` that links the decision to the DSH session id and the `tool/call` event sequence for that write (plus tool, call id and artifact id). A successful DSH MCP `beat_plan` call records a separate `creationAnchors` entry (decision id, session id, `tool/call` event sequence, MCP tool name, call id), tied to the creation call rather than an artifact. When a decision was created outside DSH, its first successful DSH `beat_next` presentation records the same mapping instead; the `tool` field distinguishes `beat_plan` from `beat_next`. A decision has at most one origin anchor and conflicts fail closed, so a later `beat_next` cannot rebind an existing creation anchor. `agent-beat dsh-branch --id <decisionId> [--json]` combines that anchor with the core fork preview and prints the recorded session anchor, the inclusive DSH event boundary and the file/fact/obligation rollback plan. It is **read-only**: it does not open a DSH session, verify that the session still exists, create a fork, apply file rollback or write the ledger. The output says `previewOnly: true`, `applied: false`, `sessionInspected: false` and warns `DSH_SESSION_NOT_INSPECTED`. Inside an anchored source session (a DSH Web/Desktop profile that has `sessionQuery` and `sessionController`), the human slash command `/agent-beat preview <id>` checks the live anchor, `/agent-beat branch <id> [confirm]` requires explicit confirmation, and `/agent-beat branch <id> adopt <childSessionId>` recovers an ambiguous fork or attach failure. Confirmation commits the core file revert as a `dsh-command` transaction, creates the fork decision, then calls `ctx.sessionController.fork` at the anchor event boundary and records the child in `.agent-beat/host/dsh/branches.json` (with retry/adopt handling). File rollback and session fork are separate durable commits and not one atomic transaction. The real Web UI + local mock model check (`npm run verify:dsh-web-branch`) passed for command input, child persistence and workspace membership; the click/typing is automated, not human.

The agent-beat MCP connection remains an optional compatibility path (for example, clients that do not consume native DSH tools): add it to the profile with [examples/dsh-mcp.patch.yml](examples/dsh-mcp.patch.yml). In an isolated DSH 0.3.0-rc.2 headless trial with a local mock Messages model, the MCP client discovered all ten tools as `mcp__agentbeat__beat_*`, the Skill catalog appeared and `skill` loaded the full body, and `mcp__agentbeat__beat_status` executed. A separate isolated integrated flow with the agent-beat bundle and MCP client also chained Skill -> MCP `beat_plan`/`beat_next`/`beat_decide` -> test-channel confirmation outside DSH -> guarded `write`, with automatic artifact recording, verification and a session anchor; the model was still mocked and the confirmation was not a real terminal. A separate isolated headless probe called the real `ctx.userQuestions.askTimed` from a post-execute hook with a 300 ms timeout; with no DSH client/UI connected it returned `pending` after about 300 ms (312 ms in the 0.3.0-rc.2 re-run) and no answer was recorded. This shows fail-closed behavior without a client, not that a real UI/user confirmation works. Another optional probe creates a temporary isolated DSH web profile, starts the real DSH Web server and a local mock model, and uses Chrome to answer the displayed question card automatically; on 0.3.0-rc.2 `askTimed` returned the selected `Confirm probe` with `pending: false`, and the write tool result reached the mock model. That click is automated, not human, so it verifies Web UI plumbing only; real-model DSH use and real DSH in-host human confirmation remain unverified. A low-level SessionStore/SessionData fork probe was updated for 0.3 and passed. Phase 3B additionally verified `ctx.sessionController.fork` through the real `/agent-beat branch … confirm` Web composer flow, with a persisted seeded child session added to the workspace. See the [DSH host report](docs/phase-2-dsh-host.md), [Phase 3A report](docs/phase-3-dsh-session-anchors.md), [Phase 3B report](docs/phase-3b-dsh-branch-execution.md) and [native fork exploration](docs/dsh-native-fork.md) for the isolated boundaries.

## Conversation rollback across mainstream hosts

Native conversation rollback in production is currently only executable for **DSH** (`sessionController.fork` at a `tool/call` event sequence). Phase 4E adds isolated real CLI **fork-latest** adapters and paired e2e for **Claude Code**, **Codex CLI** and **OpenCode** (mock model; CLI surface only). For Gemini CLI, Antigravity, Kiro, Cline, Roo Code, Cursor, Windsurf, GitHub Copilot, Continue, Aider and 豆包 the repository has a documented capability matrix and a host-neutral **simulation** contract; this is not a claim that those hosts are integrated or real-world tested. The contract has four modes: `fork-at-anchor` (new branch from a boundary, original preserved), `rewind-at-anchor` (in-place truncation, possibly with file changes), `fork-latest` (copy current session only, not rollback) and `continue-brief` (universal new-conversation fallback). See [the host conversation-rollback matrix](docs/host-conversation-rollback-matrix.md), [conversation-rollback.js](src/hosts/conversation-rollback.js) and its eight contract tests. [Phase 4B](docs/host-paired-rollback.md) adds `planPairedRollback` (real core `previewRevert` + host conversation route) and `executePairedRollbackSimulation` (real core file transaction first, then a simulated host conversation step, with confirmation gate and post-file failure state). Phase 4C adds a persistent `.agent-beat/host/paired-rollback.json` journal and `resumePairedRollbackSimulation` for the crash window after files commit: a `prepared` record is reconciled from the ledger's committed revert transaction, then only the conversation step is retried; completed records are idempotent. Surface gating (`getConversationSurfaceSupport`) keeps UI-only capabilities out of CLI/headless routes; unknown surfaces fail closed and the chosen surface is carried into paired previews and journal resumes. Phase 4E adds optional version gates (`hostVersion`, Kiro IDE ≥1.4.215 for fork-at-anchor) and a read-only local CLI probe (`node scripts/conversation-host-probes.js`, `--version`/`--help` only). The probe is evidence only; it does not sign in, call a model, or mutate a plan by itself. A matching probe object can be passed as `hostProbe` to the conversation/paired plan (explicit `hostVersion` wins; host/surface mismatches fail closed), and the resolved `hostVersion` is persisted in the paired journal. The same implementation is exported from the package as `agent-beat/conversation-probes` (`parseClaudeCliObservations`, `parseCodexCliObservations`, `parseOpenCodeCliObservations`, `parseGeminiCliObservations`, and `probeLocalConversationHosts`); `node scripts/conversation-host-probes.js` remains a thin CLI wrapper for the repository checkout. It also accepts `OPENCODE_BIN`: OpenCode CLI 1.19.6 `run --help` exposes `--fork`, `--session` and `--format json`; its real CLI paired e2e against a local mock chat-completions server (`npm run verify:opencode-paired`) subsequently confirmed fork-latest, so its profile now declares both rewind-at-anchor and fork-latest (CLI surface). `GEMINI_BIN` (the CLI bundle entry, run through Node) probes Gemini CLI 0.73.0: `--resume`/`--session-file`/`--session-id`/`--list-sessions` are present, no `--fork`/`--rewind` flag; its interactive `/rewind` remains unverified. Full Phase 4E evidence and limits: [phase-4e-report.md](docs/phase-4e-report.md). Phase 5 child-session evidence, external termination and lock acceptance: [phase-5-report.md](docs/phase-5-report.md).

## Claude Code and Codex host status

Claude Code **2.1.327** was exercised with its real CLI against a local mock Anthropic endpoint and an isolated temporary HOME/config. The trial discovered all ten `mcp__agentbeat__beat_*` tools, completed a real `beat_status` MCP call, loaded [the Skill](skills/agent-beat/SKILL.md) through Claude Code's `Skill` tool, denied a pending `Write` with a PreToolUse hook, and auto-prepared/recorded a single-target write through paired PreToolUse/PostToolUse hooks. It used a dummy key, not a real Claude account or model; `npm run verify:claude-host` runs the MCP, Skill, gate and auto-record checks when `CLAUDE_BIN` points to the native executable. `npm run verify:claude-conversation` separately runs the real CLI `--resume <id> --fork-session` fork-latest trial against a local mock endpoint and checks the original session file remains intact while the fork carries both turns; it does not cover VS Code/rewind or a real model. `npm run verify:codex-conversation` similarly creates a real Codex CLI session then runs `codex exec fork <thread>` against a local mock Responses API; it checks the new thread and inherited first turn, and reads the fork session's `forked_from_id` link (the fork file deliberately starts at an ordinal rather than copying earlier entries). Both verification scripts now share the pure builders/parsers in [cli-fork-adapters.js](src/hosts/cli-fork-adapters.js); the module never spawns a process or logs in. `executePairedRollbackCli` wires those builders/parsers into the paired journal/adopt flow. The paired journal now has a `conversation-pending` state and `adoptPairedRollbackConversation(root, id, {childSessionId})`: after an ambiguous host step, resume refuses to rerun the side effect and only an explicit child id can complete the record (same-child idempotent; child == source rejected). `executePairedRollbackCli` (package export `./paired-rollback-cli`) wires the verified Claude Code/Codex CLI/OpenCode CLI fork-latest builders into that paired flow: real core file revert → conversation-pending → local CLI process → completed or pending-with-code for explicit adopt. Its unit orchestration tests inject process output. `npm run verify:claude-paired` / `npm run verify:codex-paired` / `npm run verify:opencode-paired` exercise the full flow with the real CLI against a local mock endpoint and a real agent-beat fixture (isolated HOME/config, CODEX_HOME, or HOME/XDG; no real account/model); they check the journal completed with the parsed child id, the source session file is unchanged, the fork links to the source, and the fixture file was reverted. Each script also runs a second scenario where the real CLI fork succeeds but the runner reports a lost result: the journal must stay `conversation-pending`, then the captured real child id is adopted to `completed` without changing the ledger revision. All three paired scripts additionally start a separate Node child process that runs the paired CLI step and kills itself with SIGKILL after the real fork output is captured; the parent reads the pending journal, adopts the real child id, and verifies the ledger/source stayed intact. Each script also has a fourth fixture in which the parent kills the child by PID after the real fork output is captured, then adopts the captured child id using host-specific file/export evidence while checking that the ledger and source session stayed unchanged.

### Claude Code write gate and optional single-target snapshots

For normal Claude Code sessions, register the packaged hook for `Write|Edit`. The full configuration below enables the gate plus automatic single-target snapshot preparation and recording:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"<checkout>/bin/agent-beat-claude-hook.js\" --root \"<project>\" --phase pre --auto-prepare"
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
            "command": "node \"<checkout>/bin/agent-beat-claude-hook.js\" --root \"<project>\" --phase post"
          }
        ]
      }
    ]
  }
}
```

Without `--auto-prepare` and the `PostToolUse` entry, the PreToolUse hook is gate-only: it checks the shared gate and can allow a write only when that gate already allows it (for example, after an artifact was prepared manually via MCP/CLI). The Pre path maps `Write`/`Edit` `file_path` to the project root, strips a malformed/unsafe target, and exits 2 with a safe `agent-beat CODE` reason when blocked. With `--auto-prepare`, a single-target committed decision gets a prepared artifact using a deterministic operation id derived from the Claude `session_id` and `tool_use_id`; pending, multi-target or unsafe cases are still denied. The Post path finds only that deterministic artifact and records it after the actual file change, or aborts it when the file did not change. A PostToolUse observer must not turn a completed tool into a failure; it stays silent. This path never approves a decision, covers only `Write`/`Edit` (not Bash), and does not auto-record manually prepared or multi-target artifacts. If the Pre hook prepares a snapshot but a later host permission step denies the tool, no Post hook runs and the artifact can remain prepared for recovery. The real-CLI mock-model trial covers both the pending-decision denial and the commit -> Pre auto-prepare -> real Claude `Write` -> Post record path; the decision confirmation in that trial uses the core test channel, not a human host interaction. [test/claude-hook.test.js](test/claude-hook.test.js) covers six gate, auto-prepare, abort, record and CLI cases.

Codex CLI **0.177.4** is available via `npx -y @openai/codex@0.177.4` but real Codex account/model tests are deferred. Its configuration path is established without an account: `codex mcp add agentbeat -- node <checkout>/bin/agent-beat-mcp.js --root <project>` writes a server block like

```toml
[mcp_servers.agentbeat]
command = "node"
args = ["<checkout>/bin/agent-beat-mcp.js", "--root", "<project>"]
```

and the Skill goes in `<project>/.agents/skills/agent-beat/SKILL.md`. In an isolated temporary `CODEX_HOME`, `codex debug prompt-input` listed `agent-beat` under available Skills and exposed the deferred `mcp__agentbeat` tool namespace; `npm run verify:codex-config` automates this check with `CODEX_BIN`, and it performs no Codex API request, model task, or MCP call. Codex also discovers user-level `.agents/skills` outside `CODEX_HOME`; in this environment changing HOME/USERPROFILE did not stop that scan, so fully isolating user-level skills needs a separate user profile or Codex configuration. Real Codex/Claude account and quota-limited trials are temporarily deferred by the user.

### Codex PreToolUse apply_patch gate (real CLI + mock Responses API)

Codex 0.177.4 has the stable `hooks` feature; see the [official Codex hooks documentation](https://developers.openai.com/codex/hooks/). Place a `hooks.json` file in an isolated `CODEX_HOME` (or a trusted project `.codex/hooks.json`; do not modify the daily profile) with this `PreToolUse` command:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^apply_patch$",
        "hooks": [
          {
            "type": "command",
            "command": "node <checkout>/bin/agent-beat-codex-hook.js --root <project>"
          }
        ]
      }
    ]
  }
}
```

Use **space-free paths without embedded quotes** in this command. In the 0.177.4 Windows trial, Codex's hook runner wrapped the command in `cmd.exe /C`; a command whose executable and arguments were quoted failed before our hook ran, while the unquoted form worked. If a checkout or project path contains spaces, use a no-space wrapper script rather than adding quotes.

Codex requires non-managed hooks to be reviewed and trusted before they run. Use `/hooks` in the CLI to review/trust them; for isolated automation that already approves the hook source, Codex 0.177.4 documents `--dangerously-bypass-hook-trust`. The adapter reads the canonical `apply_patch` hook input, parses `tool_input.command` for every `Add File`, `Update File`, `Delete File` and `Move to` target (both endpoints of a move), and applies the shared gate to each. If any target is blocked it emits Codex's explicit deny payload (`hookSpecificOutput.permissionDecision: "deny"`); otherwise it stays silent. It never approves a decision, prepares or records artifacts, and covers `apply_patch` only — not Bash or other shell writes. Submitted decisions still need a prepared artifact from MCP/CLI.

`npm run verify:codex-hook` (needs `CODEX_BIN`) runs the real Codex 0.177.4 CLI against isolated projects, a custom mock Responses provider and a bundled model that advertises `apply_patch`. The mock emits pending add-file, delete, move, and mixed patches; each is blocked by the real PreToolUse hook, the files remain unchanged, and the mock receives `Command blocked by PreToolUse hook: agent-beat PENDING_DECISIONS`. It also verifies that an add without pending decisions is allowed and written, and that a missing ledger makes the hook fail closed (`NOT_INITIALIZED`) without creating the target. Pending decisions are synthesized and cancelled with core test helpers, not by a real user. The trial uses `--dangerously-bypass-hook-trust` and a mock model; it is not real Codex account/model usage, and the interactive `/hooks` review/trust flow has not been exercised. `test/codex-hook.test.js` covers parser/CLI behavior including deletion, moves, mixed patches, prepared artifacts and fail-closed cases.

## Work in a project

This PowerShell example starts in a fresh project that already has a UTF-8 `requirements.txt` containing the exact phrase `新功能需要 v5`. Adjust the checkout location, [options](examples/options.json) and [evidence descriptors](examples/evidence.json) to the project. File references inside descriptors are relative to the project root.

```powershell
$repo = 'D:\Agent\agent-beat'
$beat = Join-Path $repo 'bin\agent-beat.js'
node $beat init --domain code
node $beat plan --title '升级驱动' --question '升级到 v5 还是暂缓？' --kind dependency --options "$repo\examples\options.json" --evidence "$repo\examples\evidence.json" --paths '["package.json"]' --expected-revision 0
node $beat next --json
node $beat decide --id d-0001
node $beat show --id d-0001
node $beat history --entity repo.dependency --key db-driver
```

**Only an interactive `decide --id …` can confirm a manual choice.** Answer flags save unconfirmed drafts. If you enter a custom answer, the original text persists while its structured changes are prepared. Check the proposed changes and confirm separately using `D` in the next review.

```powershell
node $beat decide --id d-0001 --changes "$repo\examples\changes.json"
node $beat decide --id d-0001
```

The [example changes](examples/changes.json) propose supporting both versions. Use them only for a compatible custom answer. A draft cannot overwrite an existing answer. Use `C` in the review to replace an unsuitable draft.

### Optional automatic decisions

Grant access **before** new proposals are made. Review the exact files, scope, decision kind and fact key in the terminal. Use `status` to see the remaining count and expiry, or revoke the grant at any time.

```powershell
node $beat auto --kind dependency --paths '["package.json"]' --entity repo.dependency --key db-driver
node $beat status --json
node $beat auto --off
```

A grant lasts up to 30 minutes or five choices. It covers new low- or medium-risk recommendations with a unique preferred option, a reason, verified evidence and matching targets. It never answers existing questions, takes on extra obligations or permits file writes. Ineligible recommendations remain pending. The ledger distinguishes `resolvedBy: policy` from `human` and `legacy`. Historical choices remain intact when the grant ends. The MCP adapter cannot create, replace or widen a grant; the independent local terminal and the authenticated local panel can grant it.

### Track a local edit and change your mind

For a committed choice that changes `package.json`, run the following before editing it. Use a unique operation ID for this decision. For Git projects rooted at the ledger directory's parent, the Git CLI must be available for read-only index checks.

```powershell
node $beat artifact --id d-0001 --operation driver-edit --phase prepare
node $beat gate --tool write --path package.json --operation driver-edit
```

Use the editor or host to make the approved edit. Inspect the result before registering it. The local CLI cannot tell which process wrote these bytes.

```powershell
node $beat artifact --id d-0001 --operation driver-edit --phase record
node $beat verify --id d-0001
node $beat tree --path package.json
node $beat tree --html | Set-Content -Encoding utf8 -LiteralPath .agent-beat/tree.html
node $beat revert --id d-0001 --fork
```

`revert` previews by default. Add `--apply` to review a live plan and type the confirmation in a separate interactive terminal. This can replace registered files and remove unchanged files that were absent before the operation. `--fork` adds a new manual proposal. Run `decide --id <new-id>` and then `resume --id <new-id>` to read the context for a new conversation. The MCP tools `beat_gate`, `beat_artifact`, `beat_verify` and `beat_revert` expose the same checks and previews, but never edit files, approve a decision or apply a revert. See the [recovery guide](docs/phase-1b-report.md) and [MCP report](docs/phase-1c-report.md) for limitations.

### CLI reference

| Command | Effect |
|---|---|
| `init [--name …] [--domain …]` | Create a schema v3 ledger |
| `status / list / show --id …` | Inspect the project, decisions or a single card with its receipts |
| `plan --title … --question … --kind … --options … --evidence … [--paths …]` | Capture evidence and propose a choice. A matching grant can resolve it immediately |
| `next` | Reserve or reuse a review request. A preview never counts as a human response |
| `decide --id …` | Review, choose, defer or cancel in the terminal |
| `decide --id … --option …` or `--custom … [--changes …]` | Record a suggestion only. `--changes` alone supplements custom text |
| `auto --kind … --paths … --entity … --key …` or `auto --off` | Interactively delegate future choices, or revoke a grant |
| `history --entity … --key …` | Look up every known value and the decision behind it |
| `artifact --id … --operation … --phase …` | Prepare (optional `--checks`), record, or abort an unchanged group |
| `verify --id …` | Recheck inputs, registered output bytes and optional assertions |
| `tree [--path …] [--html]` | Trace choices from an output or print an offline HTML snapshot to stdout |
| `revert --id … [--fork] [--apply]` | Preview or interactively restore the affected route |
| `resume --id …` | Read a fork's current facts and open obligations for a new conversation |
| `compile [--scope …]` | Compile active facts, open obligations, pending questions and output states for a new conversation |
| `dsh-branch --id … [--json]` | Read-only preview of a recorded DSH session anchor and the corresponding fork/file-rollback plan, plus the in-session `/agent-beat branch … confirm` hint. This CLI does not fork a DSH session or write files |
| `paired [--id …] [--adopt --id … --child …]` | Inspect the paired-rollback journal (read-only), or explicitly adopt a verified child session id for a `conversation-pending` record. Adopt changes only the journal and never reruns the file or conversation step |
| `recover` | Reconcile a pending local revert while holding the writer lock |
| `gate --tool … --path …` or `--paths …` | Check the entire declared operation, including both ends of a move |
| `doctor` | Check ledger integrity, backup and lock |
| `migrate` | Preview an agent-beat v1 or v2 upgrade. See [ADR 0005](docs/adr/0005-recoverable-forks.md) |
| `help` | Print usage and examples |

Use `--json` for structured output and `--root <dir>` to start project discovery at a specific location. `--scope` defaults to `default` where supported. Pass `--expected-revision N` on writes to reject stale views. On `REVISION_CONFLICT`, reopen the current card before answering. Human confirmation always checks the displayed revision, request, expiry and content, even when no version flag was supplied.

Exit codes are `0` for success, `2` for gate denial, `3` for conflicts or state errors, `4` for pending recovery or quarantine and `5` for usage errors.

## Data and limits

`.agent-beat/ledger.json` stores decisions, receipts, facts, obligations, artifacts and audit events. The directory contains a rolling backup, temporary writer lock, full original and resulting file bytes under `snapshots/`, and an in-progress `rollback.json` during recovery. The DSH adapter also stores host-owned session anchors under `.agent-beat/host/dsh/anchors.json` (session id, event sequence, call id and artifact id); they are not part of the ledger schema. Keep the entire directory private and outside version control. Exports include decision text, changes and filenames. Explicit upgrades keep a separate `ledger.vN.original.json`. See the [schema](docs/ledger-schema.md) and [policy](docs/policy.md).

The core runs locally with no runtime dependencies, telemetry or network requests. The packaged MCP adapter adds the official `@modelcontextprotocol/server` 2.5.0 and `zod` 4.6.7; the integration tests use the official client 2.5.0. The running server makes no network requests. The CLI and MCP adapter verify recorded inputs and report a gate verdict; hosts must enforce that verdict. A process with arbitrary local execution or file access can bypass the protocol, including by driving a terminal. No cryptographic identity guarantee is provided.

The package also ships a stdio MCP adapter, a procedural Skill, a loopback-only live panel and a DSH host adapter. The DSH adapter is exercised by isolated DSH headless/Web trials with local mock Messages models; it did not use a real model, a real interactive confirmation inside DSH, or `pwsh` writes. Claude Code and Codex write hooks and the Claude Code / Codex CLI / OpenCode CLI `fork-latest` paths have isolated real-CLI + mock-endpoint coverage; those are not real-account, real-model or human-confirmation trials. The panel's credentials and sessions live only in process memory and no request log is kept. It offers read-only recent timelines, revert previews and on-demand health checks, confirmation of an existing option or saved draft after the typed confirmation phrase, and controlled revert execution after the typed phrase and previewed hash/revision. It can also create decisions, save an author custom answer/diff, cancel, grant or revoke a bounded automatic choice, and execute the in-session DSH branch command; it still cannot run a shell or arbitrary commands. They keep the offline viewer as a read-only export and can supply compiled context for a new chat after a fork. Native DSH conversation branching is implemented only through the explicit `/agent-beat branch … confirm` command (file rollback and session fork remain separate commits); trusted in-host confirmation for ordinary decisions and general host enforcement remain pending. Official SDK clients, isolated DSH mock-model trials, real-CLI hook trials, and the Claude Code / Codex CLI / OpenCode CLI `fork-latest` paired trials against mock endpoints were tested. The Claude trial used an isolated HOME/config and a dummy key, discovered all ten agent-beat MCP tools, completed a `beat_status` call and loaded the packaged Skill through Claude Code's `Skill` tool; it did not use a real Claude account/model. Real account/model trials remain deferred by the user's 2026-12-15 direction; Antigravity, Kiro and Gemini real adapters and UI-level Claude/OpenCode rewind/fork are not claimed as verified. Recovery is designed for a local filesystem and cooperative writers. Pause external editors during a revert. Each file is replaced individually. See the [Phase 1C report](docs/phase-1c-report.md), [Phase 1D report](docs/phase-1d-report.md), [DSH host report](docs/phase-2-dsh-host.md), [Phase 3C report](docs/phase-3c-anchors-boundaries-panel-writes.md), [host conversation rollback matrix](docs/host-conversation-rollback-matrix.md), [host paired rollback](docs/host-paired-rollback.md), [Phase 4E report](docs/phase-4e-report.md), [Phase 5 report](docs/phase-5-report.md) and the latest [follow-up](docs/phase-5-followup.md) for the tested boundaries.

## Development

Requires Node.js 20 or newer. `package-lock.json` records the MCP SDK and test client versions.

```powershell
npm install
npm run check
npm test
npm run verify:package   # packs, installs into a temp dir and connects the official client
npm run release:check    # offline GitHub/npm readiness audit; never commits, pushes or publishes (see docs/release-checklist.md)
npm run verify:panel-ui  # optional headless Chrome/Edge panel check
npm run verify:panel-ui-writes # optional browser check for custom/cancel/auto-grant/create panel flows
npm run setup:dsh-test-profiles # create the isolated headless DSH test profiles under DSH_TEST_HOME
npm run verify:dsh-host  # optional real DSH trial; needs DSH_TEST_HOME with an isolated profile
npm run verify:dsh-guard # optional direct guard trial; needs an isolated profile with the test-only mutator
npm run verify:dsh-mcp-skill # optional MCP + Skill trial; needs an isolated profile with the MCP client row
npm run verify:dsh-fork   # optional native SessionData fork probe (DSH 0.3 API); needs an isolated probe profile
npm run verify:dsh-flow   # optional Skill + MCP + guard integrated flow; needs an isolated flow profile
npm run verify:dsh-question # optional userQuestions headless probe; needs an isolated probe profile
npm run verify:dsh-web-question # optional real DSH Web UI question probe; needs DSH env and Chrome/Edge
npm run verify:dsh-apply-patch # optional real DSH apply_patch gate trial against a mock Messages API
npm run verify:dsh-path-safety # optional real DSH home-prefix and workingDirectory.ensure regression
npm run verify:dsh-patch-parser # optional differential check against installed DSH fs-patch parser
npm run verify:dsh-web-branch # optional real DSH Web UI branch confirm + fork trial (slower; needs Chrome/Edge)
npm run verify:dsh-strict-shell # optional real DSH pwsh refusal under the blockUncoveredWrites profile
npm run git-metadata:check # read-only HEAD/config/index check
npm run git-metadata:snapshot # save a recovery snapshot under .git/agent-beat-guard/
npm run git-metadata:repair # restore missing metadata (never edits worktree files)
npm run verify:claude-host  # optional Claude Code CLI MCP+Skill+hook/auto-record trial with a mock Anthropic endpoint; needs CLAUDE_BIN
npm run verify:claude-conversation # optional real Claude CLI --resume --fork-session trial with a mock endpoint; needs CLAUDE_BIN
npm run verify:codex-conversation  # optional real Codex CLI exec fork trial against a local mock Responses API; needs CODEX_BIN
npm run verify:claude-paired      # optional real Claude CLI paired/journal end-to-end with a mock endpoint; needs CLAUDE_BIN
npm run verify:codex-paired       # optional real Codex CLI paired/journal end-to-end with a mock Responses API; needs CODEX_BIN
npm run verify:opencode-paired    # optional real OpenCode CLI paired/journal end-to-end with a mock chat-completions server; needs OPENCODE_BIN
node scripts/conversation-host-probes.js # optional local help/version probe; accepts CLAUDE_BIN, CODEX_BIN, OPENCODE_BIN
npm run verify:codex-config # optional Codex MCP/Skill config+prompt-input check; needs CODEX_BIN, no model call
npm run verify:codex-hook   # optional real Codex apply_patch hook trial against a mock Responses API; needs CODEX_BIN
node scripts/bench.js    # local gate/snapshot latency; creates temp projects only
```

The `.git` metadata guard responds to repeated reports of `HEAD`/`config`/`index` disappearing: it can snapshot the current metadata, detect missing files, and restore them from that snapshot or rebuild the index from surviving refs/objects without editing the worktree. The root cause of the observed disappearances is **not proven** (no reproducible project/DSH command; process-level audit evidence was unavailable); see the [Phase 3D forensics and Codex-plan audit](docs/phase-3d-git-forensics-and-codex-plan-audit.md) for the evidence, excluded causes and limits. `repair` cannot restore an original remote config or a staged index if no healthy snapshot exists.

The core tests still need no MCP SDK. See the [baseline](docs/phase-0-review.md), [0A concurrency report](docs/phase-0a-report.md), [0B and 1A results](docs/phase-1a-report.md), [1B results](docs/phase-1b-report.md) and [1C MCP report](docs/phase-1c-report.md).

Unreleased after 0.5.0: [Phase 9](docs/phase-9-decision-points.md) realigns the workbench around **decision-point design**. Each recorded decision gets a derived critical/material/routine decision-point level and a handoff reason; a per-scope participation mode (`全自动（授权内）` / `关键处询问` / `逐项确认`) decides which future decision points may be auto-resolved and which are handed to the user. The DSH right-sidebar workbench shows the mode, waiting count, decision-point reasons and handoff state, and can select and confirm an existing option for an open decision point through an owner-only RPC (`dsh-client` receipt). Custom answers, original-conversation anchors, revert and continue-from-here are still missing from the sidebar; the local panel and CLI paths remain. The [Phase 9 audit](docs/phase-9-decision-points.md) lists those gaps explicitly.

## License

MIT. See [LICENSE](LICENSE).
