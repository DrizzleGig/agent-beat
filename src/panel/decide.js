// Panel decision confirmation. The user must already see the pending card in
// the authenticated panel and type the exact phrase; only an existing option
// or a previously relayed draft can be confirmed. This adapter never creates
// a decision, invents changes or grants an automatic choice.
import { fail } from '../core/errors.js';
import { reviewDecision } from '../core/requests.js';

export async function panelDecisionApply(root, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_INPUT', '决定参数必须是 JSON 对象');
  }
  const allowed = new Set(['id', 'optionId', 'useDraft', 'expectedRevision', 'confirmation']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('INVALID_INPUT', '决定参数包含未允许的字段');
  }
  if (typeof input.id !== 'string' || !input.id) fail('INVALID_INPUT', '需要决定编号');
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  if (input.useDraft !== undefined && typeof input.useDraft !== 'boolean') {
    fail('INVALID_INPUT', 'useDraft 必须是布尔值');
  }
  const useDraft = input.useDraft === true;
  if (useDraft && input.optionId !== undefined) {
    fail('INVALID_INPUT', '确认草稿时不能同时指定选项');
  }
  if (!useDraft && (typeof input.optionId !== 'string' || !input.optionId)) {
    fail('INVALID_INPUT', '需要选项编号，或选择确认已保存草稿');
  }
  if (typeof input.confirmation !== 'string') fail('INVALID_INPUT', '需要确认短语');
  const phrase = useDraft ? `decide ${input.id} draft` : `decide ${input.id} ${input.optionId}`;
  if (input.confirmation !== phrase) fail('INVALID_INPUT', '确认短语不匹配');
  const result = await reviewDecision(root, {
    id: input.id, expectedRevision: input.expectedRevision,
  }, {
    async present() {},
    async choose() {
      return useDraft ? { type: 'draft' } : { type: 'option', optionId: input.optionId };
    },
  }, 'local-panel');
  if (result.decision?.status !== 'committed' || result.request?.status !== 'consumed') {
    fail('PLAN_CHANGED', '决定确认未生效，请重新查看');
  }
  return {
    previewOnly: false,
    applied: true,
    decisionId: input.id,
    optionId: useDraft ? null : input.optionId,
    useDraft,
    status: result.decision.status,
    revision: result.revision,
    confirmedBy: result.request.confirmedBy,
  };
}
