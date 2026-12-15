// Decision-point design: classify which recorded choices affect the outcome,
// and decide which of them are handed to the user or may be auto-resolved.
// This module has no I/O outside the single setParticipationMode mutation.
import { fail } from './errors.js';
import { mutateLedger } from './ledger.js';
import { newAuditId, nowIso } from './ids.js';
import { OPEN_DECISION_STATUSES, PARTICIPATION_MODES } from './schema.js';
import { LOCAL_CONFIRMERS } from './timeline.js';

export const PARTICIPATION_LABELS = Object.freeze({
  auto: '全自动（授权内）',
  critical: '关键处询问',
  every: '逐项确认',
});

export const PARTICIPATION_DESCRIPTIONS = Object.freeze({
  auto: '授权范围内的决策点可自动采用推荐；高风险和授权外选择仍交给你。',
  critical: '常规选择可在授权内自动处理；范围、路线、依赖和重要取舍交给你。',
  every: '每个会影响结果的决策点都交给你选择。',
});

export const DECISION_POINT_LABELS = Object.freeze({
  critical: '关键决策点',
  material: '重要取舍点',
  routine: '常规决策点',
});

export function getParticipationMode(ledger, scopeId = 'default') {
  const mode = ledger.participation?.modeByScope?.[scopeId];
  return PARTICIPATION_MODES.includes(mode) ? mode : 'auto';
}

export function participationView(ledger, scopeId = 'default') {
  const mode = getParticipationMode(ledger, scopeId);
  return {
    mode,
    label: PARTICIPATION_LABELS[mode],
    description: PARTICIPATION_DESCRIPTIONS[mode],
    modes: PARTICIPATION_MODES.map(id => ({
      id,
      label: PARTICIPATION_LABELS[id],
      description: PARTICIPATION_DESCRIPTIONS[id],
      active: id === mode,
    })),
  };
}

export function modeRequiresUser(mode, point) {
  if (mode === 'every') return true;
  if (mode === 'critical' && point.level !== 'routine') return true;
  return false;
}

// A decision point is a recorded fork whose choice can change the outcome.
// Classification is derived from the prompt/options/policy, never from a
// model-supplied importance flag.
export function classifyDecisionPoint(decision) {
  const reasons = [];
  let level = 'routine';
  if (['high', 'critical'].includes(decision.risk) || decision.action === 'gate') {
    level = 'critical';
    reasons.push(`风险等级 ${decision.risk}，需要单独确认`);
    if (decision.action === 'gate') reasons.push('这一选择会通过写入闸门影响实际产物');
  } else {
    if (['scope', 'architecture', 'dependency'].includes(decision.kind)) {
      level = 'material';
      if (decision.kind === 'scope') reasons.push('会改变任务范围');
      if (decision.kind === 'architecture') reasons.push('会决定实现路线');
      if (decision.kind === 'dependency') reasons.push('会改变依赖关系');
    }
    const changedOptions = (decision.options ?? []).filter(option => (option.changes?.length ?? 0) > 0).length;
    if (changedOptions > 1) {
      level = 'material';
      reasons.push('有多个方案会改变结果，需要权衡');
    }
    if ((decision.options ?? []).some(option => (option.obligations?.length ?? 0) > 0)) {
      level = 'material';
      reasons.push('选择会带来后续承诺或待办');
    }
    if (level === 'routine') reasons.push('没有命中范围、路线、依赖或重要风险条件，属于常规选择');
  }
  return {
    level,
    label: DECISION_POINT_LABELS[level],
    reasons,
    affectsOutcome: true,
  };
}

export function handoffView(ledger, decision) {
  const mode = getParticipationMode(ledger, decision.scopeId);
  const point = classifyDecisionPoint(decision);
  if (OPEN_DECISION_STATUSES.includes(decision.status)) {
    const byMode = modeRequiresUser(mode, point);
    return {
      to: 'user',
      label: '交给你决定',
      waiting: true,
      reason: byMode
        ? `当前参与方式「${PARTICIPATION_LABELS[mode]}」把这个${point.label}交给你。`
        : '这个决策点目前正在等待你决定；选择后会记录为人工选择。',
    };
  }
  if (decision.resolvedBy === 'policy') {
    return {
      to: 'auto',
      label: '已在授权内自动决定',
      waiting: false,
      reason: '按当时的授权范围自动采用了推荐方案；结果不满意时仍可在这里回看和改选。',
    };
  }
  if (decision.resolvedBy === 'human') {
    return {
      to: 'user',
      label: '已由你决定',
      waiting: false,
      reason: '这个决策点已经由你确认，原始选择与其他候选仍保留在决策树里。',
    };
  }
  return { to: 'history', label: '历史记录', waiting: false, reason: '这是只有记录、没有人工确认来源的历史节点。' };
}

/** User-only: switch how future decision points are handed to the user. */
export async function setParticipationMode(root, { scopeId = 'default', mode, expectedRevision }, confirmedBy = 'local-terminal') {
  if (!PARTICIPATION_MODES.includes(mode)) {
    fail('INVALID_INPUT', `参与方式必须是 ${PARTICIPATION_MODES.join('/')}`);
  }
  if (!LOCAL_CONFIRMERS.includes(confirmedBy)) fail('INVALID_INPUT', '不支持的参与方式确认通道');
  const { ledger, result } = await mutateLedger(root, draft => {
    const scope = draft.scopes.find(item => item.id === scopeId);
    if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
    if (scope.status !== 'active') fail('NO_ACTIVE_SCOPE', `scope ${scopeId} 不是 active`);
    const previous = getParticipationMode(draft, scopeId);
    if (previous === mode) return { scopeId, mode, previous, changed: false };
    draft.participation ??= { modeByScope: {} };
    draft.participation.modeByScope ??= {};
    draft.participation.modeByScope[scopeId] = mode;
    draft.participation.updatedAt = nowIso();
    draft.audit.push({
      id: newAuditId(draft.audit), at: nowIso(),
      actor: { host: confirmedBy, agentId: null },
      action: 'participation-mode', target: scopeId, reason: mode,
    });
    return { scopeId, mode, previous, changed: true };
  }, { expectedRevision });
  return { ...result, revision: ledger.revision };
}
