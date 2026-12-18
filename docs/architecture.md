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
| `src/core/schema.js`, `timeline.js` | Default v4 and opt-in v5, read compatibility for v1 through v3, stable hash, role-specific confirmation and lineage checks | 10 + 0.10.0 |
| `src/core/discovery.js`, `decision-points.js` | Evaluate visible trade-offs, classify proposals and explain the handoff | 10 |
| `src/core/choice-deltas.js` | Compare paired, file-specific signals in visible changes. Return fixed reasons without retaining text | 11A |
| `src/core/ledger.js` | Read/write, atomic write, backup, revision, single mutation boundary | 0 |
| `src/core/lock.js` | Cross-process single-writer lock with heartbeat | 0 |
| `src/core/policy.js` | Risk classification + auto/log/ask/gate + gate evaluation | 0 |
| `src/core/decisions.js` | Proposals, typed fact versions, history and gate entry | 0B–1A |
| `src/core/requests.js` | Prepare a review, save drafts, consume local confirmations | 0B |
| `src/core/migration.js` | Preview and explicitly upgrade v1–v3 to v4 by default. Enable v5 step writes with a separate opt-in. Preserve evidence, participation and registered outputs | 10 + 0.10.0 |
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
| `src/hosts/apply-patch.js`, `src/hosts/write-observation.js` | Parse ordered patch targets and hunks, resolve exact edits against the current file, and check file baselines | 3A |
| `src/core/edit-review.js`, `src/core/discovery.js` | Compare approved changes to observed file contents, check numeric boundaries and count replacements across the operation | 10D |
| `src/core/edit-review.js`, `artifacts.js`, `compile.js` | Derive field locations from checked snapshots. Partial matches only explain an output mismatch and never authorize a write | 11B |
| `src/core/steps.js`, `artifacts.js`, `timeline.js` | Optional ordered execution. Bind intermediate file hashes before the first write and advance a single prepared artifact only after an exact match | 0.10.0 |
| `src/core/output-history.js`, `compare.js` | Trace contiguous active registrations and compare a fork with its parent using stored output bytes. Only an explicit local comparison returns changed lines | 0.10.0 |
| `src/hosts/uncovered.js` | Classify forwarded shell, desktop, notebook and alternate editor calls by name and argument shape | 10D |
| `src/hosts/dsh/` | Local tool hooks, choice suggestions, native tools, workbench RPC, child-session verification and fork recovery journal | 10 |
| `src/hosts/claude.js`, `bin/agent-beat-claude-hook.js` | Write/Edit Pre/Post hooks with optional single-target prepare and record. Forwarded NotebookEdit and Bash calls can be refused in every mode | 2+ |
| `src/hosts/codex.js`, `bin/agent-beat-codex-hook.js` | Codex PreToolUse sends a complete structured patch to the shared gate. Supports an exact prepared group and explicit deny JSON | 2+ |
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
10. The DSH adapter routes `write`, `edit` and `apply_patch` through the shared gate. A matching single-file or whole-group execution uses an operation lease and file snapshots. Before dispatch the synchronous guard repeats the project and operation checks. A prepared file group gets a content check. Routine edits get a metadata check. Host dispatch and disk writes remain separate, so unrelated processes can race. In `every`, forwarded shell, workflow, desktop control and other recognized unsupported writers are denied. `blockUncoveredWrites` extends the same rule to other modes.
11. The DSH workbench registers after both the connection and web server are available. Its owner-only handler returns projected data, validates scope and binds choices to a specific snapshot. The native tools share the MCP schemas. A public assistant text hint stays in session memory until explicitly captured. The DSH fork journal stores a tool event or the digest identifying the triggering prompt. A continuation rechecks the inherited boundary before initializing an empty child draft.
12. Claude Code PreToolUse passes Write/Edit to the gate and returns a redacted exit-2 error on denial. With `--auto-prepare` it can prepare one single-target operation bound to the session and tool-use id. PostToolUse only records or aborts the matching automatic preparation. Include NotebookEdit in the PreToolUse matcher for `every` to deny it. The same applies to Bash. Host events missed by the matcher cannot be inspected.
13. Codex PreToolUse submits all resolved patch actions as one group. Add requires an absent file. Delete and Move are destructive and stay blocked. The hook checks a matching prepared artifact but never prepares or records it. Other tools must be forwarded separately. The real-client exercises for Codex, Claude Code and DSH use local mock providers.
14. A content choice, a multi-change option or a choice made under strict review can be checked against its recorded files during verification. The output stays recoverable even if verification reports `OUTPUT_MISMATCH`. The compiled context distinguishes `unmatched` from `verified`. The ledger continues to describe the selected facts. Proving that a choice was implemented semantically remains outside this text comparison.
15. A step plan requires v5 before saving the first snapshot. This makes 0.9.0 reject the ledger at its version check, including in a previously started MCP process. A valid pre-release v4 ledger containing steps requires migration before further execution. Inconsistent receipts still fail timeline validation. The DSH final guard rechecks the index and the last registered image. A new lease claim also drops expired leases and leases owned by dead local processes.

## Deferred

- Durable host-bound execution receipts; automatic artifact capture covers local DSH writes for a single target or exact committed multi-target group. Host-owned DSH anchors map recorded decisions to session id + `tool/call` seq, plus a separate `beat_plan` creation anchor; they are not durable host execution receipts.
- Evaluate the discovery rules with real users and providers. The automated DSH Web probes use a local mock model. Wider host coverage requires separate adapter tests.
- Visual (non-JSON) decision/options builders and richer diff editing in the live panel; the panel now supports structured JSON decision creation, author custom answer/diff drafts, cancel, bounded auto-grant/revoke and existing confirm/revert flows. The panel is still a local authenticated channel, not an identity proof.
- Additional live-host and cross-platform revalidation for new versions. Historical reports refer to their respective revisions.
- Multi-agent actor/provenance beyond the `requests[].origin` field.
- Domain packs (code/novel) beyond `domain` metadata.
