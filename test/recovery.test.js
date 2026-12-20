import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { doctor, ledgerDir, lockPath, planDecision, readLedger, revokeAuto } from '../src/core/index.js';
import { recoverProject } from '../src/core/ledger.js';
import { reviewRevert } from '../src/core/rollback.js';
import { after, answer, op, original, pair, setup } from '../scripts/fixture.js';
import { enableSteps, final, first, multiPlan, original as report, outline, path, revised, setting } from '../scripts/step-fixture.js';

async function crash(root, stage, count) {
  const module = new URL('../src/core/rollback.js', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { reviewRevert } from '${module.href}';
    await reviewRevert(process.cwd(), { id: 'd-0001', fork: true }, () => true, (stage, count) => {
      if (stage === '${stage}' && count === ${count}) process.exit(73);
    });
  `], { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(child.status, 73, child.stderr);
  // Only age the disposable, exited worker's heartbeat. The production lock
  // still checks the hostname and dead PID before it reclaims anything.
  const lock = JSON.parse(await readFile(lockPath(root), 'utf8'));
  assert.equal(lock.pid, child.pid);
  lock.heartbeatAt = new Date(Date.now() - 120000).toISOString();
  await writeFile(lockPath(root), JSON.stringify(lock));
}

for (const [stage, count, committed = false] of [
  ['prepared', 0], ['snapshot', 0], ['staged', 0], ['replacing', 0], ['replacing', 1],
  ['replaced-unlogged', 1],
  ['artifact-replaced', 1], ['replaced-unlogged', 2], ['artifact-replaced', 2],
  ['ledger-committed', 2, true], ['committed', 2, true],
]) {
  test(`process exit at ${stage} (${count}) recovers exactly once based on disk state`, async t => {
    const { root } = await pair(t);
    const before = await readLedger(root);
    await crash(root, stage, count);
    await assert.rejects(readLedger(root), { code: 'RECOVERY_REQUIRED' });
    await assert.rejects(revokeAuto(root), { code: 'RECOVERY_REQUIRED' });
    const recovery = await recoverProject(root);
    assert.equal(recovery.outcome, committed ? 'committed' : 'restored');
    assert.equal((await recoverProject(root)).outcome, 'clean');
    assert.deepEqual(await readFile(join(root, '接口.txt')), committed ? original : after);
    const added = readFile(join(root, 'new.md'), 'utf8');
    if (committed) await assert.rejects(added, { code: 'ENOENT' });
    else assert.equal(await added, 'new');
    const ledger = await readLedger(root);
    assert.equal(ledger.revision, before.revision + Number(committed));
    assert.equal(ledger.transactions.length, Number(committed));
    assert.equal(ledger.decisions.length, committed ? 2 : 1);
    assert.equal(ledger.facts[0].status, committed ? 'superseded' : 'active');
    assert.deepEqual(ledger.requests, before.requests);
    if (!committed) assert.deepEqual(ledger, before);
    assert.deepEqual((await readdir(ledgerDir(root))).sort(), ['ledger.json', 'ledger.json.bak', 'snapshots']);
    assert.equal((await doctor(root)).ok, true);
  });
}

test('an interrupted v6 rollback restores the full A, B, A result and all receipts before a fresh preview', async t => {
  const root = await setup(t);
  await enableSteps(root, { multiSteps: true });
  const a = join(root, path), b = join(root, outline);
  await writeFile(a, report);
  await writeFile(b, setting);
  const { decision: { id } } = await planDecision(root, multiPlan);
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  for (const [file, content] of [[a, first], [b, revised], [a, final]]) {
    await writeFile(file, content);
    await op(root, id, 'record');
  }
  const before = await readLedger(root);
  await crash(root, 'replaced-unlogged', 1);
  await assert.rejects(readLedger(root), { code: 'RECOVERY_REQUIRED' });
  assert.equal((await recoverProject(root)).outcome, 'restored');
  assert.equal((await recoverProject(root)).outcome, 'clean');
  assert.deepEqual(await readLedger(root), before);
  assert.equal(await readFile(a, 'utf8'), final);
  assert.equal(await readFile(b, 'utf8'), revised);
  await reviewRevert(root, { id }, () => true);
  assert.equal(await readFile(a, 'utf8'), report);
  assert.equal(await readFile(b, 'utf8'), setting);
});

test('unknown bytes quarantine the entire group before recovery touches any file', async t => {
  const { root } = await pair(t);
  await crash(root, 'artifact-replaced', 1);
  await writeFile(join(root, 'new.md'), 'third version');
  for (const fn of [recoverProject, recoverProject, readLedger, revokeAuto]) {
    await assert.rejects(fn(root), { code: 'PROJECT_QUARANTINED' });
  }
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  assert.equal(await readFile(join(root, 'new.md'), 'utf8'), 'third version');
  assert.equal((await doctor(root)).ok, false);
});

test('a corrupt journal never supplies paths to a recovery write', async t => {
  const { root } = await pair(t);
  await crash(root, 'prepared', 0);
  await writeFile(join(ledgerDir(root), 'rollback.json'), '{"files":[{"path":"../sibling"}]}');
  await assert.rejects(recoverProject(root), { code: 'PROJECT_QUARANTINED' });
  assert.deepEqual(await readFile(join(root, '接口.txt')), after);
});

test('an external deletion that matches the planned result is not owned before its write begins', async t => {
  const { root } = await pair(t);
  await crash(root, 'artifact-replaced', 1);
  await unlink(join(root, 'new.md'));
  await assert.rejects(recoverProject(root), { code: 'PROJECT_QUARANTINED' });
  await assert.rejects(readFile(join(root, 'new.md')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
});

test('a caught fault after replacing one file compensates without consuming a revision', async t => {
  const { root, id } = await pair(t);
  const before = await readLedger(root);
  await assert.rejects(reviewRevert(root, { id }, () => true, (phase, count) => {
    if (phase === 'artifact-replaced' && count === 1) throw Object.assign(new Error('injected'), { code: 'ENOSPC' });
  }), { code: 'ENOSPC' });
  assert.deepEqual(await readLedger(root), before);
  assert.deepEqual(await readFile(join(root, '接口.txt')), after);
  assert.equal(await readFile(join(root, 'new.md'), 'utf8'), 'new');
});
