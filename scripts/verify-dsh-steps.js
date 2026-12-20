// An installed DSH runs its real write tool and the checkout's bundle. A
// test-only profile listener stops that child at a tool boundary. The model,
// decision confirmation, external edits and local revert confirmation are fixtures.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  artifactOperation, compileContext, gateProject, initLedger, planDecision, readLedger, readLockInfo, verifyDecision,
} from '../src/core/index.js';
import { currentImage, digest } from '../src/core/snapshots.js';
import { reviewRevert } from '../src/core/rollback.js';
import { previewDshBranch, readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { readDshBranches } from '../src/hosts/dsh/branches.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';
import { sse, textEvents, toolEvents } from './dsh-messages.js';
import { answer } from './fixture.js';
import { multiStepTrial } from './multi-step-trial.js';
import { enableSteps, final, first, original, path, scenePlan } from './step-fixture.js';

const home = process.env.DSH_TEST_HOME;
assertIsolatedTestHome(home);
const profile = 'agentbeat-steps';
const dir = join(home, 'profiles', profile, 'node_modules');
const entry = await realpath(fileURLToPath(new URL('../src/root.js', import.meta.url)));
assert.equal(await realpath(join(dir, 'agent-beat', 'src', 'root.js')), entry, 'profile must load this checkout');
assert.deepEqual(await readFile(join(dir, 'agent-beat-step-probe', 'index.js')),
  await readFile(new URL('./dsh-step-probe/index.js', import.meta.url)), 'refresh the isolated test profiles');
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const operationId = 'scene';
const trace = [];
const run = promisify(execFile);

async function host(root, content, { stop, denied, target = path } = {}) {
  let dispatched = false, handlerError;
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/messages') return res.writeHead(404).end();
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts));
      if (!dispatched && body.tools?.some(tool => tool.name === 'write')) {
        dispatched = true;
        return sse(res, toolEvents('msg_write', 'write', { file_path: target, content }));
      }
      sse(res, textEvents('msg_done', 'DONE'));
    } catch (error) {
      handlerError = error;
      res.writeHead(500).end();
    }
  });
  await new Promise((listen, reject) => server.once('error', reject).listen(0, '127.0.0.1', listen));
  try {
    const env = {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home,
      DEEPSEEK_API_KEY: 'agent-beat-test-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      AGENT_BEAT_STEP_TEST_ROOT: root, AGENT_BEAT_STEP_STOP: stop ?? '',
    };
    for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID']) delete env[key];
    const result = await run(process.env.DSH_NODE_EXECUTABLE, [bin, '--profile', profile, '--json',
      'Use the write tool to make the approved edit to ' + target + '.'],
    { cwd: root, env, windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024 }).catch(error => {
      if (stop && error.code === 86) return error;
      throw error;
    });
    if (handlerError) throw handlerError;
    assert.ok(dispatched, 'mock did not see a DSH write tool');
    if (stop) {
      assert.equal(result.code, 86, `DSH missed ${stop}: ${result.stdout.slice(-1200)}`);
      const marker = JSON.parse(await readFile(join(root, stop + '.json')));
      assert.equal(marker.entry, entry);
      assert.equal(marker.phase, stop);
      return marker.pid;
    }
    const results = result.stdout.split(/\r?\n/).filter(line => line.includes('"type":"tool_result"'));
    assert.equal(results.length, 1, 'expected one write result');
    if (denied) {
      assert.ok(results[0].includes('"status":"error"') && results[0].includes(denied), results[0]);
    } else assert.ok(!results[0].includes('"status":"error"'), results[0]);
  } finally {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

async function scenario(name, work) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-steps-'));
  const file = join(root, path);
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, windowsHide: true });
  try {
    git('init', '-q');
    await writeFile(file, original);
    git('add', '--', path);
    await initLedger({ root });
    await enableSteps(root);
    const { decision: { id } } = await planDecision(root, scenePlan);
    await answer(root, id);
    const phase = (phase, expectedRevision) => artifactOperation(root, { id, operationId, phase, expectedRevision });
    const { revision, artifact } = await phase('prepare-steps');
    const before = artifact.files[0].before;
    assert.equal(before.hash, digest(original));
    async function check(point, text, receipts, state, operation = operationId) {
      const ledger = await readLedger(root);
      const a = ledger.artifacts.at(-1);
      const image = await currentImage(root, path);
      const { leases, anchors, creationAnchors } = await readDshAnchors(root, { ledger });
      const { branches } = await readDshBranches(root, { ledger });
      const lock = await readLockInfo(root);
      const output = (await compileContext(root)).outputs[0];
      const progress = output?.progress;
      const row = { name, point, operationId: a.id, revision: ledger.revision, status: a.status,
        receipts: a.steps.receipts, fields: progress?.fields.map(f => f.state),
        state: progress?.fileState ?? output?.status ?? a.status, hash: image.hash, mode: image.mode,
        index: digest(git('ls-files', '--stage', '-z')), lock: lock?.state ?? null,
        leases: leases.map(l => l.pid), anchors: anchors.length, creationAnchors: creationAnchors.length,
        branches: branches.length };
      trace.push(row);
      assert.equal(a.id, operation);
      assert.deepEqual(a.files[0].before, before);
      assert.equal(ledger.artifacts.length, operation === operationId ? 1 : 2);
      assert.equal(image.hash, digest(text));
      assert.deepEqual(a.steps.receipts, receipts);
      assert.equal(row.state, state);
      assert.equal(lock, null);
      assert.equal(anchors.length + creationAnchors.length + branches.length, 0);
      if (progress) {
        assert.equal(progress.completed, receipts.length);
        assert.deepEqual(row.fields, [0, 1].map(i => i < receipts.length ? 'applied' :
          i === receipts.length && a.status === 'prepared' ? 'next' : 'pending'));
      }
      return row;
    }
    const start = await check('prepared', original, [], 'current');
    assert.equal(start.revision, revision);
    await work({ root, file, git, phase, check, start, revision, id });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function revert({ root, id, check, start }, receipts) {
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_NOT_FOUND' });
  const outcome = await reviewRevert(root, { id }, () => true);
  assert.ok(outcome.applied);
  const end = await check('local-revert', original, receipts, 'reverted');
  assert.equal(end.mode, start.mode);
  assert.equal(end.index, start.index);
  assert.deepEqual(end.leases, []);
}

async function singleFileTrials() {
  await scenario('resume', async input => {
    const { root, file, check, id, revision, phase } = input;
    const pre = await host(root, first, { stop: 'before-write' });
    const one = await check('before-write', original, [], 'current');
    assert.equal(one.revision, revision);
    assert.deepEqual(one.leases, [pre]);
    const post = await host(root, first, { stop: 'after-write' });
    const two = await check('after-write', first, [], 'awaiting-record');
    assert.equal(two.revision, revision);
    assert.deepEqual(two.leases, [post]);
    const written = await stat(file, { bigint: true });
    const recorded = JSON.parse(execFileSync(process.execPath, [cli, 'artifact', '--id', id, '--operation', operationId,
      '--phase', 'record', '--expected-revision', String(revision), '--json'], { cwd: root, windowsHide: true }));
    assert.equal(recorded.revision, revision + 1);
    assert.equal((await phase('record', revision)).replay, true);
    assert.equal((await stat(file, { bigint: true })).mtimeNs, written.mtimeNs);
    await check('cli-record', first, [revision + 1], 'current');
    await host(root, final);
    const receipts = [revision + 1, revision + 2];
    const done = await check('host-final', final, receipts, 'verified');
    assert.equal(done.revision, revision + 2);
    assert.deepEqual(done.leases, []);
    assert.equal((await phase('record')).revision, done.revision);
    await revert(input, receipts);
  });

  await scenario('seal', async input => {
    const { root, id, phase, check, revision } = input;
    await host(root, first, { stop: 'after-record' });
    assert.equal((await phase('record', revision)).replay, true);
    const row = await check('lost-reply', first, [revision + 1], 'current');
    assert.equal(row.revision, revision + 1);
    await phase('seal', row.revision);
    await check('sealed', first, [revision + 1], 'unmatched');
    await assert.rejects(verifyDecision(root, id), { code: 'OUTPUT_MISMATCH' });
    await revert(input, [revision + 1]);
  });

  await scenario('retry', async input => {
    const { root, id, git, phase, check, revision } = input;
    await host(root, first);
    const crashed = await host(root, final, { stop: 'after-write' });
    await assert.rejects(phase('record', revision), { code: 'REVISION_CONFLICT' });
    await check('stale-retry', final, [revision + 1], 'awaiting-record');
    await phase('record', revision + 1);
    const receipts = [revision + 1, revision + 2];
    const done = await check('current-retry', final, receipts, 'verified');
    assert.deepEqual(done.leases, [crashed]);
    await assert.rejects(reviewRevert(root, { id }, () => {
      git('add', '--', path);
      return true;
    }), { code: 'PLAN_CHANGED' });
    const changed = await check('index-after-preview', final, receipts, 'verified');
    assert.equal(changed.revision, done.revision);
    assert.notEqual(changed.index, done.index);
    const { transaction } = await reviewRevert(root, { id, fork: true }, () => true);
    await answer(root, transaction.forkId);
    await artifactOperation(root, { id: transaction.forkId, operationId: 'new-scene', phase: 'prepare-steps' });
    await host(root, first);
    const next = await readLedger(root);
    const fork = await check('new-claim', first, [next.revision], 'current', 'new-scene');
    assert.deepEqual(fork.leases, []);
    assert.equal(next.artifacts[0].status, 'reverted');
    assert.equal(fork.index, changed.index);
  });

  await scenario('drift', async ({ root, file, git, check, phase, revision, start }) => {
    await host(root, first);
    const receipts = [revision + 1];
    await chmod(file, start.mode & ~0o222);
    try {
      const row = await check('permissions', first, receipts, 'conflict');
      assert.notEqual(row.mode, start.mode);
      await assert.rejects(phase('record'), { code: 'ARTIFACT_DRIFT' });
    } finally {
      await chmod(file, start.mode);
    }
    git('add', '--', path);
    const gate = await gateProject(root, { tool: 'write', path, operationId });
    assert.equal(gate.code, 'GIT_CHANGED');
    await host(root, final, { denied: 'GIT_CHANGED' });
    const index = await check('staged', first, receipts, 'current');
    assert.notEqual(index.index, start.index);
    await assert.rejects(phase('record'), { code: 'GIT_CHANGED' });
    await assert.rejects(phase('seal'), { code: 'GIT_CHANGED' });
    const edited = first + '作者补充\n';
    await writeFile(file, edited);
    await host(root, final, { denied: 'ARTIFACT_DRIFT' });
    const end = await check('external-edit', edited, receipts, 'conflict');
    assert.equal(end.revision, revision + 1);
    assert.equal(end.index, index.index);
  });
}

try {
  if (process.argv.includes('--multi')) {
    const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-steps-'));
    try {
      await multiStepTrial(root, 'dsh', async ({ target, content, denied, stop }) => {
        const pid = await host(root, content, { target, denied, stop });
        return { tool: 'write', target, denied, stop, pid };
      }, trace);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  } else await singleFileTrials();
  console.log(JSON.stringify({ ok: true, entry, mockModel: true, trace }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, entry, trace }, null, 2));
  throw error;
}
