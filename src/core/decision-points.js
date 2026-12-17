// Decision-point design: classify which recorded choices affect the outcome,
// and decide which of them are handed to the user or may be auto-resolved.
// This module has no I/O outside the single setParticipationMode mutation.
import { fail } from './errors.js';
import { mutateLedger } from './ledger.js';
import { newAuditId, nowIso } from './ids.js';
import { OPEN_DECISION_STATUSES, PARTICIPATION_MODES } from './schema.js';
import { assessProposal } from './discovery.js';
import { DECISION_CONFIRMERS } from './timeline.js';

export const PARTICIPATION_LABELS = Object.freeze({
  auto: '全自动（授权内）',
  critical: '关键处询问',
  every: '逐项确认',
});

export const PARTICIPATION_DESCRIPTIONS = Object.freeze({
  auto: '授权范围内的决策点可自动采用推荐；高风险和授权外选择仍交给你。',
  critical: '只在授权内自动处理可识别的局部常规选择。重大或影响不明的提案交给你。',
  every: '每个已登记决策都由你确认。支持的写入工具会暂停影响不明的改动。未接入的工具和未公开的选择无法自动拦截。',
});

export const DECISION_POINT_LABELS = Object.freeze({
  critical: '关键决策点',
  material: '重要取舍点',
  routine: '常规决策点',
});

export function getParticipationMode(ledger, scopeId = 'default') {
  const mode = ledger.participation?.modeByScope?.[scopeId];
  return PARTICIPATION_MODES.includes(mode) ? mode : (ledger.schemaVersion >= 4 ? 'every' : 'auto');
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
  const { reasons, fields } = assessProposal(decision);
  let level = reasons.length ? 'material' : 'routine';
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
    if (level === 'routine') reasons.push(fields.length
      ? '仅涉及单个文本目标的局部表达或排版（' + fields[0] + '）'
      : '仅涉及保留现有结果，没有额外承诺');
  }
  return {
    level,
    label: DECISION_POINT_LABELS[level],
    reasons,
    affectsOutcome: fields.length > 0 || level !== 'routine',
  };
}

const why = {
  NO_ACTIVE_GRANT: '没有可用的自动授权，授权可能已撤销、到期或用完。',
  OUT_OF_SCOPE: '风险等级或决策类型超出授权范围。',
  TARGET_MISMATCH: '目标文件与授权范围不同。', HUMAN_OVERRIDE: '你已在分支中改选，旧授权不能覆盖。',
  RECOMMENDATION_REQUIRED: '缺少唯一推荐或推荐理由。', CHANGE_MISMATCH: '事实变化或后续承诺超出授权。',
  STALE_FACT: '原有事实已变化，需要重新核对。', FORK: '这是从旧路线发起的改选，等待你重新决定。',
  PENDING_DECISIONS: '有其他待确认选择涉及同一目标。', ARTIFACT_REQUIRED: '相关文件需要先完成快照核验。',
};

export function handoffView(ledger, decision) {
  const { status, resolvedBy, routing } = decision;
  const row = (to, label, reason, waiting = false) => ({ to, label, waiting, reason });
  if (status === 'cancelled') return row('history', '已取消', '该提案已取消，没有采用候选。');
  if (status === 'superseded') return row('history', '原路线已撤回', '保留当时的选择和依据，已退出当前路线。');
  if (OPEN_DECISION_STATUSES.includes(status)) {
    const rule = routing?.reason;
    const detail = rule === 'MODE_EVERY' || rule === 'MODE_CRITICAL'
      ? '提出时的「' + PARTICIPATION_LABELS[routing.mode] + '」要求你选择。'
      : why[rule] ?? '该选择没有自动通过，正在等待你的确认。';
    return row('user', status === 'answered' ? '草稿待确认' : '交给你决定',
      detail + (decision.draft ? ' 请核对已有草稿，选择另一候选将不采用草稿。' : ''), true);
  }
  if (resolvedBy === 'policy') return row('auto', '已在授权内自动决定',
    '按照当时的授权 ' + (decision.delegationId ?? '') + ' 采用推荐方案。');
  if (resolvedBy === 'human') return row('user', '已由你决定', '已确认，候选和依据保留在决策树中。');
  return row('history', '历史记录', '早期记录缺少可验证的确认来源。');
}

/** User-only: switch how future decision points are handed to the user. */
export async function setParticipationMode(root, { scopeId = 'default', mode, expectedRevision, expectedHash }, confirmedBy) {
  if (!PARTICIPATION_MODES.includes(mode)) {
    fail('INVALID_INPUT', `参与方式必须是 ${PARTICIPATION_MODES.join('/')}`);
  }
  if (!DECISION_CONFIRMERS.includes(confirmedBy) || !Number.isSafeInteger(expectedRevision)) fail('INVALID_INPUT', '不支持的参与方式确认通道');
  const { ledger, result } = await mutateLedger(root, draft => {
    if (expectedHash !== undefined && draft.integrity.ledgerHash !== expectedHash) fail('REVISION_CONFLICT', '账本已变化');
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
