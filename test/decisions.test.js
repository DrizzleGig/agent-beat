import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentBeatError,
  decideDecision,
  gateProject,
  getStatus,
  initLedger,
  nextDecision,
  planDecision,
  readLedger,
} from '../src/core/index.js';

function options(change = { entity: 'repo.api', key: 'version', from: 'v1', to: 'v2' }) {
  return [
    {
      id: 'a',
      label: '升级',
      action: '改接口版本',
      costs: ['回归测试'],
      outcomes: ['新契约'],
      informationGain: ['确认兼容性'],
      risks: ['破坏调用方'],
      changes: [change],
    },
    {
      id: 'b',
      label: '暂缓',
      action: '保持现状',
      changes: [],
      statusQuo: true,
      noChangeReason: '暂不改动',
    },
  ];
}

function errorCode(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof AgentBeatError);
    return error.code;
  }
  assert.fail('expected an AgentBeatError');
}

test('plan -> next -> decide writes facts, request, and clears the gate', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-decisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo', domain: 'code' });

  const planned = await planDecision(root, {
    title: '升级 API 版本',
    question: '是否现在升级到 v2？',
    kind: 'api',
    options: options(),
  });
  assert.equal(planned.decision.id, 'd-0001');
  assert.equal(planned.decision.risk, 'high');
  assert.equal(planned.policy.action, 'gate');

  const before = await gateProject(root, { tool: 'write', path: 'src/api.ts' });
  assert.equal(before.allowed, false);
  assert.equal(before.code, 'PENDING_DECISIONS');

  const asked = await nextDecision(root);
  assert.equal(asked.decision.status, 'asked');

  const decided = await decideDecision(root, { id: 'd-0001', optionId: 'a', source: 'author' });
  assert.equal(decided.decision.status, 'committed');
  assert.equal(decided.request.origin, 'author');
  assert.equal(decided.decision.requestId, decided.request.id);

  const ledger = await readLedger(root);
  assert.equal(ledger.facts.length, 1);
  assert.equal(ledger.facts[0].value, 'v2');
  assert.equal(ledger.requests.length, 1);
  assert.equal(ledger.decisions[0].status, 'committed');

  const after = await gateProject(root, { tool: 'write', path: 'src/api.ts' });
  assert.equal(after.allowed, true);

  const status = await getStatus(root);
  assert.equal(status.counts.pending, 0);
  assert.equal(status.counts.committed, 1);
  assert.equal(status.counts.facts, 1);
});

test('model-relayed commit requires explicit confirmation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-decisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await planDecision(root, {
    title: '改接口', question: '改吗？', kind: 'api', options: options(),
  });

  await assert.rejects(
    () => decideDecision(root, { id: 'd-0001', optionId: 'a', source: 'model-relayed' }),
    (error) => error.code === 'RELAYED_CONFIRMATION_REQUIRED',
  );

  const decided = await decideDecision(root, {
    id: 'd-0001', optionId: 'a', source: 'model-relayed', confirmRelayed: true,
  });
  assert.equal(decided.request.origin, 'model-relayed');
});

test('author-custom requires structured changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-decisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await planDecision(root, {
    title: '改接口', question: '改吗？', kind: 'api', options: options(),
  });

  await assert.rejects(
    () => decideDecision(root, { id: 'd-0001', customText: '先不改' }),
    (error) => error.code === 'PENDING_STRUCTURED_CHANGES',
  );

  const decided = await decideDecision(root, {
    id: 'd-0001',
    customText: '改成 v3',
    changes: [{ entity: 'repo.api', key: 'version', from: null, to: 'v3' }],
  });
  assert.equal(decided.decision.chosen.source, 'author-custom');
  assert.equal(decided.decision.chosen.customText, '改成 v3');
});

test('a stale fact blocks a later conflicting change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-decisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });

  await planDecision(root, {
    title: '第一次', question: '改吗？', kind: 'api',
    options: options({ entity: 'repo.api', key: 'version', from: 'v1', to: 'v2' }),
  });
  await decideDecision(root, { id: 'd-0001', optionId: 'a' });

  await planDecision(root, {
    title: '第二次', question: '再改吗？', kind: 'api',
    options: options({ entity: 'repo.api', key: 'version', from: 'v1', to: 'v3' }),
  });
  await assert.rejects(
    () => decideDecision(root, { id: 'd-0002', optionId: 'a' }),
    (error) => error.code === 'STALE_FACT',
  );
});

test('only one asked decision is allowed at a time', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-decisions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await planDecision(root, { title: '一', question: '一？', kind: 'api', options: options() });
  await nextDecision(root);
  await assert.rejects(
    () => planDecision(root, { title: '二', question: '二？', kind: 'api', options: options() }),
    (error) => error.code === 'ONE_AT_A_TIME',
  );
});
