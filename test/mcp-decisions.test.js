import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as core from '../src/core/index.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { mutateLedger } from '../src/core/ledger.js';
import { reviewDecision } from '../src/core/requests.js';
import { ledgerPath } from '../src/core/index.js';
import { setup } from '../scripts/fixture.js';
import { callTool, runCli, startServer } from '../scripts/mcp-fixture.js';

function proposal(overrides = {}) {
  return {
    title: '升级接口',
    question: '现在切换到 v2，还是保留 v1？',
    kind: 'api',
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    paths: ['接口.txt', 'new.md'],
    options: [
      {
        id: 'a',
        label: '切换到 v2',
        action: '修改接口，并补迁移说明',
        recommended: true,
        recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
        obligations: ['补迁移说明'],
      },
      { id: 'b', label: '保留 v1', action: '暂缓迁移', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
    ...overrides,
  };
}

const human = (root, id, answer = { type: 'option', optionId: 'a' }) =>
  reviewDecision(root, { id }, { present() {}, choose: () => answer });

test('plan, next, a relayed answer and independent confirmation follow the shared card contract', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);

  const planned = await callTool(server.client, 'beat_plan', { ...proposal(), expectedRevision: 0 });
  assert.equal(planned.isError, false);
  assert.equal(planned.json.revision, 1);
  assert.equal(planned.json.decision.id, 'd-0001');
  assert.equal(planned.json.decision.status, 'proposed');
  assert.equal(planned.json.decision.chosen, null);
  assert.equal(planned.json.automation.applied, false);
  assert.equal(planned.json.automation.reason, 'NO_ACTIVE_GRANT');
  assert.equal(planned.text.includes('contentHash'), false);

  const firstNext = await callTool(server.client, 'beat_next', { expectedRevision: 1 });
  assert.equal(firstNext.isError, false);
  assert.equal(firstNext.json.revision, 2);
  assert.equal(firstNext.json.request.id, 'q-0001');
  assert.equal(firstNext.json.request.status, 'pending');
  assert.equal(firstNext.json.request.expectedRevision, 2);
  assert.equal(firstNext.json.alreadyAsked, false);
  assert.equal(firstNext.json.reused, false);
  assert.equal(firstNext.json.decision.status, 'proposed');
  assert.equal(firstNext.json.decision.options.length, 2);
  assert.equal(firstNext.json.decision.draft, null);
  assert.deepEqual(Object.keys(firstNext.json.request).sort(),
    ['expectedRevision', 'expiresAt', 'id', 'status']);
  assert.equal(firstNext.text.includes('contentHash'), false);
  assert.equal(firstNext.text.includes('confirmedBy'), false);

  const beforeReuse = await readFile(ledgerPath(root));
  const secondNext = await callTool(server.client, 'beat_next', {});
  assert.equal(secondNext.json.revision, 2);
  assert.equal(secondNext.json.request.id, 'q-0001');
  assert.equal(secondNext.json.reused, true);
  assert.equal(secondNext.json.alreadyAsked, false);
  assert.deepEqual(await readFile(ledgerPath(root)), beforeReuse);
  const cliShow = runCli(['show', '--id', 'd-0001', '--json'], root);
  assert.equal(cliShow.status, 0, cliShow.stderr);
  assert.equal(cliShow.json.decision.status, 'proposed');

  const relayed = await callTool(server.client, 'beat_decide', {
    id: 'd-0001', optionId: 'a', source: 'model-relayed',
  });
  assert.equal(relayed.isError, false);
  assert.equal(relayed.json.revision, 3);
  assert.equal(relayed.json.pendingConfirmation, true);
  assert.equal(relayed.json.decision.status, 'answered');
  assert.equal(relayed.json.decision.chosen, null);
  assert.equal(relayed.json.decision.draft.origin, 'model-relayed');
  assert.equal(relayed.json.decision.draft.optionId, 'a');
  assert.match(relayed.json.note, /human must confirm/i);
  assert.equal(relayed.text.includes('confirmedBy'), false);
  const afterRelay = await core.readLedger(root);
  assert.equal(afterRelay.decisions[0].status, 'answered');
  assert.equal(afterRelay.decisions[0].chosen, null);
  assert.equal(afterRelay.facts.length, 0);
  assert.equal(afterRelay.obligations.length, 0);
  assert.equal(afterRelay.requests.every(request => request.origin !== 'author'), true);

  const stale = await callTool(server.client, 'beat_plan', { ...proposal(), expectedRevision: 2 });
  assert.equal(stale.isError, true);
  assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
  assert.equal(stale.json.revision, 3);
  assert.equal(stale.json.error.details.expectedRevision, 2);
  assert.equal(stale.json.error.details.actualRevision, 3);

  const confirmed = await human(root, 'd-0001');
  assert.equal(confirmed.decision.status, 'committed');
  assert.equal(confirmed.decision.resolvedBy, 'human');
  assert.equal(confirmed.decision.chosen.optionId, 'a');
  assert.equal(confirmed.request.origin, 'author');
  const ledger = await core.readLedger(root);
  assert.equal(ledger.facts[0].value, 2);
  assert.equal(ledger.obligations[0].text, '补迁移说明');

  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.json.revision, confirmed.revision);
  assert.equal(status.json.scope.counts.pending, 0);
  assert.equal(status.json.scope.next, null);
  assert.deepEqual(status.json.project.counts, { decisions: 1, committed: 1, facts: 1, obligations: 1 });
  const compiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(compiled.json.facts.map(fact => [fact.entity, fact.key, fact.value, fact.valueType,
    fact.sourceDecision, fact.sourceKind]), [['api', 'version', 2, 'number', 'd-0001', 'api']]);
  assert.deepEqual(compiled.json.obligations.map(item => [item.text, item.status]), [['补迁移说明', 'open']]);
  assert.deepEqual(compiled.json.outputs.map(item => [item.decisionId, item.status, item.verified]),
    [['d-0001', 'missing', false]]);
  assert.equal(compiled.json.pending.length, 0);

  const gate = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(gate.json.allowed, false);
  assert.equal(gate.json.code, 'ARTIFACT_REQUIRED');
  assert.equal(gate.json.revision, confirmed.revision);

  const verified = await callTool(server.client, 'beat_verify', { id: 'd-0001' });
  assert.equal(verified.isError, true);
  assert.equal(verified.json.error.code, 'ARTIFACT_REQUIRED');
  assert.equal(verified.json.revision, confirmed.revision);

  const shown = runCli(['show', '--id', 'd-0001', '--json'], root);
  assert.equal(shown.json.revision, confirmed.revision);
  assert.equal(shown.json.facts[0].value, 2);
  assert.equal(runCli(['list', '--json'], root).json.decisions[0].status, 'committed');
});

test('approval claims, identity fields and incomplete answers cannot approve through beat_decide', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  await callTool(server.client, 'beat_plan', { ...proposal(), expectedRevision: 0 });
  const bytes = await readFile(ledgerPath(root));
  for (const fields of [
    { source: 'author' }, { source: 'imported' }, { confirmRelayed: true }, { confirmedBy: 'local-terminal' },
    { resolvedBy: 'human' }, { host: 'cli' }, { chosenSource: 'author' }, { requestId: 'q-0001' },
    { contentHash: 'a'.repeat(64) }, { apply: true }, { force: true }, { delegation: {} },
  ]) {
    const result = await callTool(server.client, 'beat_decide', { id: 'd-0001', optionId: 'a', ...fields });
    assert.equal(result.isError, true, JSON.stringify(fields));
    assert.equal(result.json.error.code, 'INVALID_INPUT');
    assert.equal(result.json.revision, 1);
  }
  const both = await callTool(server.client, 'beat_decide', {
    id: 'd-0001', optionId: 'a', customText: 'also custom',
  });
  assert.equal(both.isError, true);
  assert.equal(both.json.error.code, 'INVALID_INPUT');
  const empty = await callTool(server.client, 'beat_decide', { id: 'd-0001' });
  assert.equal(empty.isError, true);
  assert.equal(empty.json.error.code, 'INVALID_INPUT');
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);
  const ledger = await core.readLedger(root);
  assert.equal(ledger.facts.length, 0);
  assert.equal(ledger.obligations.length, 0);
  assert.equal(ledger.decisions[0].status, 'proposed');
  assert.equal(ledger.decisions[0].chosen, null);
  assert.equal(ledger.decisions[0].draft, null);

  const valid = await callTool(server.client, 'beat_decide', {
    id: 'd-0001', optionId: 'a', source: 'model-relayed',
  });
  assert.equal(valid.isError, false);
  assert.equal(valid.json.pendingConfirmation, true);
  assert.equal(valid.json.decision.status, 'answered');
});

test('an expired request is replaced without treating timeout as approval, and cancellation releases the gate', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  await callTool(server.client, 'beat_plan', { ...proposal(), expectedRevision: 0 });
  const firstNext = await callTool(server.client, 'beat_next', { expectedRevision: 1 });
  assert.equal(firstNext.json.request.id, 'q-0001');
  assert.equal(firstNext.json.revision, 2);

  const revision = (await core.readLedger(root)).revision;
  await mutateLedger(root, ledger => {
    const request = ledger.requests.find(item => item.id === 'q-0001');
    request.expiresAt = new Date(Date.now() - 60_000).toISOString();
  });
  const expiredGate = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(expiredGate.json.allowed, false);
  assert.equal(expiredGate.json.code, 'PENDING_DECISIONS');
  const expiredNext = await callTool(server.client, 'beat_next', { expectedRevision: revision + 1 });
  assert.equal(expiredNext.isError, false);
  assert.notEqual(expiredNext.json.request.id, 'q-0001');
  assert.equal(expiredNext.json.request.status, 'pending');
  assert.equal(expiredNext.json.reused, false);
  assert.equal(Date.parse(expiredNext.json.request.expiresAt) > Date.now(), true);
  const ledgerAfterExpiry = await core.readLedger(root);
  assert.equal(ledgerAfterExpiry.requests.find(item => item.id === 'q-0001').status, 'expired');
  assert.equal(ledgerAfterExpiry.decisions[0].status, 'proposed');
  assert.equal(ledgerAfterExpiry.decisions[0].chosen, null);
  assert.equal(ledgerAfterExpiry.facts.length, 0);

  const cancelled = await human(root, 'd-0001', { type: 'cancel' });
  assert.equal(cancelled.decision.status, 'cancelled');
  assert.equal(cancelled.decision.chosen, null);
  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.json.scope.counts.pending, 0);
  assert.equal(status.json.scope.next, null);
  const released = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(released.json.allowed, true);
  assert.equal(released.json.code, 'OK');
  assert.equal((await core.readLedger(root)).facts.length, 0);
});

test('a custom answer stays a draft until structured changes are supplied and a human confirms', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  await callTool(server.client, 'beat_plan', { ...proposal(), expectedRevision: 0 });
  const draft = await callTool(server.client, 'beat_decide', { id: 'd-0001', customText: '先做双版本' });
  assert.equal(draft.isError, false);
  assert.equal(draft.json.pendingConfirmation, true);
  assert.equal(draft.json.decision.status, 'answered');
  assert.equal(draft.json.decision.draft.origin, 'model-relayed');
  assert.equal(draft.json.decision.draft.customText, '先做双版本');
  assert.deepEqual(draft.json.decision.draft.changes, []);
  assert.equal((await core.readLedger(root)).facts.length, 0);

  await assert.rejects(human(root, 'd-0001', { type: 'draft' }), { code: 'PENDING_STRUCTURED_CHANGES' });
  assert.equal((await core.readLedger(root)).decisions[0].status, 'answered');

  const supplemented = await callTool(server.client, 'beat_decide', {
    id: 'd-0001',
    changes: [{ entity: 'api', key: 'version', from: 1, to: 'v1+v2', evidenceId: 'doc' }],
  });
  assert.equal(supplemented.isError, false);
  assert.equal(supplemented.json.pendingConfirmation, true);
  assert.equal(supplemented.json.decision.draft.customText, '先做双版本');
  assert.equal(supplemented.json.decision.draft.changesOrigin, 'model-relayed');
  assert.equal(supplemented.json.decision.draft.changes[0].to, 'v1+v2');
  assert.equal((await core.readLedger(root)).facts.length, 0);

  const conflict = await callTool(server.client, 'beat_decide', { id: 'd-0001', customText: '另写一个' });
  assert.equal(conflict.isError, true);
  assert.equal(conflict.json.error.code, 'DRAFT_CONFLICT');

  const confirmed = await human(root, 'd-0001', { type: 'draft' });
  assert.equal(confirmed.decision.status, 'committed');
  assert.equal(confirmed.decision.chosen.customText, '先做双版本');
  assert.equal(confirmed.decision.chosen.source, 'author-custom');
  const compiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(compiled.json.facts.map(fact => [fact.key, fact.value, fact.valueType]),
    [['version', 'v1+v2', 'string']]);
});

test('concurrent duplicate proposals and relays allow one transition and never double-write', { timeout: 90000 }, async t => {
  const root = await setup(t);
  const one = await startServer(t, root);
  const two = await startServer(t, root);
  const [left, right] = await Promise.all([
    callTool(one.client, 'beat_plan', { ...proposal(), expectedRevision: 0 }),
    callTool(two.client, 'beat_plan', { ...proposal(), expectedRevision: 0 }),
  ]);
  const outcomes = [left, right];
  assert.equal(outcomes.filter(item => !item.isError).length, 1);
  const loser = outcomes.find(item => item.isError);
  assert.equal(loser.json.error.code, 'REVISION_CONFLICT');
  let ledger = await core.readLedger(root);
  assert.equal(ledger.revision, 1);
  assert.equal(ledger.decisions.length, 1);

  const next = await callTool(one.client, 'beat_next', { expectedRevision: 1 });
  assert.equal(next.json.request.id, 'q-0001');
  const before = await readFile(ledgerPath(root));
  const [relayA, relayB] = await Promise.all([
    callTool(one.client, 'beat_decide', { id: 'd-0001', optionId: 'a' }),
    callTool(two.client, 'beat_decide', { id: 'd-0001', optionId: 'a' }),
  ]);
  assert.equal(relayA.isError, false);
  assert.equal(relayB.isError, false);
  assert.equal(relayA.json.revision, relayB.json.revision);
  assert.equal(relayA.json.pendingConfirmation, true);
  assert.equal(relayB.json.pendingConfirmation, true);
  ledger = await core.readLedger(root);
  assert.equal(ledger.decisions.length, 1);
  assert.equal(ledger.decisions[0].status, 'answered');
  assert.equal(ledger.decisions[0].draft.optionId, 'a');
  assert.equal(ledger.facts.length, 0);
  assert.equal(ledger.requests.filter(request => request.status === 'pending' || request.status === 'displayed').length, 0);
  const once = await core.readLedger(root);
  await callTool(two.client, 'beat_decide', { id: 'd-0001', optionId: 'a' });
  assert.deepEqual(await core.readLedger(root), once);
  assert.notDeepEqual(await readFile(ledgerPath(root)), before);
});

test('an auto-committed proposal cannot consume the user delegation twice after a lost response', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const grant = await authorizeAuto(root, {
    scopeId: 'default', kind: 'dependency', paths: ['接口.txt'], entity: 'api', key: 'version',
    expectedRevision: 0,
  }, async () => true);
  assert.equal(grant.granted, true);
  assert.equal(grant.revision, 1);
  const server = await startServer(t, root);
  const before = await callTool(server.client, 'beat_status');
  assert.equal(before.json.auto.id, 'g-0001');
  assert.equal(before.json.auto.remaining, 5);

  const base = proposal({
    kind: 'dependency',
    paths: ['接口.txt'],
    options: [
      {
        id: 'a', label: '升级', action: '修改接口', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  });
  const missingRevision = await callTool(server.client, 'beat_plan', base);
  assert.equal(missingRevision.isError, true);
  assert.equal((await core.readLedger(root)).revision, 1);
  assert.equal((await core.readLedger(root)).decisions.length, 0);

  const forged = await callTool(server.client, 'beat_plan', { ...base, expectedRevision: 1, delegation: 'g-0001' });
  assert.equal(forged.isError, true);
  assert.equal((await core.readLedger(root)).revision, 1);

  const planned = await callTool(server.client, 'beat_plan', { ...base, expectedRevision: 1 });
  assert.equal(planned.isError, false);
  assert.equal(planned.json.revision, 2);
  assert.equal(planned.json.decision.status, 'committed');
  assert.equal(planned.json.decision.resolvedBy, 'policy');
  assert.equal(planned.json.decision.chosen.optionId, 'a');
  assert.equal(planned.json.decision.chosen.source, 'recommended');
  assert.equal(planned.json.automation.applied, true);
  assert.equal(planned.text.includes('contentHash'), false);
  assert.equal(planned.text.includes('confirmedBy'), false);

  let ledger = await core.readLedger(root);
  assert.equal(ledger.decisions.length, 1);
  assert.equal(ledger.facts.length, 1);
  assert.equal(ledger.facts[0].value, 2);
  assert.equal(ledger.requests.filter(request => request.origin === 'policy' && request.status === 'consumed').length, 1);
  const after = await callTool(server.client, 'beat_status');
  assert.equal(after.json.auto.remaining, 4);
  assert.equal(after.json.project.counts.facts, 1);
  assert.equal(after.json.project.counts.committed, 1);

  const retry = await callTool(server.client, 'beat_plan', { ...base, expectedRevision: 1 });
  assert.equal(retry.isError, true);
  assert.equal(retry.json.error.code, 'REVISION_CONFLICT');
  assert.equal(retry.json.revision, 2);
  ledger = await core.readLedger(root);
  assert.equal(ledger.revision, 2);
  assert.equal(ledger.decisions.length, 1);
  assert.equal(ledger.facts.length, 1);
  assert.equal(ledger.requests.filter(request => request.origin === 'policy').length, 1);

  await server.close();
  const reconnected = await startServer(t, root);
  const status = await callTool(reconnected.client, 'beat_status');
  assert.equal(status.json.revision, 2);
  assert.equal(status.json.auto.remaining, 4);
  assert.equal(status.json.project.counts.committed, 1);
  const compiled = await callTool(reconnected.client, 'beat_compile');
  assert.deepEqual(compiled.json.facts.map(fact => [fact.key, fact.value]), [['version', 2]]);
});
