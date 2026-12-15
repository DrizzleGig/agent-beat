import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutateLedger } from '../src/core/ledger.js';
import {
  acquireLock, backupPath, doctor, initLedger, ledgerDir, ledgerPath,
  lockPath, resolveProjectRoot,
} from '../src/core/index.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('empty metadata directories do not shadow an initialized parent project', async (t) => {
  const root = await fixture(t);
  const nested = join(root, 'nested');
  await initLedger({ root });
  await mkdir(ledgerDir(nested), { recursive: true });
  assert.equal(resolveProjectRoot(nested), root);
  await writeFile(join(ledgerDir(nested), 'config.json'), '{}');
  assert.equal(resolveProjectRoot(nested), nested);
});

test('a missing ledger and invalid initialization targets never create project metadata', async (t) => {
  const root = await fixture(t);
  await assert.rejects(mutateLedger(root, () => {}), { code: 'NOT_INITIALIZED' });
  for (const dir of ['.git', 'node_modules']) {
    await assert.rejects(initLedger({ root: join(root, dir, 'nested') }), { code: 'INVALID_INPUT' });
  }
  assert.deepEqual(await readdir(root), []);
});

test('doctor distinguishes a held lock from invalid or foreign records without revealing tokens', async (t) => {
  const root = await fixture(t);
  await initLedger({ root });
  const held = await acquireLock(root);
  try {
    const result = await doctor(root);
    assert.equal(result.ok, true);
    assert.match(result.checks.find(c => c.name === 'lock').detail, /held/);
    assert.equal(JSON.stringify(result).includes(held.token), false);
  } finally {
    await held.release();
  }
  for (const [expected, record] of [
    ['invalid', '{'],
    ['foreign', JSON.stringify({ pid: process.pid, hostname: hostname() + '-other', token: 'secret',
      startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() })],
  ]) {
    await writeFile(lockPath(root), record);
    const result = await doctor(root);
    assert.equal(result.ok, false);
    assert.ok(result.checks.find(c => c.name === 'lock').detail.includes(expected));
    assert.equal(JSON.stringify(result).includes('secret'), false);
    assert.equal(await readFile(lockPath(root), 'utf8'), record);
  }
});

test('doctor verifies the backup hash, project and preceding revision without repairing it', async (t) => {
  const root = await fixture(t);
  const other = await fixture(t);
  await initLedger({ root });
  await initLedger({ root: other });
  await mutateLedger(root, draft => { draft.project.name = 'new'; });
  assert.equal((await doctor(root)).ok, true);
  const stale = await readFile(backupPath(root), 'utf8');
  const corrupt = stale.replace('"revision": 0', '"revision": 1');
  for (const text of [corrupt, await readFile(ledgerPath(other), 'utf8'), await readFile(ledgerPath(root), 'utf8')]) {
    await writeFile(backupPath(root), text);
    const result = await doctor(root);
    assert.equal(result.ok, false);
    assert.equal(result.checks.find(c => c.name === 'backup').ok, false);
    assert.equal(await readFile(backupPath(root), 'utf8'), text);
  }
});
