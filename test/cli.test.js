import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { readLedger } from '../src/core/index.js';

const BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));

const OPTIONS = [
  {
    id: 'a',
    label: '升级',
    action: '改接口版本',
    costs: ['回归测试'],
    outcomes: ['新契约'],
    informationGain: ['确认兼容性'],
    risks: ['破坏调用方'],
    changes: [{ entity: 'repo.api', key: 'version', from: 'v1', to: 'v2' }],
  },
  {
    id: 'b',
    label: '暂缓',
    action: '保持现状',
    changes: [],
    statusQuo: true,
    noChangeReason: '暂不改动',
  },
];

function run(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  let json = null;
  try {
    json = result.stdout ? JSON.parse(result.stdout) : null;
  } catch {
    json = null;
  }
  return { ...result, json };
}

function runAsync(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('CLI end-to-end: init, plan, gate denied, next, decide, gate allowed, doctor', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'options.json'), JSON.stringify(OPTIONS, null, 2));

  const init = run(['init', '--root', root, '--name', 'demo', '--domain', 'code'], root);
  assert.equal(init.status, 0, init.stderr);
  const freshDoctor = run(['doctor', '--root', root, '--json'], root);
  assert.equal(freshDoctor.status, 0, freshDoctor.stderr);
  assert.equal(freshDoctor.json.ok, true);

  const plan = run([
    'plan', '--root', root,
    '--title', '升级 API 版本',
    '--question', '是否现在升级到 v2？',
    '--kind', 'api',
    '--options', 'options.json',
    '--json',
  ], root);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(plan.json.decision.id, 'd-0001');
  assert.equal(plan.json.policy.action, 'gate');

  const pendingDoctor = run(['doctor', '--root', root, '--json'], root);
  assert.equal(pendingDoctor.status, 0, pendingDoctor.stderr);
  assert.equal(pendingDoctor.json.ok, true);

  const denied = run(['gate', '--root', root, '--tool', 'write', '--path', 'src/x.ts', '--json'], root);
  assert.equal(denied.status, 2);
  assert.equal(denied.json.allowed, false);
  assert.equal(denied.json.code, 'PENDING_DECISIONS');

  const next = run(['next', '--root', root, '--json'], root);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.json.decision.status, 'asked');

  const decide = run(['decide', '--root', root, '--id', 'd-0001', '--option', 'a', '--json'], root);
  assert.equal(decide.status, 0, decide.stderr);
  assert.equal(decide.json.decision.status, 'committed');
  assert.equal(decide.json.request.origin, 'author');

  const allowed = run(['gate', '--root', root, '--tool', 'write', '--path', 'src/x.ts', '--json'], root);
  assert.equal(allowed.status, 0);
  assert.equal(allowed.json.allowed, true);

  const status = run(['status', '--root', root, '--json'], root);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.json.counts.pending, 0);
  assert.equal(status.json.counts.committed, 1);
  assert.equal(status.json.counts.facts, 1);

  const doc = run(['doctor', '--root', root, '--json'], root);
  assert.equal(doc.status, 0, doc.stderr);
  assert.equal(doc.json.ok, true);
});

test('init twice fails with ALREADY_INITIALIZED', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(['init', '--root', root], root).status, 0);
  const second = run(['init', '--root', root, '--json'], root);
  assert.equal(second.status, 3);
  assert.equal(second.json.error.code, 'ALREADY_INITIALIZED');
});

test('model-relayed without confirmation is rejected; with confirmation it commits', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'options.json'), JSON.stringify(OPTIONS, null, 2));
  assert.equal(run(['init', '--root', root], root).status, 0);
  assert.equal(run([
    'plan', '--root', root, '--title', '改接口', '--question', '改吗？',
    '--kind', 'api', '--options', 'options.json',
  ], root).status, 0);

  const rejected = run([
    'decide', '--root', root, '--id', 'd-0001', '--option', 'a',
    '--source', 'model-relayed', '--json',
  ], root);
  assert.equal(rejected.status, 3);
  assert.equal(rejected.json.error.code, 'RELAYED_CONFIRMATION_REQUIRED');

  const confirmed = run([
    'decide', '--root', root, '--id', 'd-0001', '--option', 'a',
    '--source', 'model-relayed', '--confirm-relayed', '--json',
  ], root);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(confirmed.json.request.origin, 'model-relayed');
});

test('two CLI processes serialize their plans through the file lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'options.json'), JSON.stringify(OPTIONS, null, 2));
  assert.equal(run(['init', '--root', root], root).status, 0);

  const base = [
    'plan', '--root', root, '--kind', 'api', '--options', 'options.json', '--json',
  ];
  const [first, second] = await Promise.all([
    runAsync([...base, '--title', '并发一', '--question', '一？'], root),
    runAsync([...base, '--title', '并发二', '--question', '二？'], root),
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);

  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.length, 2);
  assert.equal(ledger.revision, 2);
  assert.deepEqual(ledger.decisions.map((decision) => decision.id), ['d-0001', 'd-0002']);
});
