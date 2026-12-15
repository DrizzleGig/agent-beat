import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  artifactOperation, ledgerPath, readLedger,
} from '../src/core/index.js';
import {
  dshAnchorPath, previewDshBranch, readDshAnchors, recordDshAnchor, recordDshCreationAnchor,
} from '../src/hosts/dsh/anchors.js';
import { after, choose, setup } from '../scripts/fixture.js';

const BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));

function run(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  let json = null;
  try { json = result.stdout ? JSON.parse(result.stdout) : null; } catch { json = null; }
  return { ...result, json };
}

async function recorded(t) {
  const root = await setup(t);
  const id = await choose(root);
  const operationId = `op-${id}`;
  await artifactOperation(root, { id, operationId, phase: 'prepare' });
  await writeFile(join(root, '接口.txt'), after);
  await artifactOperation(root, { id, operationId, phase: 'record' });
  return { root, id, operationId };
}

function anchor(id, artifactId, overrides = {}) {
  return {
    decisionId: id,
    sessionId: 'session-dsh-test',
    eventSeq: 12,
    tool: 'write',
    callId: 'call-test',
    artifactId,
    ...overrides,
  };
}

test('a missing anchor is empty for reading, refused by preview, and cannot be invented before recording', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const empty = await readDshAnchors(root);
  assert.equal(empty.anchors.length, 0);
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_NOT_FOUND' });

  const operationId = `op-${id}`;
  await artifactOperation(root, { id, operationId, phase: 'prepare' });
  await assert.rejects(recordDshAnchor(root, anchor(id, operationId)), { code: 'INVALID_INPUT' });
  assert.equal((await readDshAnchors(root)).anchors.length, 0);
});

test('recording an anchor is validated, idempotent and previews the file branch without writing', async t => {
  const { root, id, operationId } = await recorded(t);
  const input = anchor(id, operationId);
  const first = await recordDshAnchor(root, input);
  assert.equal(first.eventType, 'tool/call');
  assert.ok(Number.isFinite(Date.parse(first.recordedAt)));
  const bytes = await readFile(dshAnchorPath(root));
  const second = await recordDshAnchor(root, input);
  assert.deepEqual(second, first);
  assert.deepEqual(await readFile(dshAnchorPath(root)), bytes);
  await assert.rejects(recordDshAnchor(root, { ...input, extra: true }), { code: 'INVALID_INPUT' });
  await assert.rejects(recordDshAnchor(root, { ...input, eventSeq: -1 }), { code: 'INVALID_INPUT' });
  await assert.rejects(recordDshAnchor(root, { ...input, artifactId: 'other' }), { code: 'INVALID_INPUT' });

  const ledger = await readLedger(root);
  const anchors = await readDshAnchors(root, { ledger });
  assert.equal(anchors.anchors.length, 1);
  assert.deepEqual(anchors.anchors[0], first);
  const ledgerBytes = await readFile(ledgerPath(root));
  const preview = await previewDshBranch(root, { id });
  assert.equal(preview.host, 'dsh');
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.revision, ledger.revision);
  assert.deepEqual(preview.anchor, first);
  assert.equal(preview.boundary.inclusive, true);
  assert.equal(preview.boundary.copiedParentEventCount, 13);
  assert.equal(preview.branch.forkDecisionId, 'd-0002');
  assert.equal(preview.branch.files.length, 1);
  assert.equal(preview.branch.files[0].path, '接口.txt');
  assert.equal(preview.checks.sessionInspected, false);
  assert.deepEqual(preview.warnings, ['DSH_SESSION_NOT_INSPECTED']);
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBytes);
  assert.deepEqual(await readFile(dshAnchorPath(root)), bytes);
  assert.equal((await readLedger(root)).revision, ledger.revision);
});

test('a stale, corrupt or foreign anchor fails closed and corrupt bytes are not overwritten', async t => {
  const { root, id, operationId } = await recorded(t);
  await recordDshAnchor(root, anchor(id, operationId));
  const file = dshAnchorPath(root);
  const valid = JSON.parse(await readFile(file, 'utf8'));
  valid.anchors[0].artifactId = 'op-other';
  await writeFile(file, `${JSON.stringify(valid, null, 2)}\n`);
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_STALE' });

  await writeFile(file, '{"schemaVersion":1, broken');
  const broken = await readFile(file);
  await assert.rejects(readDshAnchors(root), { code: 'DSH_ANCHOR_CORRUPT' });
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_CORRUPT' });
  await assert.rejects(recordDshAnchor(root, anchor(id, operationId)), { code: 'DSH_ANCHOR_CORRUPT' });
  assert.deepEqual(await readFile(file), broken);

  const other = await setup(t);
  const root2 = other;
  const ledger2 = await readLedger(root2);
  await mkdir(join(root2, '.agent-beat', 'host', 'dsh'), { recursive: true });
  await writeFile(dshAnchorPath(root2), JSON.stringify({
    schemaVersion: 1, projectId: 'proj_other', updatedAt: null, anchors: [],
  }));
  await assert.rejects(readDshAnchors(root2), { code: 'DSH_ANCHOR_CORRUPT' });
  assert.equal(ledger2.project.id !== 'proj_other', true);
});

test('dsh-branch CLI prints only a read-only preview and requires an id', async t => {
  const { root, id, operationId } = await recorded(t);
  await recordDshAnchor(root, anchor(id, operationId, { sessionId: 'session-cli', eventSeq: 21 }));
  const ledgerBytes = await readFile(ledgerPath(root));
  const anchorBytes = await readFile(dshAnchorPath(root));
  const result = run(['dsh-branch', '--id', id, '--json'], root);
  assert.equal(result.status, 0);
  assert.equal(result.json.ok, true);
  assert.equal(result.json.host, 'dsh');
  assert.equal(result.json.previewOnly, true);
  assert.equal(result.json.applied, false);
  assert.equal(result.json.anchor.sessionId, 'session-cli');
  assert.equal(result.json.anchor.eventSeq, 21);
  assert.equal(result.json.branch.forkDecisionId, 'd-0002');
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBytes);
  assert.deepEqual(await readFile(dshAnchorPath(root)), anchorBytes);
  const missing = run(['dsh-branch', '--json'], root);
  assert.equal(missing.status, 5);
  assert.equal(missing.json.error.code, 'INVALID_INPUT');
});

test('an artifact anchor is immutable and duplicate anchors report a conflict', async t => {
  const { root, id, operationId } = await recorded(t);
  await recordDshAnchor(root, anchor(id, operationId));
  const bytes = await readFile(dshAnchorPath(root));
  await assert.rejects(
    recordDshAnchor(root, anchor(id, operationId, { sessionId: 'session-other' })),
    { code: 'DSH_ANCHOR_CONFLICT' },
  );
  assert.deepEqual(await readFile(dshAnchorPath(root)), bytes);
  const data = JSON.parse(await readFile(dshAnchorPath(root), 'utf8'));
  data.anchors.push({ ...data.anchors[0] });
  await writeFile(dshAnchorPath(root), JSON.stringify(data));
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_CONFLICT' });
});

test('an intermediate anchor-directory junction fails closed without creating data elsewhere', async t => {
  const { root, id, operationId } = await recorded(t);
  const target = join(root, 'src', 'public');
  await mkdir(target, { recursive: true });
  await symlink(target, join(root, '.agent-beat', 'host'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(recordDshAnchor(root, anchor(id, operationId)), { code: 'DSH_ANCHOR_CORRUPT' });
  await assert.rejects(readFile(join(target, 'dsh', 'anchors.json')), { code: 'ENOENT' });
});

test('a creation anchor is separate, idempotent, preview-visible and cannot be rebound', async t => {
  const { root, id, operationId } = await recorded(t);
  await recordDshAnchor(root, anchor(id, operationId));
  const input = {
    decisionId: id, sessionId: 'session-plan', eventSeq: 4,
    tool: 'mcp__agentbeat__beat_plan', callId: 'call-plan',
  };
  const first = await recordDshCreationAnchor(root, input);
  assert.equal(first.eventType, 'tool/call');
  assert.ok(Number.isFinite(Date.parse(first.recordedAt)));
  const all = await readDshAnchors(root);
  assert.equal(all.anchors.length, 1);
  assert.equal(all.creationAnchors.length, 1);
  assert.deepEqual(all.creationAnchors[0], first);
  const second = await recordDshCreationAnchor(root, input);
  assert.deepEqual(second, first);
  await assert.rejects(
    recordDshCreationAnchor(root, { ...input, callId: 'different-call' }),
    { code: 'DSH_ANCHOR_CONFLICT' },
  );
  await assert.rejects(
    recordDshCreationAnchor(root, { ...input, decisionId: 'd-9999' }),
    { code: 'INVALID_INPUT' },
  );
  const preview = await previewDshBranch(root, { id });
  assert.deepEqual(preview.creationAnchor, first);
});
