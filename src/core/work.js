// One scope, one validated snapshot. Labels describe the next check. They
// neither authorize a write nor infer anything about the host's conversation.
import { OPEN_DECISION_STATUSES } from './schema.js';
import { OPERATION, sameImage } from './timeline.js';

// For local human-facing surfaces only. No user paths, descriptions or
// unvalidated tokens in shell text. Recording rechecks files under lock.
export function recordCommand(output, revision) {
  if (output?.status !== 'prepared' || output.progress?.fileState !== 'awaiting-record' ||
      !/^d-[0-9]+$/.test(output.decisionId) || !OPERATION.test(output.operationId) ||
      typeof output.operationId !== 'string' || !Number.isSafeInteger(revision) || revision < 0) return null;
  return 'agent-beat artifact --id ' + output.decisionId + ' --operation ' + output.operationId +
    ' --phase record --expected-revision ' + revision;
}

export function coverageLabel(coverage) {
  if (!coverage) return '';
  const { located, selected, needsReview, checks } = coverage;
  return (needsReview ? '文件已登记，目标待核对' : '文件与依据已核对') +
    ' · 文本定位 ' + located + '/' + selected +
    (checks.length ? ' · 已通过 ' + checks.length + ' 项约定检查' : ' · 未设置额外检查');
}

function outputTask(output) {
  const { progress, status, problem, reviewPaths, failedChecks } = output;
  const task = (action, label, path) => ({ action, label, ...(path && { path }) });
  if (output.legacy) return null;
  if (progress?.fileState === 'conflict') {
    return task('resolve-conflict', '先核对外部修改，暂停分步写入', progress.conflictPaths[0]);
  }
  if (status === 'prepared' && progress) {
    const step = progress.completed + 1;
    const target = progress.fields[progress.completed]?.path;
    const prefix = '第 ' + step + ' / ' + progress.total + ' 项';
    if (progress.fileState === 'awaiting-record') return task('record-step', prefix + ' 已写入，先登记，勿重复写入', target);
    if (progress.fileState === 'current') return task('check-step', '核对' + prefix + ' 的写入条件', target);
  }
  if (status === 'prepared') return task('check-operation', '核对写前快照和实际文件，确认是否待登记');
  if (status === 'missing') return task('prepare-output', '核对目标文件和写前准备');
  if (failedChecks?.length || status === 'check-failed') return task('review-output', '核对未通过的产物检查');
  if (output.coverage?.needsReview) return task('review-output', '核对未定位的目标变化', output.paths?.[0]);
  // A later continuous registration explains the old file, but does not
  // retroactively verify it. Any unexplained sibling remains actionable.
  if (problem === 'ARTIFACT_DRIFT' && reviewPaths?.length === 0) return null;
  if (problem === 'ARTIFACT_DRIFT') return task('review-output', '核对文件与登记结果的差异', reviewPaths?.[0]);
  if (problem || status === 'unmatched') return task('review-output', '核对未验证的登记结果');
  return null;
}

export function workSummary(ledger, scopeId, outputs) {
  const byId = new Map(ledger.decisions.filter(d => d.scopeId === scopeId).map(d => [d.id, d]));
  const conflicts = [], receipts = [], choices = [], checks = [], operations = [], obligations = [];
  let latest = null;
  for (const d of byId.values()) {
    if (d.status === 'committed' && (!latest || (d.commitRevision ?? 0) >= (latest.commitRevision ?? 0))) latest = d;
    if (!OPEN_DECISION_STATUSES.includes(d.status)) continue;
    const draft = d.draft;
    const [action, label] = !draft ? ['choose', d.forkedFrom ? '确认改选方案' : '选择方案'] :
      draft.optionId || draft.changes?.length ? ['review-draft', '核对待确认草稿'] : ['complete-draft', '补齐草稿中的目标变化'];
    choices.push({ decisionId: d.id, action, label });
  }
  for (const output of outputs) {
    const decision = byId.get(output.decisionId);
    if (decision?.status !== 'committed') continue;
    const item = outputTask(output);
    if (!item) continue;
    const target = item.action === 'resolve-conflict' ? conflicts : item.action === 'record-step' ? receipts :
      item.action === 'review-output' ? checks : operations;
    target.push({ decisionId: decision.id, ...item });
  }
  for (const item of ledger.obligations) {
    if (item.status === 'open' && byId.get(item.sourceDecision)?.status === 'committed') {
      obligations.push({ decisionId: item.sourceDecision, obligationId: item.id, action: 'obligation', label: '查看开放待办' });
    }
  }
  return {
    latestId: latest?.id ?? null,
    counts: { decisions: choices.length, outputs: conflicts.length + receipts.length + checks.length + operations.length,
      obligations: obligations.length },
    items: [...conflicts, ...receipts, ...choices, ...checks, ...operations, ...obligations],
  };
}

// Derive cost only from a validated revert preview. A file written by several
// decisions already has one net entry here. Keep this view out of plan hashes.
export function fileEffect({ from, to }) {
  if (sameImage(from, to)) return 'unchanged';
  if (!to.existed) return 'remove';
  if (from.existed && from.hash === to.hash) return 'permissions';
  return 'restore';
}

export function revertImpact(plan) {
  const files = { restore: 0, remove: 0, permissions: 0, unchanged: 0 };
  for (const file of plan.files) files[fileEffect(file)]++;
  const successors = plan.decisions.length - 1;
  const scopes = new Set(plan.decisions.map(d => d.scopeId)).size;
  const facts = plan.facts.length, obligations = plan.obligations.length;
  const parts = ['将撤回 ' + plan.decisions.length + ' 个决定' + (successors ? '（含 ' + successors + ' 个后继）' : '')];
  if (scopes > 1) parts.push('涉及 ' + scopes + ' 个范围');
  if (files.restore) parts.push('恢复 ' + files.restore + ' 个文件');
  if (files.remove) parts.push('删除 ' + files.remove + ' 个新增文件');
  if (files.permissions) parts.push('仅恢复 ' + files.permissions + ' 个文件的权限');
  if (!files.restore && !files.remove && !files.permissions) parts.push('文件无变化');
  if (facts) parts.push('回退 ' + facts + ' 条事实');
  if (obligations) parts.push('撤回 ' + obligations + ' 项待办');
  return { successors, scopes, files, facts, obligations, summary: parts.join(' · ') };
}
