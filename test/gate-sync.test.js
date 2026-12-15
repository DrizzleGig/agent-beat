import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  artifactOperation, gateProject, gateProjectSync, ledgerPath, planDecision, readLedger, readLedgerSync,
} from '../src/core/index.js';
import { setup, choose } from '../scripts/fixture.js';

function proposal(paths = ['接口.txt']) {
  return {
    title: '升级接口', question: '现在切换到 v2，还是保留 v1？', kind: 'api', paths,
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '切换到 v2', action: '修改接口', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '保留 v1', action: '暂缓', statusQuo: true, noChangeReason: '兼容' },
    ],
  };
}

test('the synchronous gate matches the async gate for allowed, pending and read operations', async t => {
  const root = await setup(t);
  assert.deepEqual(await readLedgerSync(root), await readLedger(root));
  for (const request of [
    { tool: 'write', path: '接口.txt' },
    { tool: 'read', path: '接口.txt' },
    { tool: null, path: null },
  ]) {
    assert.deepEqual(gateProjectSync(root, request), await gateProject(root, request));
  }
  assert.equal(gateProjectSync(root, { tool: 'write', path: '接口.txt' }).allowed, true);

  await planDecision(root, proposal());
  const pending = gateProjectSync(root, { tool: 'write', path: '接口.txt' });
  const asyncPending = await gateProject(root, { tool: 'write', path: '接口.txt' });
  assert.equal(pending.code, 'PENDING_DECISIONS');
  assert.deepEqual(pending.decisionIds, ['d-0001']);
  assert.equal(asyncPending.code, pending.code);
  assert.deepEqual(asyncPending.decisionIds, pending.decisionIds);
  assert.equal(pending.allowed, false);
  const read = gateProjectSync(root, { tool: 'read', path: '接口.txt' });
  assert.equal(read.allowed, true);
  assert.equal(read.code, 'OK');
  assert.equal(gateProjectSync(root, { tool: 'write', paths: ['接口.txt', 'new.md'] }).code, 'PENDING_DECISIONS');
});

test('the synchronous gate rejects unsafe paths, junctions and malformed operations', async t => {
  const root = await setup(t);
  await planDecision(root, proposal(['接口.txt']));
  const outside = await mkdtemp(join(tmpdir(), 'agent-beat-sync-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const request of [
    { tool: 'write', path: '../outside.txt' },
    { tool: 'write', path: 'linked/secret.txt' },
    { tool: 'write', path: '.agent-beat/ledger.json' },
  ]) {
    const sync = gateProjectSync(root, request);
    const async = await gateProject(root, request);
    assert.equal(sync.allowed, false, JSON.stringify(request));
    assert.equal(sync.code, 'UNSAFE_PATH');
    assert.equal(async.code, sync.code);
  }
  assert.throws(() => gateProjectSync(root, { tool: 'write', path: '接口.txt', scopeId: 'missing' }),
    { code: 'NO_ACTIVE_SCOPE' });
  const missingRoot = await mkdtemp(join(tmpdir(), 'agent-beat-sync-empty-'));
  t.after(() => rm(missingRoot, { recursive: true, force: true }));
  assert.throws(() => gateProjectSync(missingRoot, { tool: 'write', path: 'x.txt' }), { code: 'NOT_INITIALIZED' });
});

test('a synchronous guard refuses prepared artifacts and leaves snapshot verification to the async gate', async t => {
  const root = await setup(t);
  const id = await choose(root);
  await artifactOperation(root, { id, operationId: 'op-1', phase: 'prepare' });
  const sync = gateProjectSync(root, { tool: 'write', path: '接口.txt' });
  const asyncWithout = await gateProject(root, { tool: 'write', path: '接口.txt' });
  assert.equal(sync.allowed, false);
  assert.equal(sync.code, 'ARTIFACT_REQUIRED');
  assert.equal(asyncWithout.code, 'ARTIFACT_REQUIRED');
  const asyncWith = await gateProject(root, { tool: 'write', path: '接口.txt', operationId: 'op-1' });
  assert.equal(asyncWith.allowed, true);
});

test('the synchronous gate refuses corrupt, moved and interrupted projects', async t => {
  const root = await setup(t);
  const ledger = await readFile(ledgerPath(root));
  const other = await setup(t);
  await writeFile(ledgerPath(other), ledger);
  assert.throws(() => gateProjectSync(other, { tool: 'write', path: '接口.txt' }), { code: 'PROJECT_CHANGED' });

  await writeFile(ledgerPath(root), `${ledger.toString()}x`);
  assert.throws(() => gateProjectSync(root, { tool: 'write', path: '接口.txt' }), { code: 'LEDGER_CORRUPT' });

  const interrupted = await setup(t);
  const journal = join(interrupted, '.agent-beat', 'rollback.json');
  await writeFile(journal, '{"quarantined":false}');
  assert.throws(() => gateProjectSync(interrupted, { tool: 'write', path: '接口.txt' }), { code: 'RECOVERY_REQUIRED' });
  await writeFile(journal, '{"quarantined":true}');
  assert.throws(() => gateProjectSync(interrupted, { tool: 'write', path: '接口.txt' }), { code: 'PROJECT_QUARANTINED' });
  await writeFile(journal, '{broken');
  assert.throws(() => gateProjectSync(interrupted, { tool: 'write', path: '接口.txt' }), { code: 'PROJECT_QUARANTINED' });
});
