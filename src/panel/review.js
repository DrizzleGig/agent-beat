import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { prepareDecision, planDecision } from '../core/decisions.js';
import { fail } from '../core/errors.js';
import { submitReviewedChoice } from '../core/requests.js';
import { normalizeDecisionInput, OPEN_DECISION_STATUSES } from '../core/schema.js';
import { creationResult, panelPlanInput } from './writes.js';

const ordinary = d => ['low', 'medium'].includes(d.risk) && d.action !== 'gate';
const evidenceView = d => d.evidence.map(({ capturedAt, ...item }) => item);
function stale() { fail('REQUEST_CHANGED', '核对内容已变化或过期，请重新预览'); }

// A review ticket is bound to the authenticated session and exact payload.
// Never place it in a URL, ledger or state poll. A ticket can only be used once.
export function panelReviews(root, scopeId, now) {
  const pending = new Map();
  async function preview(session, ledger, input) {
    if (ledger.revision !== input.expectedRevision) stale();
    const binding = { scopeId, expectedRevision: ledger.revision, expectedHash: ledger.integrity.ledgerHash };
    const entry = { binding, session, expires: now() + 300000 };
    let view;
    if (input.type === 'plan') {
      const plan = panelPlanInput({ ...input.plan, expectedRevision: ledger.revision }, scopeId);
      const { decision: d, automation } = await prepareDecision(root, ledger, normalizeDecisionInput(plan));
      entry.plan = plan;
      entry.evidence = evidenceView(d);
      entry.automatic = automation.applied;
      if (!ordinary(d) || automation.applied) entry.phrase = 'plan ' + ledger.revision;
      view = { title: d.title, question: d.question, options: d.options, kind: d.kind,
        paths: d.paths, dependsOn: d.dependsOn, evidence: entry.evidence, risk: d.risk,
        automatic: automation.applied, recommendedOptionId: d.recommendedOptionId };
    } else if (input.type === 'choice') {
      const d = ledger.decisions.find(d => d.scopeId === scopeId && d.id === input.id);
      if (!d || !ordinary(d) || d.draft || d.forkedFrom || !OPEN_DECISION_STATUSES.includes(d.status) ||
          !d.options.some(o => o.id === input.optionId)) fail('INVALID_INPUT', '该选择需要单独确认');
      entry.choice = { id: d.id, optionId: input.optionId };
    } else fail('INVALID_INPUT', '未知的核对类型');
    for (const [key, item] of pending) if (item.expires <= now()) pending.delete(key);
    if (pending.size >= 16) pending.delete(pending.keys().next().value);
    const ticket = randomBytes(24).toString('base64url');
    pending.set(ticket, entry);
    return { previewOnly: true, ticket, view, phrase: entry.phrase ?? null };
  }
  async function confirm(session, ledger, input) {
    const item = pending.get(input.ticket);
    if (!item || session !== item.session) stale();
    pending.delete(input.ticket);
    const { binding, choice, plan, phrase } = item;
    if (item.expires <= now() || ledger.integrity.ledgerHash !== binding.expectedHash ||
        ledger.revision !== binding.expectedRevision || input.expectedRevision !== ledger.revision) stale();
    if (Object.keys(input).some(key => !['ticket', 'expectedRevision', 'confirmation'].includes(key)) ||
        input.confirmation !== (phrase ?? true)) fail('INVALID_INPUT', '未确认预览内容');
    if (choice) {
      const result = await submitReviewedChoice(root, { ...binding, id: choice.id },
        { type: 'option', optionId: choice.optionId }, 'local-panel');
      return { applied: result.decision.status === 'committed', revision: result.revision, decisionId: choice.id };
    }
    const result = await planDecision(root, plan, { ...binding, validatePreview(d, automation) {
      if (item.automatic !== automation.applied || !isDeepStrictEqual(item.evidence, evidenceView(d))) stale();
    } });
    return creationResult(result);
  }
  return { preview, confirm };
}
