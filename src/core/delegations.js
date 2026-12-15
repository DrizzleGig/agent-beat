// Authority is granted interactively, scoped to exact files and one fact key.
// A grant can resolve new proposals only. It never authorizes filesystem I/O.
import { fail } from './errors.js';
import { newAuditId, nextSequentialId, nowIso } from './ids.js';
import { mutateLedger, readLedger } from './ledger.js';
import { assertText, cloneJson, SCHEMA_VERSION } from './schema.js';
import { evaluateGate } from './policy.js';
import { pathKey, projectPathsForDecision } from './paths.js';
import { pathRisk } from '../domains/code/operations.js';
import { LOCAL_CONFIRMERS } from './timeline.js';
import { classifyDecisionPoint, getParticipationMode, modeRequiresUser } from './decision-points.js';

const DURATION = 30 * 60_000;
const MAX_CHOICES = 5;
const KINDS = ['architecture', 'dependency', 'scope', 'content', 'other'];

function record(ledger, action, grant) {
  ledger.audit.push({
    id: newAuditId(ledger.audit), at: nowIso(), action, target: grant.id,
    actor: { host: action === 'grant' ? grant.confirmedBy : 'core', agentId: null }, reason: grant.scopeId,
  });
}

function closeCurrent(ledger, scopeId) {
  const current = ledger.delegations?.find(g => g.scopeId === scopeId && !g.revokedAt);
  if (current) {
    current.revokedAt = nowIso();
    current.revokedRevision = ledger.revision + 1;
    record(ledger, 'revoke', current);
  }
  return current ?? null;
}

export function activeGrant(ledger, scopeId) {
  const grant = ledger.delegations?.find(g => g.scopeId === scopeId && !g.revokedAt);
  if (!grant || grant.projectId !== ledger.project.id || !LOCAL_CONFIRMERS.includes(grant.confirmedBy) ||
      Date.parse(grant.expiresAt) <= Date.now() || Date.parse(grant.issuedAt) > Date.now()) return null;
  const used = ledger.requests.filter(r => r.delegationId === grant.id && r.status === 'consumed').length;
  return used < grant.maxChoices ? { ...grant, remaining: grant.maxChoices - used } : null;
}

export async function revokeAuto(root, { scopeId = 'default', expectedRevision } = {}) {
  const { ledger, result } = await mutateLedger(root, ledger => closeCurrent(ledger, scopeId), { expectedRevision });
  return { revision: ledger.revision, revoked: result?.id ?? null };
}

// Kept off the package API. Only the local terminal adapter prompts for a grant.
export async function authorizeAuto(root, { scopeId = 'default', kind, paths, entity, key, expectedRevision }, confirm, confirmedBy = 'local-terminal') {
  if (!LOCAL_CONFIRMERS.includes(confirmedBy)) fail('INVALID_INPUT', '不支持的自动授权确认通道');
  const before = await readLedger(root);
  if (before.schemaVersion !== SCHEMA_VERSION) fail('MIGRATION_REQUIRED', '请先预览并升级 agent-beat 账本');
  if (expectedRevision !== undefined && before.revision !== expectedRevision) {
    fail('REVISION_CONFLICT', '请重新查看账本版本', { expectedRevision, actualRevision: before.revision });
  }
  if (!before.scopes.some(s => s.id === scopeId && s.status === 'active')) fail('NO_ACTIVE_SCOPE', '需要活跃的任务范围');
  if (!KINDS.includes(kind)) fail('INVALID_INPUT', `可自动处理的类型为 ${KINDS.join('/')}`);
  const checked = await projectPathsForDecision(root, paths);
  if (!checked.length || checked.some(p => ['high', 'critical'].includes(pathRisk(p)))) {
    fail('INVALID_INPUT', '需要明确列出普通文件，高风险目标不能自动授权');
  }
  const scope = {
    projectId: before.project.id, scopeId, kind, paths: checked,
    entity: assertText(entity, 'entity', { max: 80 }), key: assertText(key, 'key', { max: 80 }),
    maxChoices: MAX_CHOICES, durationMinutes: DURATION / 60_000,
  };
  if (await confirm(cloneJson(scope)) !== true) return { revision: before.revision, granted: false };
  const { ledger, result } = await mutateLedger(root, async ledger => {
    if (ledger.integrity.ledgerHash !== before.integrity.ledgerHash) fail('REVISION_CONFLICT', '授权预览后项目已变化');
    await projectPathsForDecision(root, checked);
    ledger.delegations ??= [];
    closeCurrent(ledger, scopeId);
    const issuedAt = nowIso();
    const grant = {
      ...scope, id: nextSequentialId(ledger.delegations, 'g'), confirmedBy,
      issuedRevision: ledger.revision + 1, issuedAt, expiresAt: new Date(Date.parse(issuedAt) + DURATION).toISOString(),
      revokedAt: null, revokedRevision: null,
    };
    ledger.delegations.push(grant);
    record(ledger, 'grant', grant);
    return grant;
  }, { expectedRevision: before.revision });
  return { revision: ledger.revision, granted: true, grant: result };
}

export function matchGrant(ledger, decision) {
  const mode = getParticipationMode(ledger, decision.scopeId);
  if (mode === 'every') return { applied: false, reason: 'MODE_EVERY' };
  if (modeRequiresUser(mode, classifyDecisionPoint(decision))) {
    return { applied: false, reason: 'MODE_CRITICAL' };
  }
  const grant = activeGrant(ledger, decision.scopeId);
  const manual = reason => ({ applied: false, reason });
  if (!grant) return manual('NO_ACTIVE_GRANT');
  if (decision.status !== 'proposed' || decision.requestId || decision.askedAt || decision.draft ||
      decision.kind !== grant.kind || !KINDS.includes(decision.kind) ||
      !['medium', 'low'].includes(decision.risk) || decision.action === 'gate') return manual('OUT_OF_SCOPE');
  const files = new Set(grant.paths.map(pathKey));
  if (!files.size || decision.paths.length !== files.size || decision.paths.some(p => !files.has(pathKey(p)))) {
    return manual('TARGET_MISMATCH');
  }
  // A previously issued grant must not undo a deliberate fork, even when
  // the human selected "keep unchanged" and therefore emitted no fact.
  const override = ledger.decisions.some(d => d.forkedFrom && d.status === 'committed' &&
    d.resolvedBy === 'human' && d.commitRevision > grant.issuedRevision &&
    d.paths.some(p => files.has(pathKey(p))) &&
    [...d.options.flatMap(o => o.changes), ...d.chosen.changes].some(c => c.entity === grant.entity && c.key === grant.key));
  if (override) return manual('HUMAN_OVERRIDE');
  const option = decision.options.find(o => o.id === decision.recommendedOptionId);
  if (!option?.recommendationReason) return manual('RECOMMENDATION_REQUIRED');
  if (option.obligations.length || decision.options.some(o => o.changes.some(c => c.entity !== grant.entity || c.key !== grant.key))) {
    return manual('CHANGE_MISMATCH');
  }
  const active = ledger.facts.find(f => f.status === 'active' && f.entity === grant.entity && f.key === grant.key);
  if (active && option.changes.some(c => c.from !== active.value)) return manual('STALE_FACT');
  const verdict = evaluateGate({ ledger, scopeId: grant.scopeId, tool: 'write', paths: decision.paths });
  if (!verdict.allowed) return manual(verdict.code);
  return { applied: true, delegationId: grant.id, expiresAt: grant.expiresAt };
}
