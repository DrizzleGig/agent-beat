import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as core from '../src/core/index.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { mutateLedger } from '../src/core/ledger.js';
import { reviewDecision } from '../src/core/requests.js';
import { reviewRevert } from '../src/core/rollback.js';

const bin = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const grant = { paths: ['package.json'], kind: 'dependency', entity: 'pkg', key: 'version' };
function proposal(from = 1) {
  return {
    title: '版本', question: '升级？', paths: grant.paths, kind: grant.kind,
    evidence: [{ id: 'e', kind: 'file', path: 'requirements.txt', quote: 'version' }],
    options: [
      { id: 'upgrade', label: '升级', recommended: true, recommendationReason: '兼容新版本', action: '修改版本',
        changes: [{ entity: grant.entity, key: grant.key, from, to: from + 1, evidenceId: 'e' }] },
      { id: 'wait', label: '等待', action: '暂缓', changes: [], statusQuo: true, noChangeReason: '兼容' },
    ],
  };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-auto-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await core.initLedger({ root });
  await writeFile(join(root, 'requirements.txt'), 'version');
  return root;
}

const authorize = root => authorizeAuto(root, grant, async () => true);

test('forking an automatic choice waits for a human, and the old grant cannot override status quo', async t => {
  const root = await setup(t);
  await authorize(root);
  const { decision } = await core.planDecision(root, proposal());
  const id = decision.id;
  await core.artifactOperation(root, { id, operationId: 'report', phase: 'prepare' });
  await writeFile(join(root, 'package.json'), '{}');
  await core.artifactOperation(root, { id, operationId: 'report', phase: 'record' });
  const result = await reviewRevert(root, { id, fork: true }, () => true);
  const fork = result.transaction.forkId;
  assert.equal((await core.getStatus(root)).next.id, fork);
  assert.equal((await core.getStatus(root)).auto.remaining, 4);
  await reviewDecision(root, { id: fork }, { present() {}, choose: () => ({ type: 'option', optionId: 'wait' }) });
  const next = await core.planDecision(root, proposal());
  assert.equal(next.automation.reason, 'HUMAN_OVERRIDE');
  assert.equal((await core.getStatus(root)).auto.remaining, 4);
  assert.deepEqual((await core.decisionTree(root, { path: 'package.json' })).nodes.map(n => n.resolvedBy),
    ['policy', 'human', null]);
  assert.equal((await core.getDecision(root, id)).requests[0].origin, 'policy');
});

test('automatic choices retain recommendation, delegation and typed fact history without inventing a user question', async t => {
  const root = await setup(t);
  const { grant: approval } = await authorize(root);
  const first = await core.planDecision(root, proposal());
  assert.equal(first.revision, 2);
  assert.equal(first.automation.applied, true);
  assert.equal(first.decision.status, 'committed');
  assert.equal(first.decision.resolvedBy, 'policy');
  assert.equal(first.decision.delegationId, approval.id);
  assert.equal(first.decision.askedAt, null);
  assert.equal(first.request.origin, 'policy');
  assert.equal(first.request.confirmedBy, null);
  assert.equal(first.request.answer, 'upgrade');
  assert.equal((await core.nextDecision(root)).decision, null);
  assert.equal((await core.getStatus(root)).auto.remaining, 4);
  await core.planDecision(root, proposal(2));
  const history = await core.factHistory(root, grant);
  assert.deepEqual(history.facts.map(f => f.value), [2, 3]);
  assert.equal(history.facts[1].previousFactId, history.facts[0].id);
  const ledger = await core.readLedger(root);
  assert.equal(ledger.audit.filter(e => e.action === 'ask').length, 0);
  assert.equal(ledger.audit.filter(e => e.action === 'auto-choice').length, 2);
  assert.equal((await core.revokeAuto(root)).revoked, approval.id);
  assert.equal((await core.getStatus(root)).auto, null);
  assert.equal((await core.planDecision(root, proposal(3))).decision.status, 'proposed');
  assert.equal((await core.getDecision(root, first.decision.id)).decision.resolvedBy, 'policy');
  await assert.rejects(readFile(join(root, 'package.json')), { code: 'ENOENT' });
});

test('a grant never resolves a pending question, and changing the ledger during consent invalidates it', async t => {
  const root = await setup(t);
  const d = await core.planDecision(root, proposal());
  await core.nextDecision(root);
  await authorize(root);
  assert.equal((await core.getDecision(root, d.decision.id)).decision.status, 'proposed');
  assert.equal((await core.getStatus(root)).auto.remaining, 5);
  await assert.rejects(authorizeAuto(root, grant, async () => {
    await core.revokeAuto(root);
    return true;
  }), { code: 'REVISION_CONFLICT' });
  assert.equal((await core.getStatus(root)).auto, null);
});

test('missing or conflicting recommendations, high risk, stale assumptions and scope escape all require manual review', async t => {
  const root = await setup(t);
  await authorize(root);
  await core.planDecision(root, proposal());
  for (const edit of [
    input => { input.options[1].recommended = true; },
    input => { input.options[0].recommended = false; },
    input => { delete input.options[0].recommendationReason; },
    input => { input.kind = 'api'; },
    input => { input.risk = 'critical'; },
    input => { input.options[0].changes[0].key = 'different'; },
    input => { input.options[0].changes[0].from = '2'; },
    input => { input.options[0].obligations = ['extra work']; },
    input => { input.paths.push('notes.md'); },
    input => { input.paths = []; },
    input => { input.paths = ['docs/other.md']; },
  ]) {
    const input = structuredClone(proposal(2));
    edit(input);
    const result = await core.planDecision(root, input);
    assert.equal(result.automation.applied, false, result.automation.reason);
    assert.equal(result.decision.status, 'proposed');
    assert.equal(result.request, null);
    await reviewDecision(root, { id: result.decision.id }, { present() {}, choose: () => ({ type: 'cancel' }) });
  }
  assert.equal((await core.getStatus(root)).auto.remaining, 4);
  assert.equal((await core.readLedger(root)).facts.length, 1);
});

test('another scope cannot borrow a grant or override a blocked target', async t => {
  const root = await setup(t);
  await mutateLedger(root, ledger => ledger.scopes.push({ id: 'other', status: 'active' }));
  await authorize(root);
  const other = await core.planDecision(root, { ...proposal(), scopeId: 'other', kind: 'api' });
  assert.equal(other.automation.reason, 'NO_ACTIVE_GRANT');
  const target = await core.planDecision(root, proposal());
  assert.equal(target.automation.reason, 'PENDING_DECISIONS');
  assert.equal((await core.readLedger(root)).facts.length, 0);
});

test('expiry, exhausted grants and explicit replacement prevent reuse', async t => {
  const root = await setup(t);
  await authorize(root);
  for (let n = 1; n <= 5; n++) assert.equal((await core.planDecision(root, proposal(n))).automation.applied, true);
  assert.equal((await core.getStatus(root)).auto, null);
  const { grant: second } = await authorize(root);
  assert.equal(second.id, 'g-0002');
  const expired = Date.parse(second.expiresAt) + 1;
  t.mock.method(Date, 'now', () => expired);
  assert.equal((await core.planDecision(root, proposal(6))).decision.status, 'proposed');
  assert.equal((await core.readLedger(root)).facts.length, 5);
});

test('CLI refuses piped approval, unsafe targets and high-risk grants do not prompt', async t => {
  const root = await setup(t);
  const before = await readFile(core.ledgerPath(root));
  assert.equal('authorizeAuto' in core, false);
  const call = spawnSync(process.execPath, [bin, 'auto', '--paths', JSON.stringify(grant.paths),
    '--kind', 'dependency', '--entity', 'pkg', '--key', 'version', '--json'], { cwd: root, input: 'auto\n', encoding: 'utf8' });
  assert.equal(call.status, 3, call.stdout);
  assert.equal(JSON.parse(call.stdout).error.code, 'INTERACTIVE_REQUIRED');
  for (const input of [{ ...grant, kind: 'api' }, { ...grant, paths: ['auth/login.js'] }, { ...grant, paths: [] }]) {
    await assert.rejects(authorizeAuto(root, input, () => assert.fail('must not prompt')), { code: 'INVALID_INPUT' });
  }
  const denied = await authorizeAuto(root, grant, () => false);
  assert.equal(denied.granted, false);
  assert.deepEqual(await readFile(core.ledgerPath(root)), before);
});
