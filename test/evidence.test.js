import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backupPath, decideDecision, gateProject, initLedger, ledgerPath, planDecision, readLedger, verifyDecision,
} from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { mutateLedger } from '../src/core/ledger.js';

const inputs = [
  { id: 'doc', kind: 'file', path: 'api.txt', quote: '版本 v1' },
  { id: 'syntax', kind: 'command', path: 'api.mjs', command: 'node-check' },
  { id: 'version', kind: 'test', path: 'data.json', test: 'json-equals', keys: ['api', 'version'], expected: 1 },
];

function plan(evidence = [inputs[0]], paths = ['src/api.ts']) {
  return { title: 'v2', question: 'v2?', kind: 'api', evidence, paths, options: [
    { id: 'a', label: 'Upgrade', action: 'Migrate', changes: [
      { entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }] },
    { id: 'b', label: 'Keep', action: 'Wait', statusQuo: true, changes: [], noChangeReason: 'compatibility' },
  ] };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  await writeFile(join(root, 'api.txt'), '接口\r\n版本 v1');
  await writeFile(join(root, 'api.mjs'), 'export const v = 1; throw new Error("Do not execute");');
  await writeFile(join(root, 'data.json'), '{"api":{"version":1}}');
  return root;
}

const pair = root => Promise.all([readFile(ledgerPath(root)), readFile(backupPath(root))]);

test('B2: missing, forged, ambiguous or incorrect evidence fails before a proposal is written', async t => {
  const root = await setup(t);
  const before = await readFile(ledgerPath(root));
  for (const [specs, code] of [
    [[], 'EVIDENCE_REQUIRED'],
    [[{ ...inputs[0], id: 'other' }], 'EVIDENCE_REQUIRED'],
    [[inputs[0], inputs[0]], 'INVALID_INPUT'],
    [[{ ...inputs[0], offset: 1 }], 'EVIDENCE_STALE'],
    [[{ ...inputs[0], path: 'missing.txt' }], 'EVIDENCE_STALE'],
    [[{ ...inputs[0], hash: 'claimed-by-agent' }], 'INVALID_INPUT'],
    [[inputs[0], { ...inputs[1], command: 'custom' }], 'INVALID_INPUT'],
    [[inputs[0], { ...inputs[2], expected: '1' }], 'EVIDENCE_STALE'],
    [[inputs[0], { ...inputs[2], passed: true }], 'INVALID_INPUT'],
  ]) {
    await assert.rejects(planDecision(root, plan(specs)), { code });
  }
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  await assert.rejects(readFile(backupPath(root)), { code: 'ENOENT' });
});

test('local evidence captures byte offsets, syntax checks and typed assertions without executing input', async t => {
  const root = await setup(t);
  const { decision } = await planDecision(root, plan(inputs));
  const [doc, syntax, assertion] = decision.evidence;
  assert.equal(doc.offset, Buffer.byteLength('接口\r\n'));
  assert.equal(doc.size, Buffer.byteLength('接口\r\n版本 v1'));
  assert.match(doc.hash, /^[a-f0-9]{64}$/);
  assert.equal(syntax.exitCode, 0);
  assert.equal(syntax.runtime, process.version);
  assert.equal(assertion.passed, true);
  const before = await pair(root);
  assert.equal((await verifyDecision(root, decision.id)).evidence.length, 3);
  assert.deepEqual(await pair(root), before);
  await writeFile(join(root, 'api.mjs'), 'export const = ');
  await assert.rejects(verifyDecision(root, decision.id), { code: 'EVIDENCE_STALE' });
  await writeFile(join(root, 'api.mjs'), 'export const v = 1; throw new Error("Do not execute");');
  await writeFile(join(root, 'data.json'), '{"api":{"version":"1"}}');
  await assert.rejects(verifyDecision(root, decision.id), { code: 'EVIDENCE_STALE' });
});

test('evidence drift during review prevents commit even when the original quote still exists', async t => {
  const root = await setup(t);
  const { decision } = await planDecision(root, plan());
  let before;
  await assert.rejects(reviewDecision(root, { id: decision.id }, {
    present() {},
    async choose() {
      before = await pair(root);
      await writeFile(join(root, 'api.txt'), 'changed, 版本 v1');
      return { type: 'option', optionId: 'a' };
    },
  }), { code: 'EVIDENCE_STALE' });
  assert.deepEqual(await pair(root), before);
  assert.equal((await readLedger(root)).facts.length, 0);
  await assert.rejects(decideDecision(root, { id: decision.id, customText: 'v3',
    changes: [{ entity: 'api', key: 'version', from: 1, to: 3, evidenceId: 'missing' }] }), { code: 'EVIDENCE_REQUIRED' });
  const cancel = await reviewDecision(root, { id: decision.id }, { present() {}, choose: () => ({ type: 'cancel' }) });
  assert.equal(cancel.decision.status, 'cancelled');
});

test('B4: protected globs, explicit targets and cross-scope checks leave reads and unrelated edits alone', async t => {
  const root = await setup(t);
  await mutateLedger(root, d => {
    d.scopes.push({ id: 'other', status: 'active' });
    d.settings.protectedGlobs = ['src/**', '*.ts', 'lib/?.js'];
  });
  await planDecision(root, plan([inputs[0]], []));
  const gate = (tool, path) => gateProject(root, { tool, path, scopeId: 'other' });
  assert.equal((await gate('read', 'src/api.ts')).allowed, true);
  assert.equal((await gate('write', 'notes/todo.md')).allowed, true);
  assert.equal((await gate('format', 'notes/todo.md')).action, 'auto');
  for (const path of ['src/api.ts', 'src/data/x.txt', 'index.ts', 'lib/x.js']) {
    assert.equal((await gate('write', path)).code, 'PENDING_DECISIONS');
  }
  assert.equal((await gate('write', 'lib/xx.js')).allowed, true);
  assert.equal((await gate('delete', 'notes/todo.md')).code, 'DECISION_REQUIRED');
  await decideDecision(root, { id: 'd-0001', customText: '兼容' });
  assert.equal((await gate('edit', 'src/api.ts')).code, 'PENDING_STRUCTURED_CHANGES');
});

test('a multi-target operation cannot hide a blocked edit, deletion or either side of a move', async t => {
  const root = await setup(t);
  await planDecision(root, plan());
  const before = await pair(root);
  const gate = (tool, paths) => gateProject(root, { tool, paths });
  assert.equal((await gate('patch', ['src/other.ts'])).allowed, true);
  for (const paths of [
    ['notes/file', 'src\\api.ts'],
    [{ action: 'move', path: 'src/api.ts', to: 'src/new.ts' }],
    [{ action: 'move', path: 'notes/file', to: 'src/api.ts' }],
  ]) assert.equal((await gate('patch', paths)).code, 'PENDING_DECISIONS');
  assert.equal((await gate('patch', [{ action: 'delete', path: 'notes/file' }])).code, 'DECISION_REQUIRED');
  assert.equal((await gate('move', ['notes/file', 'src/api.ts'])).code, 'PENDING_DECISIONS');
  assert.deepEqual(await pair(root), before);
  await reviewDecision(root, { id: 'd-0001' }, { present() {}, choose: () => ({ type: 'option', optionId: 'a' }) });
  assert.equal((await gate('write', ['src/api.ts'])).code, 'ARTIFACT_REQUIRED');
});

test('dangerous operations are denied even with no proposal, and unknown tools have no coverage', async t => {
  const root = await setup(t);
  for (const [tool, path, code] of [
    ['delete', 'docs/readme.md', 'DECISION_REQUIRED'],
    ['write', 'src/auth/login.ts', 'DECISION_REQUIRED'],
    ['write', '.env', 'DECISION_REQUIRED'],
    ['deploy', undefined, 'IRREVERSIBLE_REQUIRES_CONFIRM'],
    ['shell', undefined, 'UNSUPPORTED_TOOL'],
  ]) {
    const verdict = await gateProject(root, { tool, path });
    assert.equal(verdict.code, code);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.revision, 0);
  }
});

test('traversal, metadata, special names and a junction at the parent of an absent file are denied', async t => {
  const root = await setup(t);
  await mkdir(join(root, 'real'));
  await symlink(join(root, 'real'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of ['../x', '/x', 'D:\\x', 'a/../x', 'x:ads', '.git/config', '.agent-beat/ledger.json',
    'COM1', 'file. ', 'alias/future.js']) {
    assert.equal((await gateProject(root, { tool: 'write', path })).code, 'UNSAFE_PATH', path);
    await assert.rejects(planDecision(root, plan([inputs[0]], [path])), { code: 'UNSAFE_PATH' });
  }
  await assert.rejects(planDecision(root, plan([{ ...inputs[0], path: '.env' }])), { code: 'UNSAFE_PATH' });
});
