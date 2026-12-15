---
name: agent-beat
description: Use when a local project has an agent-beat MCP server and the assistant must record or review important decisions, ask the user one question at a time, or find out which decisions are still in effect. Covers status checks, proposals, waiting for independent human confirmation, snapshots, verification and revert previews.
---

# agent-beat

agent-beat keeps the important choices behind an AI-assisted task: the options, the recommendation, the actual choice, its source and the files affected. The user can later trace a result back to a decision, choose differently and continue on a new branch.

This Skill is **procedural guidance only**. It does not intercept tools and does not give the assistant permission to approve, grant automation, execute a revert or edit files. Those limits are enforced by the agent-beat core and the host's own permissions. Without a host hook or another external guard, an editor or shell can still modify files; never claim that a write was blocked unless a host hook actually refused it.

The MCP server is started by the user with one explicit `--root <project>` and exposes exactly these tools. No tool accepts a different root, initializes a project, manages locks, reads terminal input or runs arbitrary commands.

## When to check and propose

- **Check `beat_status`** at the start of a task, before proposing, after a write or error, after the user changes their mind, and before resuming in a new conversation. Use it to poll. Do not poll with `beat_next`.
- **Check `beat_compile`** when starting a new conversation or continuing a fork. It returns current facts, open obligations, pending questions and output states. Only `verified: true` means the current files and checks passed; `recorded` only means a registration exists.
- **Propose with `beat_plan`** before a choice that changes deliverables, facts, scope or risk. Do not create a proposal for trivial reads, formatting-only work or repeated calls already covered by an existing decision. One scope has at most one open question.
- **Use evidence** (a local file with a quoted excerpt, a fixed `node-check` syntax check or a `json-equals` assertion). Never invent test results or rely on an unsupported evidence kind.
- **Never self-approve.** The MCP tools have no path to approve a decision, create/expand an automatic grant or apply a revert. Passing an option to `beat_decide` only records a model-relayed draft. The user confirms in an independent interactive terminal or, for an existing option or saved draft, an authenticated local panel.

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
2. **If a question is pending**, present it to the user. If the user already gave an answer in chat, relay it with `beat_decide`; then tell the user to confirm in a terminal or an authenticated local panel (which can only confirm an existing option or saved draft):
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
   - `beat_artifact { id, operationId, phase: "prepare" }` saves the original bytes. Use a fresh operation id for each new write group.
   - `beat_gate { tool, paths, operationId }` must return `allowed: true` before editing. Use the whole declared group, including both ends of a move. `beat_gate` never performs the edit.
   - Edit only those paths with the host's normal editing tools.
   - `beat_artifact { id, operationId, phase: "record" }` registers the actual bytes (and any prepared checks).
   - `beat_verify { id }` rechecks evidence and outputs. Report a failed check or drift; never overwrite unknown content to make it pass.
7. **Rechecking a write group:** `beat_gate` with the same operation id is allowed to be called again. An `ARTIFACT_REQUIRED` result means prepare first; `OPERATION_MISMATCH` means the id, scope or path group is wrong; `ARTIFACT_DRIFT` means the file changed after the baseline.
8. **Changing your mind / forks:** `beat_revert` only previews. Tell the user the exact terminal command, for example `agent-beat revert --id d-0001 --fork --apply`, and wait for them to run it in a separate interactive terminal. After a fork, the old route remains; the new decision waits for human selection. Use `beat_compile` for the new branch. Never say a revert happened after a preview.

## Waiting and resuming

- After `beat_next`, stop and wait for the user or the host's trusted interactive flow. Do not call `beat_next` in a loop. The request expires; an expired request is replaced on a later `beat_next`, and the old answer is not consent.
- If a request disappears or the card changes (`REQUEST_CHANGED`, `REQUEST_EXPIRED`), call `beat_next` again for a fresh card. Do not reuse an old option or revision.
- On a new conversation, read `beat_compile` first. It gives effective facts, open obligations, pending questions and outputs. It does not contain the old chat, raw snapshots, tokens, absolute root paths or unselected alternatives.
- Continue from the facts and obligations it lists. Do not assume the model remembers prior reasoning.

## Handling refusals and failures

| Result / error code | What to do |
|---|---|
| `PENDING_DECISIONS` or `PENDING_STRUCTURED_CHANGES` | A gate blocked the write due to an open decision. Show the pending question; do not switch scope or rewrite the plan to bypass it. Wait for confirmation or cancellation. |
| `ARTIFACT_REQUIRED` | Prepare the write group (or ask the user to complete confirmation) before editing. Do not skip the baseline. |
| `OPERATION_MISMATCH` | Use the same operation id, scope and complete path group as the prepared baseline. |
| `ARTIFACT_DRIFT` | The file is no longer the expected version. Stop, keep the user's bytes, and report the conflict. Do not force or restore over unknown edits. |
| `EVIDENCE_STALE` | Evidence no longer matches its captured version. Re-read it and, if the user still wants the decision, create a fresh proposal; do not reuse the old one as valid. |
| `CHECK_FAILED` | A prepared output check failed. Report the failed ids and keep the artifact for review; do not claim verification passed. |
| `REVISION_CONFLICT` | Re-read `beat_status`/`beat_list`. Never blindly replay the old choice. For `beat_plan`, the old `expectedRevision` prevents double consumption; confirm whether the earlier call actually committed before retrying. |
| `REQUEST_CHANGED` / `REQUEST_EXPIRED` | Reopen the card with `beat_next`; obtain a fresh answer. |
| `ONE_AT_A_TIME` / `DRAFT_CONFLICT` | Ask the user to resolve or confirm the existing question. Do not overwrite a pending draft by changing your mind. |
| `STALE_FACT` | A fact changed after the proposal. Re-read current facts and re-propose; a `beat_decide` answer cannot fix a stale fact. |
| `PROJECT_QUARANTINED` / `RECOVERY_REQUIRED` / `LEDGER_CORRUPT` | Stop writing and reading approvals. Ask the user to run `agent-beat doctor` and, when appropriate, `agent-beat recover` in an independent terminal. Do not delete locks, journals, snapshots or the ledger. |
| `NOT_INITIALIZED` / `PROJECT_MISMATCH` / `PROJECT_CHANGED` | The bound root is not a valid or the same project. Ask the user to check the root they passed at startup. Do not search parent directories or switch the root through a tool. |
| `MIGRATION_REQUIRED` | The ledger is an older schema. Ask the user to preview and run `agent-beat migrate`; do not treat old records as current verified facts. |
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

Human-only terminal actions (the assistant may tell the user to run them but must not simulate them): `agent-beat init`, `agent-beat decide --id <id>`, `agent-beat auto ...`, `agent-beat revert --id <id> [--fork] --apply`, `agent-beat artifact ... --phase abort`, `agent-beat recover`, `agent-beat migrate`. Interactive commands require a real terminal and cannot be confirmed by flags, pipes or the model. An authenticated local panel can separately confirm an existing option or saved draft and apply a previewed revert; it cannot create a decision, grant automation, accept free-form custom content or run arbitrary commands.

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
