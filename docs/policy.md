# Decision policy

The product risk is not "can we block?" but "when should we ask?". Phase 0 uses a small, explicit policy.

## Risk

`classifyRisk({ kind, title, question, options })` uses `kind` first:

| kind | Default risk |
|---|---|
| `destructive` | critical |
| `data` | high |
| `api` | high |
| `ops` | high |
| `architecture` | medium |
| `dependency` | medium |
| `scope` | medium |
| `content` | medium |
| `other` | medium |

A caller may provide a `risk` hint; the engine takes the **higher** of the hint and its own classification. The model cannot downgrade a critical decision.

## Action

| Risk | Default action |
|---|---|
| critical | `gate` |
| high | `gate` |
| medium | `ask` |
| low | `log` |

`auto` is reserved for non-decision work (formatting, typo fixes) and is not created by `plan` in Phase 0.

## Gate

`evaluateGate({ ledger, scopeId })`:

1. If `scopeId` is missing, use the active/default scope.
2. Collect decisions in the scope with status `proposed`, `asked`, or `answered`.
3. Decisions with `action: "gate"` block: deny with `PENDING_DECISIONS` and return their IDs.
4. Decisions with `action: "ask"` are advisory: allow, but return `advisoryDecisionIds` so the host can surface them.
5. Otherwise allow.

Phase 0 does not inspect tool names or paths; those are Phase 1 host-hook concerns. The CLI `gate` command still accepts `--tool`/`--path` for forward compatibility and echoes them.

## Budget

`settings.maxQuestionsPerTask` (default 5) caps concurrent open decisions per scope. `plan` refuses with `DECISION_BUDGET_EXCEEDED` when the cap is reached. The user must resolve or cancel one first.

## Fail-open vs fail-closed

- The core gate is deterministic and fail-closed when the ledger is readable.
- Host hooks may choose to fail open on hook errors (`settings.failOpen: true`) to avoid bricking the host; that behavior belongs to the adapter, not the core.
- A hook error is always audited as `gate-error`; it is never silent.
