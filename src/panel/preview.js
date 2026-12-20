// Panel revert helpers. The preview is read-only and returns a reduced view:
// no root, ledger hash, Git internals or snapshot bytes leave the panel. The
// confirmed apply requires both the previewed plan hash/revision and the
// typed terminal phrase, and records the local-panel reviewer identity.
import { fail } from '../core/errors.js';
import { previewRevert, reviewRevert } from '../core/rollback.js';
import { fileEffect } from '../core/work.js';
import { HASH, sameImage } from '../core/timeline.js';

const imageView = image => (image == null ? null : {
  existed: image.existed === true,
  size: image.size ?? 0,
  hash: image.hash ?? null,
});

export async function panelRevertPreview(root, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_INPUT', '预览参数必须是 JSON 对象');
  }
  const allowed = new Set(['id', 'fork', 'expectedRevision']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', '预览参数包含未允许的字段');
  }
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  if (input.fork !== undefined && typeof input.fork !== 'boolean') {
    fail('INVALID_INPUT', 'fork 必须是布尔值');
  }
  if (input.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  const plan = await previewRevert(root, {
    id: input.id, fork: input.fork ?? false, expectedRevision: input.expectedRevision,
  });
  return {
    previewOnly: true,
    applied: false,
    decisionId: plan.id,
    revision: plan.revision,
    planHash: plan.planHash,
    impact: plan.impact,
    fork: plan.fork === true,
    forkId: plan.forkId ?? null,
    decisions: plan.decisions.map(decision => ({
      id: decision.id, title: decision.title, scopeId: decision.scopeId,
      choice: decision.choice, resolvedBy: decision.resolvedBy,
    })),
    files: plan.files.map(file => ({
      path: file.path,
      effect: fileEffect(file),
      changed: !sameImage(file.from, file.to),
      from: imageView(file.from),
      to: imageView(file.to),
    })),
    facts: plan.facts.map(fact => ({
      entity: fact.entity, key: fact.key,
      fromId: fact.fromId, toId: fact.toId ?? null,
      from: fact.from, to: fact.to ?? null,
    })),
    obligations: plan.obligations.map(item => ({
      id: item.id, text: item.text, status: item.status,
      due: item.due ?? null, sourceDecision: item.sourceDecision,
    })),
  };
}

export async function panelRevertApply(root, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_INPUT', '回退参数必须是 JSON 对象');
  }
  const allowed = new Set(['id', 'fork', 'expectedRevision', 'planHash', 'confirmation']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', '回退参数包含未允许的字段');
  }
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  if (input.fork !== undefined && typeof input.fork !== 'boolean') {
    fail('INVALID_INPUT', 'fork 必须是布尔值');
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  if (typeof input.planHash !== 'string' || !HASH.test(input.planHash)) {
    fail('INVALID_INPUT', 'planHash 必须是预览摘要');
  }
  if (input.confirmation !== `revert ${input.id}`) {
    fail('INVALID_INPUT', '确认短语不匹配');
  }
  const fork = input.fork ?? false;
  const result = await reviewRevert(root, {
    id: input.id, fork, expectedRevision: input.expectedRevision, expectedHash: input.planHash,
  }, async plan => plan.id === input.id && plan.fork === fork &&
    plan.revision === input.expectedRevision && plan.planHash === input.planHash,
  undefined, 'local-panel');
  if (!result.applied) fail('PLAN_CHANGED', '回退确认未生效，请重新预览');
  return {
    previewOnly: false,
    applied: true,
    decisionId: input.id,
    revision: result.revision,
    fork,
    forkId: result.transaction?.forkId ?? null,
    transactionId: result.transaction?.id ?? null,
  };
}
