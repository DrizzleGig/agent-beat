# Architecture (local CLI, MCP, live panel and DSH adapter)

## Goal

Build an independent, host-agnostic decision ledger. The idea grew out of novel-beat. All code, storage, tests and migrations belong to agent-beat. There is no integration with the other project's installation or data.

```
DSH host adapter (isolated trial) / local terminal  →  MCP server / CLI / loopback panel  →  core  →  .agent-beat/ledger.json
```

The [Phase 10 guide](phase-10-decision-review.md) describes the UI and host states. A proposal records how the user's participation setting and bounded grant routed it at creation. A later mode change affects future proposals. The current graph keeps active choices, dependencies, previous routes, file checkpoints and host conversation anchors distinct.

## Layers

| Layer | Responsibility | Phase |
|---|---|---|
| `src/core/schema.js`, `timeline.js` | Ledger v4, read compatibility for v1 through v3, stable hash, role-specific confirmation and lineage checks | 10 |
| `src/core/discovery.js`, `decision-points.js` | Evaluate visible trade-offs, classify proposals and explain the handoff | 10 |
| `src/core/ledger.js` | Read/write, atomic write, backup, revision, single mutation boundary | 0 |
| `src/core/lock.js` | Cross-process single-writer lock with heartbeat | 0 |
| `src/core/policy.js` | Risk classification + auto/log/ask/gate + gate evaluation | 0 |
| `src/core/decisions.js` | Proposals, typed fact versions, history and gate entry | 0B–1A |
| `src/core/requests.js` | Prepare a review, save drafts, consume local confirmations | 0B |
| `src/core/migration.js` | Preview and explicitly upgrade v1–v3. Preserve v3 evidence and registered outputs | 10 |
| `src/core/delegations.js` | Limited future grants, matching and revocation | 1A |
| `src/core/evidence.js` | File hashes, exact quotes, JS syntax checks and JSON assertions | 1A |
| `src/core/paths.js`, `src/domains/code/operations.js` | Relative targets, path checks and operation classification | 1A |
| `src/cli/` | Commands and JSON/human output | 0–1C |
| `src/core/compile.js` | One validated ledger snapshot to active facts, obligations, pending questions and verified output states | 1C |
| `src/core/project.js` | Shared explicit-root binding and per-call project identity checks | 1D |
| `src/core/sync.js`, `src/core/messages.js` | Synchronous read-only host-guard gate and shared redacted error messages; the sync gate still reads the current ledger and never claims prepared artifacts | 2 |
| `src/mcp/`, `bin/agent-beat-mcp.js` | Root-bound stdio MCP adapter with ten tools and redacted results; validates the project on every call | 1C |
| `skills/agent-beat/SKILL.md` | Procedural guidance for hosts; cannot raise permissions or enforce writes | 1C |
| `src/panel/` | Authenticated loopback panel with typed review, participation, grant and revert commands | 10 |
| `src/hosts/apply-patch.js` | Shared conservative parser for Codex-style `apply_patch` text: unique targets plus structured create/write/delete/move operations for the shared gate | 3A |
| `src/hosts/dsh/` | Local tool hooks, choice suggestions, native tools, workbench RPC, child-session verification and fork recovery journal | 10 |
| `src/hosts/claude.js`, `bin/agent-beat-claude-hook.js` | Claude Code Write/Edit Pre/Post hooks: path-to-gate translation, safe exit-2 denial, optional single-target auto-prepare and PostToolUse record/abort using a deterministic session/tool_use_id operation id; no approval, multi-target auto-capture or shell coverage | 2+ |
| `src/hosts/codex.js`, `bin/agent-beat-codex-hook.js` | Codex PreToolUse apply_patch parser and gate: add/update/delete/move endpoints, shared gate, explicit deny JSON; exercised with real Codex CLI + mock Responses API for pending add/delete/move/mixed, allowed add and missing-ledger fail-closed cases; no approval, snapshot preparation/recording or shell coverage | 2+ |
| Host adapters / live panel | Manifests, hooks, enforcement, interactive confirmation and panels | 2+ |
| `src/hosts/conversation-rollback.js` | Host-neutral conversation rollback contract/simulator for 15 hosts, surfaces and version gates | 4A–4E |
| `src/hosts/paired-rollback.js`, `paired-rollback-journal.js`, `paired-rollback-cli.js`, `cli-fork-adapters.js`, `session-evidence.js` | Paired file + conversation plan, real core revert with persistent journal/adopt, real-CLI `fork-latest` orchestration, child-session evidence | 4B–5 |
| `src/hosts/private-json-store.js`, `host-errors.js` | Shared private atomic JSON store/path safety for host state and shared redacted host error wording | follow-up |
| `artifacts.js`, `snapshots.js` | Register an external edit, verify output and preserve exact file bytes | 1B |
| `graph.js`, `rollback.js`, `transaction.js` | Resolve dependencies, fork, journal, recover or quarantine | 1B |
| `src/panel/` | Self-contained read-only HTML export | 1B |

## Design invariants and current limits

1. A committed choice requires a human review or an eligible active grant. The terminal uses a displayed card bound to a request, revision, expiry and hash. The panel and DSH workbench submit a reviewed snapshot in one mutation. DSH binds the session, scope, project and ledger hash. Only the local terminal and authenticated panel may grant automatic choice. A workbench revert requires the previewed plan and typed phrase. A DSH command requires the preview digest. Channel names indicate origin and assume a trusted host process.
2. A committed decision has a `requestId` that exists in `requests[]`.
3. Facts only come from committed decisions.
4. Changes increment `revision` once. Reopening an unchanged, unexpired card and reading an empty queue keep the previous revision and backup.
5. Initialization and `mutateLedger(root, callback, { expectedRevision })` share the same lock and private writer. When supplied, the expected version is checked under that lock before the callback. Existing audit entries cannot be edited, reordered or removed.
6. Normal reads validate the ledger hash. Each write stages files in the project directory, flushes them, checks ownership before replacement and verifies the resulting ledger against the intended hash. The two file replacements are independent.
7. Only a dead local owner with an expired heartbeat permits automatic recovery. The device must support exclusive file creation and same-directory rename. See the [0A verification report](phase-0a-report.md).
8. The gate evaluates every declared target, including both ends of a move. Relevant pending decisions block across scopes. The host still has to enforce the verdict.
9. The MCP adapter is one host-agnostic boundary over core. It accepts no root switch, never grants or confirms a decision, never applies a revert or abort, and never executes commands. It uses the official SDK only in the adapter and integration tests; the CLI and core remain SDK-free.
10. The DSH adapter routes `write`, `edit` and `apply_patch` through the shared gate. A matching single-file or whole-group execution uses an operation lease and file snapshots. Before dispatch the synchronous guard repeats the project and operation checks. A prepared file group gets a content check. Routine edits get a metadata check. Host dispatch and disk writes remain separate, so unrelated processes can race. Shells and other tools are outside the default gate. An optional named deny list is available through `blockUncoveredWrites`.
11. The DSH workbench registers after both the connection and web server are available. Its owner-only handler returns projected data, validates scope and binds choices to a specific snapshot. The native tools share the MCP schemas. A public assistant text hint stays in session memory until explicitly captured. The DSH fork journal stores a tool event or the digest identifying the triggering prompt. A continuation rechecks the inherited boundary before initializing an empty child draft.
12. The Claude Code hook is a separate host-specific boundary, not a second policy engine. It translates Write/Edit events into the shared gate and exits 2 with redacted reasons. With `--auto-prepare`, a PreToolUse hook may prepare one single-target committed artifact under a deterministic session/tool_use_id operation id; a paired PostToolUse hook may record that artifact when the file changed or abort it when unchanged. It never approves decisions, does not cover multi-target auto-capture or shell tools, and does not auto-record manually prepared artifacts. It was exercised with the real Claude Code 2.1.327 CLI and a local mock model for a pending-decision denial and for Pre auto-prepare + Post record; the decision confirmation in that run used the test channel, and real-model or real human-confirmation use is not verified.
13. The Codex hook is a third host-specific boundary and is also gate-only. It parses `apply_patch` text for Add/Update/Delete/Move targets, evaluates every target (including both move endpoints) against the shared gate, and emits Codex's explicit deny payload for any blocked target. It never approves or prepares/records artifacts and does not cover Bash. Parser/CLI unit tests cover the patch shapes; separate real Codex 0.177.4 `exec` + local mock Responses API trials verified pending add/delete/move/mixed patches being blocked, an allowed add completing, and missing-ledger fail-closed behavior using `--dangerously-bypass-hook-trust`. The interactive `/hooks` trust flow and real Codex account/model use remain unverified.

## Deferred

- Durable host-bound execution receipts; automatic artifact capture covers local DSH writes for a single target or exact committed multi-target group. Host-owned DSH anchors map recorded decisions to session id + `tool/call` seq, plus a separate `beat_plan` creation anchor; they are not durable host execution receipts.
- Evaluate the discovery rules with real users and providers. The automated DSH Web probes use a local mock model. Wider host coverage requires separate adapter tests.
- Visual (non-JSON) decision/options builders and richer diff editing in the live panel; the panel now supports structured JSON decision creation, author custom answer/diff drafts, cancel, bounded auto-grant/revoke and existing confirm/revert flows. The panel is still a local authenticated channel, not an identity proof.
- Additional live-host and cross-platform revalidation for this development checkout. Historical reports refer to their respective revisions.
- Multi-agent actor/provenance beyond the `requests[].origin` field.
- Domain packs (code/novel) beyond `domain` metadata.
