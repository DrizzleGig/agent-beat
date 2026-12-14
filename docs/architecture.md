# Architecture (Phase 0)

## Goal

Extract the reusable decision layer from `dsh-novel-beat` into a host-agnostic core:

```
host adapters (later)  →  MCP server (later)  →  core  →  .agent-beat/ledger.json
```

Phase 0 implements only `core` + `CLI` + tests.

## Layers

| Layer | Responsibility | Phase |
|---|---|---|
| `src/core/schema.js` | Ledger v1 shape, limits, validation, stable hash | 0 |
| `src/core/ledger.js` | Read/write, atomic write, backup, revision, single mutation boundary | 0 |
| `src/core/lock.js` | Cross-process single-writer lock with heartbeat | 0 |
| `src/core/policy.js` | Risk classification + auto/log/ask/gate + gate evaluation | 0 |
| `src/core/decisions.js` | plan/next/decide/list/status | 0 |
| `src/cli/` | Commands and JSON/human output | 0 |
| MCP server | Tools/resources for Claude/Codex/Gemini/DSH | 1 |
| Host adapters | Manifests, hooks, panels | 2+ |
| Artifact transaction | Snapshot + rollback + quarantine | 2 |

## Invariants

1. Only `author`/`imported` origins may commit a decision; `model-relayed` requires explicit confirmation.
2. A committed decision has a `requestId` that exists in `requests[]`.
3. Facts only come from committed decisions.
4. `revision` increases by exactly 1 on each successful mutation.
5. All writes go through `mutateLedger()`; no caller writes `ledger.json` directly.
6. The ledger hash is verified on every read.
7. One writer at a time across processes; readers verify revision/hash.
8. Gate blocks a scope while it has `proposed`/`asked`/`answered` decisions.

## Deferred

- Artifact adapters, transaction journal, snapshots, quarantine.
- MCP, skill, host hooks, panel.
- Multi-agent actor/provenance beyond the `requests[].origin` field.
- Domain packs (code/novel) beyond `domain` metadata.
