import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../src/core/index.js';
import { mutateLedger } from '../src/core/ledger.js';
import { reviewDecision } from '../src/core/requests.js';

const { initLedger, readLedger, ledgerPath, backupPath, gateProject, getStatus, planDecision,
  nextDecision, decideDecision, getDecision, factHistory } = core;

function proposal(from = 'v1', to = 'v2', scopeId = 'default') {
  return { scopeId, title: '接口版本', question: '是否升级？', kind: 'api',
    evidence: [{ id: 'e-1', kind: 'file', path: 'api.txt' }], options: [
    { id: 'a', label: '升级', action: '更新版本', recommended: true, recommendationReason: '新功能需要',
      changes: [{ entity: 'repo.api', key: 'version', from, to }], obligations: ['补迁移说明'] },
    { id: 'b', label: '暂缓', action: '保留', changes: [], statusQuo: true, noChangeReason: '避免破坏兼容性' },
  ] };
}

async function fixture(t, input = proposal()) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-choices-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  await writeFile(join(root, 'api.txt'), 'current version');
  await planDecision(root, input);
  return root;
}

function choose(root, answer, id = 'd-0001', hooks = {}) {
  return reviewDecision(root, { id }, { present() {}, choose: () => answer, ...hooks });
}
const a = { type: 'option', optionId: 'a' };
const pair = root => Promise.all([readFile(ledgerPath(root)), readFile(backupPath(root))]);

test('B1: one open question per scope, independent scopes may proceed', async t => {
  const root = await fixture(t);
  for (const step of [async () => {}, () => nextDecision(root), () => decideDecision(root, {
    id: 'd-0001', customText: '做双版本',
  })]) {
    await step();
    await assert.rejects(planDecision(root, proposal()), { code: 'ONE_AT_A_TIME' });
  }
  await mutateLedger(root, l => l.scopes.push({ id: 'other', status: 'active' }));
  await planDecision(root, proposal('v1', 'v3', 'other'));
  assert.equal((await getStatus(root, { scopeId: 'other' })).next.id, 'd-0002');
});

test('preview is not presentation and only a reviewed choice writes facts and obligations', async t => {
  const root = await fixture(t);
  const preview = await nextDecision(root);
  assert.equal(preview.decision.status, 'proposed');
  assert.equal(preview.decision.askedAt, null);
  assert.equal(preview.request.status, 'pending');
  assert.equal(preview.request.expectedRevision, 2);
  assert.equal((await nextDecision(root)).request.id, preview.request.id);
  assert.equal((await gateProject(root)).allowed, false);
  const result = await choose(root, a, 'd-0001', {
    async present(card) {
      assert.equal(card.decision.options[0].recommendationReason, '新功能需要');
      assert.equal((await readLedger(root)).decisions[0].askedAt, null);
    },
    async choose(card) {
      assert.equal(card.decision.status, 'asked');
      assert.equal(card.request.status, 'displayed');
      const lock = await core.acquireLock(root, { timeoutMs: 100 });
      await lock.release();
      return a;
    },
  });
  assert.equal(result.request.status, 'consumed');
  assert.equal(result.request.origin, 'author');
  assert.equal(result.request.confirmedBy, 'local-terminal');
  assert.equal(result.request.id, preview.request.id);
  assert.equal(result.decision.resolvedBy, 'human');
  assert.equal(result.decision.requestId, result.request.id);
  assert.equal(result.decision.chosen.optionId, 'a');
  assert.equal((await gateProject(root)).allowed, true);
  const ledger = await readLedger(root);
  assert.equal(ledger.facts[0].value, 'v2');
  assert.equal(ledger.obligations.length, 1);
  const before = await pair(root);
  await assert.rejects(choose(root, a), { code: 'ALREADY_COMMITTED' });
  await assert.rejects(decideDecision(root, { id: 'd-0001', optionId: 'a' }), { code: 'ALREADY_COMMITTED' });
  assert.deepEqual(await pair(root), before);
});

test('declared identity, approval flags, serializable receipts and imported provenance cannot commit', async t => {
  const root = await fixture(t);
  const { request } = await nextDecision(root);
  const before = await pair(root);
  for (const fields of [
    { source: 'author' }, { source: 'imported' }, { source: 'model-relayed', confirmRelayed: true },
    { host: 'cli' }, { chosenSource: 'author' }, { requestId: request.id, contentHash: request.contentHash },
    { resolvedBy: 'human' }, { confirmedBy: 'local-terminal' },
  ]) {
    await assert.rejects(decideDecision(root, { id: 'd-0001', optionId: 'a', ...fields }), { code: 'INVALID_INPUT' });
  }
  assert.deepEqual(await pair(root), before);
  assert.equal('reviewDecision' in core, false);
  assert.equal('mutateLedger' in core, false);
});

test('a relayed choice remains a draft until independent confirmation, with both sources retained', async t => {
  const root = await fixture(t);
  const args = { id: 'd-0001', optionId: 'a', source: 'model-relayed' };
  const draft = await decideDecision(root, args);
  assert.equal(draft.decision.status, 'answered');
  assert.equal(draft.decision.chosen, null);
  assert.equal((await decideDecision(root, args)).revision, draft.revision);
  assert.equal((await readLedger(root)).facts.length, 0);
  assert.equal((await gateProject(root)).allowed, false);
  const accepted = await choose(root, { type: 'draft' });
  assert.equal(accepted.request.origin, 'model-relayed');
  assert.equal(accepted.request.confirmedBy, 'local-terminal');
  assert.equal(accepted.decision.chosen.optionId, 'a');
});

test('reviewer can override a recommendation and a relayed answer without a new fact', async t => {
  const root = await fixture(t);
  await decideDecision(root, { id: 'd-0001', optionId: 'a' });
  await choose(root, { type: 'option', optionId: 'b' });
  const { decision, requests } = await getDecision(root, 'd-0001');
  assert.equal(decision.recommendedOptionId, 'a');
  assert.equal(decision.draft.optionId, 'a');
  assert.equal(decision.chosen.optionId, 'b');
  assert.equal(requests.at(-1).origin, 'author');
  assert.equal((await readLedger(root)).facts.length, 0);
  assert.equal((await readLedger(root)).obligations.length, 0);
});

test('B3: custom text survives reopening, supplementing the diff requires another review', async t => {
  const root = await fixture(t);
  const text = '  先做双版本，保留 v1  ';
  const saved = await choose(root, { type: 'custom', customText: text });
  assert.equal(saved.decision.status, 'answered');
  const card = await nextDecision(root);
  assert.equal(card.decision.draft.customText, text);
  assert.equal(card.decision.draft.origin, 'author');
  await assert.rejects(choose(root, { type: 'draft' }), { code: 'PENDING_STRUCTURED_CHANGES' });
  const changes = [{ entity: 'repo.api', key: 'version', from: 'v1', to: 'v1+v2' }];
  await decideDecision(root, { id: 'd-0001', changes });
  await assert.rejects(decideDecision(root, { id: 'd-0001', customText: 'overwrite', changes }), { code: 'DRAFT_CONFLICT' });
  const pending = await readLedger(root);
  assert.equal(pending.facts.length, 0);
  assert.equal(pending.decisions[0].draft.customText, text);
  assert.equal(pending.decisions[0].draft.changesOrigin, 'model-relayed');
  const approved = await choose(root, { type: 'draft' });
  assert.equal(approved.decision.chosen.customText, text);
  assert.equal(approved.request.answer, text);
  assert.equal((await readLedger(root)).facts[0].value, 'v1+v2');
});

test('interrupted or deferred review leaves the gate closed, explicit cancellation releases it', async t => {
  const root = await fixture(t);
  await assert.rejects(choose(root, a, 'd-0001', { present() { throw new Error('offline'); } }), /offline/);
  assert.equal((await readLedger(root)).decisions[0].status, 'proposed');
  const first = await choose(root, { type: 'defer' });
  assert.equal(first.decision.status, 'asked');
  const again = await choose(root, { type: 'defer' });
  assert.equal(again.revision, first.revision);
  assert.equal((await gateProject(root)).allowed, false);
  const end = await choose(root, { type: 'cancel' });
  assert.equal(end.decision.status, 'cancelled');
  assert.equal(end.request.status, 'cancelled');
  assert.equal(end.decision.chosen, null);
  assert.equal((await gateProject(root)).allowed, true);
  await assert.rejects(choose(root, a), { code: 'DECISION_CLOSED' });
  await planDecision(root, proposal());
  const ledger = await readLedger(root);
  assert.equal(ledger.audit.filter(x => x.action === 'ask').length, 1);
  assert.equal(ledger.facts.length, 0);
});

test('B6: facts retain typed predecessors, including across scopes', async t => {
  const root = await fixture(t, proposal(0, 1));
  await choose(root, a);
  await mutateLedger(root, l => l.scopes.push({ id: 'other', status: 'active' }));
  await planDecision(root, proposal('1', 2, 'other'));
  await assert.rejects(choose(root, a, 'd-0002'), { code: 'STALE_FACT' });
  await choose(root, { type: 'cancel' }, 'd-0002');
  await planDecision(root, proposal(1, 2, 'other'));
  await choose(root, a, 'd-0003');
  const { facts } = await factHistory(root, { entity: 'repo.api', key: 'version' });
  assert.deepEqual(facts.map(f => [f.value, f.status, f.sourceDecision, f.previousFactId]), [
    [1, 'superseded', 'd-0001', null], [2, 'active', 'd-0003', 'f-0001'],
  ]);
  assert.equal((await getStatus(root)).counts.facts, 1);
  const ledger = await readLedger(root);
  ledger.facts[0].status = 'active';
  assert.throws(() => core.validateLedger(ledger, { verifyHash: false }), { code: 'LEDGER_CORRUPT' });
  ledger.facts[0].status = 'superseded';
  ledger.facts[1].previousFactId = 'f-0002';
  assert.throws(() => core.validateLedger(ledger, { verifyHash: false }), { code: 'LEDGER_CORRUPT' });
  ledger.facts[1].previousFactId = null;
  assert.throws(() => core.validateLedger(ledger, { verifyHash: false }), { code: 'LEDGER_CORRUPT' });
});

test('a consumed draft cannot be relabeled as an original human answer or pointed at a new option', async t => {
  const root = await fixture(t);
  await decideDecision(root, { id: 'd-0001', optionId: 'a' });
  await choose(root, { type: 'draft' });
  for (const edit of [
    ledger => { ledger.requests[0].origin = 'author'; },
    ledger => { ledger.requests[0].draft.optionId = 'b'; },
    ledger => { ledger.decisions[0].chosen.optionId = 'b'; },
    ledger => { ledger.requests[0].displayedAt = null; },
    ledger => { ledger.requests[0].contentHash = 'a'.repeat(64); },
  ]) {
    const ledger = await readLedger(root);
    edit(ledger);
    ledger.integrity.ledgerHash = core.computeLedgerHash(ledger);
    assert.throws(() => core.validateLedger(ledger), { code: 'LEDGER_CORRUPT' });
  }
});

test('a late stale fact rejects the whole multi-change choice, including earlier facts and obligations', async t => {
  const root = await fixture(t);
  await choose(root, a);
  const input = proposal('outdated', 'new');
  input.options[0].changes.unshift({ entity: 'other', key: 'status', from: null, to: true });
  const { decision } = await planDecision(root, input);
  const shown = await choose(root, { type: 'defer' }, decision.id);
  const before = await pair(root);
  await assert.rejects(choose(root, a, decision.id), { code: 'STALE_FACT' });
  assert.deepEqual(await pair(root), before);
  const ledger = await readLedger(root);
  assert.equal(ledger.revision, shown.revision);
  assert.equal(ledger.facts.length, 1);
  assert.equal(ledger.obligations.length, 1);
  assert.equal(ledger.requests.at(-1).status, 'displayed');
});

test('a changed card is refused even if its outer ledger hash was recomputed without a version bump', async t => {
  for (const edit of [
    d => { d.options.reverse(); },
    d => { d.options[0].costs = ['additional cost']; },
    d => { d.options[0].changes[0].to = 'v3'; },
    d => { d.evidence[0].hash = 'a'.repeat(64); },
    d => { d.question = 'Another question?'; },
  ]) {
    const root = await fixture(t);
    let before;
    await assert.rejects(choose(root, a, 'd-0001', {
      async choose() {
        const ledger = await readLedger(root);
        edit(ledger.decisions[0]);
        ledger.integrity.ledgerHash = core.computeLedgerHash(ledger);
        await writeFile(ledgerPath(root), JSON.stringify(ledger));
        before = await pair(root);
        return a;
      },
    }), { code: 'REQUEST_CHANGED' });
    assert.deepEqual(await pair(root), before);
    assert.equal((await readLedger(root)).facts.length, 0);
  }
});

test('expired requests fail closed, refresh once and do not increment the question count', async t => {
  const root = await fixture(t);
  let before;
  await assert.rejects(choose(root, a, 'd-0001', {
    async choose(card) {
      before = await pair(root);
      const expired = Date.parse(card.request.expiresAt) + 1;
      t.mock.method(Date, 'now', () => expired);
      return a;
    },
  }), { code: 'REQUEST_EXPIRED' });
  assert.deepEqual(await pair(root), before);
  const refreshed = await nextDecision(root);
  assert.equal(refreshed.request.id, 'q-0002');
  assert.equal((await nextDecision(root)).reused, true);
  await choose(root, a);
  const ledger = await readLedger(root);
  assert.deepEqual(ledger.requests.map(r => r.status), ['expired', 'consumed']);
  assert.equal(ledger.audit.filter(row => row.action === 'ask').length, 1);
  assert.equal(ledger.facts.length, 1);
});

test('a concurrent draft invalidates the displayed question, no extra facts or obligations are written', async t => {
  const root = await fixture(t);
  let before;
  await assert.rejects(choose(root, a, 'd-0001', {
    async choose() {
      await decideDecision(root, { id: 'd-0001', customText: '先双轨兼容' });
      before = await pair(root);
      return a;
    },
  }), { code: 'REVISION_CONFLICT' });
  assert.deepEqual(await pair(root), before);
  const ledger = await readLedger(root);
  assert.equal(ledger.facts.length, 0);
  assert.equal(ledger.obligations.length, 0);
  assert.equal(ledger.decisions[0].draft.customText, '先双轨兼容');
});

test('eight independent reviewers at one revision consume one request exactly once', { timeout: 30000 }, async t => {
  const root = await fixture(t);
  const card = await choose(root, { type: 'defer' });
  assert.equal(card.revision, 3);
  const before = await readFile(ledgerPath(root));
  const path = new URL('../src/core/requests.js', import.meta.url).href;
  const script = `
    import { reviewDecision } from '${path}';
    try {
      const result = await reviewDecision(process.cwd(), { id: 'd-0001', expectedRevision: 3 }, {
        present() {},
        async choose() {
          process.send('ready');
          const optionId = await new Promise(resolve => process.once('message', resolve));
          return { type: 'option', optionId };
        },
      });
      process.send({ code: 'OK', id: result.request.id, selected: result.decision.chosen.optionId });
    } catch (e) { process.send({ code: e.code, error: e.message }); }
  `;
  const children = Array.from({ length: 8 }, () => spawn(process.execPath, ['--input-type=module', '-e', script],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  const exits = children.map(child => once(child, 'exit'));
  try {
    const ready = await Promise.all(children.map((c, i) => Promise.race([once(c, 'message'), exits[i]])));
    for (const [message] of ready) assert.equal(message, 'ready', JSON.stringify(message));
    const results = children.map((c, i) => Promise.race([once(c, 'message'), exits[i]]));
    children.forEach((c, i) => c.send(i % 2 ? 'a' : 'b'));
    const replies = (await Promise.all(results)).map(([reply]) => reply);
    const winners = replies.filter(r => r.code === 'OK');
    assert.equal(winners.length, 1, JSON.stringify(replies));
    assert.equal(replies.filter(r => r.code === 'REVISION_CONFLICT').length, 7, JSON.stringify(replies));
    const ledger = await readLedger(root);
    assert.equal(ledger.revision, 4);
    assert.equal(ledger.requests.length, 1);
    assert.equal(ledger.requests[0].status, 'consumed');
    assert.equal(ledger.requests[0].id, winners[0].id);
    assert.equal(ledger.requests[0].answer, winners[0].selected);
    assert.equal(ledger.facts.length, winners[0].selected === 'a' ? 1 : 0);
    assert.equal(ledger.obligations.length, ledger.facts.length);
    assert.deepEqual(await readFile(backupPath(root)), before);
  } finally {
    for (const child of children) if (child.connected) child.disconnect();
    await Promise.all(exits);
  }
});
