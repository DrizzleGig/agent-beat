---
name: agent-beat
description: Use for an initialized agent-beat project with native or MCP beat_* tools. Identify choices that affect outcomes, record their alternatives, respect the user's participation setting and continue from confirmed decisions.
---

# agent-beat

Record choices that could change the result. Leave execution steps to the agent. Keep the question, alternatives, recommendation, actual choice, source and affected files available for review.

This Skill is **procedural guidance only**. It does not intercept tools and does not give the assistant permission to approve, grant automation, execute a revert or edit files. Those limits are enforced by the agent-beat core and the host's own permissions. Without a host hook or another external guard, an editor or shell can still modify files; never claim that a write was blocked unless a host hook actually refused it.

Native DSH tools follow the active session directory. A stdio MCP server is bound to one explicit project root. No tool accepts a different root or issues a human confirmation.

## When to check and propose

- **Check `beat_status`** at the start of a task, before proposing, after a write or error, after the user changes their mind, and before resuming in a new conversation. Use it to poll. Do not poll with `beat_next`.
- **Check `beat_compile`** when starting a new conversation or continuing a fork. It returns current facts, open obligations, pending questions and output states. A fact records a selected goal. `verified: true` covers file snapshots, evidence and any configured checks. Inspect `coverage` in both `beat_compile` and `beat_verify`. If `needsReview` is true, report the unlocated goal and compare the actual files with the choice before claiming completion. Even an exact text location cannot establish runtime behavior. On older clients with no coverage, report only what you can substantiate.
- **Read `work.items` when available.** Start with the first item for the selected scope. Resolve external conflicts before recording an existing change. Check `outputs[].progress` before acting. Navigation and preview confer no permission. When explaining a proposed fork, summarize `beat_revert`'s `impact` and identify any files it would remove.
- **Resume ordered edits** only when the local user has enabled v5 or v6 and `beat_compile` shows `outputs[].progress`. Reuse the operation ID. In `current`, gate and apply only the field marked `next` at its `path`. The same path may appear again later. In `awaiting-record`, record the existing bytes without writing again. In `conflict`, stop and preserve all files. Recheck progress after each record. Keep the original `expectedRevision` for retries. Older writers must stay stopped.
- **Propose with `beat_plan`** before selecting between meaningful outcomes. Ask what would be different if another reasonable choice were used. Examples include preserving leading zeros, choosing an audience, interpreting missing values, changing compatibility, sharing data or assuming a budget. Reads, formatting and repeated execution of an already decided plan usually need no new decision. One scope has at most one open question.
- **Bind the edit to the choice.** For file-backed changes, include the actual target and the smallest meaningful before and after values in `changes`. Keep additional choices separate. A pending discussion that names a file may block it, but discussion evidence never authorizes a write. On `DECISION_REQUIRED`, show the user what is still unresolved. Apply only the chosen changes or submit a concrete proposal for the uncovered choice. Do not repeatedly submit the same question, switch modes or use a shell to bypass review. A recorded file can have failed checks. Verify it before reporting success.
- **Respect participation** from `beat_status`. In every mode, submit material choices and routine choices with real alternatives. Let core decide whether an existing grant applies. Never switch modes for the user. If `automation.applied` is false, present the question and wait before doing the affected work.
- **For discussion only**, supply `paths: []` and a short public excerpt such as `{ "id": "basis", "kind": "statement", "quote": "The audience is new to the topic" }`. Reference its id in the changes. Never use hidden reasoning as evidence or a statement for a file target. Before delivery, check whether any assumptions changed the result without a recorded choice. Surface omissions honestly. Earlier untracked file versions cannot be reconstructed from a late proposal.
- **Use local evidence for files** (a local file with a quoted excerpt, a fixed `node-check` syntax check or a `json-equals` assertion). Never invent test results or rely on an unsupported evidence kind.
- **Never self-approve.** The model can relay a draft. A user can confirm in the independent terminal, authenticated local panel or owner-only DSH workbench.

## Tool reference

| Tool | Inputs | Effect |
|---|---|---|
| `beat_status` | `{ scopeId? }` | Read revision, project counts/outputs and this scope's pending question. |
| `beat_list` | `{ scopeId?, status? }` | Read decision rows and the revision from one verified snapshot. |
| `beat_compile` | `{ scopeId? }` | Compile current facts, open obligations, pending questions and output states. |
| `beat_gate` | `{ scopeId?, tool?, path?, paths?, operationId? }` | Check a declared operation. Read-only; `allowed: false` is a normal result. |
| `beat_plan` | `{ expectedRevision, scopeId?, title, question, kind?, risk?, options, evidence?, paths?, dependsOn? }` | Validate and record a proposal. The core may auto-commit only under a pre-existing user grant. |
| `beat_next` | `{ scopeId?, expectedRevision? }` | Reserve or reuse the card/request for the open question. May write; call once and wait. |
| `beat_decide` | `{ id, optionId?, customText?, changes?, source?: "model-relayed", expectedRevision? }` | Save a relayed draft only. Never confirms. |
| `beat_artifact` | `{ id, operationId, phase: "prepare" \| "record", checks?, expectedRevision? }` | Save the pre-write baseline or register the resulting files. No abort/apply/force. |
| `beat_verify` | `{ id }` | Recheck evidence and registered outputs against the current workspace. |
| `beat_revert` | `{ id, fork?, expectedRevision? }` | Preview the affected decisions, files, facts and obligations. Preview only. |

Success results include `revision`. Errors from a known tool, including argument validation, return a tool result with `isError: true` and `{ ok: false, error: { code, message, details? }, revision? }` (unknown tool names are protocol errors). Treat every error as not approved. A `beat_gate` result with `allowed: false` is successful as a tool call but still denies the operation.

## Working flow

1. **Read the revision.** Call `beat_status` (or `beat_list`) and remember its `revision`. Do not reuse a revision after any write.
2. **If a question is pending**, show alternatives, the recommendation, its reason, risks and existing draft. Relay a user answer with `beat_decide` when appropriate. Wait for a human to confirm in the terminal, local panel or DSH workbench.
   - terminal: `agent-beat decide --id <decisionId>` and choose the option, a custom answer, or cancel.
   - A relayed custom answer first stores text only. If structured changes are needed, relay them separately with the same custom text; the decision still waits for the user to review and confirm.
   - If the user gave an option id, `beat_decide { id, optionId }` keeps it as a draft. Never relay an answer the user did not give.
3. **Otherwise propose** with `beat_plan`. Always pass the current `expectedRevision`. A feature/API/scope choice should include at least two real options; a status-quo option must explain why nothing changes. Attach the target paths and local evidence.
4. **Inspect the plan result.**
   - `automation.applied: true` and `decision.status: "committed"` means an existing user grant resolved a low/medium-risk recommendation. Do not claim you granted it.
   - `decision.status: "proposed"` means it waits for a person. Call `beat_next` with the current revision once to bind a request; show the question and options, then wait. A card is shown only after a human-facing adapter marks it; reading it is not presentation or approval.
   - `automation.reason` such as `NO_ACTIVE_GRANT`, `OUT_OF_SCOPE`, `TARGET_MISMATCH`, `HUMAN_OVERRIDE`, `RECOMMENDATION_REQUIRED`, `CHANGE_MISMATCH`, `STALE_FACT` or a gate code means the core left the choice to a person. Do not retry with changed claims or ask to widen the grant. A user override is final for that branch.
5. **After commit, use `beat_compile`** for the current facts and obligations. Facts come from active versions only; alternatives and retired versions are not current.
6. **For a committed change with target files:**
   - Normally submit all changes together. If `outputs[].progress` exists, follow the ordered edit instructions above. Only verify completion after the artifact is recorded.
   - `beat_artifact { id, operationId, phase: "prepare" }` saves the original bytes. Use a fresh operation id for each new write group.
   - `beat_gate { tool, paths, operationId }` must return `allowed: true` before editing. Use the whole declared group for ordinary writes. For ordered edits, send only the next path. `beat_gate` never performs the edit.
   - Edit only those paths with the host's normal editing tools.
   - `beat_artifact { id, operationId, phase: "record" }` registers the actual bytes (and any prepared checks).
   - `beat_verify { id }` rechecks evidence and outputs. Report a failed check or drift; never overwrite unknown content to make it pass.
7. **Rechecking a write group:** `beat_gate` with the same operation id is allowed to be called again. An `ARTIFACT_REQUIRED` result means prepare first; `OPERATION_MISMATCH` means the id, scope or path group is wrong; `ARTIFACT_DRIFT` means the file changed after the baseline.
8. **Changing a choice.** `beat_revert` only previews. In DSH, the user can open the decision tree, inspect the impact, confirm the fork, make a new choice and review the continuation brief before sending it in the child. A terminal user can run `agent-beat revert --id d-0001 --fork --apply`. Read `beat_status` and `beat_compile` again before resuming. Follow the active choice even if inherited messages contain an earlier answer.
   If files have already reverted, preserve subsequent edits. For an uncertain fork, have the user check the original session and explicitly adopt the existing child. Never guess a child ID or replay the revert. The Claude Code, Codex and OpenCode CLI adapters copy only the latest session. `agent-beat paired` lists the recovery action for each paired CLI operation. Use `agent-beat resume --id <fork-id>` for a copyable local brief. A brief confers no write permission.

## Waiting and resuming

- **Compare a fork when requested.** The local CLI supports `agent-beat compare --id <fork-id> --route` for the complete dependent routes. The DSH workbench and authenticated panel offer the same view. This reveals saved file text on demand. Keep it local unless the user asks to share it. A one-sided reference uses a saved input. A historical route stops at its last active revision.
- **Trace an old field.** In `beat_compile`, `outputs[].history[].locations[].mapping` gives the current line range only when `status` is `mapped`. Otherwise report the reason if relevant. A line match does not verify a past result or authorize a write. Preserve external edits and consult the current file before making changes.

- After `beat_next`, stop and wait for the user or the host's trusted interactive flow. Do not call `beat_next` in a loop. The request expires; an expired request is replaced on a later `beat_next`, and the old answer is not consent.
- If a request disappears or the card changes (`REQUEST_CHANGED`, `REQUEST_EXPIRED`), call `beat_next` again for a fresh card. Do not reuse an old option or revision.
- On a new conversation, read `beat_compile` first. It gives effective facts, open obligations, pending questions and outputs. It does not contain the old chat, raw snapshots, tokens, absolute root paths or unselected alternatives.
- Continue from the facts and obligations it lists. Do not assume the model remembers prior reasoning.
- In 1.1.0 the user can complete, waive or reopen an obligation in the panel, DSH or an interactive terminal. Recheck `beat_compile` after a change. A closed obligation alone does not verify an output. Never simulate a human confirmation.

## Handling refusals and failures

| Result / error code | What to do |
|---|---|
| `PENDING_DECISIONS` or `PENDING_STRUCTURED_CHANGES` | A gate blocked the write due to an open decision. Show the pending question; do not switch scope or rewrite the plan to bypass it. Wait for confirmation or cancellation. |
| `ARTIFACT_REQUIRED` | Prepare the write group (or ask the user to complete confirmation) before editing. Do not skip the baseline. |
| `OPERATION_MISMATCH` | Recheck the operation id, scope and paths. An ordered edit must match the next field and its exact file contents. |
| `ARTIFACT_DRIFT` | Pause writes and keep the user's bytes. For ordered edits, check `beat_compile` for an exact `awaiting-record` step. Report any conflict and never overwrite unknown edits. |
| `EVIDENCE_STALE` | Evidence no longer matches its captured version. Re-read it and, if the user still wants the decision, create a fresh proposal; do not reuse the old one as valid. |
| `CHECK_FAILED` | A prepared output check failed. Report the failed ids and keep the artifact for review; do not claim verification passed. |
| `REVISION_CONFLICT` | Re-read `beat_status`/`beat_list`. Never blindly replay the old choice. For `beat_plan`, the old `expectedRevision` prevents double consumption; confirm whether the earlier call actually committed before retrying. |
| `REQUEST_CHANGED` / `REQUEST_EXPIRED` | Reopen the card with `beat_next`; obtain a fresh answer. |
| `ONE_AT_A_TIME` / `DRAFT_CONFLICT` | Ask the user to resolve or confirm the existing question. Do not overwrite a pending draft by changing your mind. |
| `STALE_FACT` | A fact changed after the proposal. Re-read current facts and re-propose; a `beat_decide` answer cannot fix a stale fact. |
| `PROJECT_QUARANTINED` / `RECOVERY_REQUIRED` / `LEDGER_CORRUPT` | Stop writing and reading approvals. Preserve the files, ledger and journals. Check the loaded CLI and plugin paths. Version 0.9.0 rejects v5 and 0.10.0 rejects v6 with `LEDGER_CORRUPT`. Check each configured executable with `--version --json` and restart old processes. Use a compatible `agent-beat doctor` on a copy. Reserve `recover` for interrupted revert transactions. Never replace a ledger or invent step receipts. |
| `NOT_INITIALIZED` / `PROJECT_MISMATCH` / `PROJECT_CHANGED` | The bound root is not a valid or the same project. Ask the user to check the root they passed at startup. Do not search parent directories or switch the root through a tool. |
| `MIGRATION_REQUIRED` | Keep the project read-only until the user reviews the local migration preview. Ordinary v4 groups need no upgrade. Single-file ordered edits require v5 or later. Cross-file ordered edits require `agent-beat migrate --multi-steps` and v6 writers across hosts. |
| `INVALID_INPUT` (including unknown fields, wrong types or missing required inputs) | Remove unknown fields. Do not send `root`, `source: "author"`, `confirmRelayed`, `confirmedBy`, `apply` or `force`. These are intentionally not part of the tool contract. |
| `OPTION_NOT_FOUND`, `OPTION_REQUIRES_CHANGES` | Fix the proposal input. Re-read the card if a decision id or option id was wrong. |

## Startup and troubleshooting

The user configures the host's MCP connection. A generic stdio entry looks like this; adapt it to the host and use the real local install path. Do not edit the user's daily host configuration without being asked.

```json
{
  "mcpServers": {
    "agent-beat": {
      "command": "node",
      "args": ["<absolute-path-to-agent-beat>/bin/agent-beat-mcp.js", "--root", "<absolute-path-to-project>"]
    }
  }
}
```

The project must already be initialized by the user with `agent-beat init`. The server prints diagnostics to stderr and carries MCP protocol messages on stdout. If it refuses to start:

- `NOT_INITIALIZED`: ask the user to run `agent-beat init` in the project root.
- `PROJECT_UNAVAILABLE` / `PROJECT_MISMATCH`: the `--root` path is missing, is not a directory, or does not match the ledger's recorded root.
- `PROJECT_CHANGED`: the root or ledger was replaced while the server was running; restart the server after the user confirms the intended project.
- `LEDGER_CORRUPT` / `RECOVERY_REQUIRED` / `PROJECT_QUARANTINED`: use `agent-beat doctor`; recovery is a human action.
- `INVALID_INPUT` at startup: pass exactly one `--root <dir>`; no other flags are accepted.

The terminal offers interactive review, grant and recovery commands. Do not simulate those commands. The authenticated panel also supports structured creation, custom drafts, cancellation, participation, grants and confirmed reverts. The owner-only DSH workbench supports review and participation, but cannot issue a grant. Model-facing tools have no approval channel.

## Positive example (one valid sequence)

Given a project initialized with no decisions, `beat_status` returns revision `0`. The assistant proposes:

```json
{
  "expectedRevision": 0,
  "title": "升级接口",
  "question": "现在切换到 v2，还是保留 v1？",
  "kind": "api",
  "paths": ["src/api.ts", "docs/migrate-v2.md"],
  "evidence": [
    { "id": "contract", "kind": "file", "path": "docs/api-contract.md", "quote": "客户端需要 v2" }
  ],
  "options": [
    {
      "id": "a", "label": "切换到 v2", "action": "修改接口，并补迁移说明",
      "recommended": true, "recommendationReason": "客户端需要 v2",
      "changes": [{ "entity": "repo.api", "key": "version", "from": 1, "to": 2, "evidenceId": "contract" }],
      "obligations": ["补迁移说明"]
    },
    {
      "id": "b", "label": "保留 v1", "action": "暂缓迁移",
      "statusQuo": true, "noChangeReason": "兼容旧客户端"
    }
  ]
}
```

call it as `beat_plan` with those arguments. Without an existing grant it returns `decision.status: "proposed"` and `automation.applied: false`. Then call `beat_next` with the current revision, show the card to the user, and wait. If the user says option `a`, relay it:

```json
{ "id": "d-0001", "optionId": "a", "expectedRevision": 2 }
```

This stores a draft only (`pendingConfirmation: true`). Tell the user to run `agent-beat decide --id d-0001` in an independent terminal and enter `a`/`1`, then `yes`. After they confirm, `beat_status` and `beat_compile` show the committed choice and active fact; the assistant can prepare/record outputs and verify them. If the user instead supplies a custom answer, relay `customText`, then relay `changes` with the same text; wait for the user to confirm the draft again.

If any call returns an error or `allowed: false`, follow the table above and leave the decision with the user. Never present a preview, a draft or a failed check as a confirmed result.
