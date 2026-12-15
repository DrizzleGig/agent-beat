import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, readFile, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gateProject, readLedger, verifyDecision, ledgerDir } from '../src/core/index.js';
import { after, choose, op, original, setup } from '../scripts/fixture.js';

test('a prepared operation is scoped, replayable and fails closed on drift', async t => {
  const root = await setup(t);
  const id = await choose(root, { evidence: './接口.txt' });
  const gate = (params = {}) => gateProject(root, { path: '接口.txt', tool: 'write', operationId: 'op-' + id, ...params });
  await assert.rejects(op(root, id, 'record'), { code: 'ARTIFACT_REQUIRED' });
  await assert.rejects(verifyDecision(root, id), { code: 'ARTIFACT_REQUIRED' });
  const { artifact, revision } = await op(root, id, 'prepare');
  assert.deepEqual(await readFile(join(ledgerDir(root), 'snapshots', artifact.files[0].before.hash)), original);
  assert.equal((await op(root, id, 'prepare', { expectedRevision: 1 })).replay, true);
  assert.equal((await readLedger(root)).revision, revision);
  await assert.rejects(op(root, id, 'prepare', { operationId: 'new' }), { code: 'ARTIFACT_CONFLICT' });
  assert.equal((await gate()).allowed, true);
  for (const p of [{ tool: 'edit' }, { operationId: 'bad' }, { path: 'other.txt' }]) {
    assert.equal((await gate(p)).allowed, false);
  }
  await assert.rejects(op(root, id, 'record'), { code: 'NO_ARTIFACT_CHANGE' });
  await writeFile(join(root, '接口.txt'), after);
  assert.equal((await gate()).allowed, false);
  await assert.rejects(op(root, id, 'abort'), { code: 'ARTIFACT_DRIFT' });
  const result = await op(root, id, 'record');
  assert.equal((await op(root, id, 'record')).revision, result.revision);
  assert.equal((await gate()).allowed, false);
  assert.equal((await verifyDecision(root, id)).outputs.verified, true);
  await writeFile(join(root, '接口.txt'), 'another change');
  await assert.rejects(verifyDecision(root, id), { code: 'ARTIFACT_DRIFT' });
  assert.equal((await readLedger(root)).revision, result.revision);
});

test('output checks bind exact paths and types, and even failed results remain recorded', async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['a.json'] });
  const check = { id: 'format', kind: 'test', test: 'json-equals', path: 'a.json', keys: ['v'], expected: 2 };
  for (const patch of [{ path: 'unrelated' }, { expected: undefined }, { test: 'arbitrary' }, { passed: true }]) {
    await assert.rejects(op(root, id, 'prepare', { checks: [{ ...check, ...patch }] }), { code: 'INVALID_INPUT' });
  }
  await op(root, id, 'prepare', { checks: [check] });
  await assert.rejects(op(root, id, 'prepare'), { code: 'INVALID_INPUT' });
  await assert.rejects(op(root, id, 'record'), { code: 'ARTIFACT_MISSING' });
  await writeFile(join(root, 'a.json'), '{"v":"2"}');
  const { artifact } = await op(root, id, 'record');
  assert.equal(artifact.results[0].failed, true);
  await assert.rejects(verifyDecision(root, id), { code: 'CHECK_FAILED' });
});

test('post-write assertions are re-run and independent evidence still matters', async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['a.json'] });
  const checks = [{ id: 'v', kind: 'test', test: 'json-equals', path: 'a.json', keys: ['v'], expected: 2 }];
  await op(root, id, 'prepare', { checks });
  await writeFile(join(root, 'a.json'), '{"v":2}');
  await op(root, id, 'record');
  assert.equal((await verifyDecision(root, id)).outputs.checks[0].verified, true);
  await writeFile(join(root, 'contract.md'), 'stale');
  await assert.rejects(verifyDecision(root, id), { code: 'EVIDENCE_STALE' });
});

test('unwritten operations may be aborted, never rebound, and status quo cannot prepare', async t => {
  const root = await setup(t);
  const id = await choose(root);
  await op(root, id, 'prepare');
  assert.equal((await op(root, id, 'abort')).artifact.status, 'aborted');
  await assert.rejects(op(root, id, 'record'), { code: 'ARTIFACT_REQUIRED' });
  const other = await choose(root, { option: 'b' });
  await assert.rejects(op(root, other, 'prepare', { operationId: 'op-' + id }), { code: 'INVALID_INPUT' });
  await assert.rejects(op(root, other, 'prepare'), { code: 'ARTIFACT_NOT_REQUIRED' });
});

test('metadata junctions, hard links, oversized files and missing parents cannot be snapshotted', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const file = join(root, '接口.txt');
  await truncate(file, 10 * 1024 * 1024 + 1);
  await assert.rejects(op(root, id, 'prepare'), { code: 'ARTIFACT_TOO_LARGE' });
  await writeFile(file, original);
  await mkdir(join(root, 'external'));
  await symlink(join(root, 'external'), join(ledgerDir(root), 'snapshots'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(op(root, id, 'prepare'), { code: 'UNSAFE_PATH' });
  await link(file, join(root, 'linked'));
  await assert.rejects(op(root, id, 'prepare'), { code: 'UNSAFE_PATH' });
  const next = await choose(root, { paths: ['missing/file'], key: 'docs' });
  await assert.rejects(op(root, next, 'prepare'), { code: 'UNSAFE_PATH' });
  assert.equal((await readLedger(root)).artifacts.length, 0);
});
