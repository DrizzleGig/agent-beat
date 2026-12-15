import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutateLedger } from '../src/core/ledger.js';
import {
  AgentBeatError,
  backupPath,
  initLedger,
  ledgerDir,
  ledgerPath,
  migrateLedger,
  nextDecision,
  planDecision,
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

test('revision checks precede the callback and no-op writes preserve the backup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const change = await mutateLedger(root, draft => { draft.project.name = 'new'; }, { expectedRevision: 0 });
  assert.equal(change.ledger.revision, 1);
  const readPair = () => Promise.all([readFile(ledgerPath(root)), readFile(backupPath(root))]);
  const before = await readPair();
  const unexpected = () => assert.fail('a rejected revision must not invoke the callback');
  for (const expectedRevision of [null, -1, 1.5, '1', NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(mutateLedger(root, unexpected, { expectedRevision }), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(mutateLedger(root, unexpected, { expectedRevision: 0 }), {
    code: 'REVISION_CONFLICT', details: { expectedRevision: 0, actualRevision: 1 },
  });
  const noop = await mutateLedger(root, () => 'unchanged', { expectedRevision: 1 });
  assert.equal(noop.result, 'unchanged');
  assert.equal(noop.ledger.revision, 1);
  assert.deepEqual(await readPair(), before);
});

test('existing audit entries are immutable and the atomic writer stays private', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const before = await readFile(ledgerPath(root));
  for (const change of [
    draft => { draft.audit[0].actor.host = 'other'; },
    draft => { draft.audit.length = 0; },
    draft => { draft.audit.unshift({ ...draft.audit[0], id: 'au-0000' }); },
  ]) {
    await assert.rejects(mutateLedger(root, change), { code: 'LEDGER_CORRUPT' });
  }
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  await assert.rejects(readFile(backupPath(root)), { code: 'ENOENT' });
  assert.equal('writeLedgerAtomic' in await import('../src/core/index.js'), false);
});

test('concurrent next calls reserve a single request without claiming it was shown', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-next-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  const empty = await nextDecision(root, { expectedRevision: 0 });
  assert.equal(empty.decision, null);
  assert.equal(empty.revision, 0);
  await writeFile(join(root, 'api.txt'), 'current version');
  await planDecision(root, { title: 'first', question: 'v2?', kind: 'api', options: options(),
    evidence: [{ id: 'e-1', kind: 'file', path: 'api.txt' }] });
  const before = await readFile(ledgerPath(root));
  const results = await Promise.all([nextDecision(root), nextDecision(root)]);
  assert.deepEqual(results.map(r => r.reused).sort(), [false, true]);
  for (const r of results) {
    assert.equal(r.decision.id, 'd-0001');
    assert.equal(r.request.id, 'q-0001');
    assert.equal(r.alreadyAsked, false);
    assert.equal(r.revision, 2);
  }
  await assert.rejects(nextDecision(root, { expectedRevision: 1 }), { code: 'REVISION_CONFLICT' });
  assert.equal((await nextDecision(root, { expectedRevision: 2 })).reused, true);
  assert.deepEqual(await readFile(backupPath(root)), before);
  const ledger = await readLedger(root);
  assert.equal(ledger.audit.filter(row => row.action === 'request').length, 1);
  assert.equal(ledger.audit.filter(row => row.action === 'ask').length, 0);
});

test('a baseline v1 ledger survives a read and its first version-checked change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = await readFile(new URL('./fixtures/ledger-v1-9cc84b1.json', import.meta.url));
  await mkdir(ledgerDir(root));
  await writeFile(ledgerPath(root), fixture);
  const old = await readLedger(root);
  assert.equal(old.revision, 3);
  assert.equal(old.requests[0].origin, 'imported');
  assert.equal(old.facts[0].value, 'v2');
  assert.deepEqual(await readFile(ledgerPath(root)), fixture);
  const preview = await migrateLedger(root);
  assert.equal(preview.needed, true);
  assert.ok(preview.gaps.some(item => item.code === 'UNVERIFIED_LEGACY_CHOICE'));
  await writeFile(join(root, 'api.txt'), 'current version');
  const plan = { title: 'v3', question: 'v3?', options: options(),
    evidence: [{ id: 'e-1', kind: 'file', path: 'api.txt' }] };
  await assert.rejects(planDecision(root, plan), { code: 'MIGRATION_REQUIRED' });
  await assert.rejects(migrateLedger(root, { apply: true, expectedRevision: 3, expectedHash: '0'.repeat(64) }),
    { code: 'REVISION_CONFLICT' });
  assert.deepEqual(await readdir(ledgerDir(root)), ['ledger.json']);
  assert.deepEqual(await readFile(ledgerPath(root)), fixture);
  const migration = await migrateLedger(root, { apply: true, expectedRevision: 3, expectedHash: preview.hash });
  assert.equal(migration.revision, 4);
  const ledger = await readLedger(root);
  assert.equal(ledger.schemaVersion, 3);
  assert.equal(ledger.project.id, old.project.id);
  assert.deepEqual(ledger.audit.slice(0, old.audit.length), old.audit);
  assert.deepEqual(ledger.requests[0], { ...old.requests[0], status: 'legacy', confirmedBy: null });
  assert.equal(ledger.decisions[0].resolvedBy, 'legacy');
  assert.deepEqual(await readFile(backupPath(root)), fixture);
  const result = await planDecision(root, { ...plan, expectedRevision: 4 });
  assert.equal(result.revision, 5);
  assert.equal(result.decision.id, 'd-0002');
  assert.deepEqual(await readFile(migration.archive), fixture);
  assert.equal((await migrateLedger(root)).needed, false);
});

test('external ledger drift during a callback leaves the new bytes and previous backup intact', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-external-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  await mutateLedger(root, draft => { draft.project.name = 'first'; });
  const before = await readFile(backupPath(root));
  const external = JSON.stringify(await readLedger(root));
  await assert.rejects(mutateLedger(root, async draft => {
    draft.project.name = 'second';
    await writeFile(ledgerPath(root), external);
  }), { code: 'REVISION_CONFLICT', details: { reason: 'ledger-changed' } });
  assert.equal(await readFile(ledgerPath(root), 'utf8'), external);
  assert.deepEqual(await readFile(backupPath(root)), before);
  assert.deepEqual((await readdir(ledgerDir(root))).sort(), ['ledger.json', 'ledger.json.bak']);
});
