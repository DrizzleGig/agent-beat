// Risk classification and the Phase 0 gate. No I/O.
import { reviewEdits } from './edit-review.js';
import { stepEditProblem } from './steps.js';
import { getParticipationMode } from './decision-points.js';
import { fail } from './errors.js';
import { pathKey } from './paths.js';
import { describeOperation, pathRisk } from '../domains/code/operations.js';
import {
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

// Match path segments without interpreting user globs as regular expressions.
function matches(pattern, path) {
  const parts = pathKey(pattern).split('/');
  const names = pathKey(path).split('/');
  const memo = new Map();
  function visit(i, j) {
    if (i === parts.length) return j === names.length;
    const key = i + ',' + j;
    if (memo.has(key)) return memo.get(key);
    let result;
    if (parts[i] === '**') {
      result = visit(i + 1, j) || (j < names.length && visit(i, j + 1));
    } else {
      result = j < names.length && matchName(parts[i], names[j]) && visit(i + 1, j + 1);
    }
    memo.set(key, result);
    return result;
  }
  return visit(0, 0);
}

function matchName(pattern, name) {
  let i = 0, j = 0, star = -1, fallback = 0;
  while (j < name.length) {
    if (pattern[i] === '*') {
      star = i++;
      fallback = j;
    } else if (pattern[i] === '?' || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++fallback;
    } else return false;
  }
  while (pattern[i] === '*') i++;
  return i === pattern.length;
}

// A statement may name a file, but it never grants permission to write it.
// Only bind a pending discussion to a named target in the same scope.
function mentionsTarget(decision, paths) {
  const text = pathKey([decision.title, decision.question, ...decision.evidence.map(e => e.quote)]
    .filter(Boolean).join('\n').replaceAll('\\', '/'));
  return paths.some(path => {
    const name = pathKey(path).split('/').at(-1);
    if (!name.includes('.')) return false;
    let start = 0;
    while ((start = text.indexOf(name, start)) >= 0) {
      const end = start + name.length;
      if (!/[\w.-]/.test(text[start - 1] ?? '') && !/^(?:[\w-]|\.\w)/.test(text.slice(end, end + 2))) return true;
      start = end;
    }
    return false;
  });
}

// Path checks always win. Only host adapters can provide an observation,
// never the arguments of a model-facing gate request.
export function evaluateGate(input) {
  const verdict = evaluatePaths(input);
  if (input.operation?.type !== 'write' || (!verdict.allowed && verdict.code !== 'ARTIFACT_REQUIRED')) return verdict;
  const { ledger, observe } = input;
  const mode = getParticipationMode(ledger, verdict.scopeId);
  if (!observe && (!verdict.allowed || mode === 'auto')) return verdict;
  const decision = verdict.decisionIds.length === 1
    ? ledger.decisions.find(d => d.id === verdict.decisionIds[0] && d.scopeId === verdict.scopeId) : null;
  if (!verdict.allowed && (!decision || ledger.artifacts.some(a =>
    a.decisionId === decision.id && a.status === 'recorded'))) return verdict;
  const steps = decision && ledger.artifacts.find(a => a.decisionId === decision.id && a.status === 'prepared' && a.steps);
  const edits = observe?.();
  if (steps) {
    const code = stepEditProblem(steps, edits);
    if (!code) return verdict;
    return { ...verdict, allowed: false, code, action: 'gate', message: code === 'ARTIFACT_DRIFT'
      ? '文件与上次登记不同，请先用 beat_compile 区分待登记步骤和外部修改。'
      : '仅允许按顺序落实下一项已选变化，请先用 beat_compile 核对进度。' };
  }
  const signals = reviewEdits(edits, { mode, decision });
  if (!signals.length) return verdict;
  return { ...verdict, allowed: false, code: 'DECISION_REQUIRED', action: 'ask', signals,
    message: '写入已暂停。' + signals.map(s => s.label).join('、') + '。请用 beat_plan 提交取舍和目标，或仅应用已选方案的 from → to 差分。' };
}

function evaluatePaths({ ledger, scopeId = 'default', tool = null, path = null, paths, operation }) {
  const scope = ledger.scopes.find(item => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在 ${scopeId}`);
  const op = operation ?? describeOperation({ tool, path, paths });
  const info = {
    revision: ledger.revision, tool, path, paths: op.paths, scopeId,
    coverage: 'local-check', advisoryDecisionIds: [],
  };
  const result = (code, message, risk, decisionIds = [], action = actionForRisk(risk)) =>
    ({ ...info, allowed: code === 'OK', code, message, risk, action, decisionIds });
  if (scope.status !== 'active') return result('NO_ACTIVE_SCOPE', '范围未激活', 'high');
  if (op.type === 'read') return result('OK', '只读操作', 'low', [], 'auto');
  if (ledger.settings?.quarantined || ledger.transactions?.some(t => !['committed', 'reverted'].includes(t.status))) {
    return result('PROJECT_QUARANTINED', '项目有未完成的恢复操作', 'critical');
  }
  if (op.type === 'external') return result('IRREVERSIBLE_REQUIRES_CONFIRM', '外部操作必须独立确认', 'critical');
  if (op.type === 'unknown') return result('UNSUPPORTED_TOOL', '无法核验该工具的完整影响范围', 'high');

  const globs = ledger.settings?.protectedGlobs ?? ['**/*'];
  const protectedWrite = op.paths.some(file => globs.some(glob => matches(glob, file)));
  const touched = new Set(op.paths.map(pathKey));
  const overlaps = d => d.paths?.some(file => touched.has(pathKey(file)));
  const pending = ledger.decisions.filter(d => {
    if (!OPEN_DECISION_STATUSES.includes(d.status)) return false;
    if (op.type === 'summary') return d.scopeId === scopeId;
    if (d.paths?.length) return overlaps(d);
    if (d.evidence?.some(e => e.kind === 'statement')) {
      return d.scopeId === scopeId && mentionsTarget(d, op.paths);
    }
    return protectedWrite;
  });
  // Once a decision is pending, a mode switch cannot silently release its related writes.
  const blocking = pending.filter(d => ledger.schemaVersion >= 4 || (d.action ?? 'gate') === 'gate');
  info.advisoryDecisionIds = pending.filter(d => !blocking.includes(d)).map(d => d.id);
  const risk = op.paths.reduce((level, file) => maxRisk(level, pathRisk(file)), op.destructive ? 'critical' : 'low');
  if (blocking.length) {
    const incomplete = blocking.some(d => d.draft?.customText && !d.draft.changes.length);
    const code = incomplete ? 'PENDING_STRUCTURED_CHANGES' : 'PENDING_DECISIONS';
    return result(code, incomplete ? '自定原文尚缺结构化差分' : '目标仍有未确认的决定',
      blocking.reduce((level, d) => maxRisk(level, d.risk ?? 'high'), risk), blocking.map(d => d.id));
  }
  if (op.destructive || risk === 'critical') return result('DECISION_REQUIRED', '破坏性或敏感目标缺少单独授权', 'critical');
  if (op.createConflict) return result('CREATE_CONFLICT', '目标已存在，请先读取原文件并提交更新差分', 'critical');
  const staged = ledger.artifacts?.filter(a => a.status === 'prepared' && a.files.some(f => touched.has(pathKey(f.path))));
  if (staged?.length) {
    return result('ARTIFACT_REQUIRED', '目标已有写前登记，请核对操作编号', 'high', staged.map(a => a.decisionId));
  }
  const committed = ledger.decisions.filter(d => d.status === 'committed' && overlaps(d))
    .sort((a, b) => (a.commitRevision ?? 0) - (b.commitRevision ?? 0));
  const byPath = new Map();
  for (const d of committed) for (const file of d.paths) {
    if (touched.has(pathKey(file))) byPath.set(pathKey(file), d);
  }
  const kept = [...new Set(byPath.values())].filter(d =>
    d.options.some(o => o.id === d.chosen?.optionId && o.statusQuo));
  if (kept.length) return result('DECISION_REQUIRED', '已选择保持现状，修改该目标需要新的选择',
    risk, kept.map(d => d.id));
  // Tool authorization includes the first execution of a human or policy
  // choice. Proposal evaluation (no operation) only checks delegation rules.
  if (operation && !op.destructive && ledger.schemaVersion >= 4) {
    const untracked = [...new Set(byPath.values())].filter(d => !d.importedVersion &&
      d.chosen?.changes?.length && !ledger.artifacts.some(a => a.decisionId === d.id && a.status !== 'aborted'));
    if (untracked.length) return result('ARTIFACT_REQUIRED', '需要绑定决定并保存写入前的文件版本',
      risk, untracked.map(d => d.id));
  }
  const related = committed.filter(d => d.action === 'gate');
  if (related.length) {
    const latest = related.at(-1);
    const approved = latest.resolvedBy === 'human' && latest.chosen?.changes?.length;
    return result(approved ? 'ARTIFACT_REQUIRED' : 'DECISION_REQUIRED',
      approved ? '决定已确认，仍需写前快照和操作绑定' : '该历史选择未授权此写入', 'high', [latest.id]);
  }
  if (risk === 'high') return result('DECISION_REQUIRED', '高风险目标缺少授权', risk);
  return result('OK', info.advisoryDecisionIds.length ? '有建议确认的决定' : '未命中阻断条件',
    risk, [], op.format && risk === 'low' ? 'auto' : actionForRisk(risk));
}

export function assertCanPlan(ledger, scopeId) {
  const scope = ledger.scopes.find((item) => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  if (scope.status !== 'active') fail('NO_ACTIVE_SCOPE', `scope ${scopeId} 不是 active`);
  const open = openDecisionsInScope(ledger, scopeId);
  if (open.length) {
    fail('ONE_AT_A_TIME', `范围 ${scopeId} 尚有未决问题 ${open[0].id}`, {
      scopeId, decisionId: open[0].id, status: open[0].status,
    });
  }
  return true;
}
