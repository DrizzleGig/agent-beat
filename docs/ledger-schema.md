# Ledger schemas v4, v5 and v6

See [ADR 0004](adr/0004-decision-receipts.md) for the original receipt model and [ADR 0005](adr/0005-recoverable-forks.md) for v1/v2 compatibility, exact archives and the new file history.

Initialization and standard v1–v3 upgrades use v4. All three formats support ordinary write groups. Version 0.10.0 added `migrate --steps` for single-file steps on v5. This prevents 0.9.0 from silently finalizing a partial result.

Version 1.0.0 adds `migrate --multi-steps` to opt into v6 for the entire project. A v4 project can go directly to v6. A v5 project retains the original single-file plans and their receipts. The 0.10.0 reader assumes one file per step plan and rejects v6 at the version check. Each upgrade preserves the exact `ledger.vN.original.json` for its source version, checks the preview revision and hash under the writer lock, and records the previous hash in the audit trail. File rollback preserves the format.

Pre-release v4 ledgers containing `steps` require a validated upgrade before further writes. A mismatch between receipts and the recorded image remains an integrity error. See [step recovery](execution-and-results.md) for diagnostics and downgrade limits.

## File

`<root>/.agent-beat/ledger.json`

- UTF-8, JSON, 2-space indent, LF.
- `ledger.json.bak` is the previous successful write.
- `lock` is the single-writer lock; it is not part of the ledger.

## Top level

```jsonc
{
  "schemaVersion": 4,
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
  "participation": { "modeByScope": { "default": "auto" } },
  "scopes": [
    { "id": "default", "title": "Default", "status": "active", "createdAt": "..." }
  ],
  "decisions": [],
  "facts": [],
  "obligations": [],
  "artifacts": [],
  "requests": [],
  "delegations": [],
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
  "recommendedOptionId": null,
  "draft": null,
  "resolvedBy": null,
  "paths": [],
  "dependsOn": [],
  "chosen": null,
  "evidence": [],
  "requestId": null,
  "actor": { "host": "core", "agentId": null, "origin": "proposal" },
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
  "recommended": false,
  "recommendationReason": null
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
  "previousFactId": null,
  "sourceDecision": "d-0001",
  "evidenceId": "e-1",
  "status": "active|superseded",
  "updatedAt": "..."
}
```

Each change appends a row and marks the preceding row superseded. The prior value, type and source remain available. Facts are written only from the chosen option of a committed decision. An existing active fact with the same `entity/key` must match the option's `from`. A mismatch fails with `STALE_FACT`. After a revert, the next fact points to the restored predecessor. The retired facts keep their original links.

## Forks, snapshots and transactions

- `dependsOn` captures prerequisites. `commitRevision` locates each new commitment. `forkedFrom` points to the old decision, independent of data dependencies. `revertedBy` points to the transaction that retired the node.
- Each `artifacts` group binds a unique operation ID, project, scope, decision, prepared revision and exact target list. A file image contains `existed`, `hash`, `size` and `mode`. The SHA-256 names raw bytes in `snapshots/`. Missing originals have a null hash. `checks` and `results` distinguish a requested assertion from its measured result.
- `prepared` reserves the original images. `recorded` captures the observed version, including failed checks. `aborted` closes an unchanged preparation. `reverted` retains historical images. Run `verify` for current validity.
- In v5 and v6, `steps.images` follows the order of the chosen changes. A single-file operation has one implicit target. A v6 multi-file operation adds a project-relative `path` to each image. Every target must appear at least once. The same path may appear again. Each image preserves its own target's mode and has a new hash for that path. Intermediate images describe expected bytes. Only the original and the recorded end state need saved blobs.
- `steps.receipts` stores strictly increasing ledger revisions after preparation. Reconstruct the baseline by starting with every `files[].before` and applying the first `receipts.length` images to their respective paths. A new receipt requires the next image on its target and that baseline on every other file. The artifact stays prepared until the final receipt at `recordedRevision`. Each `files[].after` must match its own last registered image.
- A partial registration requires `steps.sealed: true`, at least one receipt, fewer receipts than images and a later sealing revision. A target without a receipt must still match its original image. The result remains unverified and reversible. An aborted operation cannot have a receipt.
- `transactions` contains committed revert receipts. Each receipt records the affected decisions in reverse order, revision, plan hash, fork ID, fact changes and waived obligations. The confirming channel is `confirmedBy=local-terminal` (CLI) or `local-panel` (loopback panel after previewed hash/revision and typed confirmation). `rollback.json` separately coordinates in-progress replacements. Ordinary access waits for explicit recovery.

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

## Request and delegation

- `next` reserves a request bound to the project, scope, decision, context, ordered choices, paths, evidence, draft, revision and expiry. Display is acknowledged separately. The default lifetime is 15 minutes.
- A suggestion or custom answer leaves the decision `answered`, with the original text and proposed changes under `draft`. The draft origin and change origin are independent.
- A human consumption has `status=consumed`, `confirmedBy=local-terminal` or `local-panel`, a display timestamp and a consumption timestamp. The origin remains `model-relayed` if the reviewer accepts a relayed draft.
- A policy consumption records the same request/decision link and an active `delegationId`, with `origin=policy` and no fabricated display or human confirmation. Grants record the authorised scope, file set, kind, entity/key, issuance, expiry and revocation. Remaining uses are derived from consumed requests.
- `legacy` records preserve historical declarations. They provide no new authority. Superseded, expired, cancelled and earlier answered requests remain visible through `show --json`.

## Audit

```jsonc
{
  "id": "au-0001",
  "at": "...",
  "actor": { "host": "cli", "agentId": null },
  "action": "init|migrate|plan|request|ask|redisplay|draft|commit|cancel|expired|superseded|grant|revoke|auto-choice",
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
