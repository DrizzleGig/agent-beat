import { audit, getScope } from './decisions.js';
import { fail } from './errors.js';
import { mutateLedger } from './ledger.js';
import { assertText } from './schema.js';

const transitions = { done: 'done', waive: 'waived', reopen: 'open' };
const origins = new Set(['local-panel', 'dsh-client', 'local-terminal']);

// Keep the existing open/done/waived ledger representation. Rollback only
// waives open items and sets revertedBy. That transition is never reversible
// through this interface. No task operation applies facts or edits a file.
export async function changeObligation(root, input, origin) {
  const { id, decisionId, scopeId, action, reason, expectedRevision, expectedHash } = input;
  if (!origins.has(origin) || typeof action !== 'string' || !Object.hasOwn(transitions, action) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof expectedHash !== 'string') {
    fail('INVALID_INPUT', '请重新查看待办后选择操作');
  }
  const note = action === 'waive' ? assertText(reason, '免除原因', { max: 200 }) : null;
  if (action !== 'waive' && reason != null) fail('INVALID_INPUT', '只有免除待办需要说明原因');
  const { ledger, result } = await mutateLedger(root, draft => {
    if (draft.integrity.ledgerHash !== expectedHash) fail('REQUEST_CHANGED', '待办已更新，请刷新');
    getScope(draft, scopeId);
    const decision = draft.decisions.find(d => d.id === decisionId && d.scopeId === scopeId);
    const task = draft.obligations.find(o => o.id === id && o.sourceDecision === decisionId);
    if (!task || !decision) fail('INVALID_INPUT', '当前决定中没有此待办');
    if (decision.status !== 'committed' || task.revertedBy ||
        (action === 'reopen' ? task.status === 'open' : task.status !== 'open')) {
      fail('REQUEST_CHANGED', '此待办已处理或所在路线已撤回，请刷新');
    }
    task.status = transitions[action];
    audit(draft, 'obligation-' + action, decisionId, note, { host: origin, agentId: null });
    draft.audit.at(-1).obligationId = task.id;
    return { id, decisionId, status: task.status };
  }, { expectedRevision });
  return { ...result, applied: true, revision: ledger.revision };
}

// Human surfaces only. The compiled context remains limited to open items.
export function taskRows(ledger, scopeId) {
  const active = new Set(ledger.decisions.filter(d => d.scopeId === scopeId &&
    d.status === 'committed').map(d => d.id));
  const rows = new Map(ledger.obligations.filter(o => active.has(o.sourceDecision) && !o.revertedBy)
    .map(({ id, text, status, sourceDecision, due }) => [id, {
      id, text, status, sourceDecision, due: due ?? null, history: [],
    }]));
  for (const item of ledger.audit) {
    const task = rows.get(item.obligationId);
    if (!task || task.sourceDecision !== item.target || !item.action.startsWith('obligation-')) continue;
    const action = item.action.slice('obligation-'.length);
    if (Object.hasOwn(transitions, action)) task.history.push({
      action, at: item.at, reason: action === 'waive' ? item.reason : null,
    });
  }
  return [...rows.values()];
}
