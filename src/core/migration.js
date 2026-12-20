// Only agent-beat ledgers. No discovery or loading of other products.
import { fail } from './errors.js';
import { newAuditId, nowIso } from './ids.js';
import {
  migrationTarget, MULTI_STEPS_SCHEMA_VERSION, OPEN_DECISION_STATUSES, recommendedOptionId, SCHEMA_VERSION, STEPS_SCHEMA_VERSION,
} from './schema.js';

export function describeMigration(data, steps = false, multiSteps = false) {
  if (typeof steps !== 'boolean' || typeof multiSteps !== 'boolean' || (steps && multiSteps)) {
    fail('INVALID_INPUT', 'steps 和 multiSteps 必须是布尔值，且只能开启一个升级目标');
  }
  const to = migrationTarget(data, steps, multiSteps);
  const conflicts = [];
  const gaps = [];
  const open = new Set();
  const active = new Set();
  if (data.schemaVersion < 3 && (data.artifacts.length || data.transactions.length)) {
    conflicts.push({ code: 'UNKNOWN_ARTIFACT_HISTORY' });
  }
  if (data.schemaVersion === 2 && data.decisions.length) gaps.push({ code: 'NO_VERIFIED_SNAPSHOTS' });
  if (data.schemaVersion === 1) {
    const byId = new Map(data.decisions.map(d => [d.id, d]));
    for (const decision of data.decisions) {
      if (OPEN_DECISION_STATUSES.includes(decision.status)) {
        if (open.has(decision.scopeId)) conflicts.push({ code: 'MULTIPLE_PENDING', scopeId: decision.scopeId });
        open.add(decision.scopeId);
        if (decision.status === 'answered') conflicts.push({ code: 'UNBOUND_ANSWER', id: decision.id });
      }
      if (!decision.requestId) gaps.push({ code: 'NO_RECEIPT', id: decision.id });
      if (!decision.evidence.length) gaps.push({ code: 'NO_EVIDENCE', id: decision.id });
      if (decision.status === 'committed') gaps.push({ code: 'UNVERIFIED_LEGACY_CHOICE', id: decision.id });
    }
    for (const fact of data.facts) {
      const key = JSON.stringify([fact.entity, fact.key]);
      if (fact.status === 'active') {
        if (active.has(key)) conflicts.push({ code: 'DUPLICATE_ACTIVE_FACT', id: fact.id });
        active.add(key);
      }
      const changes = byId.get(fact.sourceDecision)?.chosen?.changes;
      const matches = Array.isArray(changes) && changes.some(c =>
        c?.entity === fact.entity && c.key === fact.key && c.to === fact.value);
      if (!matches) conflicts.push({ code: 'FACT_SOURCE_MISMATCH', id: fact.id });
    }
    if (data.facts.length) gaps.push({ code: 'INCOMPLETE_FACT_HISTORY' });
    if (data.decisions.length) gaps.push({ code: 'NO_VERIFIED_SNAPSHOTS' });
  }
  return {
    projectId: data.project.id, from: data.schemaVersion, to,
    revision: data.revision, hash: data.integrity.ledgerHash,
    needed: data.schemaVersion !== to, conflicts, gaps,
    ...(to === STEPS_SCHEMA_VERSION && data.schemaVersion !== to ? {
      warning: '升级后 0.9.0 无法读写此项目，结束分步或回退文件也不会降级。请先停用旧版 CLI、MCP、面板和宿主插件。',
    } : {}),
    ...(to === MULTI_STEPS_SCHEMA_VERSION && data.schemaVersion !== to ? {
      warning: '跨文件分步升级影响整个项目。0.10.0 及更早版本无法读写 v6，回退文件不会降级。请先停用旧版 CLI、MCP、面板和宿主插件。',
    } : {}),
  };
}

export function upgradeLedger(draft, expectedHash, steps, multiSteps) {
  const preview = describeMigration(draft, steps, multiSteps);
  if (!preview.needed) fail('ALREADY_MIGRATED', '账本已经是当前版本');
  if (preview.hash !== expectedHash) fail('REVISION_CONFLICT', '账本与升级预览不符，请重新预览');
  if (preview.conflicts.length) fail('MIGRATION_BLOCKED', '存在需要处理的旧记录', preview.conflicts);
  draft.schemaVersion = preview.to;
  if (preview.from === 1) normalizeV1(draft);
  // Preserve old signed card content. Only new decisions have a known file baseline.
  if (preview.from < 3) for (const d of draft.decisions) d.importedVersion = preview.from;
  // v3 already has verifiable files, decisions and transaction receipts.
  if (preview.from < SCHEMA_VERSION) {
    const prior = draft.participation?.modeByScope ?? {};
    draft.participation = { modeByScope: Object.fromEntries(
      draft.scopes.map(({ id }) => [id, Object.hasOwn(prior, id) ? prior[id] : 'auto'])) };
  }
  draft.audit.push({
    id: newAuditId(draft.audit), at: nowIso(), actor: { host: 'cli', agentId: null },
    action: 'migrate', target: draft.project.id, reason: `agent-beat v${preview.from} → v${preview.to}`,
    previousHash: preview.hash,
  });
  return preview;
}

function normalizeV1(draft) {
  draft.delegations = [];
  for (const r of draft.requests) {
    r.status = 'legacy';
    r.confirmedBy = null;
  }
  for (const d of draft.decisions) {
    d.recommendedOptionId = recommendedOptionId(d.options);
    d.resolvedBy = d.status === 'committed' || d.status === 'superseded' ? 'legacy' : null;
    d.draft = null;
    if (OPEN_DECISION_STATUSES.includes(d.status)) {
      // The original state remains in the archive. Re-present before approval.
      d.requestId = null;
      d.status = 'proposed';
      d.askedAt = null;
    }
  }
  for (const fact of draft.facts) fact.previousFactId = null;
}
