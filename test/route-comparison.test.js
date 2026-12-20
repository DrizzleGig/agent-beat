import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { chmod, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { setup, choose, op, answer } from '../scripts/fixture.js';
import { CLI_BIN, callTool, startServer } from '../scripts/mcp-fixture.js';
import { exampleRoutes, saveOutput } from '../scripts/route-fixture.js';
import { enableSteps, multiPlan, first, final, original, outline, path, revised, setting } from '../scripts/step-fixture.js';
import { compareBranch } from '../src/core/compare.js';
import { mapLines, mapSpan, textLines } from '../src/core/line-map.js';
import { compileContext, ledgerPath, planDecision, readLedger } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';

function compare(root, ledger, id, extra = {}) {
  return compareBranch(root, ledger, { id, route: true, expectedRevision: ledger.revision, ...extra });
}
async function routes(t) {
  const root = await setup(t);
  const ids = await exampleRoutes(root);
  const ledger = await readLedger(root);
  return { root, ...ids, ledger, diff: opts => compare(root, ledger, ids.right, opts) };
}

test('whole-route comparison follows the rollback set and active descendants, skipping independent decisions', async t => {
  const { root, left, right, before, after, appendix, unrelated, removed, added, path, forkRevision, ledger, diff } = await routes(t);
  const prior = await readFile(ledgerPath(root));
  const direct = await diff({ route: false });
  assert.equal(direct.files.length, 1);
  assert.equal(direct.files[0].status, 'identical');
  const result = await diff();
  assert.deepEqual(result.route.leftIds, [left, before]);
  assert.deepEqual(result.route.rightIds, [right, after, appendix]);
  assert.equal(result.route.forkRevision, forkRevision);
  assert.equal(result.route.rightRevision, ledger.revision);
  assert.equal(result.route.rightActive, true);
  assert.deepEqual(result.route.totals, { added: 1, removed: 1, changed: 1, modeOnly: 0, identical: 0, unavailable: 0 });
  assert.deepEqual(result.files.map(f => [f.path, f.presence, f.current]), [
    [path, 'both', true], [removed, 'removed', true], [added, 'added', true],
  ]);
  const [main, old, extra] = result.files;
  assert.deepEqual([main.leftIds, main.rightIds], [[left, before], [right, after]]);
  assert.equal(main.rows.at(-1).left.text, 'v3 原路线终稿');
  assert.equal(main.rows.at(-1).right.text, 'v4 改选终稿');
  assert.deepEqual(main.mapping.ranges.map(r => [r.status, r.startLine, r.endLine]),
    [['mapped', 1, 2], ['changed', 3, 3], ['repeated', 4, 5]]);
  assert.deepEqual(main.mapping.ranges[0].current, { startLine: 2, endLine: 3 });
  assert.equal(extra.baseline, 'right-only');
  assert.equal(extra.rows[0].left, null);
  assert.equal(old.baseline, 'left-only');
  assert.equal(old.rows[0].right, null);
  assert.equal(JSON.stringify(result).includes(unrelated), false);
  assert.doesNotMatch(JSON.stringify(result), /无关路线内容|independent\.md|ledgerHash|operationId|保留此行/);
  const cli = (...flags) => execFileSync(process.execPath, [CLI_BIN, 'compare', '--route', '--id', right, ...flags],
    { cwd: root, windowsHide: true, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(cli('--json')), { ok: true, ...result });
  assert.match(cli(), /原路线终稿[\s\S]*改选终稿/);
  await assert.rejects(diff({ expectedRevision: ledger.revision - 1 }), { code: 'REVISION_CONFLICT' });
  await assert.rejects(diff({ route: 'true' }), { code: 'INVALID_INPUT' });
  await assert.rejects(diff({ scopeId: 'other' }), { code: 'DECISION_NOT_FOUND' });
  await assert.rejects(diff({ id: left }), { code: 'DECISION_NOT_FOUND' });
  assert.deepEqual(await readFile(ledgerPath(root)), prior);
  await writeFile(join(root, path), '外部作者原文');
  const drift = await diff();
  assert.equal(drift.files[0].current, false);
  assert.equal(drift.files[0].mapping.status, 'drift');
  assert.deepEqual(drift.files[0].rows, main.rows);
  assert.doesNotMatch(JSON.stringify(drift), /外部作者原文/);
  assert.equal(await readFile(join(root, path), 'utf8'), '外部作者原文');
  assert.deepEqual(await readFile(ledgerPath(root)), prior);
});

test('a retired fork stops at its last live revision and never adopts later work or a sibling retired earlier', async t => {
  const { root, right, after, appendix, path } = await routes(t);
  await reviewRevert(root, { id: appendix }, () => true);
  const { transaction } = await reviewRevert(root, { id: right, fork: true }, () => true);
  const next = transaction.forkId;
  await answer(root, next);
  await saveOutput(root, next, { [path]: '最新分支内容' });
  const ledger = await readLedger(root);
  const result = await compare(root, ledger, right);
  assert.deepEqual(result.route.rightIds, [right, after]);
  assert.equal(result.route.rightActive, false);
  assert.equal(result.route.rightRevision, transaction.revision - 1);
  assert.equal(result.files[0].mapping.status, 'historical');
  assert.ok(result.files.every(file => !('current' in file)));
  assert.doesNotMatch(JSON.stringify(result), /改选附录|最新分支内容/);
  const latest = await compare(root, ledger, next);
  assert.deepEqual(latest.route.leftIds, [right, after]);
  assert.equal(latest.files[0].current, true);
});

test('a rollback above a retired fork excludes its ancestor and parallel siblings from the right endpoint', async t => {
  const root = await setup(t);
  const parent = await choose(root, { paths: ['parent.txt'], key: 'parent' });
  await saveOutput(root, parent, { 'parent.txt': 'parent' });
  const left = await choose(root, { paths: ['a.txt'], dependsOn: [parent] });
  await saveOutput(root, left, { 'a.txt': 'old' });
  const { transaction: { forkId: right } } = await reviewRevert(root, { id: left, fork: true }, () => true);
  await answer(root, right);
  await saveOutput(root, right, { 'a.txt': 'new' });
  const sibling = await choose(root, { paths: ['sibling.txt'], key: 'sibling', dependsOn: [parent] });
  await saveOutput(root, sibling, { 'sibling.txt': 'independent' });
  const { transaction } = await reviewRevert(root, { id: parent }, () => true);
  assert.deepEqual(transaction.decisionIds, [sibling, right, parent]);
  const result = await compare(root, await readLedger(root), right);
  assert.deepEqual(result.route.rightIds, [right]);
  assert.deepEqual(result.files.map(f => f.path), ['a.txt']);
  assert.equal(result.files[0].mapping.status, 'historical');
});

test('v6 partial seal and completed fork show one file pair per target, with an explicit warning for the seal', async t => {
  const root = await setup(t);
  await enableSteps(root, { multiSteps: true });
  await writeFile(join(root, path), original);
  await writeFile(join(root, outline), setting);
  const { decision: { id } } = await planDecision(root, multiPlan);
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  await writeFile(join(root, path), first);
  await op(root, id, 'record');
  await op(root, id, 'seal');
  const { transaction: { forkId } } = await reviewRevert(root, { id, fork: true }, () => true);
  await answer(root, forkId);
  await op(root, forkId, 'prepare-steps');
  for (const [target, content] of [[path, first], [outline, revised], [path, final]]) {
    await writeFile(join(root, target), content);
    await op(root, forkId, 'record');
  }
  const result = await compare(root, await readLedger(root), forkId);
  assert.deepEqual(result.route.warnings.map(w => [w.id, w.status]), [[id, 'sealed']]);
  assert.deepEqual(result.files.map(f => f.path), [outline, path]);
  assert.equal(result.files[1].rows[0].right.text, '晴天');
  assert.equal(result.files[0].rows[0].left.text, '大桥');
  assert.equal(result.files[0].rows[0].right.text, '码头');
});

test('missing blobs, corruption and discontinuity cannot borrow current workspace bytes or expose other scopes', async t => {
  const { root, ledger, right, left, before, path, diff } = await routes(t);
  const cross = structuredClone(ledger);
  cross.decisions.find(d => d.id === before).scopeId = 'other';
  await assert.rejects(compare(root, cross, right), { code: 'SCOPE_MISMATCH' });
  const broken = structuredClone(ledger);
  broken.artifacts.find(a => a.decisionId === before).files[0].before.mode ^= 0o200;
  const gap = await compare(root, broken, right);
  assert.equal(gap.files[0].status, 'discontinuous');
  assert.equal(gap.files[0].rows, undefined);
  const image = ledger.artifacts.find(a => a.decisionId === left).files[0].after;
  const blob = join(root, '.agent-beat', 'snapshots', image.hash);
  const value = await readFile(blob);
  await writeFile(blob, Buffer.alloc(value.length, 120));
  const bad = await diff();
  assert.equal(bad.files[0].status, 'corrupt');
  assert.equal(bad.files[0].rows, undefined);
  assert.equal(bad.files[1].status, 'changed');
  await unlink(blob);
  const missing = await diff();
  assert.equal(missing.files[0].status, 'missing');
  assert.doesNotMatch(JSON.stringify(missing), /原路线终稿|改选终稿/);
  assert.match(await readFile(join(root, path), 'utf8'), /改选终稿/);
  assert.deepEqual(await readLedger(root), ledger);
});

async function simpleFork(t, initial = 'origin\n', left = 'left\n') {
  const root = await setup(t), path = 'route.txt';
  const file = join(root, path);
  await writeFile(file, initial);
  const original = await choose(root, { paths: [path] });
  await saveOutput(root, original, { [path]: left });
  const { transaction: { forkId: id } } = await reviewRevert(root, { id: original, fork: true }, () => true);
  const diff = async () => compare(root, await readLedger(root), id);
  return { root, file, path, id, diff };
}

test('pending, unregistered and prepared forks never pass off the parent or live file as a terminal result', async t => {
  const { root, id, file, diff } = await simpleFork(t);
  await assert.rejects(diff(), { code: 'DECISION_CLOSED' });
  await answer(root, id);
  assert.equal((await diff()).files[0].status, 'incomplete');
  await op(root, id, 'prepare');
  await writeFile(file, '正在编辑');
  const result = await diff();
  assert.equal(result.route.warnings[0].id, id);
  assert.equal(result.files[0].status, 'incomplete');
  assert.doesNotMatch(JSON.stringify(result), /正在编辑/);
});

test('choosing the status quo restores an existing input as the reference and missing secondary writers are labelled', async t => {
  const { root, file, id, diff } = await simpleFork(t);
  await answer(root, id, 'b');
  const [f] = (await diff()).files;
  assert.equal(f.baseline, 'left-only');
  assert.equal(f.presence, 'both');
  assert.equal(f.current, true);
  assert.equal(f.rows[0].right.text, 'origin');
  assert.equal(f.mapping.status, 'untracked');
  await writeFile(file, 'edited outside either route');
  const [changed] = (await diff()).files;
  assert.equal(changed.mapping.status, 'drift');
  assert.match(changed.mapping.reason, /参照/);
  assert.deepEqual(changed.rows, f.rows);
});

test('different baselines are explicit even for identical endpoints and permission-only differences', async t => {
  const { root, file, path, id, diff } = await simpleFork(t);
  await writeFile(file, 'another starting point\n');
  await answer(root, id);
  await op(root, id, 'prepare');
  await writeFile(file, 'left\n');
  const mode = (await stat(file)).mode;
  await chmod(file, 0o444);
  try {
    await op(root, id, 'record');
    const compared = await diff();
    const [result] = compared.files;
    assert.equal(compared.route.totals.modeOnly, 1);
    assert.equal(result.sameBaseline, false);
    assert.equal(result.modeChanged, true);
    assert.equal(result.status, 'identical');
    assert.equal(result.mapping.status, 'baseline');
    assert.notEqual(result.leftMode, result.rightMode);
  } finally {
    await chmod(file, mode & 0o777);
  }
});

test('independently introduced identical lines do not acquire attribution across the common baseline', async t => {
  const { root, id, path, diff } = await simpleFork(t);
  await answer(root, id);
  await saveOutput(root, id, { [path]: 'left\n' });
  const result = await diff();
  assert.equal(result.route.totals.identical, 1);
  assert.equal(result.files[0].mapping.ranges[0].status, 'interrupted');
});

test('route text, file size, row and mapping limits do not return an unbounded payload', async t => {
  const { root, path, id, diff } = await simpleFork(t, 'origin\n', 'old\0private');
  await answer(root, id);
  await saveOutput(root, id, { [path]: 'out\n' });
  const next = await choose(root, { key: 'extras', paths: ['huge.txt', 'rows.txt', 'too-many.txt'], dependsOn: [id] });
  await saveOutput(root, next, { 'huge.txt': 'secret'.repeat(90000),
    'rows.txt': 'line\n'.repeat(121), 'too-many.txt': 'x\n'.repeat(2001) });
  const result = await diff();
  assert.deepEqual(result.files.map(f => f.status), ['binary', 'limit', 'changed', 'limit']);
  assert.equal(result.files[2].rows.length, 120);
  assert.equal(result.files[2].truncated, true);
  assert.doesNotMatch(JSON.stringify(result), /secret|private/);
});

test('an oversized diff or external edit cannot exhaust the budget for later registered files', async t => {
  const { root, file, id, path, diff } = await simpleFork(t, 'origin\n', 'old\n'.repeat(1000));
  await answer(root, id);
  await saveOutput(root, id, { [path]: 'new\n'.repeat(1000) });
  const extra = await choose(root, { key: 'small', paths: ['small.txt'], dependsOn: [id] });
  await saveOutput(root, extra, { 'small.txt': 'checked\n' });
  const first = await diff();
  assert.equal(first.files[0].status, 'limit');
  assert.equal(first.files[1].status, 'changed');
  assert.equal(first.files[1].rows[0].right.text, 'checked');
  await writeFile(file, Buffer.alloc(5 * 1024 * 1024));
  const second = await diff();
  assert.equal(second.files[0].mapping.status, 'drift');
  assert.deepEqual(second.files[1], first.files[1]);
  assert.equal((await stat(file)).size, 5 * 1024 * 1024);
});

test('an empty new file is a visible addition even though both text payloads are empty', async t => {
  const { root, id, path, diff } = await simpleFork(t);
  await answer(root, id);
  await saveOutput(root, id, { [path]: 'newer' });
  const extra = await choose(root, { key: 'empty', paths: ['empty.txt'], dependsOn: [id] });
  await saveOutput(root, extra, { 'empty.txt': '' });
  const empty = (await diff()).files.find(f => f.path === 'empty.txt');
  assert.equal(empty.status, 'changed');
  assert.equal(empty.presence, 'added');
  assert.deepEqual(empty.rows, []);
});

test('active field line mappings follow each registration, stay separate from verification and redact text on MCP', async t => {
  const root = await setup(t), path = 'p.txt';
  const base = 'secret line\nv1\n';
  await writeFile(join(root, path), base);
  const a = await choose(root, { paths: [path] });
  await saveOutput(root, a, { [path]: base.replace('v1', 'v2') });
  const add = async (key, text) => {
    const id = await choose(root, { paths: [path], key });
    await saveOutput(root, id, { [path]: text });
  };
  await add('first', 'one\nsecret line\nv2\n');
  await add('second', 'two\none\nsecret line\nv2\n');
  const view = async () => (await compileContext(root)).outputs.find(o => o.decisionId === a);
  const historical = await view();
  assert.equal(historical.verified, false);
  assert.equal(historical.locations, undefined);
  assert.deepEqual(historical.history[0].locations[0].mapping, { status: 'mapped', startLine: 4, endLine: 4 });
  const { client } = await startServer(t, root);
  const compiled = await callTool(client, 'beat_compile');
  assert.doesNotMatch(compiled.text, /secret line/);
  assert.match(compiled.text, /旧版第 2 行 → 当前第 4 行/);
  await writeFile(join(root, path), 'unrelated');
  assert.equal((await view()).history[0].locations[0].mapping.status, 'drift');
  await writeFile(join(root, path), 'two\none\nsecret line\nv2\n');
  await add('remove', 'one\n');
  await add('reappear', 'secret line\nv2\n');
  assert.equal((await view()).history[0].locations[0].mapping.status, 'changed');
});

test('only unique ordered lines survive and a multi-line span must remain contiguous', () => {
  const lines = s => textLines(Buffer.from(s));
  const map = (a, b) => mapLines(lines(a), lines(b));
  assert.deepEqual(map('a\nb\nc\n', 'b\na\nc\n'), ['reordered', 'reordered', 3]);
  assert.deepEqual(map('a\na\nb\n', 'a\nb\n'), ['repeated', 'repeated', 2]);
  assert.deepEqual(map('a\nb\n', 'a\nb\nb\n'), [1, 'repeated']);
  assert.deepEqual(map('a\r\nb', 'a\nb\n'), [1, 2]);
  assert.equal(mapSpan(map('a\nb', 'a\ninsert\nb'), { startLine: 1, endLine: 2 }).status, 'split');
});
