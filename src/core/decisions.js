// Decision lifecycle: plan -> next -> decide; facts/obligations only on commit.
import { fail } from './errors.js';
import {
  DECISION_STATUS,
  OPEN_DECISION_STATUSES,
  REQUEST_ORIGINS,
  cloneJson,
  normalizeChanges,
  normalizeDecisionInput,
  toPosix,
} from './schema.js';
import { mutateLedger, readLedger } from './ledger.js';
import { assertCanPlan, evaluateGate, evaluatePolicy, openDecisionsInScope } from './policy.js';
import {
  newAuditId,
  newFactId,
  newObligationId,
  newRequestId,
  nextDecisionId,
  nowIso,
} from './ids.js';

function getScope(ledger, scopeId) {
  const scope = ledger.scopes.find((item) => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  if (scope.status !== 'active') fail('NO_ACTIVE_SCOPE', `scope ${scopeId} 不是 active`);
  return scope;
}

function audit(ledger, action, target, reason = null, actor = { host: 'cli', agentId: null }) {
  ledger.audit.push({
    id: newAuditId(ledger.audit),
    at: nowIso(),
    actor,
    action,
    target,
    reason,
  });
}

function applyChanges(ledger, decision, changes) {
  for (const change of changes) {
    const active = ledger.facts.find(
      (fact) => fact.status === 'active' && fact.entity === change.entity && fact.key === change.key,
    );
    if (active) {
      if (String(active.value) !== String(change.from)) {
        fail('STALE_FACT', `事实 ${change.entity}/${change.key} 当前是 ${active.value}，不是选项假设的 ${change.from}`, {
          factId: active.id,
          expected: change.from,
          actual: active.value,
        });
      }
      active.value = change.to;
      active.sourceDecision = decision.id;
      active.evidenceId = change.evidenceId ?? null;
      active.updatedAt = nowIso();
    } else {
      ledger.facts.push({
        id: newFactId(ledger.facts),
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
}

function applyObligations(ledger, decision, obligations) {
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

export async function planDecision(root, input) {
  const normalized = normalizeDecisionInput(input);
  const mutation = await mutateLedger(root, (ledger) => {
    getScope(ledger, normalized.scopeId);
    assertCanPlan(ledger, normalized.scopeId);
    const policy = evaluatePolicy({ kind: normalized.kind, risk: normalized.risk });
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
      chosen: null,
      evidence: normalized.evidence,
      requestId: null,
      actor: input.actor ?? { host: 'cli', agentId: null, origin: 'author' },
      createdAt: now,
      askedAt: null,
      committedAt: null,
    };
    ledger.decisions.push(decision);
    audit(ledger, 'plan', decision.id, null, decision.actor);
    return { decision, policy };
  });
  return mutation.result;
}

export async function nextDecision(root, { scopeId = 'default' } = {}) {
  const current = await readLedger(root);
  getScope(current, scopeId);
  const proposed = current.decisions.find(
    (decision) => decision.scopeId === scopeId && decision.status === DECISION_STATUS.PROPOSED,
  );
  const asked = current.decisions.find(
    (decision) => decision.scopeId === scopeId && decision.status === DECISION_STATUS.ASKED,
  );
  if (!proposed && asked) {
    return { decision: cloneJson(asked), alreadyAsked: true };
  }
  if (!proposed) {
    return { decision: null, alreadyAsked: false };
  }
  const mutation = await mutateLedger(root, (ledger) => {
    const decision = ledger.decisions.find(
      (item) => item.id === proposed.id && item.status === DECISION_STATUS.PROPOSED,
    );
    if (!decision) return { decision: null, alreadyAsked: false };
    decision.status = DECISION_STATUS.ASKED;
    decision.askedAt = nowIso();
    audit(ledger, 'ask', decision.id, null, decision.actor);
    return { decision: cloneJson(decision), alreadyAsked: false };
  });
  return mutation.result;
}

export async function decideDecision(root, {
  id,
  optionId = null,
  customText = null,
  changes = null,
  source = 'author',
  confirmRelayed = false,
  chosenSource = null,
  host = 'cli',
  actorId = null,
  reason = null,
} = {}) {
  if (!REQUEST_ORIGINS.includes(source)) {
    fail('INVALID_INPUT', `source 必须是 ${REQUEST_ORIGINS.join('/')}`);
  }
  if (source === 'model-relayed' && confirmRelayed !== true) {
    fail('RELAYED_CONFIRMATION_REQUIRED', 'model-relayed 来源必须显式确认（confirmRelayed）后才能 commit');
  }
  if (!optionId && !customText) fail('INVALID_INPUT', '必须提供 optionId 或 customText');
  if (optionId && customText) fail('INVALID_INPUT', 'optionId 与 customText 只能二选一');

  const mutation = await mutateLedger(root, (ledger) => {
    const decision = ledger.decisions.find((item) => item.id === id);
    if (!decision) fail('DECISION_NOT_FOUND', `找不到决策：${id}`);
    if (decision.status === DECISION_STATUS.COMMITTED) fail('ALREADY_COMMITTED', `决策 ${id} 已经拍板`);
    if ([DECISION_STATUS.SUPERSEDED, DECISION_STATUS.CANCELLED].includes(decision.status)) {
      fail('DECISION_CLOSED', `决策 ${id} 已关闭（${decision.status}）`);
    }

    let chosen;
    let chosenChanges;
    let chosenObligations = [];
    if (optionId) {
      const option = decision.options.find((item) => item.id === optionId);
      if (!option) fail('OPTION_NOT_FOUND', `决策 ${id} 没有选项 ${optionId}`);
      chosenChanges = cloneJson(option.changes ?? []);
      chosenObligations = cloneJson(option.obligations ?? []);
      chosen = {
        optionId: option.id,
        label: option.label,
        source: chosenSource ?? 'proposed',
        customText: null,
        changes: chosenChanges,
        at: nowIso(),
      };
    } else {
      chosenChanges = normalizeChanges(changes);
      if (chosenChanges.length === 0) {
        fail('PENDING_STRUCTURED_CHANGES', '作者自定必须补结构化 changes；没有 changes 不能 commit');
      }
      chosen = {
        optionId: null,
        label: '作者自定',
        source: 'author-custom',
        customText: String(customText),
        changes: chosenChanges,
        at: nowIso(),
      };
    }

    applyChanges(ledger, decision, chosenChanges);
    applyObligations(ledger, decision, chosenObligations);

    const request = {
      id: newRequestId(ledger.requests),
      decisionId: decision.id,
      origin: source,
      host,
      actorId,
      prompt: decision.question,
      answer: optionId ?? String(customText),
      at: nowIso(),
    };
    ledger.requests.push(request);

    decision.status = DECISION_STATUS.COMMITTED;
    decision.chosen = chosen;
    decision.requestId = request.id;
    decision.committedAt = nowIso();
    decision.actor = { host, agentId: actorId, origin: source };
    audit(ledger, 'commit', decision.id, reason, { host, agentId: actorId });
    return { decision: cloneJson(decision), request: cloneJson(request) };
  });
  return mutation.result;
}

export async function listDecisions(root, { scopeId = null, status = null } = {}) {
  const ledger = await readLedger(root);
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
      requestId: decision.requestId,
      createdAt: decision.createdAt,
      committedAt: decision.committedAt,
    }));
}

export async function getStatus(root, { scopeId = 'default' } = {}) {
  const ledger = await readLedger(root);
  const scope = ledger.scopes.find((item) => item.id === scopeId) ?? null;
  const pending = openDecisionsInScope(ledger, scopeId);
  const facts = ledger.facts.filter((fact) => fact.status === 'active');
  const obligations = ledger.obligations.filter((obligation) => obligation.status === 'open');
  return {
    project: ledger.project,
    scope,
    scopes: ledger.scopes,
    revision: ledger.revision,
    pending: pending.map((decision) => ({
      id: decision.id,
      title: decision.title,
      status: decision.status,
      risk: decision.risk,
    })),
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

export async function gateProject(root, { scopeId = 'default', tool = null, path = null } = {}) {
  const ledger = await readLedger(root);
  return evaluateGate({ ledger, scopeId, tool, path });
}

// Re-export for callers that want the raw statuses without importing schema.
export { OPEN_DECISION_STATUSES };
