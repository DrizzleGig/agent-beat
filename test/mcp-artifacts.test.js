import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as core from '../src/core/index.js';
import { lockPath } from '../src/core/index.js';
import { recoverProject } from '../src/core/ledger.js';
import { reviewRevert } from '../src/core/rollback.js';
import { after as afterBytes, choose, pair, setup } from '../scripts/fixture.js';
import { callTool, startServer } from '../scripts/mcp-fixture.js';

const git = (root, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
  { cwd: root, stdio: 'pipe' });

async function crashRevert(root) {
  const module = new URL('../src/core/rollback.js', import.meta.url);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { reviewRevert } from '${module.href}';
    await reviewRevert(process.cwd(), { id: 'd-0001', fork: true }, () => true, (stage, count) => {
      if (stage === 'artifact-replaced' && count === 1) process.exit(73);
    });
  `], { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(child.status, 73, child.stderr);
  const lock = JSON.parse(await readFile(lockPath(root), 'utf8'));
  assert.equal(lock.pid, child.pid);
  lock.heartbeatAt = new Date(Date.now() - 120000).toISOString();
  await writeFile(lockPath(root), JSON.stringify(lock));
}

test('prepare, operation-bound gate, record and verify keep one baseline and truthful output state', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt', 'new.md'] });
  const initial = await core.readLedger(root);
  const server = await startServer(t, root);

  const prepared = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'api-1', phase: 'prepare', expectedRevision: initial.revision,
  });
  assert.equal(prepared.isError, false);
  assert.equal(prepared.json.revision, initial.revision + 1);
  assert.equal(prepared.json.replay, false);
  assert.equal(prepared.json.artifact.id, 'api-1');
  assert.equal(prepared.json.artifact.status, 'prepared');
  assert.deepEqual(prepared.json.artifact.files.map(file => [file.path, file.before.existed, file.after]),
    [['接口.txt', true, null], ['new.md', false, null]]);
  assert.equal(prepared.json.artifact.files[0].before.hash.length, 64);
  assert.equal(prepared.json.artifact.files[1].before.hash, null);

  const replayPrepare = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'api-1', phase: 'prepare',
  });
  assert.equal(replayPrepare.json.replay, true);
  assert.equal(replayPrepare.json.revision, prepared.json.revision);
  assert.equal(replayPrepare.json.artifact.files.length, 2);

  const gate = operation => callTool(server.client, 'beat_gate', operation);
  const ok = await gate({ tool: 'write', paths: ['接口.txt', 'new.md'], operationId: 'api-1' });
  assert.equal(ok.json.allowed, true);
  assert.equal(ok.json.code, 'OK');
  assert.equal(ok.json.coverage, 'local-check');
  assert.equal(ok.json.operationId, 'api-1');
  const missingOperation = await gate({ tool: 'write', paths: ['接口.txt', 'new.md'] });
  assert.equal(missingOperation.json.allowed, false);
  assert.equal(missingOperation.json.code, 'ARTIFACT_REQUIRED');
  const wrongOperation = await gate({ tool: 'write', paths: ['接口.txt', 'new.md'], operationId: 'other-op' });
  assert.equal(wrongOperation.json.allowed, false);
  assert.equal(wrongOperation.json.code, 'OPERATION_MISMATCH');
  const partial = await gate({ tool: 'write', path: '接口.txt', operationId: 'api-1' });
  assert.equal(partial.json.allowed, false);
  assert.equal(partial.json.code, 'OPERATION_MISMATCH');

  await writeFile(join(root, '接口.txt'), afterBytes);
  await writeFile(join(root, 'new.md'), 'migration');
  const earlyDrift = await gate({ tool: 'write', paths: ['接口.txt', 'new.md'], operationId: 'api-1' });
  assert.equal(earlyDrift.json.allowed, false);
  assert.equal(earlyDrift.json.code, 'ARTIFACT_DRIFT');

  const recorded = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'api-1', phase: 'record', expectedRevision: prepared.json.revision,
  });
  assert.equal(recorded.isError, false);
  assert.equal(recorded.json.revision, prepared.json.revision + 1);
  assert.equal(recorded.json.replay, false);
  assert.equal(recorded.json.artifact.status, 'recorded');
  assert.equal(recorded.json.artifact.files[0].after.existed, true);
  assert.equal(recorded.json.artifact.files[0].after.hash.length, 64);
  assert.equal(recorded.json.artifact.files[1].after.existed, true);
  const replayRecord = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'api-1', phase: 'record',
  });
  assert.equal(replayRecord.json.replay, true);
  assert.equal(replayRecord.json.revision, recorded.json.revision);
  assert.equal((await core.readLedger(root)).artifacts.length, 1);

  const compiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(compiled.json.outputs.map(output => [output.decisionId, output.status, output.verified]),
    [[id, 'verified', true]]);
  const verified = await callTool(server.client, 'beat_verify', { id });
  assert.equal(verified.isError, false);
  assert.equal(verified.json.revision, recorded.json.revision);
  assert.equal(verified.json.outputs.verified, true);
  assert.equal(verified.json.outputs.files.length, 2);
  assert.equal(verified.json.evidence.every(item => item.verified), true);

  await writeFile(join(root, '接口.txt'), 'manual edit');
  const drifted = await callTool(server.client, 'beat_verify', { id });
  assert.equal(drifted.isError, true);
  assert.equal(drifted.json.error.code, 'ARTIFACT_DRIFT');
  assert.equal(drifted.json.revision, recorded.json.revision);
  const staleCompiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(staleCompiled.json.outputs.map(output => [output.status, output.verified, output.problem]),
    [['recorded', false, 'ARTIFACT_DRIFT']]);
  await writeFile(join(root, '接口.txt'), afterBytes);
  assert.equal((await callTool(server.client, 'beat_verify', { id })).json.outputs.verified, true);
});

test('missing baselines, failed checks and unregistered outputs are never reported as verified', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['a.json'] });
  const server = await startServer(t, root);

  const noBaseline = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'op-a', phase: 'record',
  });
  assert.equal(noBaseline.isError, true);
  assert.equal(noBaseline.json.error.code, 'ARTIFACT_REQUIRED');
  const noOutputs = await callTool(server.client, 'beat_verify', { id });
  assert.equal(noOutputs.isError, true);
  assert.equal(noOutputs.json.error.code, 'ARTIFACT_REQUIRED');

  const check = { id: 'format', kind: 'test', test: 'json-equals', path: 'a.json', keys: ['v'], expected: 2 };
  const prepared = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'op-a', phase: 'prepare', checks: [check],
  });
  assert.equal(prepared.json.artifact.status, 'prepared');
  await writeFile(join(root, 'a.json'), '{"v":"2"}');
  const recorded = await callTool(server.client, 'beat_artifact', {
    id, operationId: 'op-a', phase: 'record',
  });
  assert.equal(recorded.isError, false);
  assert.deepEqual(recorded.json.artifact.results, [{ id: 'format', passed: false, code: 'EVIDENCE_STALE' }]);
  const checkFailed = await callTool(server.client, 'beat_verify', { id });
  assert.equal(checkFailed.isError, true);
  assert.equal(checkFailed.json.error.code, 'CHECK_FAILED');
  const compiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(compiled.json.outputs.map(output => [output.status, output.verified, output.problem]),
    [['check-failed', false, 'CHECK_FAILED']]);
  assert.deepEqual(compiled.json.outputs[0].failedChecks, ['format']);
});

test('record refuses stale evidence and verify/revert report it without changing the ledger', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await choose(root);
  const server = await startServer(t, root);
  await callTool(server.client, 'beat_artifact', { id, operationId: 'op-1', phase: 'prepare' });
  const beforeRecord = await core.readLedger(root);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await writeFile(join(root, 'contract.md'), 'changed evidence');
  const record = await callTool(server.client, 'beat_artifact', { id, operationId: 'op-1', phase: 'record' });
  assert.equal(record.isError, true);
  assert.equal(record.json.error.code, 'EVIDENCE_STALE');
  assert.equal(record.json.revision, beforeRecord.revision);
  assert.deepEqual(await core.readLedger(root), beforeRecord);
  await server.close();

  const recorded = await pair(t);
  const other = await startServer(t, recorded.root);
  const beforeCheck = await core.readLedger(recorded.root);
  await writeFile(join(recorded.root, 'contract.md'), 'stale again');
  const verify = await callTool(other.client, 'beat_verify', { id: recorded.id });
  assert.equal(verify.isError, true);
  assert.equal(verify.json.error.code, 'EVIDENCE_STALE');
  assert.equal(verify.json.revision, beforeCheck.revision);
  const revert = await callTool(other.client, 'beat_revert', { id: recorded.id, fork: true });
  assert.equal(revert.isError, true);
  assert.equal(revert.json.error.code, 'EVIDENCE_STALE');
  assert.deepEqual(await core.readLedger(recorded.root), beforeCheck);
});

test('revert preview is read-only, returns the plan summary and leaves execution to the local channel', { timeout: 60000 }, async t => {
  const { root, id } = await pair(t);
  git(root, 'init', '-q');
  await writeFile(join(root, 'unrelated.md'), 'staged');
  git(root, 'add', '--', 'unrelated.md');
  const indexBytes = await readFile(join(root, '.git', 'index'));
  const server = await startServer(t, root);
  const ledgerBefore = await core.readLedger(root);
  const fileBefore = await readFile(join(root, '接口.txt'));

  const first = await callTool(server.client, 'beat_revert', { id, fork: true });
  assert.equal(first.isError, false);
  assert.equal(first.json.applied, false);
  assert.equal(first.json.decisionId, id);
  assert.equal(first.json.revision, ledgerBefore.revision);
  assert.equal(first.json.fork, true);
  assert.equal(first.json.forkId, 'd-0002');
  assert.equal(first.json.planHash.length, 64);
  assert.deepEqual(first.json.decisions.map(decision => decision.id), [id]);
  assert.deepEqual(first.json.files.map(file => file.path), ['接口.txt', 'new.md']);
  assert.equal(first.json.files[1].to.existed, false);
  assert.deepEqual(first.json.facts.map(fact => [fact.entity, fact.key, fact.from, fact.to]),
    [['api', 'version', 2, null]]);
  assert.deepEqual(first.json.obligations.map(item => [item.text, item.status]), [['补充文档', 'open']]);
  for (const forbidden of ['ledgerHash', 'plan.git', 'projectId', 'apply', 'configHash']) {
    assert.equal(first.text.includes(forbidden), false, `preview leaked ${forbidden}`);
  }
  const second = await callTool(server.client, 'beat_revert', { id, fork: true });
  assert.deepEqual(second.json, first.json);
  assert.deepEqual(await core.readLedger(root), ledgerBefore);
  assert.deepEqual(await readFile(join(root, '接口.txt')), fileBefore);
  assert.deepEqual(await readFile(join(root, '.git', 'index')), indexBytes);

  for (const args of [
    { id, fork: true, apply: true }, { id, fork: true, confirm: true }, { id, fork: true, force: true },
  ]) {
    const rejected = await callTool(server.client, 'beat_revert', args);
    assert.equal(rejected.isError, true);
    assert.equal(rejected.json.error.code, 'INVALID_INPUT');
    assert.equal(rejected.json.revision, ledgerBefore.revision);
  }
  const abort = await callTool(server.client, 'beat_artifact', { id, operationId: 'x', phase: 'abort' });
  assert.equal(abort.isError, true);
  assert.equal(abort.json.error.code, 'INVALID_INPUT');
  const verifiedClaim = await callTool(server.client, 'beat_verify', { id, confirm: true });
  assert.equal(verifiedClaim.isError, true);
  assert.equal(verifiedClaim.json.error.code, 'INVALID_INPUT');
  assert.deepEqual(await core.readLedger(root), ledgerBefore);

  const applied = await reviewRevert(root, { id, fork: true }, () => true);
  assert.equal(applied.applied, true);
  assert.equal(applied.transaction.forkId, 'd-0002');
  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.json.revision, applied.revision);
  assert.deepEqual(status.json.scope.pending.map(item => item.id), ['d-0002']);
  const compiled = await callTool(server.client, 'beat_compile');
  assert.deepEqual(compiled.json.pending.map(item => item.id), ['d-0002']);
  assert.deepEqual(compiled.json.facts, []);
  assert.deepEqual(compiled.json.obligations, []);
  assert.deepEqual(compiled.json.outputs, []);
});

test('pending recovery and quarantine stop stale allow verdicts during a live MCP session', { timeout: 90000 }, async t => {
  const { root } = await pair(t);
  const server = await startServer(t, root);
  assert.equal((await callTool(server.client, 'beat_status')).json.revision,
    (await core.readLedger(root)).revision);
  await crashRevert(root);
  const recoveryGate = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(recoveryGate.isError, true);
  assert.equal(recoveryGate.json.error.code, 'RECOVERY_REQUIRED');
  assert.equal('allowed' in recoveryGate.json, false);
  const recoveryStatus = await callTool(server.client, 'beat_status');
  assert.equal(recoveryStatus.isError, true);
  assert.equal(recoveryStatus.json.error.code, 'RECOVERY_REQUIRED');

  await writeFile(join(root, 'new.md'), 'third version');
  await assert.rejects(recoverProject(root), { code: 'PROJECT_QUARANTINED' });
  const quarantinedGate = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(quarantinedGate.isError, true);
  assert.equal(quarantinedGate.json.error.code, 'PROJECT_QUARANTINED');
  assert.equal('allowed' in quarantinedGate.json, false);
  const quarantinedStatus = await callTool(server.client, 'beat_status');
  assert.equal(quarantinedStatus.isError, true);
  assert.equal(quarantinedStatus.json.error.code, 'PROJECT_QUARANTINED');
});
