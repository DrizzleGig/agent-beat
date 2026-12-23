import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileContext, decideDecision, ledgerPath, planDecision, previewRevert, readLedger, resumeContext } from '../src/core/index.js';
import { mutateLedger } from '../src/core/ledger.js';
import { fileEffect, workSummary } from '../src/core/work.js';
import { buildPanelState } from '../src/panel/state.js';
import { panelRevertPreview } from '../src/panel/preview.js';
import { registerWorkbench } from '../src/hosts/dsh/workbench.js';
import { answer, choose, op, pair, setup } from '../scripts/fixture.js';
import { exampleRoutes } from '../scripts/route-fixture.js';
import { callTool, startServer } from '../scripts/mcp-fixture.js';
import { enableSteps, first, multiPlan, original, outline, path, setting } from '../scripts/step-fixture.js';

const bin = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const cli = (cwd, ...args) => execFileSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', windowsHide: true });

function workbench(root) {
  let handler;
  const sessionId = 'test-session';
  const ctx = { agents: new Map([[sessionId, { session: { id: sessionId }, root }]]),
    connection: { rpc: { handle(_, fn) { handler = fn; } } } };
  registerWorkbench(ctx, { projectForAgent: agent => agent });
  return async (method, args = {}) => {
    const response = await handler(method, { sessionId, ...args }, undefined, { principal: { kind: 'owner' } });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    return response.value;
  };
}

test('a pending receipt, conflict and next file agree across CLI, real MCP stdio, panel and DSH', async t => {
  const root = await setup(t);
  await enableSteps(root, { multiSteps: true });
  await writeFile(join(root, path), original);
  await writeFile(join(root, outline), setting);
  const { decision: { id } } = await planDecision(root, structuredClone(multiPlan));
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  const host = workbench(root);
  const { client } = await startServer(t, root);
  async function compare(action, target) {
    const before = await readFile(ledgerPath(root));
    const { work } = await compileContext(root);
    assert.equal(work.latestId, id);
    assert.equal(work.items[0].action, action);
    assert.equal(work.items[0].path, target);
    assert.deepEqual(work.counts, { decisions: 0, outputs: 1, obligations: 0 });
    const panel = await buildPanelState(root), dsh = await host('snapshot');
    assert.deepEqual(panel.context.work, work);
    assert.deepEqual(dsh.work, work);
    const command = action === 'record-step' ?
      `agent-beat artifact --id ${id} --operation op-${id} --phase record --expected-revision ${panel.revision}` : null;
    assert.equal(panel.context.outputs[0].recordCommand ?? null, command);
    assert.equal(dsh.decisions[0].recordCommand ?? null, command);
    assert.equal(cli(root, 'compile').includes('agent-beat artifact --id '), Boolean(command));
    assert.deepEqual(JSON.parse(cli(root, 'compile', '--json')).work, work);
    const mcp = (await callTool(client, 'beat_compile', {})).json;
    assert.equal('recordCommand' in mcp.outputs[0], false);
    assert.deepEqual(mcp.work, work);
    assert.equal(JSON.stringify(mcp.work).includes('test-session'), false);
    assert.deepEqual(await readFile(ledgerPath(root)), before);
  }
  await compare('check-step', path);
  await writeFile(join(root, path), first);
  await compare('record-step', path);
  assert.match(cli(root, 'compile'), /下一步 d-0001 .*先登记.*report.md/);
  await writeFile(join(root, outline), '作者修改');
  await compare('resolve-conflict', outline);
  await writeFile(join(root, outline), setting);
  await op(root, id, 'record');
  await compare('check-step', outline);
});

test('a comment alone cannot discharge review of an unlocated version change', async t => {
  const root = await setup(t);
  const path = 'client.js', original = 'export const version = 1;\n';
  await writeFile(join(root, path), original);
  const id = await choose(root, { paths: [path] });
  assert.equal((await workbench(root)('snapshot')).decisions[0].outputPending, true);
  await op(root, id, 'prepare');
  await writeFile(join(root, path), '// Order API\n' + original);
  await op(root, id, 'record');
  const ledger = await readFile(ledgerPath(root));
  const { outputs, work } = await compileContext(root);
  const expected = { located: 0, selected: 1, needsReview: true, checks: [] };
  assert.equal(outputs[0].verified, true);
  assert.deepEqual(outputs[0].coverage, expected);
  assert.equal(work.items[0].action, 'review-output');
  assert.equal(work.items[0].path, path);
  assert.match(cli(root, 'verify', '--id', id), /目标待核对.*0\/1/);
  assert.match(cli(root, 'compile'), /目标待核对/);
  const { client } = await startServer(t, root);
  assert.deepEqual((await callTool(client, 'beat_verify', { id })).json.outputs.coverage, expected);
  assert.deepEqual((await callTool(client, 'beat_compile', {})).json.outputs[0].coverage, expected);
  const host = workbench(root);
  const verification = (await host('snapshot')).decisions[0].verification;
  assert.deepEqual(verification.coverage, expected);
  assert.match(verification.coverageLabel, /目标待核对/);
  assert.equal((await buildPanelState(root)).context.outputs[0].coverageLabel, verification.coverageLabel);
  await writeFile(join(root, path), original);
  const stale = (await buildPanelState(root)).context.outputs[0];
  assert.equal(stale.problem, 'ARTIFACT_DRIFT');
  assert.equal(stale.coverage, undefined);
  assert.equal((await host('snapshot')).decisions[0].verification.coverage, undefined);
  assert.deepEqual(await readFile(ledgerPath(root)), ledger);
});

test('exact replacements expose only assertion identities and allow the review task to disappear', async t => {
  const root = await setup(t), path = 'client.json';
  await writeFile(join(root, path), '{"version":1}');
  const id = await choose(root, { paths: [path] });
  await op(root, id, 'prepare', { checks: [{ id: 'version', kind: 'test', path, test: 'json-equals',
    keys: ['version'], expected: 2 }] });
  await writeFile(join(root, path), '{"version":2}');
  await op(root, id, 'record');
  const { outputs, work } = await compileContext(root);
  assert.deepEqual(outputs[0].coverage, { selected: 1, located: 1, needsReview: false,
    checks: [{ id: 'version', kind: 'test' }] });
  assert.equal(work.counts.outputs, 0);
});

test('registered successors explain a paused resume only while the entire workspace still agrees', async t => {
  const root = await setup(t);
  const { right: id, after } = await exampleRoutes(root);
  const before = await readFile(ledgerPath(root));
  await assert.rejects(resumeContext(root, { id }), error => {
    assert.equal(error.code, 'ARTIFACT_DRIFT');
    assert.equal(error.details.reason, 'registered-successor');
    assert.deepEqual(error.details.successorIds, [after]);
    assert.ok(error.message.includes(after));
    return true;
  });
  await writeFile(join(root, 'manuscript.md'), '外部修改');
  await assert.rejects(resumeContext(root, { id }), error =>
    error.code === 'ARTIFACT_DRIFT' && !error.details?.successorIds && !error.message.includes(after));
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('scope-local work keeps drafts private and prioritizes review over missing output and obligations', async t => {
  const root = await setup(t);
  assert.deepEqual((await compileContext(root)).work.items, []);
  const first = await choose(root);
  await mutateLedger(root, ledger => ledger.scopes.push({ id: 'other', status: 'active' }));
  const { decision: { id } } = await planDecision(root, { ...structuredClone(multiPlan),
    evidence: [{ id: 'source', kind: 'file', path: 'contract.md' }], paths: [],
    options: [{ ...multiPlan.options[0], changes: [multiPlan.options[0].changes[0]] }, multiPlan.options[1]] });
  await decideDecision(root, { id, customText: '不可传入进度的自由输入' });
  const { work } = await compileContext(root);
  assert.deepEqual(work.items.map(item => item.action), ['complete-draft', 'prepare-output', 'obligation']);
  assert.equal(work.latestId, first);
  assert.equal(work.items[0].decisionId, id);
  assert.doesNotMatch(JSON.stringify(work), /不可传入|contract.md|evidence/);
  assert.deepEqual((await compileContext(root, { scopeId: 'other' })).work,
    { latestId: null, counts: { decisions: 0, outputs: 0, obligations: 0 }, items: [] });
});

test('the latest commit is independent of insertion order and a verified successor explains only continuous history', () => {
  const item = (id, commitRevision) => ({ id, status: 'committed', scopeId: 'default', commitRevision });
  const ledger = { decisions: [item('A', 8), item('B', 3), { ...item('C', 10), status: 'superseded' }], obligations: [] };
  const old = { decisionId: 'B', problem: 'ARTIFACT_DRIFT', reviewPaths: [] };
  const work = patch => workSummary(ledger, 'default', [{ ...old, ...patch }]);
  assert.equal(work({}).latestId, 'A');
  assert.deepEqual(work({}).items, []);
  assert.equal(work({ reviewPaths: ['other.md'] }).items[0].path, 'other.md');
  assert.equal(work({ failedChecks: ['failed'] }).items[0].action, 'review-output');
  assert.deepEqual(work({ decisionId: 'C', reviewPaths: ['stale'] }).items, []);
});

test('net revert cost counts dependent decisions, file effects and open obligations consistently and stays read-only', async t => {
  const { root, id } = await pair(t);
  const child = await choose(root, { from: 2, to: 3 });
  await op(root, child, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v3');
  await op(root, child, 'record');
  const before = await readFile(ledgerPath(root));
  const contents = await readFile(join(root, 'new.md'));
  const { impact, planHash } = await previewRevert(root, { id, fork: true });
  assert.deepEqual(impact.files, { restore: 1, remove: 1, permissions: 0, unchanged: 0 });
  assert.deepEqual([impact.successors, impact.facts, impact.obligations], [1, 1, 2]);
  assert.match(impact.summary, /含 1 个后继.*删除 1 个新增文件/);
  const { revision } = await readLedger(root);
  const panel = await panelRevertPreview(root, { id, fork: true, expectedRevision: revision });
  assert.deepEqual(panel.files.map(f => f.effect).sort(), ['remove', 'restore']);
  const host = workbench(root);
  const view = await host('snapshot');
  const dsh = await host('preview', { decisionId: id, expectedRevision: revision,
    scopeId: 'default', snapshotKey: view.snapshotKey });
  const { client } = await startServer(t, root);
  const mcp = (await callTool(client, 'beat_revert', { id, fork: true })).json;
  assert.deepEqual(mcp.files.map(f => f.effect).sort(), ['remove', 'restore']);
  for (const result of [panel, dsh, mcp, JSON.parse(cli(root, 'revert', '--id', id, '--fork', '--json'))]) {
    assert.deepEqual(result.impact, impact);
    assert.equal(result.planHash, planHash);
    assert.equal(result.applied, false);
  }
  assert.ok(cli(root, 'revert', '--id', id, '--fork').includes(impact.summary));
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  assert.deepEqual(await readFile(join(root, 'new.md')), contents);
  const image = { existed: true, hash: 'a', size: 1, mode: 420 };
  assert.equal(fileEffect({ from: image, to: { ...image, mode: 493 } }), 'permissions');
  assert.equal(fileEffect({ from: image, to: { ...image } }), 'unchanged');
});
