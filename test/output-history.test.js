import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setup, choose, op, answer, pair } from '../scripts/fixture.js';
import { compareBranch } from '../src/core/compare.js';
import { compileContext, previewRevert, readLedger } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';

const path = '接口.txt';
async function write(root, id, value) {
  await op(root, id, 'prepare');
  await writeFile(join(root, path), value);
  await op(root, id, 'record');
}

async function fork(t, left, right) {
  const root = await setup(t);
  const original = await choose(root);
  await write(root, original, left);
  const { transaction } = await reviewRevert(root, { id: original, fork: true }, () => true);
  const id = transaction.forkId;
  await answer(root, id);
  await write(root, id, right);
  const ledger = await readLedger(root);
  const compare = options => compareBranch(root, ledger, { id, expectedRevision: ledger.revision, ...options });
  return { root, id, original, ledger, compare };
}

test('branch comparison shows actual output, respects line endings, and never reads an external edit as a branch', async t => {
  const { root, id, original, ledger, compare } = await fork(t,
    'shared secret\nold\nmiddle\nremove\nend\n', 'shared secret\nnew\nextra\nmiddle\nend');
  await writeFile(join(root, path), 'unrelated external text');
  const result = await compare();
  const [file] = result.files;
  assert.equal(file.current, false);
  assert.equal(file.sameBaseline, true);
  assert.equal(file.added, 3);
  assert.equal(file.removed, 3);
  assert.deepEqual(file.rows.map(r => [r.left?.line, r.right?.line]), [[2, 2], [undefined, 3], [4, undefined], [5, 5]]);
  assert.equal(file.rows.at(-1).right.ending, 'EOF');
  assert.doesNotMatch(JSON.stringify(result), /secret|external|ledgerHash|operationId/);
  assert.doesNotMatch(JSON.stringify(await compileContext(root)), /secret|external|middle/);
  const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
  const json = JSON.parse(execFileSync(process.execPath, [cli, 'compare', '--id', id, '--json'], { cwd: root, windowsHide: true }));
  assert.deepEqual(json, { ok: true, ...result });
  await assert.rejects(compare({ expectedRevision: 0 }), { code: 'REVISION_CONFLICT' });
  await assert.rejects(compare({ scopeId: 'other' }), { code: 'DECISION_NOT_FOUND' });
  await assert.rejects(compare({ id: original }), { code: 'DECISION_NOT_FOUND' });
  assert.deepEqual(await readLedger(root), ledger);
  assert.equal(await readFile(join(root, path), 'utf8'), 'unrelated external text');
});

test('binary, oversized and damaged snapshots never fall back to workspace text', async t => {
  const { compare, root, ledger } = await fork(t, 'old\0secret', 'new');
  assert.equal((await compare()).files[0].status, 'binary');
  const hash = ledger.artifacts[0].files[0].after.hash;
  await writeFile(join(root, '.agent-beat', 'snapshots', hash), 'bad');
  await assert.rejects(compare(), { code: 'SNAPSHOT_CORRUPT' });
  const large = await fork(t, 'old', 'private\n'.repeat(2400));
  assert.equal((await large.compare()).files[0].status, 'limit');
});

test('history links follow continuous versions, distinguish drift, and disappear after rollback', async t => {
  const root = await setup(t);
  await writeFile(join(root, path), 'intro\nv1\n');
  const ids = [];
  for (let n = 1; n <= 3; n++) {
    const id = await choose(root, { from: n, to: n + 1 });
    ids.push(id);
    await write(root, id, 'intro\nv' + (n + 1) + '\n');
  }
  const [a, b, c] = (await compileContext(root)).outputs;
  assert.equal(a.verified, false);
  assert.equal(a.problem, 'ARTIFACT_DRIFT');
  assert.deepEqual(a.reviewPaths, []);
  assert.equal(a.locations, undefined);
  assert.deepEqual(a.history, [{ path, nextDecisionId: ids[1], latestDecisionId: ids[2], current: true,
    locations: [{ entity: 'api', key: 'version', startLine: 2, endLine: 2,
      mapping: { status: 'changed', reason: '原行已修改或移除' }, trace: '旧版第 2 行 → 原行已修改或移除' }] }]);
  assert.equal(b.history[0].nextDecisionId, ids[2]);
  assert.equal(c.history, undefined);
  await writeFile(join(root, path), 'author edits');
  const [drift] = (await compileContext(root)).outputs;
  assert.equal(drift.history[0].current, false);
  assert.deepEqual(drift.reviewPaths, [path]);
  await assert.rejects(previewRevert(root, { id: ids[0] }), { code: 'ARTIFACT_DRIFT' });
  await writeFile(join(root, path), 'intro\nv4\n');
  await reviewRevert(root, { id: ids[1] }, () => true);
  const [restored] = (await compileContext(root)).outputs;
  assert.equal(restored.history, undefined);
  assert.equal(restored.reviewPaths, undefined);
  assert.equal(restored.verified, true);
});

test('a continuous successor cannot account for unrelated changes to another file in the group', async t => {
  const { root, id } = await pair(t);
  const next = await choose(root, { from: 2, to: 3 });
  await write(root, next, 'v3');
  const old = async () => (await compileContext(root)).outputs.find(item => item.decisionId === id);
  assert.deepEqual((await old()).reviewPaths, []);
  await writeFile(join(root, 'new.md'), 'external');
  const mixed = await old();
  assert.deepEqual(mixed.history.map(link => [link.path, link.current]), [[path, true]]);
  assert.deepEqual(mixed.reviewPaths, ['new.md']);
  assert.equal(mixed.verified, false);
  assert.equal(mixed.problem, 'ARTIFACT_DRIFT');
  await assert.rejects(previewRevert(root, { id }), { code: 'ARTIFACT_DRIFT' });
  await writeFile(join(root, path), 'external too');
  assert.deepEqual((await old()).reviewPaths.sort(), [path, 'new.md'].sort());
});
