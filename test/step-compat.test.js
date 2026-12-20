// Use the unmodified released writers, including their own validation and locking.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callTool, CLI_BIN, startServer } from '../scripts/mcp-fixture.js';
import { enableSteps, final, first, multiPlan, original, outline, path, revised, scenePlan, setting } from '../scripts/step-fixture.js';
import {
  backupPath, computeLedgerHash, gateProject, gateProjectSync, getStatus, ledgerPath, migrateLedger, readLedger,
} from '../src/core/index.js';
import { planSteps } from '../src/core/steps.js';
import { reviewRevert } from '../src/core/rollback.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const release = 'b6f34d691d404b3b7e3f511259f32aa0f4d18051';
const release010 = '69ab1d5d5984b67b82a5eaefa2f4343f6adc3885';
const tgz = process.env.AGENT_BEAT_V090_TGZ;
const previousTgz = process.env.AGENT_BEAT_V0100_TGZ;
const candidateTgz = process.env.AGENT_BEAT_CANDIDATE_TGZ;
const skip010 = previousTgz || spawnSync('git', ['cat-file', '-e', release010], { cwd: repo, windowsHide: true }).status === 0
  ? false : 'Fetch v0.10.0 or supply AGENT_BEAT_V0100_TGZ';
const options = { cwd: repo, windowsHide: true, timeout: 30000 };
const hasRelease = tgz || spawnSync('git', ['cat-file', '-e', release], options).status === 0;
const skip = hasRelease ? false : 'Fetch the v0.9.0 commit or set AGENT_BEAT_V090_TGZ to the published tarball';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let temp, stable, oldBin;
function extractRelease(dir, commit) {
  const archive = join(dir, 'release.tar');
  execFileSync('git', ['archive', '--prefix=package/', '-o', archive, commit, 'package.json', 'bin', 'src'], options);
  execFileSync('tar', ['-xf', archive, '-C', dir], options);
}

before(async () => {
  if (skip) return;
  temp = await mkdtemp(join(tmpdir(), 'agent-beat-compat-'));
  stable = join(temp, 'package');
  if (tgz) {
    assert.equal(hash(await readFile(tgz)), '4e8748719fe9ebe621e6402cd9c55f1458f8577e056b333c1f19bd6f57f9a827');
    execFileSync('tar', ['-xzf', tgz, '-C', temp], options);
  } else {
    extractRelease(temp, release);
  }
  await symlink(join(repo, 'node_modules'), join(stable, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  oldBin = join(stable, 'bin', 'agent-beat.js');
});
after(async () => {
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3 });
});

function cli(bin, root, ...args) {
  const result = spawnSync(process.execPath, [bin, ...args, '--json'], { ...options, cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.stderr, '');
  return { exit: result.status, ...JSON.parse(result.stdout) };
}

async function scene(t, base = repo, plan = scenePlan) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-scene-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args) => execFileSync('git', args, { ...options, cwd: root, stdio: 'pipe' });
  git('init', '-q');
  const file = join(root, path);
  await writeFile(file, original);
  if (plan.paths.includes(outline)) await writeFile(join(root, outline), setting);
  git('-c', 'core.autocrlf=false', 'add', '--', ...plan.paths);
  const load = name => import(pathToFileURL(join(base, 'src', 'core', name)));
  const { initLedger, planDecision } = await load('index.js');
  const { reviewDecision } = await load('requests.js');
  await initLedger({ root });
  const { decision: { id } } = await planDecision(root, plan);
  await reviewDecision(root, { id }, { present() {}, choose: () => ({ type: 'option', optionId: 'a' }) });
  const phase = (name, bin = CLI_BIN) => cli(bin, root, 'artifact', '--id', id, '--operation', 'scene', '--phase', name);
  const start = async () => {
    await enableSteps(root);
    assert.equal(phase('prepare-steps').exit, 0);
  };
  return { root, file, id, phase, start };
}

// Snapshot all metadata, including backup, archives, receipts and saved blobs.
async function snapshot(root, ...extra) {
  const files = [path, '.git/index', ...extra];
  const dir = '.agent-beat';
  for (const name of await readdir(join(root, dir), { recursive: true })) files.push(join(dir, name));
  const result = {};
  for (const name of files.sort()) {
    const file = join(root, name);
    const info = await stat(file);
    result[name] = info.isDirectory() ? 'dir' : [info.mode, hash(await readFile(file))];
  }
  return result;
}

test('ordinary v4 created and recorded by 0.9.0 remains readable and writable', { skip }, async t => {
  const { root, file, id, phase } = await scene(t, stable);
  assert.equal(phase('prepare', oldBin).exit, 0);
  await writeFile(file, final);
  assert.equal(cli(oldBin, root, 'compile').exit, 0);
  assert.equal(phase('record', oldBin).artifact.status, 'recorded');
  assert.equal((await readLedger(root)).schemaVersion, 4);
  assert.equal(cli(CLI_BIN, root, 'compile').exit, 0);
  assert.equal(cli(CLI_BIN, root, 'verify', '--id', id).exit, 0);
  await reviewRevert(root, { id }, () => true);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(cli(oldBin, root, 'compile').exit, 0);
});

test('current CLI records two exact steps and verifies the complete output', async t => {
  const { root, file, id, phase, start } = await scene(t);
  await start();
  await writeFile(file, first);
  const one = phase('record');
  assert.equal(one.artifact.status, 'prepared');
  assert.deepEqual(one.artifact.steps.receipts, [one.revision]);
  assert.equal(phase('record').revision, one.revision);
  await writeFile(file, final);
  const two = phase('record');
  assert.equal(two.artifact.status, 'recorded');
  assert.deepEqual(two.artifact.steps.receipts, [one.revision, two.revision]);
  assert.equal(cli(CLI_BIN, root, 'verify', '--id', id).exit, 0);
});

test('v5 requires an explicit previewed upgrade and keeps the exact v4 original', async t => {
  const { root, phase } = await scene(t);
  const before = await snapshot(root);
  const bytes = await readFile(ledgerPath(root));
  assert.equal(phase('prepare-steps').error.code, 'MIGRATION_REQUIRED');
  assert.equal((await migrateLedger(root)).needed, false);
  const preview = cli(CLI_BIN, root, 'migrate', '--steps');
  assert.deepEqual([preview.from, preview.to, preview.applied], [4, 5, false]);
  assert.match(preview.warning, /0\.9\.0/);
  const apply = (revision, hash) => cli(CLI_BIN, root, 'migrate', '--steps', '--apply',
    '--expected-revision', String(revision), '--expected-hash', hash);
  assert.equal(apply(preview.revision - 1, preview.hash).error.code, 'REVISION_CONFLICT');
  assert.equal(apply(preview.revision, '0'.repeat(64)).error.code, 'REVISION_CONFLICT');
  assert.deepEqual(await snapshot(root), before);
  const applied = apply(preview.revision, preview.hash);
  assert.equal(applied.revision, preview.revision + 1);
  assert.equal(applied.archive, join(root, '.agent-beat', 'ledger.v4.original.json'));
  assert.deepEqual(await readFile(applied.archive), bytes);
  assert.deepEqual(await readFile(backupPath(root)), bytes);
  const current = await readLedger(root);
  assert.equal(current.schemaVersion, 5);
  assert.equal(current.audit.at(-1).previousHash, preview.hash);
  assert.deepEqual(current.requests, JSON.parse(bytes).requests);
  assert.equal((await migrateLedger(root)).needed, false);
  assert.equal((await getStatus(root)).migrationRequired, false);
  assert.equal(phase('prepare-steps').exit, 0);
  assert.deepEqual(await readFile(applied.archive), bytes);
});

test('CLI distinguishes v6 from the revision and reports the last registration and verified line for each path', async t => {
  const { root, file, id } = await scene(t, repo, multiPlan);
  const text = (...args) => execFileSync(process.execPath, [CLI_BIN, ...args], { ...options, cwd: root, encoding: 'utf8' });
  const p = cli(CLI_BIN, root, 'migrate', '--multi-steps');
  assert.match(text('migrate', '--multi-steps'), /v4 → v6，修订号.*--multi-steps --apply/s);
  const migration = text('migrate', '--multi-steps', '--apply', '--expected-revision', String(p.revision), '--expected-hash', p.hash);
  assert.ok(migration.includes('账本格式 v6，修订号 ' + (p.revision + 1)));
  assert.match(text('status'), /账本格式 v6 · 修订号/);
  const phase = name => text('artifact', '--id', id, '--operation', 'cross', '--phase', name);
  assert.match(phase('prepare-steps'), /下一项对应文件 "report\.md"/);
  await writeFile(file, first);
  const one = phase('record');
  assert.match(one, /下一项对应文件 "outline\.md"/);
  assert.match(one, /"outline\.md"  原始快照/);
  assert.ok(one.includes('"report.md"  最近登记 ' + hash(first)));
  await writeFile(join(root, outline), revised);
  assert.match(phase('record'), /下一项对应文件 "report\.md"/);
  await writeFile(file, final);
  assert.match(phase('record'), /已登记 3\/3/);
  assert.match(text('verify', '--id', id), /"report\.md" · 第 2 行.*"outline\.md" · 第 1 行.*"report\.md" · 第 3 行/s);
});

test('v6 preview and migration preserve a live v5 operation, its original backups and its first receipt', async t => {
  const { root, phase, file, start } = await scene(t);
  await start();
  await writeFile(file, first);
  const one = phase('record');
  const prior = await snapshot(root);
  const bytes = await readFile(ledgerPath(root));
  const v4 = await readFile(join(root, '.agent-beat', 'ledger.v4.original.json'));
  const migrate = (...args) => cli(CLI_BIN, root, 'migrate', '--multi-steps', ...args);
  const p = migrate();
  assert.deepEqual([p.from, p.to, p.applied], [5, 6, false]);
  assert.match(p.warning, /0\.10\.0/);
  const apply = (rev, hash) => migrate('--apply', '--expected-revision', String(rev), '--expected-hash', hash);
  assert.equal(migrate('--steps').error.code, 'INVALID_INPUT');
  assert.equal(apply(p.revision - 1, p.hash).error.code, 'REVISION_CONFLICT');
  assert.equal(apply(p.revision, '0'.repeat(64)).error.code, 'REVISION_CONFLICT');
  assert.deepEqual(await snapshot(root), prior);
  const applied = apply(p.revision, p.hash);
  assert.equal(applied.revision, p.revision + 1);
  assert.equal(applied.archive, join(root, '.agent-beat', 'ledger.v5.original.json'));
  assert.deepEqual(await readFile(applied.archive), bytes);
  assert.deepEqual(await readFile(backupPath(root)), bytes);
  assert.deepEqual(await readFile(join(root, '.agent-beat', 'ledger.v4.original.json')), v4);
  assert.deepEqual((await readLedger(root)).artifacts[0], one.artifact);
  for (const args of [{}, { steps: true }, { multiSteps: true }]) {
    assert.equal((await migrateLedger(root, args)).needed, false);
  }
  await writeFile(file, final);
  assert.equal(phase('record').artifact.status, 'recorded');
  assert.equal(cli(CLI_BIN, root, 'compile').outputs[0].verified, true);
});

// CI can use the original Git tree. Release rehearsals use two separately
// installed archives so a new process cannot resolve the checkout's modules.
async function installation(t, archive, expectedVersion) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-beat-installed-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  execFileSync(process.execPath, [npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund',
    '--prefix', dir, resolve(archive)], { ...options, cwd: dir, timeout: 120000, stdio: 'pipe' });
  const base = join(dir, 'node_modules', 'agent-beat');
  const manifest = JSON.parse(await readFile(join(base, 'package.json'), 'utf8'));
  assert.equal(manifest.version, expectedVersion);
  return base;
}

async function previousInstallation(t) {
  if (previousTgz) {
    assert.equal(hash(await readFile(previousTgz)), '1f6424c7959541857718a755ef05e1245b95300950ae79e730ca0923e36e5d9a');
    return installation(t, previousTgz, '0.10.0');
  }
  const dir = await mkdtemp(join(tmpdir(), 'agent-beat-multi-compat-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  extractRelease(dir, release010);
  const base = join(dir, 'package');
  await symlink(join(repo, 'node_modules'), join(base, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  return base;
}

test('0.10.0 CLI and a bound MCP refuse v6 before and after receipts without changing either target', { skip: skip010 }, async t => {
  const base = await previousInstallation(t);
  const bin = join(base, 'bin', 'agent-beat.js');
  const { root, file, id, phase } = await scene(t, repo, multiPlan);
  const { client } = await startServer(t, root, { bin: join(base, 'bin', 'agent-beat-mcp.js') });
  assert.equal((await callTool(client, 'beat_status')).json.schemaVersion, 4);
  assert.equal(cli(bin, root, 'compile').exit, 0);
  const upgrade = await enableSteps(root, { multiSteps: true });
  assert.deepEqual([upgrade.from, upgrade.to], [4, 6]);
  assert.equal(phase('prepare-steps').exit, 0);
  const reject = async () => {
    const prior = await snapshot(root, outline);
    const args = { id, operationId: 'scene', phase: 'record', expectedRevision: (await readLedger(root)).revision };
    const failed = await callTool(client, 'beat_artifact', args);
    assert.equal(failed.json.error.code, 'LEDGER_CORRUPT');
    assert.deepEqual(await snapshot(root, outline), prior);
    for (const result of [cli(bin, root, 'compile'), phase('record', bin)]) {
      assert.equal(result.exit, 3);
      assert.equal(result.error.code, 'LEDGER_CORRUPT');
      assert.match(result.error.message, /schemaVersion/);
    }
    assert.deepEqual(await snapshot(root, outline), prior);
  };
  await writeFile(file, first);
  await reject();
  assert.equal(phase('record').artifact.steps.receipts.length, 1);
  await reject();
  await writeFile(join(root, outline), revised);
  assert.equal(phase('record').artifact.steps.receipts.length, 2);
  await writeFile(file, final);
  assert.equal(phase('record').artifact.steps.receipts.length, 3);
  assert.equal(cli(CLI_BIN, root, 'verify', '--id', id).exit, 0);
  await reviewRevert(root, { id }, () => true);
  await reject();
});

test('live v5 upgrade preserves an unregistered edit across installed CLIs, MCP, panels and guards', { skip: skip010 }, async t => {
  const previous = await previousInstallation(t);
  const version = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')).version;
  const current = candidateTgz ? await installation(t, candidateTgz, version) : repo;
  const { root, file, id, phase } = await scene(t, previous);
  const oldCli = join(previous, 'bin/agent-beat.js');
  const newCli = join(current, 'bin/agent-beat.js');
  const upgrade = async (bin, flag, from, to) => {
    const before = await snapshot(root);
    const bytes = await readFile(ledgerPath(root));
    const preview = cli(bin, root, 'migrate', flag);
    assert.deepEqual([preview.exit, preview.from, preview.to, preview.applied], [0, from, to, false]);
    assert.deepEqual(await snapshot(root), before);
    const result = cli(bin, root, 'migrate', flag, '--apply', '--expected-revision', String(preview.revision),
      '--expected-hash', preview.hash);
    assert.equal(result.applied, true);
    assert.deepEqual(await readFile(result.archive), bytes);
    return result.revision;
  };
  await upgrade(oldCli, '--steps', 4, 5);
  assert.equal(phase('prepare-steps', oldCli).exit, 0);
  await writeFile(file, first);
  const receipt = phase('record', oldCli).artifact.steps.receipts;
  assert.equal(receipt.length, 1);
  await writeFile(file, final);
  const pending = await snapshot(root);
  const bind = async base => {
    const { client } = await startServer(t, root, { bin: join(base, 'bin/agent-beat-mcp.js') });
    const panel = await openPanel(t, base, root);
    assert.equal((await callTool(client, 'beat_status')).json.schemaVersion, 5);
    assert.equal((await panel()).context.outputs[0].progress.fileState, 'awaiting-record');
    const { createHostAdapter } = await import(pathToFileURL(join(base, 'src/hosts/dsh/index.js')));
    return { client, panel, dsh: createHostAdapter({}, { root }) };
  };
  const old = await bind(previous), next = await bind(current);
  assert.equal(old.client.getServerVersion().version, '0.10.0');
  assert.equal(next.client.getServerVersion().version, version);
  assert.equal(cli(newCli, root, 'compile').work.items[0].action, 'record-step');
  assert.deepEqual(await snapshot(root), pending);
  const expectedRevision = await upgrade(newCli, '--multi-steps', 5, 6);
  const args = { id, phase: 'record', operationId: 'scene', expectedRevision };
  const frozen = await snapshot(root);
  assert.equal((await old.panel()).error.code, 'LEDGER_CORRUPT');
  assert.equal((await callTool(old.client, 'beat_artifact', args)).json.error.code, 'LEDGER_CORRUPT');
  assert.equal(phase('record', oldCli).error.code, 'LEDGER_CORRUPT');
  const call = { name: 'write', arguments: { file_path: path, content: final }, callId: 'resume',
    agent: { session: { id: 'test', header: { cwd: root } } }, signal: new AbortController().signal };
  assert.match(old.dsh.guard(call), /LEDGER_CORRUPT/);
  const hook = (host, tool_name, tool_input) => spawnSync(process.execPath, [
    join(previous, 'bin', 'agent-beat-' + host + '-hook.js'), '--root', root,
  ], { ...options, cwd: root, encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, tool_name, tool_input }) });
  const claude = hook('claude', 'Write', { file_path: file, content: final });
  assert.equal(claude.status, 2);
  assert.match(claude.stderr, /LEDGER_CORRUPT/);
  const codex = hook('codex', 'apply_patch', {
    command: '*** Begin Patch\n*** Update File: report.md\n@@\n-晴天\n+下雨\n*** End Patch',
  });
  const denial = JSON.parse(codex.stdout).hookSpecificOutput;
  assert.equal(denial.permissionDecision, 'deny');
  assert.match(denial.permissionDecisionReason, /LEDGER_CORRUPT/);
  assert.deepEqual(await snapshot(root), frozen);

  assert.equal((await next.panel()).context.work.items[0].action, 'record-step');
  assert.equal((await callTool(next.client, 'beat_compile')).json.work.items[0].action, 'record-step');
  assert.equal((await callTool(next.client, 'beat_artifact', args)).json.artifact.completed, 2);
  const retry = phase('record', newCli);
  assert.equal(retry.replay, true);
  assert.deepEqual(retry.artifact.steps.receipts, [...receipt, expectedRevision + 1]);
  assert.equal((await next.panel()).context.outputs[0].verified, true);
  const { reviewRevert: revert } = await import(pathToFileURL(join(current, 'src/core/rollback.js')));
  assert.equal((await revert(root, { id }, () => true)).applied, true);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal((await callTool(next.client, 'beat_status')).json.schemaVersion, 6);
  assert.equal((await old.panel()).error.code, 'LEDGER_CORRUPT');
  assert.equal(cli(oldCli, root, 'status').error.code, 'LEDGER_CORRUPT');
  assert.equal(cli(newCli, root, 'doctor').exit, 0);
});

// Synthesize the pre-fix development schema only in disposable copies. The
// old record attempt below still goes through the original released CLI.
async function earlySteps(t) {
  const setup = await scene(t);
  const { root, phase } = setup;
  assert.equal(phase('prepare').exit, 0);
  const v4 = await readLedger(root);
  const artifact = v4.artifacts[0];
  artifact.steps = await planSteps(root, v4.decisions[0], artifact.files);
  v4.audit.at(-1).action = 'artifact-prepare-steps';
  v4.participation.updatedAt = v4.project.updatedAt;
  v4.integrity.ledgerHash = computeLedgerHash(v4);
  await writeFile(ledgerPath(root), JSON.stringify(v4, null, 2) + '\n');
  return { ...setup, v4 };
}

test('unprotected development v4 steps are inspection-only until migrated, then resume without rewriting', async t => {
  const { root, phase, file, v4 } = await earlySteps(t);
  await writeFile(file, first);
  const before = await snapshot(root);
  const gate = { tool: 'write', path, operationId: 'scene' };
  assert.equal((await getStatus(root)).migrationRequired, true);
  assert.equal(phase('record').error.code, 'MIGRATION_REQUIRED');
  await assert.rejects(gateProject(root, gate), { code: 'MIGRATION_REQUIRED' });
  assert.throws(() => gateProjectSync(root, gate), { code: 'MIGRATION_REQUIRED' });
  const preview = await migrateLedger(root);
  assert.equal(preview.to, 5);
  assert.deepEqual(await snapshot(root), before);
  await migrateLedger(root, { apply: true, expectedRevision: preview.revision, expectedHash: preview.hash });
  const migrated = await readLedger(root);
  assert.equal(migrated.schemaVersion, 5);
  assert.deepEqual(migrated.artifacts, v4.artifacts);
  assert.deepEqual(migrated.participation, v4.participation);
  assert.equal(cli(CLI_BIN, root, 'compile').outputs[0].progress.fileState, 'awaiting-record');
  assert.equal(phase('record').artifact.steps.receipts.length, 1);
  assert.equal(await readFile(file, 'utf8'), first);
});

test('doctor diagnoses an actual 0.9.0 premature record on a pre-fix copy and never repairs it', { skip }, async t => {
  const { root, phase, file } = await earlySteps(t);
  await writeFile(file, first);
  const old = phase('record', oldBin);
  assert.equal(old.artifact.status, 'recorded');
  assert.deepEqual(old.artifact.steps.receipts, []);
  const broken = await snapshot(root);
  const report = cli(CLI_BIN, root, 'doctor');
  assert.equal(report.exit, 3);
  assert.equal(report.ledger, null);
  assert.match(report.checks.find(c => c.name === 'step history').detail, /scene.*0\/2/);
  assert.equal(report.checks.find(c => c.name === 'previous step backup').ok, true);
  for (const action of [readLedger, migrateLedger]) await assert.rejects(action(root), { code: 'LEDGER_CORRUPT' });
  assert.equal(phase('record').error.code, 'LEDGER_CORRUPT');
  assert.deepEqual(await snapshot(root), broken);
  await writeFile(backupPath(root), 'not a ledger');
  const missing = await snapshot(root);
  const failed = cli(CLI_BIN, root, 'doctor');
  assert.equal(failed.checks.find(c => c.name === 'previous step backup').ok, false);
  assert.deepEqual(await snapshot(root), missing);
});

async function rejectOld(root, phase) {
  const prior = await snapshot(root);
  const read = cli(oldBin, root, 'compile');
  assert.deepEqual(await snapshot(root), prior);
  for (let retry = 0; retry < 2; retry++) {
    const write = phase('record', oldBin);
    assert.equal(write.exit, 3, '0.9.0 record must reject the operation');
    assert.equal(write.error.code, 'LEDGER_CORRUPT');
    assert.match(write.error.message, /schemaVersion/);
    assert.deepEqual(await snapshot(root), prior);
  }
  assert.equal(read.exit, 3);
  assert.equal(read.error.code, 'LEDGER_CORRUPT');
  assert.equal(cli(CLI_BIN, root, 'compile').exit, 0);
}

for (const point of ['first write', 'first receipt', 'second write']) {
  test(`0.9.0 cannot finish a step operation after ${point}, current CLI can resume or seal`, { skip }, async t => {
    const { root, file, id, phase, start } = await scene(t);
    await start();
    await writeFile(file, first);
    if (point !== 'first write') assert.equal(phase('record').artifact.steps.receipts.length, 1);
    if (point === 'second write') await writeFile(file, final);
    await rejectOld(root, phase);
    if (point === 'first write') {
      assert.equal(phase('record').artifact.status, 'prepared');
      await writeFile(file, final);
    }
    if (point === 'first receipt') {
      assert.equal(phase('record').replay, true);
      assert.equal(phase('seal').artifact.steps.sealed, true);
      assert.equal(cli(CLI_BIN, root, 'verify', '--id', id).error.code, 'OUTPUT_MISMATCH');
    } else {
      assert.equal(phase('record').artifact.steps.receipts.length, 2);
      assert.equal(cli(CLI_BIN, root, 'verify', '--id', id).exit, 0);
    }
    await rejectOld(root, phase);
    await reviewRevert(root, { id }, () => true);
    assert.equal(await readFile(file, 'utf8'), original);
    await rejectOld(root, phase);
  });
}

test('0.9.0 cannot record before the first edit or reopen an aborted operation', { skip }, async t => {
  const { root, phase, start } = await scene(t);
  await start();
  await rejectOld(root, phase);
  assert.equal(phase('abort').artifact.status, 'aborted');
  await rejectOld(root, phase);
});

test('running 0.9.0 MCP reloads the format under the same project binding', { skip }, async t => {
  const { root, file, id, phase, start } = await scene(t);
  const { client } = await startServer(t, root, { bin: join(stable, 'bin', 'agent-beat-mcp.js') });
  assert.equal((await callTool(client, 'beat_status')).json.schemaVersion, 4);
  await start();
  await writeFile(file, first);
  const prior = await snapshot(root);
  const args = { id, operationId: 'scene', phase: 'record', expectedRevision: (await readLedger(root)).revision };
  const failed = await callTool(client, 'beat_artifact', args);
  assert.equal(failed.isError, true);
  assert.equal(failed.json.error.code, 'LEDGER_CORRUPT');
  assert.deepEqual(await snapshot(root), prior);
  const current = await startServer(t, root);
  assert.equal((await callTool(current.client, 'beat_artifact', args)).json.artifact.completed, 1);
  assert.equal(phase('record').replay, true);
});

async function openPanel(t, base, root) {
  const { startPanel } = await import(pathToFileURL(join(base, 'src/panel/server.js')));
  const panel = await startPanel({ root });
  t.after(panel.close);
  const headers = { Origin: panel.origin, 'Content-Type': 'application/json' };
  const token = new URLSearchParams(new URL(panel.launchUrl).hash.slice(1)).get('token');
  const post = (name, body) => fetch(panel.origin + '/api/' + name, { method: 'POST', headers, body: JSON.stringify(body) });
  const login = await post('session', { token });
  assert.equal(login.status, 200);
  headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  return async () => (await post('state', {})).json();
}

test('bound panels and 0.9.0 DSH guards recheck the upgraded ledger', { skip }, async t => {
  const { root, start } = await scene(t);
  const oldPanel = await openPanel(t, stable, root);
  const currentPanel = await openPanel(t, repo, root);
  const { createHostAdapter } = await import(pathToFileURL(join(stable, 'src/hosts/dsh/index.js')));
  const dsh = createHostAdapter({}, { root });
  assert.equal((await oldPanel()).ok, true);
  await start();
  const prior = await snapshot(root);
  assert.equal((await oldPanel()).error.code, 'LEDGER_CORRUPT');
  assert.equal((await currentPanel()).context.outputs[0].progress.completed, 0);
  const call = { name: 'write', arguments: { file_path: path, content: first }, callId: 'write',
    agent: { session: { id: 'test', header: { cwd: root } } }, signal: new AbortController().signal };
  const check = await dsh.preExecute(call, async () => ({ kind: 'allow' }));
  assert.equal(check.kind, 'deny');
  assert.match(check.reason, /LEDGER_CORRUPT/);
  assert.match(dsh.guard(call), /LEDGER_CORRUPT/);
  assert.deepEqual(await snapshot(root), prior);
});
