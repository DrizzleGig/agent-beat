import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentBeatError,
  initLedger,
  ledgerPath,
  mutateLedger,
  readLedger,
} from '../src/core/index.js';

function options() {
  return [
    { id: 'a', label: 'A', action: 'do A', changes: [{ entity: 'x', key: 'y', from: 'v1', to: 'v2' }] },
    { id: 'b', label: 'B', action: 'keep', changes: [], statusQuo: true, noChangeReason: 'keep' },
  ];
}

test('init writes a ledger and the second mutation creates a backup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await mutateLedger(root, (ledger) => {
    ledger.audit.push({
      id: 'au-0002', at: new Date().toISOString(), actor: { host: 'test' },
      action: 'test', target: 'x', reason: null,
    });
  });
  const backup = `${ledgerPath(root)}.bak`;
  await assert.doesNotReject(() => access(backup));
  const backupLedger = JSON.parse(await readFile(backup, 'utf8'));
  assert.equal(backupLedger.revision, 0);
  const current = await readLedger(root);
  assert.equal(current.revision, 1);
});

test('a corrupted ledger fails closed with LEDGER_CORRUPT', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  const file = ledgerPath(root);
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.revision = 99;
  await writeFile(file, JSON.stringify(data, null, 2));
  await assert.rejects(
    () => readLedger(root),
    (error) => error instanceof AgentBeatError && error.code === 'LEDGER_CORRUPT',
  );
});

test('a missing ledger reports NOT_INITIALIZED', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    () => readLedger(root),
    (error) => error instanceof AgentBeatError && error.code === 'NOT_INITIALIZED',
  );
});

test('the mutation callback cannot change revision', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root, name: 'demo' });
  await assert.rejects(
    () => mutateLedger(root, (ledger) => { ledger.revision = 42; }),
    (error) => error.code === 'LEDGER_CORRUPT',
  );
  const ledger = await readLedger(root);
  assert.equal(ledger.revision, 0);
});
