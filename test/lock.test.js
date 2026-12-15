import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { mutateLedger } from '../src/core/ledger.js';
import {
  acquireLock,
  backupPath,
  initLedger,
  ledgerPath,
  lockPath,
  planDecision,
  readLedger,
} from '../src/core/index.js';

function options(to) {
  return [
    { id: 'a', label: 'A', action: 'do A', changes: [{ entity: 'x', key: 'y', from: 'old', to }] },
    { id: 'b', label: 'B', action: 'keep', changes: [], statusQuo: true, noChangeReason: 'keep' },
  ];
}

test('concurrent plans in independent scopes serialize through the file lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mutateLedger(root, d => d.scopes.push({ id: 'second', status: 'active' }));
  await writeFile(join(root, 'api.txt'), 'current version');
  const evidence = [{ id: 'e-1', kind: 'file', path: 'api.txt' }];

  await Promise.all([
    planDecision(root, { evidence, title: '一', question: '一？', kind: 'api', options: options('v1') }),
    planDecision(root, { evidence, scopeId: 'second', title: '二', question: '二？', kind: 'api', options: options('v2') }),
  ]);

  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.length, 2);
  assert.equal(ledger.revision, 3);
  assert.equal(ledger.decisions[0].id, 'd-0001');
  assert.equal(ledger.decisions[1].id, 'd-0002');
});

test('two contenders recover a stale local lock without displacing the winner', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mkdir(join(root, '.agent-beat'), { recursive: true });
  await writeFile(lockPath(root), JSON.stringify({
    pid: spawnSync(process.execPath, ['-e', '']).pid,
    hostname: hostname(),
    token: 'stale',
    startedAt: '2000-01-01T00:00:00.000Z',
    heartbeatAt: '2000-01-01T00:00:00.000Z',
  }));

  const outcomes = await Promise.allSettled([1, 2].map(() => acquireLock(root, { timeoutMs: 250 })));
  const winners = outcomes.filter(o => o.status === 'fulfilled');
  try {
    assert.equal(winners.length, 1);
    assert.equal(outcomes.find(o => o.status === 'rejected').reason.code, 'LOCK_TIMEOUT');
    assert.equal(JSON.parse(await readFile(lockPath(root), 'utf8')).token, winners[0].value.token);
  } finally {
    for (const { value } of winners) await value.release();
  }
  await assert.rejects(() => readFile(lockPath(root), 'utf8'), (error) => error.code === 'ENOENT');
});

test('an abandoned stale recovery claim expires, while a fresh claim still blocks recovery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lock-claim-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mkdir(join(root, '.agent-beat'), { recursive: true });
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  const old = '2000-01-01T00:00:00.000Z';
  const writeStale = async token => {
    await writeFile(lockPath(root), JSON.stringify({
      pid: deadPid, hostname: hostname(), token, startedAt: old, heartbeatAt: old,
    }));
  };
  const claimFor = token => `${lockPath(root)}.recover-${createHash('sha256').update(token).digest('hex')}`;

  const expiredToken = 'stale-expired-claim';
  await writeStale(expiredToken);
  await writeFile(claimFor(expiredToken), '');
  const past = new Date(Date.now() - 120000);
  await fs.utimes(claimFor(expiredToken), past, past);
  const lock = await acquireLock(root, { timeoutMs: 1500 });
  assert.equal(typeof lock.token, 'string');
  await lock.release();
  await assert.rejects(() => readFile(claimFor(expiredToken), 'utf8'),
    error => error.code === 'ENOENT');

  const freshToken = 'stale-fresh-claim';
  await writeStale(freshToken);
  await writeFile(claimFor(freshToken), '');
  await assert.rejects(acquireLock(root, { timeoutMs: 250 }), { code: 'LOCK_TIMEOUT' });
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

test('sharing errors while opening the lock are retried before the callback, never during it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-sharing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const original = fs.open;
  let attempts = 0;
  let callbacks = 0;
  const mocked = t.mock.method(fs, 'open', async (path, flags, ...args) => {
    if (path === lockPath(root) && flags === 'wx' && ++attempts === 1) {
      throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    }
    return original(path, flags, ...args);
  });
  syncBuiltinESMExports();
  try {
    await mutateLedger(root, draft => {
      callbacks++;
      draft.project.name = 'saved';
    }, { expectedRevision: 0 });
    assert.equal(attempts, 2);
    assert.equal(callbacks, 1);
    assert.equal((await readLedger(root)).revision, 1);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('an inaccessible holder times out without taking over or exposing the token', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-busy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const held = await acquireLock(root);
  const original = fs.readFile;
  const mocked = t.mock.method(fs, 'readFile', async (path, ...args) => {
    if (path === lockPath(root)) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    return original(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(acquireLock(root, { timeoutMs: 50 }), {
      code: 'LOCK_TIMEOUT', details: { path: lockPath(root), holder: { state: 'inaccessible', code: 'EPERM' } },
    });
    assert.equal(JSON.parse(await original(lockPath(root), 'utf8')).token, held.token);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
    await held.release();
  }
});

test('B7: expired heartbeat cannot break a live child process lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-live-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const before = await readFile(ledgerPath(root));
  const core = new URL('../src/core/ledger.js', import.meta.url);
  const writer = `
    import { mutateLedger } from '${core.href}';
    await mutateLedger(process.cwd(), async draft => {
      draft.project.name = 'interrupted';
      process.send('ready');
      await new Promise(resolve => process.once('message', resolve));
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', writer],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exit = once(child, 'exit');
  try {
    const [ready] = await Promise.race([once(child, 'message'), exit]);
    assert.equal(ready, 'ready');
    const record = await readFile(lockPath(root), 'utf8');
    assert.equal(JSON.parse(record).pid, child.pid);
    await assert.rejects(acquireLock(root, { staleMs: 1, timeoutMs: 75 }), (error) => {
      assert.equal(error.code, 'LOCK_TIMEOUT');
      assert.equal(error.details.holder.state, 'live-delayed');
      assert.equal(Object.hasOwn(error.details.holder, 'token'), false);
      return true;
    });
    assert.equal(await readFile(lockPath(root), 'utf8'), record);
  } finally {
    child.kill();
    await exit;
  }
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  await assert.rejects(readFile(backupPath(root)), { code: 'ENOENT' });
  await assert.rejects(acquireLock(root, { timeoutMs: 30 }), { code: 'LOCK_TIMEOUT' });
  const recovered = await acquireLock(root, { staleMs: 1, timeoutMs: 300 });
  await recovered.release();
  const after = await mutateLedger(root, draft => { draft.project.name = 'restarted'; }, { expectedRevision: 0 });
  assert.equal(after.ledger.revision, 1);
  assert.deepEqual(await readFile(backupPath(root)), before);
});

test('heartbeats refresh the same owner and release cannot resurrect an old lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-heartbeat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await acquireLock(root, { heartbeatMs: 5 });
  try {
    const deadline = performance.now() + 1500;
    let heartbeat;
    do {
      await delay(10);
      heartbeat = JSON.parse(await readFile(lockPath(root), 'utf8'));
    } while (heartbeat.startedAt === heartbeat.heartbeatAt && performance.now() < deadline);
    assert.equal(heartbeat.token, first.token);
    assert.ok(Date.parse(heartbeat.heartbeatAt) > Date.parse(heartbeat.startedAt));
  } finally {
    await Promise.all([first.release(), first.release()]);
  }
  const second = await acquireLock(root);
  try {
    await delay(30);
    await first.release();
    await assert.rejects(first.assertOwned(), { code: 'REVISION_CONFLICT' });
    await second.assertOwned();
  } finally {
    await second.release();
  }
});

test('foreign, malformed and recently abandoned locks remain intact', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-uncertain-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.agent-beat'));
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const old = '2000-01-01T00:00:00.000Z';
  for (const value of [
    { pid: dead, hostname: hostname() + '-other', token: 'foreign', heartbeatAt: old },
    { pid: dead, hostname: hostname(), token: 'fresh', heartbeatAt: new Date().toISOString() },
    { pid: dead, hostname: hostname(), token: 'invalid', heartbeatAt: 'broken' },
    { pid: dead, hostname: hostname(), token: 'partial', heartbeatAt: '1' },
    { pid: -1, hostname: hostname(), token: 'invalid', heartbeatAt: old },
  ]) {
    value.startedAt = old;
    await writeFile(lockPath(root), JSON.stringify(value));
    await assert.rejects(acquireLock(root, { timeoutMs: 30 }), { code: 'LOCK_TIMEOUT' });
    assert.deepEqual(JSON.parse(await readFile(lockPath(root), 'utf8')), value);
  }
});

test('a writer losing ownership cannot commit or remove a replacement lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-lost-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const before = await readFile(ledgerPath(root));
  const other = JSON.stringify({ pid: process.pid, hostname: hostname(), token: 'replacement',
    heartbeatAt: new Date().toISOString() });
  await assert.rejects(mutateLedger(root, async draft => {
    draft.project.name = 'never committed';
    await writeFile(lockPath(root), other);
  }), { code: 'REVISION_CONFLICT' });
  assert.equal(await readFile(lockPath(root), 'utf8'), other);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  await assert.rejects(readFile(ledgerPath(root) + '.bak'), { code: 'ENOENT' });
});

test('initialization waits for the same lock as a mutation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-initwait-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await acquireLock(root);
  const init = initLedger({ root });
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    await assert.rejects(readFile(ledgerPath(root)), { code: 'ENOENT' });
  } finally {
    await first.release();
    await init;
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
