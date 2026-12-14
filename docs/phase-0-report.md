# Phase 0 report

Date: 2026-12-14
Version: `0.1.0-alpha.0`
Status: **Phase 0 complete; Phase 1 not started**

## What was built

- Ledger v1 with schema validation, `ledgerHash`, `ledger.json.bak`.
- Cross-process single-writer lock (`O_EXCL` + heartbeat + stale recovery).
- One mutation boundary: `mutateLedger()` increments `revision` exactly once.
- Decision state machine: `proposed → asked → answered → committed`; terminal `superseded/cancelled`.
- Risk classification and `auto/log/ask/gate` policy; only `gate` decisions hard-block.
- Facts and obligations written only from a committed choice.
- Requests with `origin: author|model-relayed|imported`; `model-relayed` requires explicit confirmation.
- Author-custom choices require structured `changes`.
- Status-quo option (`changes: []` + `statusQuo: true` + `noChangeReason`).
- Stale-fact protection (`STALE_FACT`) and no-op change rejection.
- CLI: `init`, `status`, `plan`, `next`, `decide`, `list`, `gate`, `doctor`, `help`.
- Tests: 29 passing (`node --test`), including a true two-process CLI concurrency test.

## Evidence

```text
$ npm test
tests 29
pass 29
fail 0

$ npm run check
# node --check on core + CLI + bin
```

CLI demo (temporary project) completed:

```text
init -> plan -> next -> decide -> status
gate before decide: exit 2, PENDING_DECISIONS
gate after decide:  exit 0, allowed
doctor: OK
```

## Design choices

1. **Plain ESM JavaScript, zero runtime dependencies.** Same philosophy as `dsh-novel-beat`; Node 20+ can run it directly.
2. **JSON ledger + single writer.** SQLite is deferred until the ledger grows or multi-agent writes become common.
3. **Risk-tiered gate.** `gate` blocks; `ask` is advisory (`advisoryDecisionIds`), so general work is not drowned in approvals.
4. **Human-only commit.** The model can propose; `model-relayed` requires an explicit confirmation flag and is recorded as lower-trust provenance.
5. **No silent repair.** A hash/schema mismatch is `LEDGER_CORRUPT`; the CLI does not guess.

## Known gaps (Phase 1+)

- No MCP server, `SKILL.md`, or host adapters (DSH/Claude/Codex/Gemini/Doubao).
- No web panel, impact preview, or artifact transaction/rollback.
- No `novel` pack import from `.dsh-novel-beat` yet.
- No `scope` creation command beyond `default`.
- No evidence capture UI; evidence records are accepted but not captured from files/commands.
- `decide` can commit a `proposed` decision without a prior `next` (useful for scripted use; host adapters should call `next` first).
- Schema v1 is alpha; no migration from earlier alpha ledgers. Do not publish as stable.

## Next phase (1)

1. MCP stdio server with `beat_status/plan/next/decide/gate/verify/list/compile`.
2. Canonical `SKILL.md` + references.
3. A minimal read-only local panel.
4. Manual Claude Code + Codex soft-gate dogfood.
5. Artifact transaction design (snapshot/rollback/quarantine) before any claim of safe rollback.

## Safety

- No network, no telemetry, no cloud.
- No npm publish, signing, marketplace, or tag.
- `dsh-novel-beat` was not modified.
