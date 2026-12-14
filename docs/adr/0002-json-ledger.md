# ADR-0002: JSON ledger + single writer (Phase 0)

## Status

Accepted (Phase 0).

## Context

The first milestone needs a portable, inspectable, local-first ledger with no service dependency. `dsh-novel-beat` already proves a single JSON ledger is workable for novel-sized data.

## Decision

Use `.agent-beat/ledger.json` with:

- monotonic `revision`;
- SHA-256 `ledgerHash`;
- atomic write (tmp + fsync + rename);
- `ledger.json.bak`;
- a cross-process lock file with heartbeat.

Do not introduce SQLite in Phase 0. Revisit if the ledger grows beyond a few MB or concurrent multi-agent writes become common.

## Consequences

- Easy to inspect, diff, back up, and migrate.
- Single-writer is a hard constraint; parallel hosts must serialize or wait.
- Large ledgers will need archival/pagination later.
