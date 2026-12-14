// Risk classification and the Phase 0 gate. No I/O.
import { fail } from './errors.js';
import {
  DECISION_STATUS,
  OPEN_DECISION_STATUSES,
  RISKS,
} from './schema.js';

const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 });

const BASE_RISK = Object.freeze({
  destructive: 'critical',
  data: 'high',
  api: 'high',
  ops: 'high',
  architecture: 'medium',
  dependency: 'medium',
  scope: 'medium',
  content: 'medium',
  other: 'medium',
});

export function riskRank(risk) {
  if (!RISKS.includes(risk)) fail('INVALID_INPUT', `未知 risk：${risk}`);
  return RISK_RANK[risk];
}

export function maxRisk(left, right) {
  return riskRank(left) >= riskRank(right) ? left : right;
}

/**
 * The engine classifies; a model-provided risk hint can only raise it.
 */
export function classifyRisk({ kind = 'other', risk = null } = {}) {
  const base = BASE_RISK[kind] ?? 'medium';
  if (risk === null || risk === undefined) return base;
  if (!RISKS.includes(risk)) fail('INVALID_INPUT', `risk 必须是 ${RISKS.join('/')}`);
  return maxRisk(base, risk);
}

export function actionForRisk(risk) {
  switch (risk) {
    case 'critical':
    case 'high':
      return 'gate';
    case 'medium':
      return 'ask';
    case 'low':
      return 'log';
    default:
      fail('INVALID_INPUT', `未知 risk：${risk}`);
  }
}

export function evaluatePolicy(decision) {
  const risk = classifyRisk({ kind: decision.kind, risk: decision.risk });
  return {
    risk,
    action: actionForRisk(risk),
    reason: `kind=${decision.kind} 的默认风险为 ${BASE_RISK[decision.kind] ?? 'medium'}，最终风险 ${risk}`,
  };
}

export function openDecisionsInScope(ledger, scopeId) {
  return ledger.decisions.filter(
    (decision) => decision.scopeId === scopeId && OPEN_DECISION_STATUSES.includes(decision.status),
  );
}

export function countOpenDecisions(ledger, scopeId) {
  return openDecisionsInScope(ledger, scopeId).length;
}

/**
 * Phase 0 gate: a scope with any proposed/asked/answered decision is blocked.
 * Tool/path inspection belongs to Phase 1 host hooks; the CLI passes them through
 * only for forward compatibility.
 */
export function evaluateGate({ ledger, scopeId = 'default', tool = null, path = null } = {}) {
  const scope = ledger.scopes.find((item) => item.id === scopeId);
  if (!scope) {
    fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  }
  if (scope.status !== 'active') {
    return { allowed: false, code: 'NO_ACTIVE_SCOPE', message: `scope ${scopeId} 不是 active`, decisionIds: [] };
  }
  const pending = openDecisionsInScope(ledger, scopeId);
  const blocking = pending.filter((decision) => (decision.action ?? 'gate') === 'gate');
  const advisory = pending.filter((decision) => decision.action === 'ask');
  if (blocking.length === 0) {
    return {
      allowed: true,
      code: 'OK',
      message: advisory.length
        ? `没有 gate 级决策；另有 ${advisory.length} 个建议拍板：${advisory.map((item) => item.id).join('、')}`
        : '没有待拍板决策',
      decisionIds: [],
      advisoryDecisionIds: advisory.map((item) => item.id),
      tool,
      path,
    };
  }
  return {
    allowed: false,
    code: 'PENDING_DECISIONS',
    message: `还有 ${blocking.length} 个 gate 级决策没拍板：${blocking.map((item) => item.id).join('、')}。先让作者选择，再继续。`,
    decisionIds: blocking.map((item) => item.id),
    advisoryDecisionIds: advisory.map((item) => item.id),
    tool,
    path,
  };
}

export function assertCanPlan(ledger, scopeId) {
  const scope = ledger.scopes.find((item) => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  if (scope.status !== 'active') fail('NO_ACTIVE_SCOPE', `scope ${scopeId} 不是 active`);
  const open = openDecisionsInScope(ledger, scopeId);
  const max = ledger.settings.maxQuestionsPerTask;
  if (open.length >= max) {
    fail('DECISION_BUDGET_EXCEEDED', `scope ${scopeId} 已有 ${open.length} 个待拍板决策（上限 ${max}）；先处理一个再继续`);
  }
  if (open.some((decision) => decision.status === DECISION_STATUS.ASKED)) {
    fail('ONE_AT_A_TIME', `scope ${scopeId} 已有一个 asked 决策；一次只问一个`);
  }
  return true;
}
