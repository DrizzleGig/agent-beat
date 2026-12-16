import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setup as fresh, choose } from '../scripts/fixture.js';
import {
  backupPath, cardHash, computeLedgerHash, doctor, ledgerDir, ledgerPath, migrateLedger, readLedger, previewRevert,
} from '../src/core/index.js';

const bin = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const legacy = new URL('./fixtures/ledger-v1-9cc84b1.json', import.meta.url);

test('v2 preview keeps the original card hash and archives exact bytes without inventing a baseline', async t => {
  const root = await fresh(t);
  const id = await choose(root);
  const v2 = await readLedger(root);
  v2.schemaVersion = 2;
  const d = v2.decisions[0];
  delete d.dependsOn;
  delete d.commitRevision;
  const receipt = v2.requests[0];
  receipt.contentHash = cardHash(v2.project.id, receipt.context, d);
  v2.integrity.ledgerHash = computeLedgerHash(v2);
  const raw = JSON.stringify(v2, null, 4) + '\r\n';
  await writeFile(ledgerPath(root), raw);
  const preview = await migrateLedger(root);
  assert.equal(preview.from, 2);
  assert.equal(preview.to, 4);
  assert.equal(await readFile(ledgerPath(root), 'utf8'), raw);
  await assert.rejects(previewRevert(root, { id }), { code: 'MIGRATION_REQUIRED' });
  const out = await migrateLedger(root, { apply: true, expectedHash: preview.hash, expectedRevision: preview.revision });
  assert.equal(out.archive, join(ledgerDir(root), 'ledger.v2.original.json'));
  assert.equal(await readFile(out.archive, 'utf8'), raw);
  const upgraded = await readLedger(root);
  assert.deepEqual(upgraded.requests[0], receipt);
  assert.equal(upgraded.decisions[0].resolvedBy, 'human');
  await assert.rejects(previewRevert(root, { id }), { code: 'NOT_REVERSIBLE' });
  assert.equal((await doctor(root)).ok, true);
});
async function setup(t, edit) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(ledgerDir(root));
  const data = JSON.parse(await readFile(legacy, 'utf8'));
  edit?.(data);
  data.integrity.ledgerHash = computeLedgerHash(data);
  await writeFile(ledgerPath(root), JSON.stringify(data));
  return root;
}

function cli(root, ...args) {
  const child = spawnSync(process.execPath, [bin, ...args, '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(child.stderr, '');
  return { status: child.status, ...JSON.parse(child.stdout) };
}

test('CLI upgrades only the reviewed version, archives the original, keeps imported history unverified', async t => {
  const root = await setup(t);
  const before = await readFile(ledgerPath(root));
  const preview = cli(root, 'migrate');
  assert.equal(preview.status, 0);
  assert.equal(preview.applied, false);
  assert.equal(preview.from, 1);
  assert.equal(preview.to, 4);
  assert.equal(cli(root, 'status').migrationRequired, true);
  assert.equal(cli(root, 'migrate', '--apply').status, 5);
  assert.equal(cli(root, 'migrate', '--apply', '--expected-hash', preview.hash,
    '--expected-revision=0').error.code, 'REVISION_CONFLICT');
  assert.deepEqual(await readdir(ledgerDir(root)), ['ledger.json']);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  const upgraded = cli(root, 'migrate', '--apply', '--expected-hash', preview.hash,
    '--expected-revision', String(preview.revision));
  assert.equal(upgraded.applied, true);
  assert.equal(upgraded.revision, preview.revision + 1);
  assert.deepEqual(await readFile(upgraded.archive), before);
  assert.deepEqual(await readFile(backupPath(root)), before);
  assert.equal((await doctor(root)).ok, true);
  assert.equal(cli(root, 'status').migrationRequired, false);
  const detail = cli(root, 'show', '--id', 'd-0001');
  assert.equal(detail.decision.resolvedBy, 'legacy');
  assert.equal(detail.requests[0].origin, 'imported');
  assert.equal(detail.requests[0].confirmedBy, null);
});

test('duplicate pending questions and duplicate facts block migration without writing', async t => {
  const root = await setup(t, data => {
    const d = data.decisions[0];
    for (const id of ['d-0002', 'd-0003']) {
      data.decisions.push({ ...d, id, status: 'proposed', chosen: null, requestId: null, askedAt: null, committedAt: null });
    }
    data.facts.push({ ...data.facts[0], id: 'f-0002' });
  });
  const preview = await migrateLedger(root);
  assert.deepEqual(preview.conflicts.map(c => c.code), ['MULTIPLE_PENDING', 'DUPLICATE_ACTIVE_FACT']);
  const before = await readFile(ledgerPath(root));
  await assert.rejects(migrateLedger(root, { apply: true, expectedRevision: preview.revision,
    expectedHash: preview.hash }), { code: 'MIGRATION_BLOCKED' });
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  assert.deepEqual(await readdir(ledgerDir(root)), ['ledger.json']);
});

test('an invalid v1 hash blocks even the read-only preview', async t => {
  const root = await setup(t);
  const changed = await readLedger(root);
  changed.project.name = 'changed';
  await writeFile(ledgerPath(root), JSON.stringify(changed));
  await assert.rejects(migrateLedger(root), { code: 'LEDGER_CORRUPT' });
  assert.deepEqual(await readdir(ledgerDir(root)), ['ledger.json']);
});

test('a previous archive must match byte for byte and cannot be clobbered', async t => {
  const root = await setup(t);
  const preview = await migrateLedger(root);
  const original = await readFile(ledgerPath(root));
  const archive = join(ledgerDir(root), 'ledger.v1.original.json');
  await writeFile(archive, 'preserve');
  const apply = () => migrateLedger(root, { apply: true, expectedRevision: preview.revision, expectedHash: preview.hash });
  await assert.rejects(apply(), { code: 'MIGRATION_BLOCKED' });
  assert.deepEqual(await readFile(ledgerPath(root)), original);
  assert.equal(await readFile(archive, 'utf8'), 'preserve');
  assert.deepEqual((await readdir(ledgerDir(root))).sort(), ['ledger.json', 'ledger.v1.original.json']);
  await writeFile(archive, original);
  assert.equal((await apply()).revision, 4);
});

test('v3 migration retains real snapshot bytes, receipts and previously selected participation', async t => {
  const { pair } = await import('../scripts/fixture.js');
  const { root, id } = await pair(t);
  const old = await readLedger(root);
  old.schemaVersion = 3;
  old.participation = { modeByScope: { default: 'every' } };
  delete old.decisions[0].routing;
  old.requests[0].contentHash = cardHash(old.project.id, old.requests[0].context, old.decisions[0]);
  old.integrity.ledgerHash = computeLedgerHash(old);
  const bytes = JSON.stringify(old, null, 2);
  await writeFile(ledgerPath(root), bytes);
  await assert.rejects(previewRevert(root, { id }), { code: 'MIGRATION_REQUIRED' });
  const preview = await migrateLedger(root);
  assert.equal(preview.needed, true);
  assert.deepEqual(preview.conflicts, []);
  const applied = await migrateLedger(root, { apply: true, expectedHash: preview.hash, expectedRevision: preview.revision });
  assert.equal(await readFile(applied.archive, 'utf8'), bytes);
  const ledger = await readLedger(root);
  assert.equal(ledger.schemaVersion, 4);
  assert.equal(ledger.participation.modeByScope.default, 'every');
  assert.deepEqual(ledger.requests, old.requests);
  assert.deepEqual(ledger.artifacts, old.artifacts);
  assert.equal((await previewRevert(root, { id, fork: true })).files.length, 2);
});