import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../src/core/index.js';
import { compileContext, compileLedger } from '../src/core/compile.js';
import { mutateLedger } from '../src/core/ledger.js';
import { reviewDecision } from '../src/core/requests.js';
import { reviewRevert } from '../src/core/rollback.js';
import { choose, op, setup } from '../scripts/fixture.js';

const BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));

function proposal(scopeId = 'default', from = 1, to = 2) {
  return {
    scopeId, title: '接口版本', question: '是否升级？', kind: 'dependency',
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      { id: 'a', label: '升级', action: '更新版本', recommended: true, recommendationReason: '需要新版本',
        changes: [{ entity: 'api', key: 'version', from, to, evidenceId: 'doc' }],
        obligations: ['补充文档'] },
      { id: 'b', label: '暂缓', action: '保留现状', statusQuo: true, noChangeReason: '兼容旧调用' },
    ],
  };
}

test('an empty project compiles to an empty context without touching the ledger', async t => {
  const root = await setup(t);
  const bytes = await readFile(join(root, '.agent-beat', 'ledger.json'));
  const context = await compileContext(root);
  assert.equal(context.revision, 0);
  assert.equal(context.scopeId, 'default');
  assert.deepEqual(context.facts, []);
  assert.deepEqual(context.obligations, []);
  assert.deepEqual(context.pending, []);
  assert.deepEqual(context.outputs, []);
  assert.deepEqual(await readFile(join(root, '.agent-beat', 'ledger.json')), bytes);
});

test('a pending relayed draft is a question, not a fact, and its draft text is not compiled', async t => {
  const root = await setup(t);
  await core.planDecision(root, proposal());
  await core.decideDecision(root, { id: 'd-0001', customText: '  先做双版本  ' });
  const ledger = await core.readLedger(root);
  const context = await compileContext(root);
  assert.equal(context.revision, ledger.revision);
  assert.equal(context.pending.length, 1);
  assert.equal(context.pending[0].id, 'd-0001');
  assert.equal(context.pending[0].status, 'answered');
  assert.equal(context.pending[0].hasDraft, true);
  assert.deepEqual(context.pending[0].options.map(option => option.id), ['a', 'b']);
  assert.deepEqual(context.facts, []);
  assert.deepEqual(context.obligations, []);
  assert.deepEqual(context.outputs, []);
  assert.equal(JSON.stringify(context).includes('先做双版本'), false);
  assert.equal(JSON.stringify(context).includes('contentHash'), false);
  assert.deepEqual(await core.readLedger(root), ledger);
});

test('a committed decision exposes typed active facts, open obligations and no alternatives or evidence', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const context = await compileContext(root);
  assert.equal(context.facts.length, 1);
  assert.deepEqual(
    { entity: context.facts[0].entity, key: context.facts[0].key, value: context.facts[0].value,
      valueType: context.facts[0].valueType, sourceDecision: context.facts[0].sourceDecision,
      sourceKind: context.facts[0].sourceKind, sourceScopeId: context.facts[0].sourceScopeId },
    { entity: 'api', key: 'version', value: 2, valueType: 'number', sourceDecision: id,
      sourceKind: 'api', sourceScopeId: 'default' },
  );
  assert.deepEqual(context.obligations.map(o => [o.text, o.status, o.sourceDecision]),
    [['补充文档', 'open', id]]);
  assert.deepEqual(context.pending, []);
  assert.deepEqual(context.outputs.map(o => [o.decisionId, o.status, o.verified]),
    [[id, 'missing', false]]);
  const text = JSON.stringify(context);
  for (const forbidden of ['暂缓', '保留', 'contract.md', '文档', '支持 v2', 'ledgerHash',
    'recommended', 'snapshot', 'root']) {
    // "补充文档" is an obligation, so only its own wording may appear.
    if (forbidden === '文档') continue;
    assert.equal(text.includes(forbidden), false, `context leaked ${forbidden}`);
  }
  assert.equal(text.includes(root.replaceAll('\\', '/')), false);
  assert.equal('root' in context, false);
  assert.equal(JSON.stringify(context).includes(context.facts[0].valueType), true);
  assert.equal(menuLabels(context).includes('暂缓'), false);

  function menuLabels(ctx) {
    return ctx.pending.flatMap(entry => entry.options.map(option => option.label)).join(' ');
  }
});

test('after a fork only the active fact and the new pending question appear', async t => {
  const root = await setup(t);
  const first = await choose(root);
  await op(root, first, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v2\r\n');
  await op(root, first, 'record');
  const second = await choose(root, { from: 2, to: 3, evidence: '接口.txt' });
  await op(root, second, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v3\r\n');
  await op(root, second, 'record');

  const reverted = await reviewRevert(root, { id: second, fork: true }, () => true);
  const fork = reverted.transaction.forkId;
  let context = await compileContext(root);
  assert.deepEqual(context.pending.map(entry => entry.id), [fork]);
  assert.equal(context.pending[0].forkedFrom, second);
  assert.deepEqual(context.facts.map(fact => [fact.value, fact.sourceDecision]), [[2, first]]);
  assert.deepEqual(context.obligations.map(item => [item.text, item.status, item.sourceDecision]),
    [['补充文档', 'open', first]]);
  assert.equal(context.outputs.some(output => output.decisionId === second), false);
  assert.equal(JSON.stringify(context).includes('"value":3'), false);

  await core.decideDecision(root, {
    id: fork, customText: '改到 v4',
    changes: [{ entity: 'api', key: 'version', from: 2, to: 4, evidenceId: 'doc' }],
  });
  await reviewDecision(root, { id: fork }, { present() {}, choose: () => ({ type: 'draft' }) });
  context = await compileContext(root);
  assert.deepEqual(context.facts.map(fact => [fact.value, fact.valueType, fact.sourceDecision]),
    [[4, 'number', fork]]);
  assert.deepEqual(context.pending, []);
  const text = JSON.stringify(context);
  assert.equal(text.includes('"value":3'), false);
  assert.equal(text.includes(second), false);
  assert.deepEqual(context.outputs.map(output => [output.decisionId, output.status, output.verified]), [
    [first, 'verified', true],
    [fork, 'missing', false],
  ]);
});

test('same-name facts in another scope stay out of this scope unless they are a dependency', async t => {
  const root = await setup(t);
  await choose(root);
  await mutateLedger(root, ledger => ledger.scopes.push({ id: 'other', status: 'active' }));
  await core.planDecision(root, proposal('other', 2, 3));
  let forDefault = await compileContext(root, { scopeId: 'default' });
  let forOther = await compileContext(root, { scopeId: 'other' });
  assert.deepEqual(forDefault.pending, []);
  assert.deepEqual(forOther.pending.map(entry => entry.id), ['d-0002']);
  await reviewDecision(root, { id: 'd-0002' }, { present() {}, choose: () => ({ type: 'option', optionId: 'a' }) });
  forDefault = await compileContext(root, { scopeId: 'default' });
  forOther = await compileContext(root, { scopeId: 'other' });
  assert.deepEqual(forDefault.facts, []);
  assert.deepEqual(forOther.facts.map(fact => [fact.value, fact.sourceDecision, fact.sourceScopeId]),
    [[3, 'd-0002', 'other']]);
  assert.equal(JSON.stringify(forDefault).includes('"value":3'), false);
  await assert.rejects(compileContext(root, { scopeId: 'missing-scope' }), { code: 'NO_ACTIVE_SCOPE' });
});

test('registered outputs move through missing, prepared, recorded, verified and stale states', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const ledgerBytes = () => readFile(join(root, '.agent-beat', 'ledger.json'));
  const state = async () => {
    const context = await compileContext(root);
    return [context.outputs[0].status, context.outputs[0].verified, context.outputs[0].problem];
  };
  const before = await ledgerBytes();
  assert.deepEqual(await state(), ['missing', false, undefined]);
  await op(root, id, 'prepare');
  assert.deepEqual(await state(), ['prepared', false, undefined]);
  await writeFile(join(root, '接口.txt'), 'v2\r\n');
  await op(root, id, 'record');
  const ledger = await core.readLedger(root);
  assert.equal(compileLedger(ledger).outputs[0].status, 'recorded');
  assert.equal(compileLedger(ledger).outputs[0].verified, false);
  assert.deepEqual(await state(), ['verified', true, undefined]);
  await writeFile(join(root, '接口.txt'), 'manual edit\r\n');
  assert.deepEqual(await state(), ['recorded', false, 'ARTIFACT_DRIFT']);
  assert.notDeepEqual(await ledgerBytes(), before);
  assert.deepEqual(await core.readLedger(root), ledger);
});

test('a failed write-time check is never reported as a usable verified output', async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['a.json'] });
  const check = { id: 'format', kind: 'test', test: 'json-equals', path: 'a.json', keys: ['v'], expected: 2 };
  await artifactOp('prepare', [check]);
  await writeFile(join(root, 'a.json'), '{"v":"2"}');
  await artifactOp('record');
  const context = await compileContext(root);
  assert.equal(context.outputs[0].status, 'check-failed');
  assert.equal(context.outputs[0].verified, false);
  assert.equal(context.outputs[0].problem, 'CHECK_FAILED');
  assert.deepEqual(context.outputs[0].failedChecks, ['format']);
  const ledger = await core.readLedger(root);
  assert.equal(compileLedger(ledger).outputs[0].status, 'recorded');
  assert.equal(compileLedger(ledger).outputs[0].failedChecks[0], 'format');

  async function artifactOp(phase, checks) {
    return core.artifactOperation(root, { id, operationId: 'check-op', phase, checks });
  }
});

test('the CLI compile command shares the core context and rejects unknown scopes', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const run = args => spawnSync(process.execPath, [BIN, ...args, '--json'], { cwd: root, encoding: 'utf8' });
  const before = await core.readLedger(root);
  const result = run(['compile']);
  assert.equal(result.status, 0, result.stderr);
  const json = JSON.parse(result.stdout);
  assert.equal(json.revision, before.revision);
  assert.deepEqual(json.facts.map(fact => [fact.value, fact.sourceDecision]), [[2, id]]);
  assert.deepEqual(await core.readLedger(root), before);
  const human = spawnSync(process.execPath, [BIN, 'compile'], { cwd: root, encoding: 'utf8' });
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /"api" \/ "version" = 2/);
  assert.match(human.stdout, /补充文档/);
  const missing = run(['compile', '--scope', 'nope']);
  assert.notEqual(missing.status, 0);
  assert.equal(JSON.parse(missing.stdout).error.code, 'NO_ACTIVE_SCOPE');
  assert.equal(JSON.parse(run(['compile', '--root', root]).stdout).revision, before.revision);
});

test('compile refuses an old ledger format until it is explicitly migrated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-legacy-compile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(root, '.agent-beat'));
  const fixture = await readFile(new URL('./fixtures/ledger-v1-9cc84b1.json', import.meta.url), 'utf8');
  await writeFile(join(root, '.agent-beat', 'ledger.json'), fixture);
  await assert.rejects(compileContext(root), { code: 'MIGRATION_REQUIRED' });
});
