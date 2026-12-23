# agent-beat

[简体中文](README.zh-CN.md) · [Try it](#try-it) · [MCP](#use-from-an-mcp-client) · [Codex & Claude Code](#claude-code-and-codex-host-status) · [Upgrade guide](#upgrading-to-110) · [MIT](LICENSE)

**Trace a file change back to an AI agent’s decision. Pick a different option and compare the results.**

The [1.1.0 release](docs/v1.1.0.md) adds a guided proposal editor, preview and inline confirmation. Complete, waive with a reason or reopen tasks from the panel, DSH workbench or interactive terminal. The [1.0.1 coverage guidance](docs/v1.0.1.md) still applies. When `coverage.needsReview` is true, compare the actual edit to the selected goal before declaring it complete.

A sales report passes its total check. It still loses a product. The agent treated `00127` and `127` as the same number. With agent-beat, you can find the recorded choice behind `report.json`, review what a change would undo, and try text IDs on a new branch.

![Illustrated CLI example. Numeric IDs produce one row of 100 units. Keeping the original IDs yields two rows of 40 and 60. Both choices remain in the local history.](.github/media/fork-en.gif)

## Try it

Run the [sales report example](examples/fork-demo.js) from a fresh checkout in an interactive terminal. You need Git and Node.js 20+ with npm. The demo uses a temporary directory and a scripted writer. It needs no dependency install, model or API key.

```sh
git clone https://github.com/DrizzleGig/agent-beat.git
cd agent-beat
npm run demo:fork
```

The prompts are in Chinese. Enter each answer separately in **this demo only**.

| Enter | What to look for |
| --- | --- |
| `auto` | Allow the demo to pick the recommended rule. The two IDs merge into one row of 100. |
| `revert d-0001` | After reviewing the preview, restore the original report and open a new choice. |
| `2` then `yes` | Keep the IDs as text. Check the two rows, `00127 × 40` and `127 × 60`, and the original branch in the history. |

The demo removes its temporary project on exit. To explore a related read-only example, open [src/panel/tree.html](src/panel/tree.html) **locally** in a browser and filter by `report.json`. The snapshot has four nodes, so its IDs differ from the CLI example.

## Use it with your agent

| What you want to do | Where to start |
| --- | --- |
| Review a proposed change and its evidence | [Local panel](#live-panel-decision-confirmation-read-only-views-and-controlled-revert) or [CLI](#work-in-a-project) |
| Let an agent propose options and look up earlier decisions | [MCP server](#use-from-an-mcp-client) and [Skill](skills/agent-beat/SKILL.md) |
| Check supported file edits before a write | [Codex CLI and Claude Code hooks](#claude-code-and-codex-host-status) or [DSH](#dsh-host-adapter-experimental) |
| Change a choice after seeing the result | [Preview the impact](#find-the-next-action), [resume](#resume-a-changed-choice) and [compare routes](#compare-complete-routes) |

For the CLI, run `npm install -g agent-beat@1.1.0`. If you already have a ledger, [review the upgrade steps](#upgrading-to-110) first. For development or MCP setup from a checkout, run `npm ci`.

**What gets recorded?** The local ledger stores explicit choices, evidence and registered file changes. Keep `.agent-beat/` private and out of Git because it can contain full files. Hooks only see supported operations sent by the host. A branch preserves decision history in one working directory. Reverting files cannot undo external actions. [Data and limits](#data-and-limits)

If you found this useful, [star the project](https://github.com/DrizzleGig/agent-beat) to find it again. If your workflow got stuck, [tell us which step and host you used](https://github.com/DrizzleGig/agent-beat/issues/new). Please leave out tokens, private paths and file contents.

## More examples

From the checkout, `npm run demo` walks you through a manual decision about a database driver. Choose a number or `C` for a custom answer and confirm with `yes`. Run `npm run demo:auto` and enter `auto` to see how a limited grant applies to that choice. Both examples use temporary projects.

[1.0.0 版本说明与升级指南](docs/v1.0.0.md) · [分步执行与结果对照](docs/execution-and-results.md) · [0.9.0 按行追溯与决策发现](docs/v0.9-development.md) · [写入检查与产物核验](docs/write-review.md) · [0.7.0 决策树交互与截图](docs/phase-11-workbench.md) · [中文使用与实现说明](docs/phase-10-decision-review.md) · [开源项目调研](docs/open-source-research.md) · [Development plan](docs/development-plan.md)

## Upgrading to 1.1.0

Use Node.js 20 or later. Stop the old writers and back up the project, including Git state and `.agent-beat`. Update the CLI, MCP server, hooks, panel and DSH bundle together. For a local build, install the tarball into an isolated directory. For the published package, install with `npm install -g agent-beat@1.1.0`.

All five executables accept `--version --json` to identify their loaded entry and manifest. Check the actual commands used by each host. Restart existing processes and verify the MCP handshake, panel startup message and DSH `/agent-beat help`.

| Project | What to do |
| --- | --- |
| v1–v3 | Preview `agent-beat migrate --json` and review any gaps before upgrading to v4. |
| v4 | Keep v4 for ordinary writes. Preview `agent-beat migrate --steps --json` for single-file steps on v5. |
| v5 | Continue single-file steps with existing receipts. Version 0.9.0 cannot use v5. |
| v4 or v5 with cross-file steps | Review `agent-beat migrate --multi-steps --json` before opting into v6. This affects the entire project. |

Apply only the reviewed migration with the same target flags and `--apply --expected-revision <revision> --expected-hash <hash>`. File rollback preserves the schema. For an early development v4 ledger with steps, stop old writers and run `agent-beat doctor` on a copy first. See [upgrade and recovery](docs/v1.0.0.md).

## Find the next action

Open **未完成** in the panel or DSH workbench to jump to a decision, file or obligation. Search for `report.md:3`, press ↓ to enter the tree and use ← or → to fold or expand a branch. Save your draft before leaving the page.

Run `agent-beat compile --json` or call `beat_compile`. Check `work.latestId` for the latest active decision and `work.items[0]` for the next task. A conflict takes priority over recording a completed step. Before changing a choice, review `impact` in the `revert --fork` preview or `beat_revert`. Each affected file counts once. See the [interaction guide and verification steps](docs/execution-and-results.md#interaction).

## Resume a changed choice

After a file revert, reopen the **source session** in DSH and select the new decision. If the fork reply was lost, find the existing child in the workspace and use **核验并认领子会话**. Agent Beat checks the inherited events through the selected anchor. It leaves the original conversation intact. Review the new choice and the draft before sending.

Claude Code, Codex CLI and OpenCode CLI adapters can copy the latest session only. Run `agent-beat paired --id <rollback-id>` for recovery guidance. When no native fork is available, copy the local brief with `agent-beat resume --id <fork-id>`. See [conversation recovery, host requirements and verification](docs/execution-and-results.md#conversation-recovery).

## Compare complete routes

Run `agent-beat compare --id <fork-id> --route` or open **对照整条路线** in the DSH workbench or local panel. This read-only view compares the original results just before the fork with the latest dependent results on the new route. It includes files added by later decisions. An archived fork stops at its last active revision. Unrelated decisions stay out. Omit `--route` to compare just the two fork points.

The view identifies the last writer on each side and shows which files used a one-sided reference. Original line numbers link to current lines only when the text stays unique and ordered through the shared baseline and every intervening snapshot. The comparison can reveal file text. MCP receives position metadata for active output history only. See the [route guide and reproducible example](docs/execution-and-results.md#route-comparison).

## Cross-file ordered edits

One choice can update an existing report, then its outline, then the report again. Each step replaces one uniquely located field in one file. The gate checks every file in the group before allowing the next edit. Run `agent-beat compile --json` to see the target for each field and any conflicting paths. After an interruption, `awaiting-record` means the bytes are already present. Register them once and refresh progress.

This feature requires a project-wide v6 upgrade. Stop old writers and preview `agent-beat migrate --multi-steps --json`. **Published 0.10.0 and earlier versions cannot read or write v6.** File rollback keeps v6. See the [cross-file walkthrough](docs/execution-and-results.md#cross-file-steps) for the upgrade, recovery and verification procedure. Ordinary projects stay on v4 and single-file steps still work on v5.

## Review recorded results

Resume an interrupted single-file edit with `agent-beat compile --json`. When progress shows `awaiting-record`, check the file and record the existing change with the original operation ID. You can seal an incomplete result and revert to the original snapshot.

Compare the registered outputs of a fork and its parent in the DSH workbench, the local panel or `agent-beat compare --id <fork-id>`. The comparison uses saved file versions and may reveal sensitive lines. See the [step and comparison guide](docs/execution-and-results.md).

Search the DSH tree for `report.md:3` to find the decisions behind changes on that line. Open **结果与依据** to see which selected fields changed and which still contain the original text. Refresh after editing a file. The local panel and `beat_compile` also report field locations when the current file matches the recorded version.

Automatic mode compares edits within a file to catch unplanned choices such as a change in audience or a change to a SQL comparison. Detection depends on the edits each host forwards. See the [examples and measured gaps](docs/v0.9-development.md).

DSH and Codex reject `Add File` on an existing target in every mode. Delete and move remain unsupported even with prepared snapshots. DSH, Claude Code and Codex compare supported edits against the prepared file. Submit the whole option together unless you explicitly started an ordered edit with `prepare-steps`. Open **结果与依据** in the DSH tree to see mismatches, failed checks and file changes.

Open **Agent Beat 决策树** from the DSH right sidebar's Start page. Follow the highlighted path, collapse branches and select a pending question to bring it back into view. Review the impact below a candidate before confirming. The [workbench guide](docs/phase-11-workbench.md) shows the narrow and wide layouts.

### Who decides

| Scope setting | Behavior for new decisions |
| --- | --- |
| `auto` | Can use an existing bounded grant for an eligible recommendation. |
| `critical` | An eligible grant can cover a narrowly recognized local presentation change. Material or uncertain proposals wait for human review. |
| `every` | Pauses use of grants. Every recorded choice waits for a human. Connected write hooks pause unaccounted changes and reject known uncovered writers when forwarded. |

Choose a mode in the DSH workbench or authenticated local panel. A mode switch does not create a grant or resolve an outstanding question. Routine work such as reading a file creates no decision. The assistant proposes choices before acting. DSH, Claude Code and Codex share a review of the changes delivered by their supported file hooks. In `every` and `critical`, these hooks pause edits they cannot match to a chosen change or a narrow presentation adjustment. A path-only query cannot establish that an unplanned write is mechanical. DSH can also suggest capturing a choice from published assistant text. Rules can miss choices or flag ordinary work. Private reasoning, calls outside installed hooks and arbitrary external processes remain unobservable. See [write review and verification](docs/write-review.md).

agent-beat is an independent open-source project inspired by [novel-beat](https://github.com/DrizzleGig/dsh-novel-beat). It has its own code, data, tests and release cycle. It runs without access to that project or its data.

[回退与改选](docs/phase-1b-report.md) · [MCP、Skill 与上下文编译](docs/phase-1c-report.md) · [实时面板与宿主试用](docs/phase-1d-report.md) · [DSH 宿主硬闸（隔离验证）](docs/phase-2-dsh-host.md) · [DSH 0.3 兼容、apply_patch 与会话锚点](docs/phase-3-dsh-session-anchors.md) · [DSH 分支执行与配对](docs/phase-3b-dsh-branch-execution.md) · [MCP 创建锚点、边界与面板写入](docs/phase-3c-anchors-boundaries-panel-writes.md) · [Git 取证与 Codex 计划审计](docs/phase-3d-git-forensics-and-codex-plan-audit.md) · [主流 Agent 对话回退矩阵](docs/host-conversation-rollback-matrix.md) · [离线示例](src/panel/tree.html) · [自动模式与决策树](docs/decision-tree.md) · [开发方案](docs/development-plan.md) · [开源项目对照](docs/open-source-research.md) · [架构](docs/architecture.md)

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

The MCP tools can propose choices, relay drafts and preview reverts. A person can confirm in the terminal, authenticated local panel or owner-only DSH workbench. Only the terminal and panel issue automatic grants. The host must enforce the gate. Use `beat_status` to poll, `beat_next` to reserve a question once and `beat_compile` to check the active route before continuing.

For historical results see the [Phase 1C report](docs/phase-1c-report.md) and [Phase 5 follow-up](docs/phase-5-followup.md). Run `npm run verify:package` for a temporary packed installation and MCP client check. The [Phase 10 guide](docs/phase-10-decision-review.md) lists the isolated DSH Web scenarios and their limits.

## Live panel: decision confirmation, read-only views and controlled revert

Start a loopback-only panel for one initialized project and scope from a local terminal:

```powershell
node bin/agent-beat-panel.js --root 'D:\path\to\project' --scope default
```

The terminal prints a one-time link such as `http://127.0.0.1:<random-port>/#token=<secret>`. The token is in the URL fragment, not the query string, and is exchanged once for an HttpOnly, SameSite=Strict in-memory session cookie. The page then removes the fragment. It polls the current ledger and shows active facts, open obligations, pending questions, options, evidence text, files, drafts and current output verification states. Static assets are served locally under a strict CSP; the server checks loopback binding, Host and Origin, expires credentials, and can rotate the session. State, timeline, preview and health are read-only. Controlled write endpoints now cover decision creation, confirmation of an existing option or saved draft, a custom answer/diff draft, cancellation, bounded automatic-choice grant/revoke and revert application. The panel never runs a shell or arbitrary command. Press `Ctrl+C` to stop.

Open decisions show a **确认决定** section with a button for each existing option and, when present, the saved draft. Confirming a choice requires the exact phrase `decide <id> <optionId>` (or `decide <id> draft` for the saved draft) in a browser prompt. `POST /api/decision-apply` requires the session, Origin/Host and `expectedRevision`, uses `submitReviewedChoice` inside one ledger mutation, and records `local-panel` as `request.confirmedBy`. It only replays an existing option or stored draft. The additional panel write endpoints are:

- `POST /api/decision-create` (phrase `plan <expectedRevision>`) creates a structured decision from a JSON body (`title`, `question`, `kind`, `options`, `evidence`, `paths`, ...). The panel is bound to one scope; it does not open a shell or write files.
- `POST /api/decision-custom` (phrase `custom <id>`) saves an **author** custom answer; optional `changes` attach a structured diff. It never commits the decision. A draft without a diff remains non-confirmable until changes are added, then the usual `decide <id> draft` confirmation path commits it.
- `POST /api/decision-cancel` (phrase `cancel <id>`) cancels an open decision.
- `POST /api/auto-grant` (phrase `grant <kind>`) grants the bounded auto-choice scope (kind, paths, entity/key; at most 5 choices or 30 minutes; no high-risk paths). `POST /api/auto-revoke` (phrase `revoke auto`) revokes it.
- `POST /api/participation` (phrase `mode <mode>`) changes how future decision points are handled in the panel's scope.

These require the authenticated loopback session, same-origin Host/Origin, the current `expectedRevision` and the exact confirmation phrase. `local-panel` is now also accepted for grant receipts; older readers may reject it.

Committed decisions offer an impact preview in the browser: the "预览回退" and "预览改选分支" buttons call `POST /api/revert-preview`, which uses the same core `previewRevert` as the CLI/MCP preview and shows affected decisions, files, facts and obligations plus the terminal command. Preview never applies a change. It requires the same session/Origin/Host checks, returns `REVISION_CONFLICT` when the displayed revision is stale, and omits the project root, ledger hash, snapshot bytes and Git internals; it returns `planHash` as the binding for a possible apply.

Applying is a separate **controlled revert** action (`POST /api/revert-apply`). After preview, the user must enter the exact phrase `revert <id>` (the browser asks through a prompt). The request must match the session, the previewed `planHash` and `expectedRevision`, and the phrase; an optional fork preview creates a new pending decision after restoring the files. Core records `local-panel` as the confirming channel in the revert transaction. The same operation can still be performed in an independent terminal.

Ledgers from v4 onward distinguish confirmation sources. A DSH choice is recorded as `dsh-client`. A sidebar revert uses `dsh-workbench` and a slash-command revert uses `dsh-command`. These channels cannot issue grants.

The page also shows a sanitized **recent timeline** built from the ledger audit log (latest 80 entries): action, local time, decision id and decision title. Actor identity, request/operation receipts, project-root paths and ledger/snapshot hashes are omitted; clicking a decision entry selects that node. The timeline itself remains read-only.

The header's **健康检查** button calls `POST /api/health` on demand and shows pass/fail results for the project directory, metadata directory, ledger file, writer lock, ledger integrity, scopes, pending decisions and backup. The response carries only check names and booleans; paths, PIDs, hostnames and check details stay server-side.

`npm run verify:panel-ui` runs an optional headless Chrome/Edge render check, including decision confirmation, preview, health and a controlled revert. `npm run verify:panel-ui-writes` covers the new UI flows: custom answer/diff and draft confirmation, cancel, auto grant/revoke, and creating a matching decision that the active grant adopts. All are automated browser inputs, not a human proof. See the [Phase 1D report](docs/phase-1d-report.md) and [Phase 3C report](docs/phase-3c-anchors-boundaries-panel-writes.md) for the boundary and tests.

## DSH host adapter (experimental)

In a separate DSH test profile, add this checkout as a plugin bundle. It registers the ten native `beat_*` tools, the bundled Skill, a write guard and `/agent-beat tree [scopeId]`. In an initialized project, open **右侧边栏 → 开始 → Agent Beat 决策树**. You can switch participation, trace a file or field to a choice, review existing drafts, select an alternative, save a custom change, confirm or cancel, and preview a branch. A confirmed fork creates a new question. After choosing, review the continuation brief. With a verified child session the workbench can open that conversation and populate an empty composer. You send the message yourself.

DSH uses the session working directory to discover `.agent-beat/ledger.json`. Local `write`, `edit` and `apply_patch` are checked before dispatch. A pending choice or a decision to keep the current result stops related writes. An eligible human or delegated choice requires a baseline for its first execution. DSH prepares and records the exact target group. Partial groups, destructive moves/deletes and non-local execution hosts are refused. The last guard checks the request, directory, project, ledger version and file state. A race remains between this check and the host write. In `every`, forwarded shell, workflow and desktop-control calls (`cua_run_code`, `cua`) and recognizable unsupported write requests are denied. Set `blockUncoveredWrites: true` to apply this protection in other modes too. External processes remain outside this boundary. See [host configuration](docs/phase-3-dsh-session-anchors.md).

A DSH anchor can reference a proposal, first presentation, recorded file write or a verified user prompt preceding an explicitly captured text choice. `agent-beat dsh-branch --id <id> --json` is a read-only CLI preview. Within the source session, run `/agent-beat preview <id>` and use the exact `/agent-beat branch <id> confirm <digest>` shown. It binds the plan to the inclusive event boundary. The core revert and DSH fork commit separately. Use `/agent-beat branch <id> resume` only if the file change committed and the host call has yet to start. An uncertain result requires [explicit adoption](docs/execution-and-results.md#conversation-recovery).

The [DSH MCP configuration](examples/dsh-mcp.patch.yml) remains optional. For real Web UI checks use the isolated probes listed below. These use a local mock Messages API and browser automation. Live-model coverage and manual Desktop acceptance remain open.

## Conversation rollback across mainstream hosts

Native conversation rollback in production is currently only executable for **DSH** (`sessionController.fork` at a validated public prompt or tool event). Phase 4E adds isolated real CLI **fork-latest** adapters and paired e2e for **Claude Code**, **Codex CLI** and **OpenCode** (mock model; CLI surface only). For Gemini CLI, Antigravity, Kiro, Cline, Roo Code, Cursor, Windsurf, GitHub Copilot, Continue, Aider and 豆包 the repository has a documented capability matrix and a host-neutral **simulation** contract; this is not a claim that those hosts are integrated or real-world tested. The contract has four modes: `fork-at-anchor` (new branch from a boundary, original preserved), `rewind-at-anchor` (in-place truncation, possibly with file changes), `fork-latest` (copy current session only, not rollback) and `continue-brief` (universal new-conversation fallback). See [the host conversation-rollback matrix](docs/host-conversation-rollback-matrix.md), [conversation-rollback.js](src/hosts/conversation-rollback.js) and its eight contract tests. [Phase 4B](docs/host-paired-rollback.md) adds `planPairedRollback` (real core `previewRevert` + host conversation route) and `executePairedRollbackSimulation` (real core file transaction first, then a simulated host conversation step, with confirmation gate and post-file failure state). Phase 4C adds a persistent `.agent-beat/host/paired-rollback.json` journal and `resumePairedRollbackSimulation` for the crash window after files commit: a `prepared` record is reconciled from the ledger's committed revert transaction, then only the conversation step is retried; completed records are idempotent. Surface gating (`getConversationSurfaceSupport`) keeps UI-only capabilities out of CLI/headless routes; unknown surfaces fail closed and the chosen surface is carried into paired previews and journal resumes. Phase 4E adds optional version gates (`hostVersion`, Kiro IDE ≥1.4.215 for fork-at-anchor) and a read-only local CLI probe (`node scripts/conversation-host-probes.js`, `--version`/`--help` only). The probe is evidence only; it does not sign in, call a model, or mutate a plan by itself. A matching probe object can be passed as `hostProbe` to the conversation/paired plan (explicit `hostVersion` wins; host/surface mismatches fail closed), and the resolved `hostVersion` is persisted in the paired journal. The same implementation is exported from the package as `agent-beat/conversation-probes` (`parseClaudeCliObservations`, `parseCodexCliObservations`, `parseOpenCodeCliObservations`, `parseGeminiCliObservations`, and `probeLocalConversationHosts`); `node scripts/conversation-host-probes.js` remains a thin CLI wrapper for the repository checkout. It also accepts `OPENCODE_BIN`: OpenCode CLI 1.19.6 `run --help` exposes `--fork`, `--session` and `--format json`; its real CLI paired e2e against a local mock chat-completions server (`npm run verify:opencode-paired`) subsequently confirmed fork-latest, so its profile now declares both rewind-at-anchor and fork-latest (CLI surface). `GEMINI_BIN` (the CLI bundle entry, run through Node) probes Gemini CLI 0.73.0: `--resume`/`--session-file`/`--session-id`/`--list-sessions` are present, no `--fork`/`--rewind` flag; its interactive `/rewind` remains unverified. Full Phase 4E evidence and limits: [phase-4e-report.md](docs/phase-4e-report.md). Phase 5 child-session evidence, external termination and lock acceptance: [phase-5-report.md](docs/phase-5-report.md).

## Claude Code and Codex host status

The source repository includes [ordered edit trials](docs/execution-and-results.md) for Claude Code 2.1.327 and Codex CLI 0.179.0-alpha.5.1. Both real CLIs used isolated projects and local mock model endpoints. Each trial checked 11 file hook calls, restarted between writes, recorded each step through a separate agent-beat CLI process and tested local file rollback. The trials leave conversation history alone.

Claude Code **2.1.327** was exercised with its real CLI against a local mock Anthropic endpoint and an isolated temporary HOME/config. The trial discovered all ten `mcp__agentbeat__beat_*` tools, completed a real `beat_status` MCP call, loaded [the Skill](skills/agent-beat/SKILL.md) through Claude Code's `Skill` tool, denied a pending `Write` with a PreToolUse hook, and auto-prepared/recorded a single-target write through paired PreToolUse/PostToolUse hooks. It used a dummy key, not a real Claude account or model; `npm run verify:claude-host` runs the MCP, Skill, gate and auto-record checks when `CLAUDE_BIN` points to the native executable. `npm run verify:claude-conversation` separately runs the real CLI `--resume <id> --fork-session` fork-latest trial against a local mock endpoint and checks the original session file remains intact while the fork carries both turns; it does not cover VS Code/rewind or a real model. `npm run verify:codex-conversation` similarly creates a real Codex CLI session then runs `codex exec fork <thread>` against a local mock Responses API; it checks the new thread and inherited first turn, and reads the fork session's `forked_from_id` link (the fork file deliberately starts at an ordinal rather than copying earlier entries). Both verification scripts now share the pure builders/parsers in [cli-fork-adapters.js](src/hosts/cli-fork-adapters.js); the module never spawns a process or logs in. `executePairedRollbackCli` wires those builders/parsers into the paired journal/adopt flow. The paired journal now has a `conversation-pending` state and `adoptPairedRollbackConversation(root, id, {childSessionId})`: after an ambiguous host step, resume refuses to rerun the side effect and only an explicit child id can complete the record (same-child idempotent; child == source rejected). `executePairedRollbackCli` (package export `./paired-rollback-cli`) wires the verified Claude Code/Codex CLI/OpenCode CLI fork-latest builders into that paired flow: real core file revert → conversation-pending → local CLI process → completed or pending-with-code for explicit adopt. Its unit orchestration tests inject process output. `npm run verify:claude-paired` / `npm run verify:codex-paired` / `npm run verify:opencode-paired` exercise the full flow with the real CLI against a local mock endpoint and a real agent-beat fixture (isolated HOME/config, CODEX_HOME, or HOME/XDG; no real account/model); they check the journal completed with the parsed child id, the source session file is unchanged, the fork links to the source, and the fixture file was reverted. Each script also runs a second scenario where the real CLI fork succeeds but the runner reports a lost result: the journal must stay `conversation-pending`, then the captured real child id is adopted to `completed` without changing the ledger revision. All three paired scripts additionally start a separate Node child process that runs the paired CLI step and kills itself with SIGKILL after the real fork output is captured; the parent reads the pending journal, adopts the real child id, and verifies the ledger/source stayed intact. Each script also has a fourth fixture in which the parent kills the child by PID after the real fork output is captured, then adopts the captured child id using host-specific file/export evidence while checking that the ledger and source session stayed unchanged.

### Claude Code write gate and optional single-target snapshots

Forward `NotebookEdit` to PreToolUse so `every` can refuse changes it cannot inspect. Leaving the old `Write|Edit` matcher in place skips that event. Add `Bash` to the PreToolUse matcher if you also want `every` to reject shell calls, including read-only commands. Only `Write` and `Edit` support automatic single-target snapshot preparation and recording.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|NotebookEdit",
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

Without `--auto-prepare` and the `PostToolUse` entry, the PreToolUse hook is gate-only: it checks the shared gate and can allow a write only when that gate already allows it (for example, after an artifact was prepared manually via MCP/CLI). The Pre path maps `Write`/`Edit` `file_path` to the project root, strips a malformed/unsafe target, and exits 2 with a safe `agent-beat CODE` reason when blocked. With `--auto-prepare`, a single-target committed decision gets a prepared artifact using a deterministic operation id derived from the Claude `session_id` and `tool_use_id`; pending, multi-target or unsafe cases are still denied. The Post path finds only that deterministic artifact and records it after the actual file change, or aborts it when the file did not change. A PostToolUse observer must not turn a completed tool into a failure; it stays silent. PreToolUse inspects the proposed `Write` or `Edit` against the file on disk. Neither hook approves decisions. PostToolUse skips manually prepared and multi-target artifacts. If the Pre hook prepares a snapshot but a later host permission step denies the tool, no Post hook runs and the artifact can remain prepared for recovery. The real-CLI mock-model trial covers both the pending-decision denial and the commit -> Pre auto-prepare -> real Claude `Write` -> Post record path; the decision confirmation in that trial uses the core test channel, not a human host interaction. [test/claude-hook.test.js](test/claude-hook.test.js) covers six gate, auto-prepare, abort, record and CLI cases.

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

Codex requires non-managed hooks to be reviewed and trusted before they run. Use `/hooks` in the CLI to review/trust them; for isolated automation that already approves the hook source, Codex 0.177.4 documents `--dangerously-bypass-hook-trust`. The adapter reads the canonical `apply_patch` hook input, parses `tool_input.command` for every `Add File`, `Update File`, `Delete File` and `Move to` target (both endpoints of a move), and checks all actions and resolved targets together. An add requires a missing file. Deletes and moves are refused. If any target is blocked it emits Codex's explicit deny payload (`hookSpecificOutput.permissionDecision: "deny"`); otherwise it stays silent. The hook cannot approve choices or prepare or record artifacts. For a committed change, prepare the exact target group via MCP or CLI and record it after writing. The example matcher forwards only `apply_patch`. Known shell events explicitly forwarded in `every` are refused.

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

Use `decide --id …` in an interactive terminal to confirm a choice. Answer flags save unconfirmed drafts. A custom answer needs structured changes and a separate confirmation. The local panel and DSH workbench provide equivalent human review paths.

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
| `init [--name …] [--domain …]` | Create a schema v4 ledger |
| `status / list / show --id …` | Inspect the project, decisions or a single card with its receipts |
| `plan --title … --question … --kind … --options … --evidence … [--paths …]` | Capture evidence and propose a choice. A matching grant can resolve it immediately |
| `next` | Reserve or reuse a review request. A preview never counts as a human response |
| `decide --id …` | Review, choose, defer or cancel in the terminal |
| `decide --id … --option …` or `--custom … [--changes …]` | Record a suggestion only. `--changes` alone supplements custom text |
| `auto --kind … --paths … --entity … --key …` or `auto --off` | Interactively delegate future choices, or revoke a grant |
| `history --entity … --key …` | Look up every known value and the decision behind it |
| `artifact --id … --operation … --phase …` | Use `prepare` for a group or `prepare-steps` for ordered edits on v5 or v6. Use `record` after each write, `abort` before edits or `seal` for a registered partial result |
| `compare --id … [--route]` | Compare a fork with its parent. Add `--route` to include dependent decisions on each side, with per-file sources and current line mapping |
| `verify --id …` | Recheck inputs, registered output bytes and optional assertions |
| `tree [--path …] [--html]` | Trace choices from an output or print an offline HTML snapshot to stdout |
| `revert --id … [--fork] [--apply]` | Preview or interactively restore the affected route |
| `resume --id …` | Read a fork's current facts and open obligations for a new conversation |
| `compile [--scope …]` | Compile active facts, open obligations, pending questions and output states for a new conversation |
| `dsh-branch --id … [--json]` | Read-only preview of a recorded DSH anchor, the affected route and the digest-bound in-session confirmation command |
| `paired [--id …] [--adopt --id … --child …]` | Inspect the paired-rollback journal (read-only), or explicitly adopt a verified child session id for a `conversation-pending` record. Adopt changes only the journal and never reruns the file or conversation step |
| `recover` | Reconcile a pending local revert while holding the writer lock |
| `gate --tool … --path …` or `--paths …` | Check the entire declared operation, including both ends of a move |
| `doctor` | Check ledger integrity, backup and lock |
| `migrate [--steps]` or `migrate --multi-steps` | Preview a standard upgrade, v5 for single-file steps or v6 for cross-file steps. See [upgrade and recovery](docs/execution-and-results.md) |
| `help` | Print usage and examples |

Use `--json` for structured output and `--root <dir>` to start project discovery at a specific location. `--scope` defaults to `default` where supported. Pass `--expected-revision N` on writes to reject stale views. On `REVISION_CONFLICT`, reopen the current card before answering. Human confirmation always checks the displayed revision, request, expiry and content, even when no version flag was supplied.

Exit codes are `0` for success, `2` for gate denial, `3` for conflicts or state errors, `4` for pending recovery or quarantine and `5` for usage errors.

## Data and limits

`.agent-beat/ledger.json` stores decisions, receipts, facts, obligations, artifacts and audit events. The directory contains a rolling backup, temporary writer lock, full original and resulting file bytes under `snapshots/`, and an in-progress `rollback.json` during recovery. The DSH adapter also stores host-owned session anchors under `.agent-beat/host/dsh/anchors.json` (session id, event sequence, call id and artifact id); they are not part of the ledger schema. Keep the entire directory private and outside version control. Exports include decision text, changes and filenames. Explicit upgrades keep a separate `ledger.vN.original.json`. See the [schema](docs/ledger-schema.md) and [policy](docs/policy.md).

The core runs locally with no runtime dependencies, telemetry or network requests. The packaged MCP adapter adds the official `@modelcontextprotocol/server` 2.5.0 and `zod` 4.6.7; the integration tests use the official client 2.5.0. The running server makes no network requests. The CLI and MCP adapter verify recorded inputs and report a gate verdict; hosts must enforce that verdict. A process with arbitrary local execution or file access can bypass the protocol, including by driving a terminal. No cryptographic identity guarantee is provided.

The local ledger records decisions and registered outputs. A file that changed outside the recorded chain may prevent a safe rollback. External operations are not reversed. Each route keeps its own history and shares the current working directory.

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
npm run verify:dsh-web-branch # DSH Web command preview and confirmed fork
npm run verify:dsh-workbench # sidebar fork, custom choice and child file output
npm run verify:dsh-workbench -- --lost-response # explicit adoption after a lost fork reply
npm run verify:dsh-workbench -- --restart # restart the isolated DSH server before adoption
npm run verify:dsh-discussion # public text suggestion and prompt-based branch
npm run verify:dsh-strict-shell # optional real DSH pwsh refusal under the blockUncoveredWrites profile
npm run git-metadata:check # read-only HEAD/config/index check
npm run git-metadata:snapshot # save a recovery snapshot under .git/agent-beat-guard/
npm run git-metadata:repair # restore missing metadata (never edits worktree files)
npm run verify:claude-host  # optional Claude Code CLI MCP+Skill+hook/auto-record trial with a mock Anthropic endpoint; needs CLAUDE_BIN
npm run verify:claude-steps # ordered Write/Edit and manual registration with CLAUDE_BIN
npm run verify:codex-steps  # ordered apply_patch and manual registration with CODEX_BIN
npm run verify:dsh-steps -- --multi    # isolated DSH profile, two files and three controlled exits
npm run verify:claude-steps -- --multi # report, outline, report using Write and Edit
npm run verify:codex-steps -- --multi  # same sequence using apply_patch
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

The [Phase 9 report](docs/phase-9-decision-points.md) describes the earlier workbench. See [Phase 10](docs/phase-10-decision-review.md) for the current implementation, limitations and verification procedure.

## License

MIT. See [LICENSE](LICENSE).
