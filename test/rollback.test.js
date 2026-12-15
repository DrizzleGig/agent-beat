import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as core from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';
import { after, answer, choose, op, original, pair, setup } from '../scripts/fixture.js';

const git = (root, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, stdio: 'pipe' });
const yes = () => true;

test('the CLI acceptance scenario restores dirty bytes, removes only the registered creation and leaves Git intact', async t => {
  const root = await setup(t);
  git(root, 'init', '-q');
  await writeFile(join(root, '接口.txt'), 'staged version');
  await writeFile(join(root, 'unrelated.md'), 'staged');
  git(root, 'add', '--', '接口.txt', 'unrelated.md');
  const index = await readFile(join(root, '.git', 'index'));
  await writeFile(join(root, '接口.txt'), original);
  await writeFile(join(root, 'unrelated.md'), 'unrelated dirty text');
  const id = await choose(root, { paths: ['接口.txt', 'new.md'] });
  const { artifact } = await op(root, id, 'prepare');
  assert.deepEqual(artifact.gitBefore.targets.map(f => f.state), ['different-bytes', 'absent']);
  await writeFile(join(root, '接口.txt'), after);
  await writeFile(join(root, 'new.md'), 'migration');
  await op(root, id, 'record');
  const ledger = await core.readLedger(root);
  const preview = await core.previewRevert(root, { id, fork: true });
  assert.equal(preview.files[1].to.existed, false);
  assert.equal(preview.obligations.length, 1);
  assert.equal(preview.facts.length, 1);
  assert.equal('reviewRevert' in core, false);
  assert.equal((await reviewRevert(root, { id }, () => false)).applied, false);
  assert.deepEqual(await core.readLedger(root), ledger);
  const result = await reviewRevert(root, { id, fork: true, expectedHash: preview.planHash }, yes);
  assert.equal(result.revision, ledger.revision + 1);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  await assert.rejects(readFile(join(root, 'new.md')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(root, '.git', 'index')), index);
  assert.equal(await readFile(join(root, 'unrelated.md'), 'utf8'), 'unrelated dirty text');
  const updated = await core.readLedger(root);
  assert.equal(updated.decisions[0].status, 'superseded');
  assert.equal(updated.decisions[1].status, 'proposed');
  assert.equal(updated.facts[0].status, 'superseded');
  assert.equal(updated.obligations[0].status, 'waived');
  assert.equal(updated.artifacts[0].status, 'reverted');
  assert.deepEqual(updated.requests, ledger.requests);
  await answer(root, result.transaction.forkId, 'b');
  const tree = await core.decisionTree(root, { path: './接口.txt' });
  assert.deepEqual(tree.nodes.map(n => [n.selected, n.recommended, n.forkedFrom]), [['a', 'a', null], ['b', 'a', id]]);
  assert.equal((await core.getStatus(root)).counts.facts, 0);
  await assert.rejects(core.previewRevert(root, { id }), { code: 'NOT_REVERSIBLE' });
});

for (const type of ['edit', 'evidence', 'snapshot', 'index', 'revision', 'plan']) {
  test(`${type} drift at confirmation never replaces the first file`, async t => {
    const { root, id } = await pair(t);
    if (type === 'index') git(root, 'init', '-q');
    const ledger = await core.readLedger(root);
    const codes = { edit: 'ARTIFACT_DRIFT', evidence: 'EVIDENCE_STALE', snapshot: 'SNAPSHOT_CORRUPT',
      index: 'PLAN_CHANGED', revision: 'REVISION_CONFLICT', plan: 'PLAN_CHANGED' };
    const input = type === 'plan' ? { id, expectedHash: 'a'.repeat(64) } : { id };
    await assert.rejects(reviewRevert(root, input, async p => {
      if (type === 'edit') await writeFile(join(root, 'new.md'), 'manual edit');
      if (type === 'evidence') await writeFile(join(root, 'contract.md'), 'new evidence');
      if (type === 'snapshot') await writeFile(join(core.ledgerDir(root), 'snapshots', p.files[0].to.hash), 'corrupt');
      if (type === 'index') git(root, 'add', '--', 'contract.md');
      if (type === 'revision') await choose(root, { key: 'title', paths: [] });
      return true;
    }), { code: codes[type] });
    assert.deepEqual(await readFile(join(root, '接口.txt')), after);
    assert.equal(await readFile(join(root, 'new.md'), 'utf8'), type === 'edit' ? 'manual edit' : 'new');
    if (type !== 'revision') assert.deepEqual(await core.readLedger(root), ledger);
  });
}

test('binary, empty, and missing originals have different restoration semantics', async t => {
  const root = await setup(t);
  const paths = ['binary.dat', 'empty', 'created'];
  const bytes = Buffer.from([0, 1, 255, 128, 13, 10]);
  await writeFile(join(root, paths[0]), bytes);
  await writeFile(join(root, paths[1]), '');
  const id = await choose(root, { paths });
  await op(root, id, 'prepare');
  for (const path of paths) await writeFile(join(root, path), 'updated');
  await op(root, id, 'record');
  await reviewRevert(root, { id }, yes);
  assert.deepEqual(await readFile(join(root, paths[0])), bytes);
  assert.deepEqual(await readFile(join(root, paths[1])), Buffer.alloc(0));
  await assert.rejects(readFile(join(root, paths[2])), { code: 'ENOENT' });
});

test('a re-edited file and a dependent fact are rolled back together, independent work stays', async t => {
  const root = await setup(t);
  const first = await choose(root);
  await op(root, first, 'prepare');
  await writeFile(join(root, '接口.txt'), after);
  await op(root, first, 'record');
  const independent = await choose(root, { paths: [], key: 'color' });
  const second = await choose(root, { from: 2, to: 3, evidence: '接口.txt' });
  await op(root, second, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v3');
  await op(root, second, 'record');
  const third = await choose(root, { key: 'docs', paths: [], dependsOn: [second] });
  const preview = await core.previewRevert(root, { id: first });
  assert.deepEqual(preview.decisions.map(d => d.id), [third, second, first]);
  assert.equal(preview.files.length, 1);
  const reverted = await reviewRevert(root, { id: second, fork: true }, yes);
  assert.deepEqual(await readFile(join(root, '接口.txt')), after);
  assert.equal((await core.verifyDecision(root, first)).outputs.verified, true);
  assert.equal((await core.getDecision(root, independent)).decision.status, 'committed');
  assert.equal((await core.readLedger(root)).facts[0].status, 'active');
  const fork = reverted.transaction.forkId;
  const pending = await core.resumeContext(root, { id: fork });
  assert.equal(pending.awaitingReview, true);
  assert.equal(pending.choice, null);
  assert.equal(pending.obligations.some(o => o.sourceDecision === second), false);
  await assert.rejects(core.resumeContext(root, { id: second }), { code: 'INVALID_INPUT' });
  await core.decideDecision(root, { id: fork, customText: '另选版本', changes: [
    { entity: 'api', key: 'version', from: 2, to: 4, evidenceId: 'doc' },
  ] });
  const { reviewDecision } = await import('../src/core/requests.js');
  await reviewDecision(root, { id: fork }, { present() {}, choose: () => ({ type: 'draft' }) });
  const { facts } = await core.factHistory(root, { entity: 'api', key: 'version' });
  assert.deepEqual(facts.map(f => [f.value, f.previousFactId]), [[2, null], [3, 'f-0001'], [4, 'f-0001']]);
  await op(root, fork, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v4');
  await op(root, fork, 'record');
  const context = await core.resumeContext(root, { id: fork });
  assert.equal(context.output, 'verified');
  assert.equal(context.choice, '另选版本');
  assert.deepEqual(context.facts.map(f => f.sourceDecision), [independent, fork]);
  assert.equal(JSON.stringify(context).includes('"value":3'), false);
  await reviewRevert(root, { id: first }, yes);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  assert.equal((await core.getStatus(root)).counts.facts, 1);
});

test('missing registration, stale evidence and irreversible decisions refuse a rollback', async t => {
  const root = await setup(t);
  const id = await choose(root);
  await assert.rejects(core.previewRevert(root, { id }), { code: 'ARTIFACT_REQUIRED' });
  const external = await choose(root, { key: 'publish', paths: [], kind: 'ops' });
  await assert.rejects(core.previewRevert(root, { id: external }), { code: 'NOT_REVERSIBLE' });
  const another = await choose(root, { key: 'data', paths: [] });
  await writeFile(join(root, 'contract.md'), 'other evidence');
  await assert.rejects(core.previewRevert(root, { id: another }), { code: 'EVIDENCE_STALE' });
});

test('a permission change counts as drift even when the file hash matches', async t => {
  const { root, id } = await pair(t);
  const file = join(root, '接口.txt');
  try {
    await chmod(file, 0o444);
    await assert.rejects(core.previewRevert(root, { id }), { code: 'ARTIFACT_DRIFT' });
  } finally {
    await chmod(file, 0o666);
  }
});
