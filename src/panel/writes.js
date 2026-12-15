// Additional human-issued panel writes: create a decision, save an author
// custom answer (optionally with a structured diff), cancel an open decision,
// grant bounded automatic choice, and revoke it. Every operation carries the
// caller's expected ledger revision and a typed confirmation phrase; the
// server still requires the authenticated loopback session and same-origin
// request before calling these helpers.
import { fail } from '../core/errors.js';
import { planDecision } from '../core/decisions.js';
import { decideDecision, reviewDecision } from '../core/requests.js';
import { authorizeAuto, revokeAuto } from '../core/delegations.js';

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

/** Create a new pending decision from panel-provided structured input. */
export async function panelDecisionCreate(root, input = {}, { scopeId = 'default' } = {}) {
  plain(input);
  allowed(input, [
    'title', 'question', 'kind', 'risk', 'options', 'evidence', 'paths', 'dependsOn',
    'scopeId', 'expectedRevision', 'confirmation',
  ]);
  const expectedRevision = revision(input.expectedRevision);
  if (input.scopeId !== undefined && input.scopeId !== scopeId) {
    fail('INVALID_INPUT', '这个面板只能为当前范围创建决定');
  }
  phrase(input.confirmation, `plan ${expectedRevision}`);
  const { scopeId: _ignored, expectedRevision: _revision, confirmation: _confirmation, ...fields } = input;
  const result = await planDecision(root, { ...fields, scopeId, expectedRevision });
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
export async function panelDecisionCustom(root, input = {}) {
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
  const saved = await reviewDecision(root, { id: input.id, expectedRevision }, {
    async present() {},
    async choose() { return { type: 'custom', customText: input.customText }; },
  }, 'local-panel');
  if (saved.decision?.status !== 'answered' || saved.decision?.draft?.customText !== input.customText) {
    fail('PLAN_CHANGED', '自定回答没有保存，请重新查看');
  }
  let result = saved;
  const changes = Array.isArray(input.changes) ? input.changes : [];
  if (changes.length) {
    result = await decideDecision(root, {
      id: input.id, changes, expectedRevision: saved.revision,
    });
  }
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
export async function panelDecisionCancel(root, input = {}) {
  plain(input);
  allowed(input, ['id', 'expectedRevision', 'confirmation']);
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  const expectedRevision = revision(input.expectedRevision);
  phrase(input.confirmation, `cancel ${input.id}`);
  const result = await reviewDecision(root, { id: input.id, expectedRevision }, {
    async present() {},
    async choose() { return { type: 'cancel' }; },
  }, 'local-panel');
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
