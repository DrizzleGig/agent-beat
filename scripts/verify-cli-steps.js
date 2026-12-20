// Optional real Claude Code / Codex CLI trials. The model, approvals, external
// changes and local rollback confirmation are fixtures. No conversation fork.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileContext, initLedger, planDecision, readLedger, readLockInfo, verifyDecision } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';
import { currentImage, digest } from '../src/core/snapshots.js';
import { answer } from './fixture.js';
import { enableSteps, final, first, original, path, scenePlan } from './step-fixture.js';
import { stepHost } from './step-host.js';
import { multiStepTrial } from './multi-step-trial.js';

const name = process.argv[2];
assert.ok(['claude', 'codex'].includes(name), 'Expected claude or codex');
const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const base = await mkdtemp(join(tmpdir(), 'agent-beat-' + name + '-steps-'));
const trace = [];
const operationId = 'scene';

async function scenario(host, scenario, text = original) {
  const root = join(base, scenario), file = join(root, path);
  await mkdir(root);
  const opts = { cwd: root, windowsHide: true, timeout: 30000 };
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], opts);
  const index = () => digest(git('ls-files', '--stage', '-z'));
  const modified = async () => (await stat(file, { bigint: true })).mtimeNs;
  git('init', '-q');
  await writeFile(file, text);
  git('add', '--', path);
  await initLedger({ root });
  await enableSteps(root);
  const { decision: { id } } = await planDecision(root, scenePlan);
  await answer(root, id);
  function cliPhase(phase, revision, expected) {
    const result = spawnSync(process.execPath, [cli, 'artifact', '--id', id, '--operation', operationId,
      '--phase', phase, '--expected-revision', String(revision), '--json'],
    { ...opts, stdio: ['ignore', expected === 'discard' ? 'ignore' : 'pipe', 'pipe'], encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.stderr, '');
    if (expected === 'discard') return assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout);
    assert.equal(result.status === 0, !expected, result.stdout);
    assert.equal(output.error?.code, expected);
    return output;
  }
  const { revision: r, artifact } = cliPhase('prepare-steps', (await readLedger(root)).revision);
  const before = artifact.files[0].before;
  let expectedIndex = index();
  const one = [r + 1], both = [r + 1, r + 2];
  async function check(point, contents, state, receipts, revision, hook, mode = before.mode) {
    const ledger = await readLedger(root);
    const [a] = ledger.artifacts;
    const image = await currentImage(root, path);
    const [output] = (await compileContext(root)).outputs;
    const progress = output?.progress;
    const row = { scenario, point, hook, revision: ledger.revision, operationId: a.id, status: a.status,
      receipts: a.steps.receipts, fields: progress?.fields.map(f => f.state),
      state: progress?.fileState ?? output?.status ?? a.status, hash: image.hash, mode: image.mode,
      index: index(), lock: (await readLockInfo(root))?.state ?? null };
    trace.push(row);
    assert.equal(ledger.schemaVersion, 5);
    assert.equal(ledger.artifacts.length, 1);
    assert.equal(a.id, operationId);
    assert.deepEqual(a.files[0].before, before);
    assert.equal(row.revision, revision);
    assert.deepEqual(row.receipts, receipts);
    assert.equal(row.state, state);
    assert.equal(row.hash, digest(contents));
    assert.equal(row.mode, mode);
    assert.equal(row.index, expectedIndex);
    assert.equal(row.lock, null);
    if (progress) assert.equal(progress.completed, receipts.length);
  }
  async function edit(step, denied) {
    const [from, to] = step === 1 ? ['春天', '秋天'] : ['下雨', '晴天'];
    const time = await modified();
    const hook = name === 'codex'
      ? await host.attempt(root, 'apply_patch', { command: [
        '*** Begin Patch', '*** Update File: ' + path, '@@', '-' + from, '+' + to, '*** End Patch', '',
      ].join('\n') }, denied)
      : step === 1
        ? await host.attempt(root, 'Write', { file_path: file, content: first }, denied)
        : await host.attempt(root, 'Edit', { file_path: file, old_string: from, new_string: to }, denied);
    if (denied) assert.equal(await modified(), time, 'denied tool touched the file');
    return hook;
  }
  await check('prepared', text, 'current', [], r);
  if (text !== original) {
    await check('reject-normalization', text, 'current', [], r, await edit(1, 'OPERATION_MISMATCH'));
    return;
  }
  if (scenario === 'resume') {
    await check('out-of-order', original, 'current', [], r, await edit(2, 'OPERATION_MISMATCH'));
  }
  await check('first-written', first, 'awaiting-record', [], r, await edit(1));
  const written = await modified();
  if (scenario === 'resume') {
    await check('restart-before-record', first, 'awaiting-record', [], r, await edit(2, 'ARTIFACT_DRIFT'));
  }
  // Discard the first CLI reply. Retrying with the original revision must only replay it.
  cliPhase('record', r, 'discard');
  assert.equal(cliPhase('record', r).replay, true);
  assert.equal(await modified(), written);
  await check('record-replay', first, 'current', one, r + 1);
  if (scenario === 'drift') {
    try {
      await chmod(file, before.mode & ~0o222);
      const mode = (await currentImage(root, path)).mode;
      assert.notEqual(mode, before.mode);
      await check('permissions', first, 'conflict', one, r + 1, await edit(2, 'ARTIFACT_DRIFT'), mode);
      cliPhase('seal', r + 1, 'ARTIFACT_DRIFT');
    } finally {
      await chmod(file, before.mode);
    }
    const edited = first + '作者补充\n';
    await writeFile(file, edited);
    await check('external-edit', edited, 'conflict', one, r + 1, await edit(2, 'ARTIFACT_DRIFT'));
    cliPhase('record', r + 1, 'ARTIFACT_DRIFT');
    await writeFile(file, first);
    git('add', '--', path);
    assert.notEqual(index(), expectedIndex);
    expectedIndex = index();
    cliPhase('record', r + 1, 'GIT_CHANGED');
    cliPhase('seal', r + 1, 'GIT_CHANGED');
    await check('index-changed', first, 'current', one, r + 1, await edit(2, 'GIT_CHANGED'));
    return;
  }
  if (scenario === 'seal') {
    cliPhase('seal', r + 1);
    await check('partial-seal', first, 'unmatched', one, r + 2);
    await assert.rejects(verifyDecision(root, id), { code: 'OUTPUT_MISMATCH' });
  } else {
    await check('second-written', final, 'awaiting-record', one, r + 1, await edit(2));
    const second = await modified();
    cliPhase('record', r, 'REVISION_CONFLICT');
    await check('stale-request', final, 'awaiting-record', one, r + 1);
    cliPhase('record', r + 1);
    assert.equal(cliPhase('record', r + 1).replay, true);
    assert.equal(await modified(), second);
    await check('complete', final, 'verified', both, r + 2);
    assert.equal((await verifyDecision(root, id)).outputs.verified, true);
  }
  assert.ok((await reviewRevert(root, { id }, () => true)).applied);
  await check('local-revert', original, 'reverted', scenario === 'seal' ? one : both, r + 3);
}

try {
  const host = await stepHost(name, base);
  if (process.argv.includes('--multi')) {
    const root = join(base, 'multi');
    await mkdir(root);
    await multiStepTrial(root, name, ({ target, content, from, to, denied }) => {
      if (name === 'codex') return host.attempt(root, 'apply_patch', { command: [
        '*** Begin Patch', '*** Update File: ' + target, '@@', '-' + from, '+' + to, '*** End Patch', '',
      ].join('\n') }, denied);
      const file_path = join(root, target);
      return content === first ? host.attempt(root, 'Write', { file_path, content }, denied)
        : host.attempt(root, 'Edit', { file_path, old_string: from, new_string: to }, denied);
    }, trace);
  } else {
    for (const test of ['resume', 'seal', 'drift']) await scenario(host, test);
    await scenario(host, 'crlf', original.replaceAll('\n', '\r\n'));
    await scenario(host, 'no-eol', original.trimEnd());
  }
  console.log(JSON.stringify({ ok: true, host: name, version: host.version, mockModel: true,
    model: host.model, manualRecord: 'agent-beat CLI', trace }, null, 2));
} catch (error) {
  console.error(name, 'after', trace.at(-1));
  throw error;
} finally {
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
