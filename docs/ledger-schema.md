# Ledger schema v1

## File

`<root>/.agent-beat/ledger.json`

- UTF-8, JSON, 2-space indent, LF.
- `ledger.json.bak` is the previous successful write.
- `lock` is the single-writer lock; it is not part of the ledger.

## Top level

```jsonc
{
  "schemaVersion": 1,
  "revision": 0,
  "project": {
    "id": "proj_...",
    "name": "my-project",
    "root": "D:/work/my-project",
    "domain": "code",
    "createdAt": "2026-12-14T00:00:00.000Z"
  },
  "settings": {
    "policy": "balanced",
    "protectedGlobs": ["**/*"],
    "maxQuestionsPerTask": 5,
    "allowFreeText": true,
    "failOpen": true
  },
  "scopes": [
    { "id": "default", "title": "Default", "status": "active", "createdAt": "..." }
  ],
  "decisions": [],
  "facts": [],
  "obligations": [],
  "artifacts": [],
  "requests": [],
  "transactions": [],
  "audit": [],
  "integrity": { "algorithm": "sha256", "ledgerHash": "..." }
}
```

## Decision

```jsonc
{
  "id": "d-0001",
  "scopeId": "default",
  "title": "升级数据库驱动到 v5",
  "question": "v5 需要改连接串，是否现在升级？",
  "kind": "dependency|architecture|api|data|destructive|scope|content|ops|other",
  "risk": "low|medium|high|critical",
  "action": "auto|log|ask|gate",
  "status": "proposed|asked|answered|committed|superseded|cancelled",
  "options": [],
  "chosen": null,
  "evidence": [],
  "requestId": null,
  "actor": { "host": "cli", "agentId": null, "origin": "author" },
  "createdAt": "...",
  "askedAt": null,
  "committedAt": null
}
```

### Option

```jsonc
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
  ],
  "statusQuo": false,
  "noChangeReason": null,
  "recommended": false
}
```

- 2–4 options.
- Each option has 0–8 `changes`; at most one option may have zero changes, and it must set `statusQuo: true` + `noChangeReason`.
- `changes` must be different between options; no-op/duplicate diffs are rejected.

## Fact

```jsonc
{
  "id": "f-0001",
  "entity": "repo.dependency",
  "key": "db-driver",
  "value": "v5",
  "sourceDecision": "d-0001",
  "evidenceId": "e-1",
  "status": "active|superseded",
  "updatedAt": "..."
}
```

Facts are written only from the chosen option of a committed decision. An existing active fact with the same `entity/key` must match the option's `from`; otherwise the commit fails with `STALE_FACT`.

## Obligation

```jsonc
{
  "id": "o-0001",
  "text": "补迁移文档",
  "status": "open|done|waived",
  "due": null,
  "sourceDecision": "d-0001",
  "createdAt": "..."
}
```

## Request

```jsonc
{
  "id": "q-0001",
  "decisionId": "d-0001",
  "origin": "author|model-relayed|imported",
  "host": "cli|dsh|claude|codex|gemini|doubao",
  "actorId": null,
  "prompt": "...",
  "answer": "a",
  "at": "..."
}
```

## Audit

```jsonc
{
  "id": "au-0001",
  "at": "...",
  "actor": { "host": "cli", "agentId": null },
  "action": "init|plan|ask|decide|commit|gate|verify|revert|waive|supersede",
  "target": "d-0001",
  "reason": null
}
```

Audit is append-only. It is not the source of truth for state.

## Hash

`ledgerHash` is SHA-256 over a stable JSON encoding:

- object keys sorted;
- arrays keep semantic order;
- `integrity.ledgerHash` is set to `null` during hashing;
- the hash field itself is excluded from its own input.

Any mismatch on read is `LEDGER_CORRUPT`; the CLI does not guess or auto-repair.
