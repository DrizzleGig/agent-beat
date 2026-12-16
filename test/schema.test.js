import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentBeatError,
  computeLedgerHash,
  emptyLedger,
  normalizeChanges,
  normalizeOptions,
  validateLedger,
} from '../src/core/index.js';

function errorCode(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof AgentBeatError);
    return error.code;
  }
  assert.fail('expected an AgentBeatError');
}

test('emptyLedger has schema v4, a valid hash, and survives validation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-schema-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ledger = emptyLedger({ name: 'demo', root });
  assert.equal(ledger.schemaVersion, 4);
  assert.equal(ledger.revision, 0);
  assert.equal(ledger.scopes[0].id, 'default');
  assert.match(ledger.integrity.ledgerHash, /^[a-f0-9]{64}$/);
  assert.equal(computeLedgerHash(ledger), ledger.integrity.ledgerHash);
  assert.doesNotThrow(() => validateLedger(ledger));
});

test('tampering with the ledger is reported as LEDGER_CORRUPT', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-schema-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ledger = emptyLedger({ name: 'demo', root });
  ledger.project.name = 'tampered';
  assert.equal(errorCode(() => validateLedger(ledger)), 'LEDGER_CORRUPT');
});

test('options require either changes or an explicit status quo', () => {
  assert.equal(errorCode(() => normalizeOptions([
    { id: 'a', label: 'A', action: 'do A', changes: [] },
    { id: 'b', label: 'B', action: 'do B', changes: [{ entity: 'x', key: 'y', from: 1, to: 2 }] },
  ])), 'OPTION_REQUIRES_CHANGES');

  const options = normalizeOptions([
    { id: 'a', label: 'A', action: 'do A', changes: [{ entity: 'x', key: 'y', from: 1, to: 2 }] },
    { id: 'b', label: 'B', action: 'keep', changes: [], statusQuo: true, noChangeReason: 'keep' },
  ]);
  assert.equal(options[1].statusQuo, true);
});

test('two status-quo options are rejected', () => {
  assert.equal(errorCode(() => normalizeOptions([
    { id: 'a', label: 'A', action: 'keep', changes: [], statusQuo: true, noChangeReason: 'keep' },
    { id: 'b', label: 'B', action: 'keep too', changes: [], statusQuo: true, noChangeReason: 'keep too' },
  ])), 'INVALID_INPUT');
});

test('duplicate changes between options are rejected', () => {
  const change = { entity: 'x', key: 'y', from: 1, to: 2 };
  assert.equal(errorCode(() => normalizeOptions([
    { id: 'a', label: 'A', action: 'A', changes: [change] },
    { id: 'b', label: 'B', action: 'B', changes: [change] },
  ])), 'DUPLICATE_CHANGES');
});

test('no-op changes are rejected', () => {
  assert.equal(errorCode(() => normalizeChanges([
    { entity: 'x', key: 'y', from: 'same', to: 'same' },
  ])), 'NO_OP_CHANGE');
});

test('non-finite changes cannot be serialized as null, number and string stay distinct', () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.throws(() => normalizeChanges([{ entity: 'x', key: 'k', from: 0, to: value }]), { code: 'INVALID_INPUT' });
  }
  assert.equal(normalizeChanges([{ entity: 'x', key: 'k', from: 1, to: '1' }])[0].to, '1');
});
