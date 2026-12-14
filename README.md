# agent-beat

**Human decision checkpoints for AI agents.** A local-first decision ledger, gate, and safe rollback for the choices that matter.

> Phase 0 (alpha): core schema, single-writer ledger, policy, CLI, and tests. MCP host adapters and the web panel are **not** implemented yet.

## What it is

`agent-beat` is the host-agnostic core extracted from [`dsh-novel-beat`](https://github.com/DrizzleGig/dsh-novel-beat). It records a consequential decision as a first-class object:

- **Decision** — one question, 2–4 real options, costs/outcomes/risks/changes, evidence.
- **Choice** — only a human can commit; the model can only propose.
- **Facts** — durable state written only from a committed decision.
- **Obligations** — follow-ups/promises created by the decision.
- **Audit** — append-only record of who planned/asked/decided/committed.
- **Gate** — downstream work is blocked while a `gate`-level decision is pending; `ask`-level decisions are advisory.
- **Rollback** — planned for Phase 1: artifact + ledger transaction, snapshots, quarantine.

It is deliberately **not** a task manager, a sandbox, or an autonomous planner.

## Quick start

Requires Node.js >= 20.

```bash
cd <your-project>
node D:\Agent\agent-beat\bin\agent-beat.js init --domain code

node D:\Agent\agent-beat\bin\agent-beat.js plan \
  --title "升级数据库驱动到 v5" \
  --question "v5 需要改连接串，是否现在升级？" \
  --kind dependency \
  --options options.json

node D:\Agent\agent-beat\bin\agent-beat.js next --json
node D:\Agent\agent-beat\bin\agent-beat.js decide --id d-0001 --option a
node D:\Agent\agent-beat\bin\agent-beat.js status --json
```

A sample `options.json` is at [examples/options.json](examples/options.json). When installed as a package, use `agent-beat` instead of the full path.

## Commands (Phase 0)

| Command | Purpose |
|---|---|
| `init [--domain code\|novel] [--name <name>] [--root <dir>]` | Create `.agent-beat/ledger.json` |
| `status [--scope <id>] [--json]` | Show revision, pending decisions, facts, obligations |
| `plan --title ... --question ... --kind ... --options <file\|json> [--scope]` | Propose one decision |
| `next [--scope] [--json]` | Mark the next proposed decision as asked and return its card |
| `decide --id <id> --option <id> [--source author\|model-relayed] [--confirm-relayed]` | Commit a human choice; write facts/obligations |
| `decide --id <id> --custom <text> --changes <file\|json>` | Author-custom choice with structured changes |
| `list [--status ...] [--scope] [--json]` | List decisions |
| `gate --tool write --path <path> [--json]` | Check whether a write is allowed |
| `doctor [--json]` | Validate ledger hash/schema/lock/backup |
| `help` | Usage |

Exit codes: `0` ok, `2` gate denied, `3` conflict/invalid state, `4` not implemented/unsupported, `5` usage.

## Data layout

```
<project>/.agent-beat/
├─ ledger.json        # the only source of truth
├─ ledger.json.bak    # previous successful write
└─ lock              # cross-process single-writer lock
```

The ledger is plain UTF-8 JSON with a monotonic `revision` and a SHA-256 `ledgerHash`. Every mutation goes through one `mutateLedger()` boundary. The lock is file-based (`O_EXCL` + heartbeat), not just an in-process promise.

## Decision model (v1)

```jsonc
{
  "id": "d-0001",
  "scopeId": "default",
  "title": "升级数据库驱动到 v5",
  "question": "v5 需要改连接串，是否现在升级？",
  "kind": "dependency",
  "risk": "medium",
  "action": "ask",
  "status": "proposed|asked|answered|committed|superseded|cancelled",
  "options": [
    {
      "id": "a",
      "label": "现在升级",
      "action": "改 package.json + 连接串 + 迁移脚本",
      "costs": ["半天", "需要回归测试"],
      "outcomes": ["支持新特性"],
      "informationGain": ["确认 v5 兼容性"],
      "risks": ["连接池行为变化"],
      "changes": [
        { "entity": "repo.dependency", "key": "db-driver", "from": "v4", "to": "v5", "evidenceId": "e-1" }
      ]
    }
  ],
  "chosen": null,
  "evidence": [],
  "requestId": null,
  "createdAt": "..."
}
```

See [docs/ledger-schema.md](docs/ledger-schema.md) and [docs/policy.md](docs/policy.md).

## Phase 0 scope

Implemented:

- Ledger schema v1, validation, stable hash, backup.
- Decision state machine: `proposed → asked → answered → committed`; terminal `superseded/cancelled`.
- Single-writer file lock with heartbeat and stale detection.
- Risk classification + `auto/log/ask/gate` policy.
- Facts/obligations written from committed choices.
- CLI + `node --test` suite.
- Human-only commit; `model-relayed` requires explicit confirmation.

Not implemented (Phase 1+):

- MCP server, `SKILL.md`, host adapters (DSH/Claude/Codex/Gemini/Doubao).
- Web panel and impact preview/rewind UI.
- Artifact transaction/rollback (planned; core interface reserved).
- `novel` pack import from `.dsh-novel-beat`.

## Safety boundaries

- This is a **tool-surface protocol**, not an OS sandbox. A model can bypass it with shell/file APIs outside the host hook.
- Hard enforcement depends on the host adapter (DSH `tools.guard`, Claude/Codex `PreToolUse`, Gemini `BeforeTool`). Phase 0 has no host adapter, so it is CLI-only.
- No network, no telemetry, no cloud. The ledger stays in the project.

## Tests

```bash
npm test
npm run check
```

The suite covers schema/hash, state transitions, policy, cross-process locking, and CLI end-to-end.

## License

MIT.
