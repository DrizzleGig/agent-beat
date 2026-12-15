import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { reviewDecision } from '../src/core/requests.js';
import { setup, choose, after } from '../scripts/fixture.js';
import { mutateLedger } from '../src/core/ledger.js';
import { backupPath, ledgerDir, ledgerPath, lockPath, readLedger } from '../src/core/index.js';

const BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const EVIDENCE = JSON.stringify([{ id: 'e-1', kind: 'file', path: 'api.txt', quote: 'version' }]);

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
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.on('error', reject);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('artifact CLI binds an exact write group and revert preview cannot confirm through flags or a pipe', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const request = (...args) => run([...args, '--json'], root);
  const artifact = phase => request('artifact', '--phase', phase, '--operation', 'test-write', '--id', id);
  const before = artifact('prepare');
  assert.equal(before.json.artifact.status, 'prepared');
  assert.equal(request('gate', '--tool', 'write', '--path', '接口.txt', '--operation', 'test-write').json.allowed, true);
  await writeFile(join(root, '接口.txt'), after);
  assert.equal(artifact('record').json.artifact.status, 'recorded');
  assert.equal(request('verify', '--id', id).json.outputs.verified, true);
  const bytes = await readFile(ledgerPath(root));
  assert.equal(request('tree', '--path', '接口.txt').json.nodes[0].match, true);
  assert.equal(request('tree', '--path', 'other').json.nodes.length, 0);
  const preview = request('revert', '--id', id, '--fork');
  assert.equal(preview.json.applied, false);
  assert.equal(preview.json.forkId, 'd-0002');
  assert.match(preview.json.planHash, /^[0-9a-f]{64}$/);
  assert.equal(request('revert', '--id', id, '--confirm').status, 5);
  assert.equal(request('revert', '--id', id, '--apply').json.error.code, 'INTERACTIVE_REQUIRED');
  assert.equal(request('recover').json.recovered, false);
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);
  assert.deepEqual(await readFile(join(root, '接口.txt')), after);
});

test('CLI end-to-end: init, plan, gate denied, next, decide, gate allowed, doctor', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'options.json'), JSON.stringify(OPTIONS, null, 2));
  await writeFile(join(root, 'api.txt'), 'current version');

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
    '--options', 'options.json', '--evidence', EVIDENCE,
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
  assert.equal(next.json.decision.status, 'proposed');
  assert.equal(next.json.request.status, 'pending');

  const decide = run(['decide', '--root', root, '--id', 'd-0001', '--option', 'a', '--json'], root);
  assert.equal(decide.status, 0, decide.stderr);
  assert.equal(decide.json.decision.status, 'answered');
  assert.equal(decide.json.pendingConfirmation, true);
  assert.equal(run(['gate', '--json'], root).status, 2);
  const show = run(['show', '--id', 'd-0001', '--json'], root);
  assert.equal(show.json.decision.draft.origin, 'model-relayed');
  assert.equal(show.json.facts.length, 0);
  await reviewDecision(root, { id: 'd-0001' }, { present() {}, choose: () => ({ type: 'draft' }) });
  const history = run(['history', '--entity', 'repo.api', '--key', 'version', '--json'], root);
  assert.equal(history.status, 0, history.stdout);
  assert.equal(history.json.facts[0].value, 'v2');
  assert.equal(history.json.facts[0].sourceDecision, 'd-0001');
  const result = run(['show', '--id', 'd-0001', '--json'], root);
  assert.equal(result.json.requests.at(-1).origin, 'model-relayed');
  assert.equal(result.json.requests.at(-1).confirmedBy, 'local-terminal');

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

test('caller flags and redirected input cannot impersonate a terminal confirmation', async t => {
  const root = await pendingProject(t);
  const before = await readFile(ledgerPath(root));
  for (const flags of [['--source', 'author'], ['--source', 'imported'], ['--host', 'cli'],
    ['--source', 'model-relayed', '--confirm-relayed'], ['--chosen-source', 'author']]) {
    const r = run(['decide', '--id', 'd-0001', '--option', 'a', ...flags, '--json'], root);
    assert.equal(r.status, 5, r.stdout);
    assert.equal(r.json.error.code, 'INVALID_INPUT');
  }
  const pipe = spawnSync(process.execPath, [BIN, 'decide', '--id', 'd-0001', '--json'], {
    input: '1\nyes\n', cwd: root, encoding: 'utf8',
  });
  assert.equal(pipe.status, 3);
  assert.equal(JSON.parse(pipe.stdout).error.code, 'INTERACTIVE_REQUIRED');
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('same-scope CLI plans race to create just one pending question', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-b1-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(['init'], root).status, 0);
  await writeFile(join(root, 'api.txt'), 'current version');
  const pair = await Promise.all(['one', 'two'].map(title => runAsync([
    'plan', '--title', title, '--question', 'v2?', '--options', JSON.stringify(OPTIONS), '--evidence', EVIDENCE, '--json',
  ], root)));
  assert.deepEqual(pair.map(r => r.status).sort(), [0, 3]);
  assert.equal(JSON.parse(pair.find(r => r.status === 3).stdout).error.code, 'ONE_AT_A_TIME');
  assert.equal((await readLedger(root)).revision, 1);
});

test('two CLI processes serialize their plans through the file lock', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'options.json'), JSON.stringify(OPTIONS, null, 2));
  assert.equal(run(['init', '--root', root], root).status, 0);

  await mutateLedger(root, d => d.scopes.push({ id: 'other', status: 'active' }));
  await writeFile(join(root, 'api.txt'), 'current version');
  const base = [
    'plan', '--root', root, '--kind', 'api', '--options', 'options.json', '--evidence', EVIDENCE, '--json',
  ];
  const [first, second] = await Promise.all([
    runAsync([...base, '--title', '并发一', '--question', '一？'], root),
    runAsync([...base, '--scope', 'other', '--title', '并发二', '--question', '二？'], root),
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);

  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.length, 2);
  assert.equal(ledger.revision, 3);
  assert.deepEqual(ledger.decisions.map((decision) => decision.id), ['d-0001', 'd-0002']);
});

async function pendingProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat 争用-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(['init'], root).status, 0);
  await writeFile(join(root, 'api.txt'), 'current version');
  const plan = run(['plan', '--title', 'v2', '--question', 'v2?', '--kind', 'api',
    '--options', JSON.stringify(OPTIONS), '--evidence', EVIDENCE, '--expected-revision', '0', '--json'], root);
  assert.equal(plan.status, 0, plan.stdout);
  assert.equal(plan.json.revision, 1);
  return root;
}

async function raceChoices(t, { contenders, staleLock }) {
  const root = await pendingProject(t);
  const question = run(['next', '--expected-revision', '1', '--json'], root);
  assert.equal(question.status, 0);
  const before = await readFile(ledgerPath(root));
  if (staleLock) {
    const old = '2000-01-01T00:00:00.000Z';
    await writeFile(lockPath(root), JSON.stringify({
      token: 'stale', hostname: hostname(), pid: spawnSync(process.execPath, ['-e', '']).pid,
      startedAt: old, heartbeatAt: old,
    }));
  }
  const choices = Array.from({ length: contenders }, (_, i) => i % 2 === 0 ? 'a' : 'b');
  const attempts = await Promise.all(choices.map(option => runAsync([
    'decide', '--id', 'd-0001', '--option', option, '--source', 'model-relayed', '--expected-revision=2', '--json',
  ], root)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [0, ...Array(contenders - 1).fill(3)]);
  const winner = JSON.parse(attempts.find(r => r.status === 0).stdout);
  for (const attempt of attempts.filter(r => r.status === 3)) {
    const loser = JSON.parse(attempt.stdout);
    assert.equal(loser.error.code, 'REVISION_CONFLICT', attempt.stdout);
    assert.deepEqual(loser.error.details, { expectedRevision: 2, actualRevision: 3 });
  }
  assert.equal(question.json.revision, 2);
  assert.equal(winner.revision, 3);
  const ledger = await readLedger(root);
  assert.equal(ledger.revision, 3);
  assert.equal(ledger.requests.length, 1);
  assert.equal(ledger.requests[0].status, 'superseded');
  assert.equal(ledger.decisions[0].draft.optionId, winner.decision.draft.optionId);
  assert.equal(winner.decision.chosen, null);
  assert.equal(ledger.facts.length, 0);
  assert.deepEqual(await readFile(backupPath(root)), before);
  assert.deepEqual((await readdir(ledgerDir(root))).sort(), ['ledger.json', 'ledger.json.bak']);
}

test('B5: competing CLI suggestions produce one draft and a revision conflict',
  t => raceChoices(t, { contenders: 2, staleLock: false }));

test('eight CLI processes recover a stale lock and save exactly one draft',
  t => raceChoices(t, { contenders: 8, staleLock: true }));

test('B8: stale CLI plan, next and decide never modify ledger or backup', async (t) => {
  const root = await pendingProject(t);
  const readPair = () => Promise.all([readFile(ledgerPath(root)), readFile(backupPath(root))]);
  const before = await readPair();
  for (const args of [
    ['decide', '--id', 'd-0001', '--option', 'a'],
    ['next'],
    ['plan', '--title', 'v3', '--question', 'v3?', '--options', JSON.stringify(OPTIONS)],
  ]) {
    const attempt = run([...args, '--expected-revision', '0', '--json'], root);
    assert.equal(attempt.status, 3, attempt.stdout);
    assert.equal(attempt.json.error.code, 'REVISION_CONFLICT');
    assert.deepEqual(attempt.json.error.details, { expectedRevision: 0, actualRevision: 1 });
    assert.deepEqual(await readPair(), before);
  }
});

test('CLI custom draft and structured supplement can be inspected without changing state', async t => {
  const root = await pendingProject(t);
  const id = 'd-0001';
  const raw = '  先兼容 v1 和 v2  ';
  const draft = run(['decide', '--id', id, '--custom', raw, '--json'], root);
  assert.equal(draft.status, 0, draft.stdout);
  assert.equal(draft.json.decision.draft.customText, raw);
  const changes = [{ entity: 'repo.api', key: 'version', from: 'v1', to: 'both' }];
  const supplement = run(['decide', '--id', id, '--changes', JSON.stringify(changes), '--json'], root);
  assert.equal(supplement.status, 0, supplement.stdout);
  assert.equal(supplement.json.decision.draft.origin, 'model-relayed');
  assert.equal(supplement.json.decision.draft.changes[0].to, 'both');
  const before = await readFile(ledgerPath(root));
  const detail = run(['show', '--id', id], root);
  assert.equal(detail.status, 0, detail.stderr);
  assert.ok(detail.stdout.includes(raw));
  assert.equal(run(['history', '--entity', 'repo.api', '--key', 'version', '--json'], root).json.facts.length, 0);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('unknown, duplicate, malformed and misplaced CLI arguments fail with structured usage errors', async (t) => {
  const root = await pendingProject(t);
  for (const args of [
    ['next', '--expected-revison', '1'], ['next', '--expected-revision'],
    ['next', '--expected-revision=-1'], ['next', '--expected-revision=1.5'],
    ['next', '--expected-revision=1e0'], ['next', '--expected-revision=9007199254740992'],
    ['next', '--expected-revision=1', '--expected-revision=1'], ['next', 'ignored'],
    ['status', '--expected-revision=1'], ['next', '--scope'], ['next', '--constructor'],
    ['plan', '--title', 't', '--question', 'q', '--options', '[broken]'],
    ['decide', '--id', 'd-0001', '--option', 'a', '--confirm-relayed=maybe'],
  ]) {
    const result = run([...args, '--json'], root);
    assert.equal(result.status, 5, JSON.stringify(args));
    assert.equal(result.json.error.code, 'INVALID_INPUT', result.stdout);
  }
  assert.equal((await readLedger(root)).revision, 1);
});

test('two CLI initializers agree on a single project and leave no spurious backup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-init-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pair = await Promise.all(['one', 'two'].map(name => runAsync(['init', '--name', name, '--json'], root)));
  assert.deepEqual(pair.map(r => r.status).sort(), [0, 3]);
  const winner = JSON.parse(pair.find(r => r.status === 0).stdout);
  const other = JSON.parse(pair.find(r => r.status === 3).stdout);
  assert.equal(other.error.code, 'ALREADY_INITIALIZED');
  assert.equal((await readLedger(root)).project.id, winner.project.id);
  await assert.rejects(readFile(backupPath(root)), { code: 'ENOENT' });
});

test('CLI accepts evidence and targets as files, verifies a quote and returns a path-aware gate', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(['init'], root).status, 0);
  await writeFile(join(root, 'api.txt'), 'current version');
  await writeFile(join(root, 'evidence.json'), EVIDENCE);
  await writeFile(join(root, 'targets.json'), '["src/api.ts"]');
  const inputs = ['plan', '--title', 'API', '--question', 'v2?', '--kind', 'api', '--options', JSON.stringify(OPTIONS)];
  const missing = run([...inputs, '--json'], root);
  assert.equal(missing.json.error.code, 'EVIDENCE_REQUIRED');
  const result = run([...inputs, '--evidence', 'evidence.json', '--paths', 'targets.json', '--json'], root);
  assert.equal(result.status, 0, result.stdout);
  const verify = () => run(['verify', '--id', 'd-0001', '--json'], root);
  assert.equal(verify().json.evidence[0].verified, true);
  assert.equal(run(['gate', '--tool', 'read', '--path', 'src/api.ts', '--json'], root).status, 0);
  assert.equal(run(['gate', '--tool', 'write', '--path', 'notes.txt', '--json'], root).status, 0);
  const patch = run(['gate', '--tool', 'patch', '--paths', '["notes.txt","src/api.ts"]', '--json'], root);
  assert.equal(patch.status, 2);
  assert.deepEqual(patch.json.decisionIds, ['d-0001']);
  await writeFile(join(root, 'api.txt'), 'changed version');
  const stale = verify();
  assert.equal(stale.status, 3);
  assert.equal(stale.json.error.code, 'EVIDENCE_STALE');
  assert.equal((await readLedger(root)).revision, 1);
});
