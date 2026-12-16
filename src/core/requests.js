// Only proposal/preview/draft operations are exported from the package root.
// The interactive adapter calls reviewDecision directly, never via CLI flags.
import { isDeepStrictEqual } from 'node:util';
import { fail } from './errors.js';
import { newRequestId, nowIso } from './ids.js';
import { mutateLedger } from './ledger.js';
import { requireReferences, verifyEvidence } from './evidence.js';
import { projectPathsForDecision } from './paths.js';
import { applyChanges, applyObligations, audit, getScope } from './decisions.js';
import { assertText, cardHash, cloneJson, normalizeChanges, OPEN_DECISION_STATUSES } from './schema.js';
import { LOCAL_CONFIRMERS, DECISION_CONFIRMERS } from './timeline.js';

const REQUEST_LIFETIME_MS = 15 * 60_000;
const TERMINAL = 'local-terminal';
const relayer = { host: 'core', origin: 'model-relayed', agentId: null };

function findOpen(ledger, id) {
  const d = ledger.decisions.find(d => d.id === id);
  if (!d) fail('DECISION_NOT_FOUND', `找不到决策 ${id}`);
  if (d.status === 'committed') fail('ALREADY_COMMITTED', `决策 ${id} 已经拍板`);
  if (!OPEN_DECISION_STATUSES.includes(d.status)) fail('DECISION_CLOSED', `决策 ${id} 已关闭`);
  getScope(ledger, d.scopeId);
  return d;
}

function contextFor(ledger, decision) {
  return {
    projectName: ledger.project.name,
    scope: getScope(ledger, decision.scopeId),
    settings: ledger.settings,
    policyVersion: 1,
  };
}

function activeRequest(ledger, decision) {
  return ledger.requests.find(r => r.id === decision.requestId && ['pending', 'displayed'].includes(r.status));
}

function retire(ledger, decision, request, status) {
  request.status = status;
  request.closedAt = nowIso();
  decision.requestId = null;
  audit(ledger, status, decision.id, request.id, { host: 'core', agentId: null });
}

function pack(mutation) {
  return { ...mutation.result, revision: mutation.ledger.revision };
}

async function prepare(root, { id, scopeId = 'default', expectedRevision }) {
  return pack(await mutateLedger(root, ledger => {
    let decision;
    if (id != null) {
      decision = findOpen(ledger, id);
    } else {
      getScope(ledger, scopeId);
      decision = ledger.decisions.find(d => d.scopeId === scopeId && OPEN_DECISION_STATUSES.includes(d.status));
    }
    if (!decision) return { decision: null, request: null, alreadyAsked: false, reused: false };
    const context = contextFor(ledger, decision);
    const hash = cardHash(ledger.project.id, context, decision);
    let request = activeRequest(ledger, decision);
    if (request) {
      const expired = Date.parse(request.expiresAt) <= Date.now();
      if (expired || request.expectedRevision !== ledger.revision || request.contentHash !== hash) {
        retire(ledger, decision, request, expired ? 'expired' : 'superseded');
        request = null;
      }
    }
    const reused = Boolean(request);
    if (!request) {
      request = issue(ledger, decision, context, hash);
    }
    return { decision, request, alreadyAsked: Boolean(request.displayedAt), reused };
  }, { expectedRevision }));
}

export async function nextDecision(root, { scopeId, expectedRevision } = {}) {
  return prepare(root, { scopeId, expectedRevision });
}

function optionFor(decision, id) {
  const option = decision.options.find(o => o.id === id);
  if (!option) fail('OPTION_NOT_FOUND', `决策 ${decision.id} 没有选项 ${id}`);
  return option;
}

function customDraft(text, origin, changes = []) {
  assertText(text, 'customText', { max: 2000 });
  if (text.length > 2000) fail('INVALID_INPUT', '自定原文最多 2000 字符');
  return { origin, optionId: null, customText: text, changes, changesOrigin: changes.length ? origin : null };
}

function saveDraft(ledger, decision, draft, actor) {
  const request = activeRequest(ledger, decision);
  if (request) retire(ledger, decision, request, 'superseded');
  decision.draft = draft;
  decision.status = 'answered';
  audit(ledger, 'draft', decision.id, null, actor);
  return { decision, pendingConfirmation: true };
}

// Serializable inputs can suggest an answer or add a diff. They can never
// confirm it. Only a human review may replace a previously recorded answer.
export async function decideDecision(root, input = {}) {
  const allowed = ['id', 'optionId', 'customText', 'changes', 'source', 'expectedRevision'];
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !allowed.includes(key)) ||
      (input.source !== undefined && input.source !== 'model-relayed')) {
    fail('INVALID_INPUT', '参数只能转述草稿。人工确认请在独立终端运行 decide --id <id>');
  }
  const { id, expectedRevision, optionId, customText } = input;
  const changes = normalizeChanges(input.changes);
  return pack(await mutateLedger(root, ledger => {
    const d = findOpen(ledger, id);
    if (changes.length) requireReferences(d.evidence, changes);
    const previous = d.draft;
    let draft;
    if (optionId != null) {
      if (customText != null || input.changes != null) fail('INVALID_INPUT', '选择现有选项时不能另传原文或差分');
      optionFor(d, optionId);
      draft = { origin: 'model-relayed', optionId, customText: null, changes: [], changesOrigin: null };
    } else if (customText != null) {
      draft = customDraft(customText, 'model-relayed', changes);
    } else {
      if (!previous?.customText || !changes.length) fail('INVALID_INPUT', '请先给出选项或自定原文，再补充差分');
      draft = { ...previous, changes, changesOrigin: 'model-relayed' };
    }
    if (isDeepStrictEqual(previous, draft)) return { decision: d, pendingConfirmation: true };
    if (previous && !(previous.customText && previous.customText === draft.customText &&
        !previous.changes.length && changes.length)) {
      fail('DRAFT_CONFLICT', '不能覆盖待确认的回答，请在独立终端重新选择');
    }
    if (previous) draft.origin = previous.origin;
    return saveDraft(ledger, d, draft, relayer);
  }, { expectedRevision }));
}

function boundCard(ledger, card) {
  const decision = findOpen(ledger, card.decision.id);
  const request = activeRequest(ledger, decision);
  const hash = cardHash(ledger.project.id, contextFor(ledger, decision), decision);
  if (!request || request.id !== card.request.id || request.projectId !== card.request.projectId ||
      request.decisionId !== decision.id || request.scopeId !== decision.scopeId ||
      request.expectedRevision !== card.revision || request.contentHash !== card.request.contentHash ||
      request.expiresAt !== card.request.expiresAt || request.contentHash !== hash) {
    fail('REQUEST_CHANGED', '问题、草稿或选项已变化，请重新查看');
  }
  if (Date.parse(request.expiresAt) <= Date.now()) fail('REQUEST_EXPIRED', '请求已过期，请重新查看');
  return { decision, request };
}

function commitChoice(ledger, decision, request, answer, reviewer) {
  const useDraft = answer.type === 'draft';
  const draft = decision.draft;
  if (useDraft && !draft) fail('INVALID_INPUT', '没有可确认的草稿');
  const optionId = useDraft ? draft.optionId : answer.optionId;
  const option = useDraft && optionId === null ? null : optionFor(decision, optionId);
  const changes = normalizeChanges(option ? option.changes : draft.changes);
  if (!option && !changes.length) fail('PENDING_STRUCTURED_CHANGES', '已保存原文，请补充差分后重新确认');
  if (option && (option.statusQuo === true ? changes.length > 0 || !option.noChangeReason : !changes.length)) {
    fail('INVALID_INPUT', '选项差分与维持现状标记不一致');
  }
  const at = nowIso();
  const origin = useDraft ? draft.origin : 'author';
  applyChanges(ledger, decision, changes);
  applyObligations(ledger, decision, option?.obligations ?? []);
  decision.chosen = {
    optionId: option?.id ?? null, label: option?.label ?? '用户自定',
    source: option ? 'proposed' : 'author-custom',
    customText: option ? null : draft.customText,
    changes, at,
  };
  decision.status = 'committed';
  decision.committedAt = at;
  decision.resolvedBy = 'human';
  Object.assign(request, {
    status: 'consumed', origin, confirmedBy: reviewer.host, consumedAt: at,
    answer: option?.id ?? draft.customText, usedDraft: useDraft,
  });
  audit(ledger, 'commit', decision.id, request.id, reviewer);
  return { decision, request };
}

// Internal local adapter only. User I/O must always happen outside the writer lock.
// The callback receives detached views, never a mutable reference to the binding.
export async function reviewDecision(root, { id, expectedRevision }, channel, confirmedBy = TERMINAL) {
  if (!LOCAL_CONFIRMERS.includes(confirmedBy)) fail('INVALID_INPUT', '不支持的决定确认通道');
  assertText(id, 'id', { max: 80 });
  const reviewer = { host: confirmedBy, agentId: null };
  const card = await prepare(root, { id, expectedRevision });
  await channel.present(cloneJson(card));
  const shown = pack(await mutateLedger(root, ledger => {
    const { decision, request } = boundCard(ledger, card);
    displayed(ledger, decision, request, reviewer);
    return { decision, request };
  }, { expectedRevision: card.revision }));

  const answer = await channel.choose(cloneJson(shown));
  if (!answer || answer.type === 'defer') return shown;
  return pack(await mutateLedger(root, async ledger => {
    const { decision, request } = boundCard(ledger, shown);
    if (request.status !== 'displayed' || !request.displayedAt) fail('REQUEST_CHANGED', '尚未展示当前卡片');
    return resolveAnswer(root, ledger, decision, request, answer, reviewer, () => boundCard(ledger, shown));
  }, { expectedRevision: shown.revision }));
}

function issue(ledger, decision, context, hash) {
  const request = {
    id: newRequestId(ledger.requests), projectId: ledger.project.id, scopeId: decision.scopeId,
    decisionId: decision.id, contentHash: hash, context, expectedRevision: ledger.revision + 1,
    createdAt: nowIso(), expiresAt: new Date(Date.now() + REQUEST_LIFETIME_MS).toISOString(),
    status: 'pending', origin: null, confirmedBy: null, displayedAt: null,
    draft: cloneJson(decision.draft),
  };
  ledger.requests.push(request);
  decision.requestId = request.id;
  audit(ledger, 'request', decision.id, request.id, { host: 'core', agentId: null });
  return request;
}

function displayed(ledger, decision, request, reviewer) {
  if (!request.displayedAt) {
    request.displayedAt = nowIso();
    request.status = 'displayed';
    request.expectedRevision = ledger.revision + 1;
    if (decision.status === 'proposed') decision.status = 'asked';
    if (!decision.askedAt) {
      decision.askedAt = request.displayedAt;
      audit(ledger, 'ask', decision.id, request.id, reviewer);
    } else {
      audit(ledger, 'redisplay', decision.id, request.id, reviewer);
    }
  }
}

async function resolveAnswer(root, ledger, decision, request, answer, reviewer, recheck) {
  if (answer.type === 'cancel') {
    decision.status = 'cancelled';
    request.status = 'cancelled';
    request.closedAt = nowIso();
    request.confirmedBy = reviewer.host;
    audit(ledger, 'cancel', decision.id, request.id, reviewer);
    return { decision, request };
  }
  if (answer.type === 'custom') {
    const changes = normalizeChanges(answer.changes);
    if (changes.length) requireReferences(decision.evidence, changes);
    const draft = customDraft(answer.customText, 'author', changes);
    request.status = 'answered';
    request.origin = 'author';
    request.answer = draft.customText;
    request.closedAt = nowIso();
    decision.requestId = null;
    return { ...saveDraft(ledger, decision, draft, reviewer), request };
  }
  if (!['option', 'draft'].includes(answer.type)) fail('INVALID_INPUT', '没有有效选择');
  await projectPathsForDecision(root, decision.paths);
  await verifyEvidence(root, decision);
  recheck?.();
  return commitChoice(ledger, decision, request, answer, reviewer);
}

// The authenticated view has already displayed the card. Issuing its receipt,
// recording display and applying the response must succeed or fail together.
export async function submitReviewedChoice(root, {
  id, scopeId, expectedRevision, expectedHash,
}, answer, confirmedBy) {
  if (!DECISION_CONFIRMERS.includes(confirmedBy) || !Number.isSafeInteger(expectedRevision) ||
      (confirmedBy === 'dsh-client' && (!expectedHash || !scopeId))) fail('INVALID_INPUT', '缺少确认上下文');
  const reviewer = { host: confirmedBy, agentId: null };
  return pack(await mutateLedger(root, async ledger => {
    const decision = findOpen(ledger, id);
    if ((expectedHash && expectedHash !== ledger.integrity.ledgerHash) ||
        (scopeId && scopeId !== decision.scopeId)) fail('REQUEST_CHANGED', '项目或范围已变化');
    const previous = activeRequest(ledger, decision);
    if (previous) retire(ledger, decision, previous,
      Date.parse(previous.expiresAt) <= Date.now() ? 'expired' : 'superseded');
    const context = contextFor(ledger, decision);
    const request = issue(ledger, decision, context, cardHash(ledger.project.id, context, decision));
    displayed(ledger, decision, request, reviewer);
    return resolveAnswer(root, ledger, decision, request, answer, reviewer);
  }, { expectedRevision }));
}
