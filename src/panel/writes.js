// Additional human-issued panel writes: create a decision, save an author
// custom answer (optionally with a structured diff), cancel an open decision,
// grant bounded automatic choice, revoke it, and update tasks. The server
// checks origin and session. Direct writes use the expected ledger revision.
// The preview and single-use confirmation flow lives in review.js.
import { fail } from '../core/errors.js';
import { setParticipationMode } from '../core/decision-points.js';
import { planDecision } from '../core/decisions.js';
import { submitReviewedChoice } from '../core/requests.js';
import { authorizeAuto, revokeAuto } from '../core/delegations.js';
import { changeObligation } from '../core/obligations.js';

export function panelTask(root, input, binding) {
  allowed(plain(input), ['id', 'decisionId', 'action', 'reason', 'expectedRevision']);
  return changeObligation(root, { ...input, ...binding }, 'local-panel');
}

function plain(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_INPUT', '参数必须是 JSON 对象');
  }
  return input;
}

function allowed(input, names) {
  const set = new Set(names);
  for (const key of Object.keys(input)) {
    if (!set.has(key)) fail('INVALID_INPUT', '参数包含未允许的字段');
  }
}

function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  return value;
}

function phrase(value, expected) {
  if (typeof value !== 'string' || value !== expected) fail('INVALID_INPUT', '确认短语不匹配');
}

export async function panelParticipation(root, input, { scopeId, expectedHash }) {
  plain(input);
  allowed(input, ['mode', 'expectedRevision', 'confirmation']);
  phrase(input.confirmation, 'mode ' + input.mode);
  return setParticipationMode(root, {
    scopeId, mode: input.mode, expectedRevision: revision(input.expectedRevision), expectedHash,
  }, 'local-panel');
}

/** Create a new pending decision from panel-provided structured input. */
export function panelPlanInput(input, scopeId) {
  plain(input);
  allowed(input, [
    'title', 'question', 'kind', 'risk', 'options', 'evidence', 'paths', 'dependsOn',
    'scopeId', 'expectedRevision', 'confirmation',
  ]);
  const expectedRevision = revision(input.expectedRevision);
  if (input.scopeId !== undefined && input.scopeId !== scopeId) {
    fail('INVALID_INPUT', '这个面板只能为当前范围创建决定');
  }
  const { scopeId: _ignored, expectedRevision: _revision, confirmation: _confirmation, ...fields } = input;
  return { ...fields, scopeId, expectedRevision };
}

export async function panelDecisionCreate(root, input = {}, { scopeId = 'default', expectedHash } = {}) {
  const plan = panelPlanInput(input, scopeId);
  phrase(input.confirmation, `plan ${plan.expectedRevision}`);
  const result = await planDecision(root, plan, { expectedHash });
  return creationResult(result);
}

export function creationResult(result) {
  return {
    previewOnly: false,
    applied: true,
    decisionId: result.decision.id,
    status: result.decision.status,
    revision: result.revision,
    risk: result.decision.risk,
    action: result.decision.action,
    automation: {
      applied: result.automation?.applied === true,
      reason: result.automation?.reason ?? null,
    },
    confirmedBy: 'local-panel',
  };
}

/**
 * Save an author custom answer. It never commits the decision: after this the
 * user must use the existing draft confirmation endpoint. A structured diff is
 * optional; without one the decision remains answered but is not confirmable
 * (the core rejects PENDING_STRUCTURED_CHANGES at confirmation).
 */
export async function panelDecisionCustom(root, input = {}, binding = {}) {
  plain(input);
  allowed(input, ['id', 'customText', 'changes', 'expectedRevision', 'confirmation']);
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  if (typeof input.customText !== 'string' || !input.customText.trim()) {
    fail('INVALID_INPUT', '需要自定义回答原文');
  }
  if (input.changes !== undefined && input.changes !== null && !Array.isArray(input.changes)) {
    fail('INVALID_INPUT', 'changes 必须是数组');
  }
  const expectedRevision = revision(input.expectedRevision);
  phrase(input.confirmation, `custom ${input.id}`);
  const result = await submitReviewedChoice(root, { ...binding, id: input.id, expectedRevision }, {
    type: 'custom', customText: input.customText, changes: input.changes ?? [],
  }, 'local-panel');
  const draft = result.decision?.draft;
  const hasChanges = Boolean(draft?.changes?.length);
  return {
    previewOnly: false,
    applied: false,
    pendingConfirmation: true,
    decisionId: input.id,
    status: result.decision?.status ?? 'answered',
    revision: result.revision,
    customText: draft?.customText ?? input.customText,
    hasChanges,
    needsChanges: !hasChanges,
    confirmedBy: 'local-panel',
  };
}

/** Cancel an open decision; this is a local-panel human action, not an answer. */
export async function panelDecisionCancel(root, input = {}, binding = {}) {
  plain(input);
  allowed(input, ['id', 'expectedRevision', 'confirmation']);
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  const expectedRevision = revision(input.expectedRevision);
  phrase(input.confirmation, `cancel ${input.id}`);
  const result = await submitReviewedChoice(root, { ...binding, id: input.id, expectedRevision }, { type: 'cancel' }, 'local-panel');
  if (result.decision?.status !== 'cancelled') fail('PLAN_CHANGED', '提案没有取消，请重新查看');
  return {
    previewOnly: false,
    applied: true,
    decisionId: input.id,
    status: 'cancelled',
    revision: result.revision,
    confirmedBy: 'local-panel',
  };
}

/** Grant the bounded delegation from the authenticated local panel. */
export async function panelAutoGrant(root, input = {}, { scopeId = 'default' } = {}) {
  plain(input);
  allowed(input, ['kind', 'paths', 'entity', 'key', 'expectedRevision', 'confirmation']);
  if (typeof input.kind !== 'string' || !input.kind) fail('INVALID_INPUT', '需要自动授权类型');
  const expectedRevision = revision(input.expectedRevision);
  phrase(input.confirmation, `grant ${input.kind}`);
  const result = await authorizeAuto(root, {
    scopeId, kind: input.kind, paths: input.paths, entity: input.entity, key: input.key,
    expectedRevision,
  }, async () => true, 'local-panel');
  if (!result.granted) fail('PLAN_CHANGED', '自动授权没有生效，请重新查看');
  const grant = result.grant;
  return {
    previewOnly: false,
    applied: true,
    granted: true,
    revision: result.revision,
    grant: {
      id: grant.id, kind: grant.kind, paths: [...grant.paths], entity: grant.entity, key: grant.key,
      issuedAt: grant.issuedAt, expiresAt: grant.expiresAt, maxChoices: grant.maxChoices,
      confirmedBy: grant.confirmedBy,
    },
  };
}

/** Revoke the current scope's active automatic-choice delegation. */
export async function panelAutoRevoke(root, input = {}, { scopeId = 'default' } = {}) {
  plain(input);
  allowed(input, ['expectedRevision', 'confirmation']);
  const expectedRevision = revision(input.expectedRevision);
  phrase(input.confirmation, 'revoke auto');
  const result = await revokeAuto(root, { scopeId, expectedRevision });
  return {
    previewOnly: false,
    applied: true,
    revoked: result.revoked ?? null,
    revision: result.revision,
    confirmedBy: 'local-panel',
  };
}
