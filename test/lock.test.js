import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireLock,
  initLedger,
  lockPath,
  mutateLedger,
  planDecision,
  readLedger,
} from '../src/core/index.js';

function options(to) {
  return [
    { id: 'a', label: 'A', action: 'do A', changes: [{ entity: 'x', key: 'y', from: 'old', to }] },
    { id: 'b', label: 'B', action: 'keep', changes: [], statusQuo: true, noChangeReason: 'keep' },
  ];
}

test('concurrent plans serialize through the file lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });

  await Promise.all([
    planDecision(root, { title: '一', question: '一？', kind: 'api', options: options('v1') }),
    planDecision(root, { title: '二', question: '二？', kind: 'api', options: options('v2') }),
  ]);

  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.length, 2);
  assert.equal(ledger.revision, 2);
  assert.equal(ledger.decisions[0].id, 'd-0001');
  assert.equal(ledger.decisions[1].id, 'd-0002');
});

test('a stale lock is recovered', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mkdir(join(root, '.agent-beat'), { recursive: true });
  await writeFile(lockPath(root), JSON.stringify({
    pid: 999999,
    hostname: 'other',
    token: 'stale',
    startedAt: '2000-01-01T00:00:00.000Z',
    heartbeatAt: '2000-01-01T00:00:00.000Z',
  }));

  const lock = await acquireLock(root, { timeoutMs: 1000 });
  await lock.release();
  await assert.rejects(() => readFile(lockPath(root), 'utf8'), (error) => error.code === 'ENOENT');
});

test('a held lock times out instead of double-writing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  const held = await acquireLock(root, { timeoutMs: 1000 });
  try {
    await assert.rejects(
      () => acquireLock(root, { timeoutMs: 100 }),
      (error) => error.code === 'LOCK_TIMEOUT',
    );
  } finally {
    await held.release();
  }
});

test('mutateLedger increments revision exactly once per successful mutation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mutateLedger(root, (ledger) => {
    ledger.audit.push({
      id: 'au-0002', at: new Date().toISOString(), actor: { host: 'test' },
      action: 'test', target: 'x', reason: null,
    });
  });
  const ledger = await readLedger(root);
  assert.equal(ledger.revision, 1);
});
