// Owner-only projection and commands for the DSH Client workbench.
import { createHash } from 'node:crypto';
import { fail } from '../../core/errors.js';
import { changeView, draftView } from '../../core/views.js';
import { parentsOf, resumeContext } from '../../core/graph.js';
import { compileLedgerContext } from '../../core/compile.js';
import { compareBranch } from '../../core/compare.js';
import { planDecision } from '../../core/decisions.js';
import { changeObligation, taskRows } from '../../core/obligations.js';
import { reviewRevert } from '../../core/rollback.js';
import { readDshAnchors, previewDshBranch, recordDshCreationAnchor } from './anchors.js';
import { readDshBranches } from './branches.js';
import { adoptDshBranch, executeDshBranch, publicConversation, recoveryAction,
  storedWorkbenchSession, validateDshAnchorInHost, validateDshChild } from './branch-action.js';
import { activeRevert } from '../revert-link.js';
import { workSummary, coverageLabel, recordCommand } from '../../core/work.js';
import { activeGrant } from '../../core/delegations.js';
import { readLedger } from '../../core/ledger.js';
import { SAFE_MESSAGES } from '../../core/messages.js';
import { bindProject } from '../../core/project.js';
import { submitReviewedChoice } from '../../core/requests.js';
import { OPEN_DECISION_STATUSES, assertCurrentLedger } from '../../core/schema.js';
import {
  classifyDecisionPoint, handoffView, participationView, setParticipationMode,
} from '../../core/decision-points.js';
import { panelRevertPreview } from '../../panel/preview.js';
import { safeCode } from '../host-errors.js';

export const WORKBENCH_CHANNEL = '/agent-beat';

function chosenView(chosen) {
  if (chosen == null) return null;
  return {
    optionId: chosen.optionId ?? null,
    label: chosen.label ?? null,
    customText: chosen.customText ?? null,
    source: chosen.source ?? null, changes: (chosen.changes ?? []).map(changeView),
  };
}

function optionView(option) {
  return {
    id: option.id, label: option.label, action: option.action,
    recommended: option.recommended === true,
    recommendationReason: option.recommendationReason ?? null,
    statusQuo: option.statusQuo === true,
    noChangeReason: option.noChangeReason ?? null,
    costs: [...(option.costs ?? [])], outcomes: [...(option.outcomes ?? [])],
    informationGain: [...(option.informationGain ?? [])], risks: [...(option.risks ?? [])],
    changes: option.changes.map(change => ({
      entity: change.entity, key: change.key, from: change.from, to: change.to,
      evidenceId: change.evidenceId ?? null,
    })),
    obligations: (option.obligations ?? []).map(item =>
      typeof item === 'string' ? { text: item, due: null } : { text: item.text, due: item.due ?? null }),
  };
}

function evidenceView(item) {
  return {
    id: item.id, kind: item.kind, uri: item.uri, hash: item.hash, size: item.size,
    ...(item.quote != null ? { quote: item.quote, offset: item.offset ?? null } : {}),
  };
}

// Registration and verification are independent. A pure snapshot can report
// saved failures but must not turn a past success into a current verification.
function verificationView(artifact, current) {
  if (artifact?.status !== 'recorded') return null;
  const checks = artifact.checks ?? [];
  const failures = (artifact.results ?? []).filter(r => r.failed).map(result => {
    const spec = checks.find(c => c.id === result.id);
    const reason = spec?.test === 'json-equals' ? 'JSON 格式、字段或值不符合约定'
      : spec?.command === 'node-check' ? 'Node 语法检查未通过或超时' : '文件或引文不符合约定';
    return { id: result.id, code: safeCode(result), path: spec?.path ?? spec?.uri, reason };
  });
  const problem = current?.problem ? safeCode({ code: current.problem }) : failures.length ? 'CHECK_FAILED' : null;
  const verified = !problem && current?.verified === true;
  const updated = problem === 'ARTIFACT_DRIFT' && current.reviewPaths?.length === 0;
  return {
    status: problem === 'ARTIFACT_DRIFT' && !updated ? 'drift' : failures.length ? 'check-failed' : updated ? 'updated'
      : problem === 'OUTPUT_MISMATCH' ? 'unmatched' : problem ? 'unverified' : verified ? 'verified' : 'unchecked',
    verified, problem, checkCount: checks.length, failures,
    ...(verified && current.coverage && { coverage: current.coverage, coverageLabel: coverageLabel(current.coverage) }),
    ...(current?.history && { history: current.history }),
    ...(current?.reviewPaths && { reviewPaths: current.reviewPaths }),
    ...((verified || problem === 'OUTPUT_MISMATCH') && current?.locations?.length
      ? { locations: current.locations } : {}),
  };
}

export function buildWorkbenchSnapshot(ledger, { scopeId = 'default', sessionId = '', anchors, branches = [], hints = [], outputs = [], work } = {}) {
  const scopes = ledger.scopes.map(scope => ({ id: scope.id, title: scope.title ?? null, status: scope.status }));
  if (!scopes.some(scope => scope.id === scopeId)) fail('NO_ACTIVE_SCOPE', '不存在的范围');
  const effectiveScope = scopeId;
  const suggestions = hints.filter(h => h.scopeId === scopeId);
  const decisions = ledger.decisions.filter(d => d.scopeId === scopeId);
  const byOperation = new Map(outputs.map(o => [o.operationId, o]));
  const missing = new Set(outputs.filter(o => o.status === 'missing' && !o.legacy).map(o => o.decisionId));
  const ids = new Set(decisions.map(d => d.id));
  const facts = ledger.facts.filter(f => ids.has(f.sourceDecision) && f.status === 'active');
  const obligations = ledger.obligations.filter(o => ids.has(o.sourceDecision) && o.status === 'open');
  const tasks = taskRows(ledger, effectiveScope);
  const parents = parentsOf(ledger);
  const scopesById = new Map(ledger.decisions.map(d => [d.id, d.scopeId]));
  const grant = activeGrant(ledger, effectiveScope);
  const latest = (ledger.delegations ?? []).filter(item => item.scopeId === effectiveScope).at(-1);
  return {
    schemaVersion: 2, sessionId, snapshotKey: bindingKey(ledger, sessionId, scopeId),
    noticeKey: noticeKey(ledger, sessionId, scopeId, suggestions, branches),
    work: work ?? workSummary(ledger, scopeId, outputs),
    suggestions: suggestions.map(item => ({
      id: item.id, paths: item.paths, reasons: item.signals.map(signal => signal.label),
      quote: item.quote, messageSeq: item.messageSeq, promptSeq: item.anchor?.eventSeq,
    })),
    revision: ledger.revision,
    scopeId: effectiveScope,
    scopes,
    project: { name: ledger.project.name, domain: ledger.project.domain },
    participation: participationView(ledger, effectiveScope),
    counts: {
      decisions: decisions.length,
      openDecisions: decisions.filter(decision => OPEN_DECISION_STATUSES.includes(decision.status)).length,
      activeFacts: facts.length,
      openObligations: obligations.length,
    },
    auto: grant ? {
      active: true, paused: participationView(ledger, scopeId).mode === 'every', id: grant.id, kind: grant.kind, paths: [...grant.paths],
      entity: grant.entity, key: grant.key, remaining: grant.remaining,
      expiresAt: grant.expiresAt, issuedAt: grant.issuedAt, confirmedBy: grant.confirmedBy,
    } : {
      active: false,
      latest: latest ? {
        id: latest.id, revokedAt: latest.revokedAt ?? null,
        expiresAt: latest.expiresAt, maxChoices: latest.maxChoices,
      } : null,
    },
    decisions: decisions.map(decision => {
      const anchor = originFor(anchors, decision.id);
      const branch = decision.forkedFrom && branches.findLast(row => row.forkDecisionId === decision.id &&
        row.decisionId === decision.forkedFrom && row.status !== 'failed' && activeRevert(ledger, row));
      const root = ledger.decisions.find(item => item.id === decision.forkedFrom);
      const artifact = [...(ledger.artifacts ?? [])].reverse().find(item =>
        item.decisionId === decision.id && item.status !== 'aborted');
      const image = value => value == null ? null : {
        hash: value.hash ?? null, existed: value.existed === true, size: value.size ?? 0,
      };
      return {
        id: decision.id, scopeId: decision.scopeId, title: decision.title, question: decision.question,
        kind: decision.kind, risk: decision.risk, action: decision.action, status: decision.status,
        recommendedOptionId: decision.recommendedOptionId ?? null,
        chosen: chosenView(decision.chosen), resolvedBy: decision.resolvedBy ?? null,
        forkedFrom: decision.forkedFrom ?? null, originalChoice: chosenView(root?.chosen),
        dependsOn: [...parents.get(decision.id)],
        parents: [...parents.get(decision.id)].map(id => ({ id, scopeId: scopesById.get(id) })),
        draft: draftView(decision.draft),
        routing: decision.routing ? { mode: decision.routing.mode, reason: decision.routing.reason } : null,
        facts: facts.filter(f => f.sourceDecision === decision.id).map(({ entity, key, value }) => ({ entity, key, value })),
        obligations: obligations.filter(o => o.sourceDecision === decision.id).map(({ text, due }) => ({ text, due })),
        tasks: tasks.filter(o => o.sourceDecision === decision.id),
        anchor: anchor && { sessionId: anchor.sessionId, eventSeq: anchor.eventSeq, tool: anchor.tool,
          kind: anchor.promptHash ? 'prompt' : anchor.artifactId ? 'write' : 'creation' },
        branch: branch ? { id: branch.id, status: branch.status, childSessionId: branch.childSessionId,
          inSource: branch.parentSessionId === sessionId, action: recoveryAction(branch),
          eventSeq: branch.parentEventSeq, updatedAt: branch.updatedAt } : undefined,

        paths: [...(decision.paths ?? [])],
        artifactStatus: artifact?.status ?? null,
        ...(missing.has(decision.id) && { outputPending: true }),
        ...(artifact?.steps && { progress: byOperation.get(artifact.id)?.progress,
          recordCommand: recordCommand(byOperation.get(artifact.id), ledger.revision) }),
        verification: verificationView(artifact, byOperation.get(artifact?.id)),
        point: classifyDecisionPoint(decision),
        handoff: handoffView(ledger, decision),
        files: (artifact?.files ?? []).map(file => ({
          path: file.path, before: image(file.before), after: image(file.after),
        })),
        options: decision.options.map(optionView),
        evidence: decision.evidence.map(evidenceView),
        createdAt: decision.createdAt ?? null, committedAt: decision.committedAt ?? null,
      };
    }),
  };
}

function bindingKey(ledger, sessionId, scopeId) {
  return createHash('sha256').update(JSON.stringify([
    ledger.project.id, ledger.integrity.ledgerHash, sessionId, scopeId,
  ])).digest('hex');
}

function noticeKey(ledger, sessionId, scopeId, suggestions, branches) {
  return createHash('sha256').update(JSON.stringify([
    bindingKey(ledger, sessionId, scopeId), activeGrant(ledger, scopeId)?.id,
    suggestions.map(item => item.id),
    branches.filter(b => b.parentSessionId === sessionId).map(b => [b.id, b.updatedAt, b.status]),
  ])).digest('hex');
}

function originFor(anchors, id) {
  return anchors?.creationAnchors.find(a => a.decisionId === id) ??
    anchors?.anchors.find(a => a.decisionId === id) ?? null;
}

async function branchPreview(ctx, root, agent, id, expectedRevision) {
  const result = await panelRevertPreview(root, { id, fork: true, expectedRevision });
  try {
    const native = await previewDshBranch(root, { id });
    if (native.branch.planHash !== result.planHash) fail('PLAN_CHANGED', '请刷新');
    await validateDshAnchorInHost(ctx, native.anchor, { root, agent });
    if (typeof (ctx.get?.('sessionController') ?? ctx.sessionController)?.fork !== 'function') {
      fail('DSH_SESSION_FORK_UNAVAILABLE', '无法创建宿主分支');
    }
    result.native = { confirmation: native.confirmation, sessionId: native.anchor.sessionId,
      eventSeq: native.anchor.eventSeq, source: native.anchorSource };
  } catch (error) {
    if (['PLAN_CHANGED', 'REVISION_CONFLICT'].includes(error.code)) throw error;
    result.nativeUnavailable = safeCode(error);
  }
  return result;
}

async function branchApply(ctx, root, agent, input, id, expectedRevision, signal) {
  if (input.confirmation !== 'revert ' + id || !['local', 'native'].includes(input.target)) {
    fail('INVALID_INPUT', '需要准确的确认短语和分支类型');
  }
  const view = await branchPreview(ctx, root, agent, id, expectedRevision);
  if (view.planHash !== input.planHash) fail('PLAN_CHANGED', '请重新预览');
  signal?.throwIfAborted?.();
  if (input.target === 'native') {
    if (!view.native || view.native.confirmation !== input.nativeConfirmation) fail('PLAN_CHANGED', '宿主边界已变化');
    const result = await executeDshBranch(ctx, { root, decisionId: id, agent,
      confirmation: input.nativeConfirmation, confirmedBy: 'dsh-workbench' });
    return { applied: true, forkId: result.forkDecisionId, childSessionId: result.childSessionId };
  }
  const result = await reviewRevert(root, {
    id, fork: true, expectedRevision, expectedHash: view.planHash,
  }, async plan => plan.planHash === view.planHash, undefined, 'dsh-workbench');
  if (!result.applied) fail('PLAN_CHANGED', '请重新预览');
  return { applied: true, forkId: result.transaction.forkId, revision: result.revision };
}

// A user can add an overlooked choice. It intentionally has no recommendation
// and cannot be auto-approved. The existing state is always available.
async function capture(root, payload, binding) {
  const { question, alternative, baseline, quote, paths, evidencePath, todo, due } = payload;
  if ((todo != null && typeof todo !== 'string') || (due != null && typeof due !== 'string') ||
      (due?.trim() && !todo?.trim())) fail('INVALID_INPUT', '请填写待办内容后再设置期限');
  if (!Array.isArray(paths) || typeof baseline !== 'string' || !baseline.trim() || baseline.length > 80 ||
      typeof alternative !== 'string' || !alternative.trim() || alternative.length > 80 ||
      alternative.trim() === baseline.trim() || typeof question !== 'string') fail('INVALID_INPUT', '请输入不同的候选');
  const evidence = paths.length ? { kind: 'file', path: evidencePath, id: 'basis' }
    : { kind: 'statement', quote, id: 'basis' };
  const result = await planDecision(root, {
    scopeId: binding.scopeId, expectedRevision: binding.expectedRevision, kind: 'other',
    title: question.slice(0, 60), question, paths, evidence: [evidence],
    options: [
      { id: 'change', label: alternative, action: alternative,
        obligations: todo?.trim() ? [{ text: todo.trim(), due: due?.trim() || null }] : [],
        changes: [{ entity: 'choice', key: 'review-' + binding.expectedRevision, from: baseline,
          to: alternative, evidenceId: 'basis' }] },
      { id: 'keep', label: baseline, action: baseline, statusQuo: true, noChangeReason: '保留原选择' },
    ],
  }, { expectedHash: binding.expectedHash });
  return { applied: true, decisionId: result.decision.id, revision: result.revision };
}

async function dispatch(ctx, method, payload, signal, { projectForAgent, scopeId: initialScope, suggestions }) {
  signal?.throwIfAborted?.();
  const agents = ctx.get?.('agents') ?? ctx.agents;
  const sessionId = payload?.sessionId;
  const live = typeof sessionId === 'string' && sessionId ? agents?.get?.(sessionId) : null;
  const { agent, project } = live ? { agent: live, project: projectForAgent(live) }
    : await storedWorkbenchSession(ctx, sessionId, projectForAgent) ?? {};
  if (!project?.root || (agent.session?.id && agent.session.id !== sessionId)) {
    if (method === 'snapshot') return { initialized: false, reason: !agent ? 'session-unavailable' : 'not-initialized' };
    fail('REQUEST_CHANGED', '会话或项目已变化');
  }
  const { root } = await bindProject(project.root);
  const ledger = await readLedger(root);
  assertCurrentLedger(ledger);
  const scopeId = method === 'snapshot' ? payload.scopeId ?? initialScope ?? 'default' : payload.scopeId;
  if (!ledger.scopes.some(s => s.id === scopeId)) fail('NO_ACTIVE_SCOPE', '需要有效范围');
  const hints = suggestions?.list(agent.session, ledger).filter(item => item.scopeId === scopeId) ?? [];
  if (method === 'notice') {
    const { branches } = await readDshBranches(root, { ledger });
    return { noticeKey: noticeKey(ledger, sessionId, scopeId, hints, branches) };
  }
  if (method === 'snapshot') {
    const anchors = await readDshAnchors(root, { ledger });
    const { branches } = await readDshBranches(root, { ledger });
    const { outputs, work } = await compileLedgerContext(root, ledger, { scopeId });
    return { initialized: true, ...buildWorkbenchSnapshot(ledger, {
      sessionId, scopeId, anchors, branches, hints, outputs, work,
    }) };
  }
  const { expectedRevision, decisionId: id } = payload;
  if (ledger.revision !== expectedRevision || payload.snapshotKey !== bindingKey(ledger, sessionId, scopeId)) {
    fail('REQUEST_CHANGED', '当前会话、项目或账本已变化');
  }
  signal?.throwIfAborted?.();
  const binding = { scopeId, expectedRevision, expectedHash: ledger.integrity.ledgerHash };
  if (method === 'set-participation') return setParticipationMode(root, { ...binding, mode: payload.mode }, 'dsh-client');
  if (method === 'capture' || method === 'dismiss-suggestion') {
    const suggestion = hints.find(item => item.id === payload.suggestionId);
    if (!suggestion && (method === 'dismiss-suggestion' || payload.suggestionId != null)) {
      fail('REQUEST_CHANGED', '这条补录建议已失效，请刷新');
    }
    if (method === 'dismiss-suggestion') {
      suggestions.dismiss(agent.session, ledger, suggestion.id);
      return { applied: true };
    }
    const anchor = suggestion?.anchor;
    const fromMessage = anchor && !payload.paths?.length && payload.quote === suggestion.quote;
    if (fromMessage) await validateDshAnchorInHost(ctx, anchor, { root, agent });
    const result = await capture(root, payload, binding);
    suggestions?.reviewed(agent.session, ledger, result.revision, scopeId, suggestion?.id);
    if (fromMessage) {
      try {
        await recordDshCreationAnchor(root, { ...anchor, decisionId: result.decisionId },
          { expectedProjectId: ledger.project.id });
      } catch {
        result.warning = '补录已生效，但无法绑定对话锚点，请使用本地改选。';
      }
    }
    return result;
  }
  const decision = ledger.decisions.find(d => d.id === id && d.scopeId === scopeId);
  if (!decision) fail('DECISION_NOT_FOUND', '当前范围里没有该决定');
  if (method === 'task') {
    const result = await changeObligation(root, { ...binding, decisionId: id,
      id: payload.obligationId, action: payload.action, reason: payload.reason }, 'dsh-client');
    suggestions?.reviewed(agent.session, ledger, result.revision, scopeId);
    return result;
  }
  if (method === 'compare') return compareBranch(root, ledger, { id, scopeId, expectedRevision, route: payload.route });
  if (method === 'preview') return branchPreview(ctx, root, agent, id, expectedRevision);
  if (method === 'branch') return branchApply(ctx, root, agent, payload, id, expectedRevision, signal);
  if (method === 'recover-branch') {
    const { branches } = await readDshBranches(root, { ledger });
    const branch = branches.find(b => b.id === payload.branchId && b.parentSessionId === sessionId &&
      b.decisionId === decision.forkedFrom && b.forkDecisionId === id && b.updatedAt === payload.updatedAt);
    if (!branch || !activeRevert(ledger, branch) || recoveryAction(branch) !== payload.action ||
        !['resume', 'retry', 'adopt'].includes(payload.action)) fail('REQUEST_CHANGED', '请刷新后核对分支');
    const options = { root, agent, decisionId: branch.decisionId };
    if (payload.action === 'adopt') {
      const result = await adoptDshBranch(ctx, { ...options, childSessionId: payload.childSessionId });
      return { applied: true, decisionId: id, warning: '已核验并认领子会话 ' + result.childSessionId };
    }
    if (payload.action === 'retry' && payload.confirmation !== 'no-child') fail('INVALID_INPUT', '请先核对会话列表');
    const result = await executeDshBranch(ctx, { ...options, resume: true,
      retryId: payload.action === 'retry' ? branch.id : undefined });
    return { applied: true, decisionId: id, childSessionId: result.childSessionId };
  }
  if (method === 'resume' || method === 'continue-draft') {
    if (method === 'continue-draft') {
      const { branches } = await readDshBranches(root, { ledger });
      const branch = branches.find(b => b.forkDecisionId === id && b.status === 'forked' &&
        b.childSessionId === payload.childSessionId && b.parentSessionId === sessionId);
      if (!branch) fail('DSH_BRANCH_NOT_FOUND', '无法验证子会话');
      await validateDshChild(ctx, branch, branch.childSessionId, root);
    }
    const result = await resumeContext(root, { id });
    if (result.revision !== expectedRevision) fail('REQUEST_CHANGED', '请刷新');
    if (method === 'continue-draft' && (result.awaitingReview || !result.choice)) {
      fail('REQUEST_CHANGED', '已选路线不再有效');
    }
    return result;
  }
  if (method === 'source') {
    const anchor = originFor(await readDshAnchors(root, { ledger }), id);
    if (!anchor || anchor.sessionId !== sessionId) fail('DSH_ANCHOR_SESSION_MISMATCH', '请在源会话查看');
    return publicConversation(ctx, anchor, { root, agent });
  }
  const answers = new Map([
    ['confirm-option', { type: 'option', optionId: payload.optionId }],
    ['confirm-draft', { type: 'draft' }],
    ['save-custom', { type: 'custom', customText: payload.customText, changes: payload.changes }],
    ['cancel', { type: 'cancel' }],
  ]);
  if (!answers.has(method)) fail('INVALID_INPUT', '未知的工作台操作');
  if (decision.draft && method !== 'confirm-draft' && payload.replaceDraft !== true) {
    fail('DRAFT_CONFLICT', '请确认放弃当前草稿');
  }
  const result = await submitReviewedChoice(root, { id, ...binding }, answers.get(method), 'dsh-client');
  suggestions?.reviewed(agent.session, ledger, result.revision, scopeId);
  return { applied: true, decisionId: id, revision: result.revision, status: result.decision.status,
    resolvedBy: result.decision.resolvedBy, chosen: chosenView(result.decision.chosen) };
}

export function registerWorkbench(ctx, options) {
  const install = serviceCtx => {
    const connection = serviceCtx.get?.('connection') ?? serviceCtx.connection;
    connection?.rpc?.handle?.(WORKBENCH_CHANNEL, async (method, payload, signal, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        return { ok: false, error: { code: 'agent-beat/forbidden', message: '需要项目所有者权限', details: {} } };
      }
      try {
        return { ok: true, value: await dispatch(ctx, method, payload, signal, options) };
      } catch (error) {
        const code = safeCode(error);
        const ids = code === 'ARTIFACT_DRIFT' && error.details?.reason === 'registered-successor'
          ? error.details.successorIds : null;
        const message = Array.isArray(ids) && ids.length && ids.every(id => /^d-[0-9]+$/.test(id))
          ? '文件与后续登记 ' + ids.join('、') + ' 一致。原改选节点已是历史版本，请在“结果与依据”核对后续决定。'
          : SAFE_MESSAGES[code] ?? SAFE_MESSAGES.INTERNAL_ERROR;
        return { ok: false, error: {
          code: 'agent-beat/' + code, message, details: {},
        } };
      }
    });
  };
  // Connection can start before WebServer. Registering earlier leaves the
  // RPC channel unmounted and the browser hits the static fallback (405).
  if (typeof ctx.inject === 'function') ctx.inject(['connection', 'webServer'], install);
  else install(ctx);
}
