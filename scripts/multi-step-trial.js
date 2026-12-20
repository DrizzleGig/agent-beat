// Same A -> B -> A trial for the three real hosts. Only the fixture creates
// decisions, perturbs files, confirms the rollback and discards CLI replies.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileContext, initLedger, planDecision, readLedger, readLockInfo } from '../src/core/index.js';
import { currentImage, digest } from '../src/core/snapshots.js';
import { reviewRevert } from '../src/core/rollback.js';
import { readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { readDshBranches } from '../src/hosts/dsh/branches.js';
import { answer } from './fixture.js';
import { enableSteps, multiPlan, path, outline, original, first, final, setting, revised } from './step-fixture.js';

export async function multiStepTrial(root, name, attempt, trace) {
  const dsh = name === 'dsh';
  const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
  const opts = { cwd: root, windowsHide: true, timeout: 30000 };
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], opts);
  const index = () => digest(git('ls-files', '--stage', '-z'));
  const modified = async () => Promise.all([path, outline].map(async p =>
    (await stat(join(root, p), { bigint: true })).mtimeNs));
  git('init', '-q');
  await writeFile(join(root, path), original);
  await writeFile(join(root, outline), setting);
  git('add', '--', path, outline);
  const baseline = index();
  await initLedger({ root });
  await enableSteps(root, { multiSteps: true });
  const { decision: { id } } = await planDecision(root, multiPlan);
  await answer(root, id);
  const phase = (phase, revision, expected) => {
    const result = spawnSync(process.execPath, [cli, 'artifact', '--id', id, '--operation', 'cross',
      '--phase', phase, '--expected-revision', String(revision), '--json'], {
      ...opts, encoding: 'utf8', stdio: ['ignore', expected === 'discard' ? 'ignore' : 'pipe', 'pipe'],
    });
    if (result.error) throw result.error;
    assert.equal(result.stderr, '');
    if (expected === 'discard') return assert.equal(result.status, 0);
    const data = JSON.parse(result.stdout);
    assert.equal(result.status === 0, !expected, result.stdout);
    assert.equal(data.error?.code, expected);
    return data;
  };
  const { revision: r, artifact } = phase('prepare-steps', (await readLedger(root)).revision);
  const steps = [
    { target: path, content: first }, { target: outline, content: revised }, { target: path, content: final },
  ];
  async function edit(i, denied, stop) {
    const time = await modified();
    const { from, to } = multiPlan.options[0].changes[i];
    const hook = await attempt({ ...steps[i], from, to, denied, stop });
    if (denied || stop === 'before-write') assert.deepEqual(await modified(), time);
    return hook;
  }
  async function check(point, a, b, count, expected, hook) {
    const ledger = await readLedger(root);
    const [op] = ledger.artifacts;
    const [output] = (await compileContext(root)).outputs;
    const { leases, anchors, creationAnchors } = await readDshAnchors(root, { ledger });
    const { branches } = await readDshBranches(root, { ledger });
    const files = [];
    for (const target of [path, outline]) {
      const { hash, mode } = await currentImage(root, target);
      files.push({ path: target, hash, mode });
    }
    const row = { point, hook, revision: ledger.revision, operationId: op.id, status: op.status,
      receipts: op.steps.receipts, fields: output?.progress?.fields, files, index: index(),
      state: output?.progress?.fileState ?? output?.status ?? op.status, conflicts: output?.progress?.conflictPaths,
      lock: (await readLockInfo(root))?.state ?? null, leases: leases.map(l => l.pid),
      anchors: anchors.length, creationAnchors: creationAnchors.length, branches: branches.length };
    trace.push(row);
    assert.equal(ledger.schemaVersion, 6);
    assert.equal(ledger.artifacts.length, 1);
    assert.equal(row.operationId, 'cross');
    assert.equal(row.state, expected);
    assert.equal(row.revision, r + count + Number(expected === 'reverted'));
    assert.deepEqual(row.receipts, Array.from({ length: count }, (_, i) => r + 1 + i));
    assert.deepEqual(files.map(f => f.hash), [digest(a), digest(b)]);
    assert.deepEqual(files.map(f => f.mode), files.map(f => artifact.files.find(t => t.path === f.path).before.mode));
    assert.equal(row.index, baseline);
    assert.equal(row.lock, null);
    assert.equal(row.anchors + row.creationAnchors + row.branches, 0);
    // after-record runs after the adapter's postExecute finally released its lease.
    if (hook?.stop) assert.deepEqual(row.leases, hook.stop === 'after-record' ? [] : [hook.pid]);
    if (!dsh || expected === 'verified' || expected === 'reverted') assert.deepEqual(row.leases, []);
    if (output) {
      assert.deepEqual(row.fields.map(f => f.path), [path, outline, path]);
      assert.equal(output.progress.completed, count);
      assert.equal(output.verified, count === steps.length);
    }
    return row;
  }
  await check('prepared', original, setting, 0, 'current');
  await check('wrong-target', original, setting, 0, 'current', await edit(1, 'OPERATION_MISMATCH'));
  if (dsh) await check('before-write', original, setting, 0, 'current', await edit(0, null, 'before-write'));
  await check('first-written', first, setting, 0, 'awaiting-record', await edit(0, null, dsh ? 'after-write' : undefined));
  const time = await modified();
  phase('record', r, 'discard');
  assert.equal(phase('record', r).replay, true);
  assert.deepEqual(await modified(), time);
  await check('record-replay', first, setting, 1, 'current');

  // Confirm that an external edit in A blocks B and remains untouched.
  const external = first + '作者补充\n';
  await writeFile(join(root, path), external);
  const drift = await check('other-file-edited', external, setting, 1, 'conflict', await edit(1, 'ARTIFACT_DRIFT'));
  assert.deepEqual(drift.conflicts, [path]);
  phase('seal', r + 1, 'ARTIFACT_DRIFT');
  await writeFile(join(root, path), first); // Restore only our temporary fault injection.
  const second = await edit(1, null, dsh ? 'after-record' : undefined);
  if (!dsh) {
    await check('second-written', first, revised, 1, 'awaiting-record', second);
    phase('record', r, 'REVISION_CONFLICT');
    phase('record', r + 1);
  }
  assert.equal(phase('record', r + 1).replay, true);
  await check('second-recorded', first, revised, 2, 'current', dsh ? second : undefined);
  const third = await edit(2);
  if (!dsh) {
    await check('third-written', final, revised, 2, 'awaiting-record', third);
    phase('record', r + 1, 'REVISION_CONFLICT');
    phase('record', r + 2);
  }
  await check('complete', final, revised, 3, 'verified', dsh ? third : undefined);
  assert.ok((await reviewRevert(root, { id }, () => true)).applied);
  await check('local-revert', original, setting, 3, 'reverted');
}
