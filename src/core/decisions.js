// Decision lifecycle: plan -> next -> decide; facts/obligations only on commit.
import { fail } from './errors.js';
import { captureEvidence } from './evidence.js';
import { checkPrepared, verifyOutputs } from './artifacts.js';
import { stepPath } from './timeline.js';
import { activeGrant, matchGrant } from './delegations.js';
import { getParticipationMode, participationView, classifyDecisionPoint } from './decision-points.js';
import { pathKey, projectPathsForDecision, relativePath } from './paths.js';
import { inspectOperation, pathRisk } from '../domains/code/operations.js';
import {
  DECISION_STATUS,
  assertCurrentLedger,
  migrationTarget,
  OPEN_DECISION_STATUSES,
  assertText,
  cardHash,
  recommendedOptionId,
  normalizeDecisionInput,
  toPosix,
} from './schema.js';
import { mutateLedger, readLedger } from './ledger.js';
import { assertCanPlan, evaluateGate, evaluatePolicy, maxRisk, openDecisionsInScope } from './policy.js';
import {
  newAuditId,
  newFactId,
  newObligationId,
  newRequestId,
  nextDecisionId,
  nowIso,
} from './ids.js';

export function getScope(ledger, scopeId) {
  const scope = ledger.scopes.find((item) => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  if (scope.status !== 'active') fail('NO_ACTIVE_SCOPE', `scope ${scopeId} 不是 active`);
  return scope;
}

export function audit(ledger, action, target, reason = null, actor = { host: 'cli', agentId: null }) {
  ledger.audit.push({
    id: newAuditId(ledger.audit),
    at: nowIso(),
    actor,
    action,
    target,
    reason,
  });
}

export function applyChanges(ledger, decision, changes) {
  decision.commitRevision = ledger.revision + 1;
  if (decision.dependsOn?.some(id => !ledger.decisions.some(d => d.id === id && d.status === 'committed'))) {
    fail('DEPENDENCY_CHANGED', '提案依赖的决定已撤回，请重新提案');
  }
  for (const change of changes) {
    const active = ledger.facts.find(
      (fact) => fact.status === 'active' && fact.entity === change.entity && fact.key === change.key,
    );
    if (active) {
      if (active.value !== change.from) {
        fail('STALE_FACT', `事实 ${change.entity}/${change.key} 当前是 ${active.value}，不是选项假设的 ${change.from}`, {
          factId: active.id,
          expected: change.from,
          actual: active.value,
        });
      }
      active.status = 'superseded';
    }
    ledger.facts.push({
      id: newFactId(ledger.facts),
      previousFactId: active?.id ?? null,
      entity: change.entity,
      key: change.key,
      value: change.to,
      sourceDecision: decision.id,
      evidenceId: change.evidenceId ?? null,
      status: 'active',
      updatedAt: nowIso(),
    });
  }
}

export function applyObligations(ledger, decision, obligations) {
  for (const obligation of obligations) {
    ledger.obligations.push({
      id: newObligationId(ledger.obligations),
      text: obligation.text,
      status: 'open',
      due: obligation.due ?? null,
      sourceDecision: decision.id,
      createdAt: nowIso(),
    });
  }
}

function commitRecommendation(ledger, decision, grant) {
  const option = decision.options.find(o => o.id === decision.recommendedOptionId);
  const at = nowIso();
  const context = { policyVersion: 1, delegationId: grant.delegationId, settings: ledger.settings };
  const request = {
    id: newRequestId(ledger.requests), projectId: ledger.project.id, scopeId: decision.scopeId,
    decisionId: decision.id, origin: 'policy', delegationId: grant.delegationId, confirmedBy: null,
    status: 'consumed', expectedRevision: ledger.revision + 1, createdAt: at, consumedAt: at,
    displayedAt: null, expiresAt: grant.expiresAt, answer: option.id, usedDraft: false, draft: null,
    context, contentHash: cardHash(ledger.project.id, context, decision),
  };
  applyChanges(ledger, decision, option.changes);
  decision.chosen = {
    optionId: option.id, label: option.label, source: 'recommended',
    customText: null, changes: option.changes, at,
  };
  decision.requestId = request.id;
  decision.resolvedBy = 'policy';
  decision.delegationId = grant.delegationId;
  decision.status = 'committed';
  decision.committedAt = at;
  ledger.requests.push(request);
  audit(ledger, 'auto-choice', decision.id, grant.delegationId, { host: 'core', origin: 'policy', agentId: null });
  return request;
}

export function inputDecisions(ledger, paths, evidence, explicit = []) {
  if (!Array.isArray(explicit) || explicit.length > 64 ||
      explicit.some(id => !ledger.decisions.some(d => d.id === id && d.status === 'committed'))) {
    fail('INVALID_INPUT', 'dependsOn 需要已生效的决策编号数组');
  }
  const ids = new Set(explicit);
  const inputs = new Set([...paths, ...evidence.filter(e => e.uri).map(e => relativePath(e.uri))].map(pathKey));
  for (const d of ledger.decisions) {
    if (d.status === 'committed' && d.chosen?.changes?.length && d.paths?.some(p => inputs.has(pathKey(p)))) {
      ids.add(d.id);
    }
  }
  return [...ids];
}

// This path is also used for an authenticated, read-only creation preview.
// The commit repeats file capture and grant matching under the project lock.
export async function prepareDecision(root, ledger, normalized) {
  getScope(ledger, normalized.scopeId);
  assertCanPlan(ledger, normalized.scopeId);
  const paths = await projectPathsForDecision(root, normalized.paths);
  if (normalized.evidence.some(e => e.kind === 'statement') &&
      (paths.length || !['content', 'other', 'scope', 'architecture'].includes(normalized.kind))) {
    fail('INVALID_INPUT', '对话摘录只能用于无文件目标的讨论');
  }
  const evidence = await captureEvidence(root, normalized.evidence, normalized.options);
  const riskHint = paths.reduce((risk, path) => maxRisk(risk, pathRisk(path)), normalized.risk ?? 'low');
  const policy = evaluatePolicy({ kind: normalized.kind, risk: riskHint });
  const risk = policy.risk;
  const now = nowIso();
  const decision = {
    id: nextDecisionId(ledger.decisions),
    scopeId: normalized.scopeId,
    title: normalized.title,
    question: normalized.question,
    kind: normalized.kind,
    risk,
    action: policy.action,
    status: DECISION_STATUS.PROPOSED,
    options: normalized.options,
    recommendedOptionId: recommendedOptionId(normalized.options),
    resolvedBy: null,
    draft: null,
    chosen: null,
    evidence,
    paths,
    dependsOn: inputDecisions(ledger, paths, evidence, normalized.dependsOn),
    requestId: null,
    actor: { host: 'core', agentId: null, origin: 'proposal' },
    createdAt: now,
    askedAt: null,
    committedAt: null,
  };
  const automation = matchGrant(ledger, decision);
  decision.routing = { mode: getParticipationMode(ledger, decision.scopeId),
    level: classifyDecisionPoint(decision).level, reason: automation.applied ? 'DELEGATED' : automation.reason };
  return { decision, automation, policy };
}

export async function planDecision(root, input, { expectedHash, validatePreview } = {}) {
  const normalized = normalizeDecisionInput(input);
  const mutation = await mutateLedger(root, async (ledger) => {
    if (expectedHash !== undefined && ledger.integrity.ledgerHash !== expectedHash) fail('REQUEST_CHANGED', '项目已变化');
    const { decision, automation, policy } = await prepareDecision(root, ledger, normalized);
    if (validatePreview) validatePreview(decision, automation);
    ledger.decisions.push(decision);
    audit(ledger, 'plan', decision.id, null, decision.actor);
    const request = automation.applied ? commitRecommendation(ledger, decision, automation) : null;
    return { decision, policy, automation, request };
  }, { expectedRevision: input.expectedRevision });
  return { ...mutation.result, revision: mutation.ledger.revision };
}

export async function getDecision(root, id) {
  const ledger = await readLedger(root);
  const decision = ledger.decisions.find(d => d.id === id);
  if (!decision) fail('DECISION_NOT_FOUND', `找不到决策 ${id}`);
  return {
    revision: ledger.revision, schemaVersion: ledger.schemaVersion,
    decision,
    requests: ledger.requests.filter(r => r.decisionId === id),
    facts: ledger.facts.filter(f => f.sourceDecision === id),
    obligations: ledger.obligations.filter(o => o.sourceDecision === id),
    artifacts: ledger.artifacts.filter(a => a.decisionId === id),
    transactions: ledger.transactions.filter(tx => tx.decisionIds?.includes(id) || tx.forkId === id),
    audit: ledger.audit.filter(row => row.target === id),
  };
}

export async function factHistory(root, { entity, key } = {}) {
  entity = assertText(entity, 'entity', { max: 80 });
  key = assertText(key, 'key', { max: 80 });
  const ledger = await readLedger(root);
  const decisions = new Map(ledger.decisions.map(d => [d.id, d]));
  const facts = ledger.facts.filter(f => f.entity === entity && f.key === key).map(f => {
    const decision = decisions.get(f.sourceDecision);
    return {
      ...f, title: decision.title,
      recommendedOptionId: recommendedOptionId(decision.options),
      chosen: decision.chosen,
      resolvedBy: decision.resolvedBy ?? 'legacy',
    };
  });
  return { revision: ledger.revision, entity, key, facts };
}

export function listDecisionsFromLedger(ledger, { scopeId = null, status = null } = {}) {
  return ledger.decisions
    .filter((decision) => (scopeId ? decision.scopeId === scopeId : true))
    .filter((decision) => (status ? decision.status === status : true))
    .map((decision) => ({
      id: decision.id,
      scopeId: decision.scopeId,
      title: decision.title,
      kind: decision.kind,
      risk: decision.risk,
      status: decision.status,
      chosen: decision.chosen,
      recommendedOptionId: recommendedOptionId(decision.options),
      resolvedBy: decision.resolvedBy ?? (decision.chosen ? 'legacy' : null),
      requestId: decision.requestId,
      createdAt: decision.createdAt,
      committedAt: decision.committedAt,
    }));
}

export async function listDecisions(root, options = {}) {
  return listDecisionsFromLedger(await readLedger(root), options);
}

export function statusFromLedger(ledger, { scopeId = 'default' } = {}) {
  const migrationRequired = ledger.schemaVersion !== migrationTarget(ledger);
  const scope = ledger.scopes.find((item) => item.id === scopeId) ?? null;
  const pending = openDecisionsInScope(ledger, scopeId);
  const facts = ledger.facts.filter((fact) => fact.status === 'active');
  const obligations = ledger.obligations.filter((obligation) => obligation.status === 'open');
  return {
    project: ledger.project,
    schemaVersion: ledger.schemaVersion,
    migrationRequired,
    auto: migrationRequired ? null : activeGrant(ledger, scopeId),
    participation: migrationRequired ? null : participationView(ledger, scopeId),
    scope,
    scopes: ledger.scopes,
    revision: ledger.revision,
    pending: pending.map((decision) => ({
      id: decision.id,
      title: decision.title,
      status: decision.status,
      risk: decision.risk,
    })),
    outputs: ledger.decisions.filter(d => d.status === 'committed' && d.chosen?.changes?.length && d.paths?.length)
      .map(d => {
        const a = ledger.artifacts.find(item => item.decisionId === d.id && item.status !== 'aborted');
        return { decisionId: d.id, operationId: a?.id ?? null, status: a?.status ?? (d.importedVersion ? 'legacy' : 'missing'),
          failedChecks: a?.results?.some(c => c.failed) ?? false };
      }),
    counts: {
      decisions: ledger.decisions.length,
      pending: pending.length,
      committed: ledger.decisions.filter((decision) => decision.status === DECISION_STATUS.COMMITTED).length,
      facts: facts.length,
      obligations: obligations.length,
    },
    next: pending[0] ?? null,
    policy: ledger.settings.policy,
    root: toPosix(ledger.project.root),
  };
}

export async function getStatus(root, options = {}) {
  return statusFromLedger(await readLedger(root), options);
}

export async function verifyDecision(root, id) {
  const { decision, revision, artifacts } = await getDecision(root, id);
  const result = await verifyOutputs(root, decision, artifacts.find(a => a.status !== 'aborted'));
  return { revision, decisionId: id, ...result };
}

export async function gateProject(root, { scopeId = 'default', tool = null, path = null, paths, operationId } = {}, options = {}) {
  const ledger = options.ledger ?? await readLedger(root);
  assertCurrentLedger(ledger);
  let operation;
  try {
    operation = await inspectOperation(root, { tool, path, paths });
  } catch (error) {
    if (error.code !== 'UNSAFE_PATH') throw error;
    return { allowed: false, code: 'UNSAFE_PATH', risk: 'critical', action: 'gate', message: error.message,
      revision: ledger.revision, decisionIds: [], advisoryDecisionIds: [], coverage: 'local-check' };
  }
  const verdict = evaluateGate({ ledger, scopeId, tool, path, operation, observe: options.observe });
  if (operationId == null || (!verdict.allowed && verdict.code !== 'ARTIFACT_REQUIRED')) return verdict;
  const artifact = ledger.artifacts.find(a => a.id === operationId && a.status === 'prepared');
  const observedPatch = tool === 'patch' && typeof options.observe === 'function' && !operation.destructive;
  const match = (tool === 'write' || observedPatch) && artifact && artifact.scopeId === scopeId &&
    verdict.decisionIds.length === 1 && verdict.decisionIds[0] === artifact.decisionId &&
    (artifact.steps
      ? operation.paths.length === 1 && pathKey(operation.paths[0]) === pathKey(stepPath(artifact))
      : artifact.files.length === operation.paths.length &&
        artifact.files.every(f => operation.paths.some(p => pathKey(p) === pathKey(f.path))));
  try {
    if (!match) fail('OPERATION_MISMATCH', '操作、范围或目标文件与当前步骤或整组写前登记不一致');
    await checkPrepared(root, ledger, artifact);
    return { ...verdict, allowed: true, code: 'OK', message: '写前快照与声明匹配，仅供宿主检查', operationId };
  } catch (error) {
    if (!error.code) throw error;
    return { ...verdict, allowed: false, code: error.code, message: error.message };
  }
}

// Re-export for callers that want the raw statuses without importing schema.
export { OPEN_DECISION_STATUSES };
