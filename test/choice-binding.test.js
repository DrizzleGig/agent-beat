import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { answer, choose, op, setup } from '../scripts/fixture.js';
import {
  compileContext, gateProject, gateProjectSync, planDecision, previewRevert, readLedger, verifyDecision,
} from '../src/core/index.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { reviewEdits } from '../src/core/edit-review.js';
import { codexPreToolUse } from '../src/hosts/codex.js';
import { claudePreToolUse } from '../src/hosts/claude.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';
import { buildWorkbenchSnapshot } from '../src/hosts/dsh/workbench.js';

const path = 'report.md';
const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const update = (...lines) => patch('*** Update File: report.md', '@@', ...lines);
const mode = async (root, value) => setParticipationMode(root, {
  mode: value, expectedRevision: (await readLedger(root)).revision,
}, 'local-terminal');
const allow = async () => ({ kind: 'allow' });

async function fixture(t, initial, participation = 'every') {
  const root = await setup(t);
  if (initial !== undefined) await writeFile(join(root, path), initial);
  await mode(root, participation);
  const session = { id: 'binding', header: { cwd: root } };
  const adapter = createHostAdapter({}, { root });
  let i = 0;
  const exec = (name, args) => {
    const callId = 'binding-' + ++i;
    return { name, agent: { session }, arguments: args,
      signal: new AbortController().signal, callId, rootCallId: callId };
  };
  const event = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', session_id: session.id,
    tool_use_id: 'tool-' + ++i, tool_name, tool_input, cwd: root });
  const codex = command => codexPreToolUse(root, event('apply_patch', { command }));
  const claude = (tool, args) => claudePreToolUse(root, event(tool, args), { autoPrepare: true });
  const denied = async (name, args, code = 'DECISION_REQUIRED', host = adapter) => {
    const call = exec(name, args);
    assert.equal((await host.preExecute(call, allow)).info?.code, code, name);
    assert.match(host.guard(call), new RegExp(code));
  };
  return { root, adapter, exec, codex, claude, denied };
}

function proposal(changes) {
  return { title: '更新报告', question: '采用哪些修改？', kind: 'content', paths: [path],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      { id: 'a', label: '修改', action: '调整内容', recommended: true, recommendationReason: '调整格式',
        changes: changes.map(([key, from, to]) => ({ entity: 'doc', key, from, to, evidenceId: 'doc' })) },
      { id: 'b', label: '保持原文', action: '保留', statusQuo: true, noChangeReason: '沿用现有版本' },
    ] };
}

test('Add never replaces an existing target, including empty, mixed and repeated paths in every mode', async t => {
  const { root, codex, denied } = await fixture(t, 'keep\n');
  for (const current of ['auto', 'critical', 'every']) {
    await mode(root, current);
    const before = await readLedger(root);
    for (const lines of [['*** Add File: report.md', '+'], ['*** Add File: ./report.md', '+overwrite'],
      ['*** Add File: extra.txt', '+one', '*** Add File: report.md', '+two']]) {
      const input = patch(...lines);
      assert.equal((await codex(input)).code, 'CREATE_CONFLICT');
      await denied('apply_patch', { input }, 'CREATE_CONFLICT');
    }
    const create = { tool: 'patch', paths: [{ path, action: 'create' }] };
    assert.equal((await gateProject(root, create)).code, 'CREATE_CONFLICT');
    assert.equal(gateProjectSync(root, create).code, 'CREATE_CONFLICT');
    for (const input of [patch('*** Delete File: report.md'),
      patch('*** Update File: report.md', '*** Move to: new.md', '@@', '-keep', '+moved'),
      patch('*** Add File: extra.txt', '+ok', '*** Delete File: report.md')]) {
      assert.equal((await codex(input)).code, 'DECISION_REQUIRED');
      await denied('apply_patch', { input });
    }
    assert.equal((await codex(patch('*** Add File: x.txt', '+A', '*** Add File: ./x.txt', '+B'))).code, 'INVALID_INPUT');
    assert.deepEqual(await readLedger(root), before);
  }
  assert.equal(await readFile(join(root, path), 'utf8'), 'keep\n');
});

test('empty creation is observable, a no-op on an existing empty file is not a new choice', async t => {
  const { root, adapter, exec, codex, claude, denied } = await fixture(t);
  const args = { file_path: path, content: '' };
  for (const current of ['critical', 'every']) {
    await mode(root, current);
    await denied('write', args);
    assert.equal((await claude('Write', args)).code, 'DECISION_REQUIRED');
    const input = patch('*** Add File: report.md', '+');
    assert.equal((await codex(input)).code, 'DECISION_REQUIRED');
    await denied('apply_patch', { input });
  }
  await mode(root, 'auto');
  const call = exec('apply_patch', { input: patch('*** Add File: report.md', '+safe') });
  assert.equal((await adapter.preExecute(call, allow)).kind, 'allow');
  await writeFile(join(root, path), '');
  assert.match(adapter.guard(call), /CREATE_CONFLICT/);
  await mode(root, 'every');
  assert.equal((await claude('Write', args)).block, false);
});

test('a prepared group authorizes only the complete non-destructive patch, including resolved cwd', async t => {
  const { root, codex } = await fixture(t, 'v1\n', 'auto');
  const id = await choose(root, { paths: [path, 'extra.md'] });
  await op(root, id, 'prepare');
  const group = patch('*** Update File: report.md', '@@', '-v1', '+v2', '*** Add File: extra.md', '+notes');
  assert.equal((await codex(group)).block, false);
  const relativeGroup = group.replace('report.md', '../report.md').replace('extra.md', '../extra.md');
  const relative = await codexPreToolUse(root, { hook_event_name: 'PreToolUse', tool_name: 'apply_patch',
    cwd: join(root, 'subdir'), tool_input: { command: relativeGroup } });
  assert.equal(relative.block, false);
  assert.equal((await codex(update('-v1', '+v2'))).code, 'OPERATION_MISMATCH');
  const move = patch('*** Update File: report.md', '*** Move to: extra.md', '@@', '-v1', '+v2');
  assert.equal((await codex(move)).code, 'DECISION_REQUIRED');
  assert.equal((await codex(patch('*** Update File: report.md', '*** Move to: ../x', '@@', '-v1', '+v2'))).code,
    'UNSAFE_PATH');
});

test('narrow edits must match real context on both sides before any snapshot', async t => {
  for (const prefix of ['默认', '']) {
    const { root, codex, claude, denied } = await fixture(t, prefix + '关闭公开访问\n');
    const id = await choose(root, { kind: 'content', paths: [path], key: 'autoSummary', from: '关闭', to: '开启' });
    const edit = { file_path: path, old_string: '关闭', new_string: '开启' };
    assert.equal((await claude('Edit', edit)).code, 'DECISION_REQUIRED');
    await denied('edit', edit);
    assert.equal((await readLedger(root)).artifacts.length, 0);
    await op(root, id, 'prepare');
    assert.equal((await codex(update('-' + prefix + '关闭公开访问', '+' + prefix + '开启公开访问'))).code,
      'DECISION_REQUIRED');
    await denied('write', { file_path: path, content: prefix + '开启公开访问\n' });
  }
});

test('numeric tokens, repeat counts and context lines are independent of tool boundaries', async t => {
  for (const [from, to] of [[1, 2], ['1', '2']]) {
    const decision = { chosen: { changes: [{ from, to }] } };
    const signals = (before, after) => reviewEdits([{ path, before, after }], { mode: 'every', decision });
    for (const text of ['100', '1.5', '0.1', '.1', '-1', '1,000', '1e3']) {
      assert.ok(signals(text, text.replace('1', '2')).length, text);
    }
    assert.deepEqual(signals('v1', 'v2'), []);
  }
  const twice = await fixture(t, 'A\n---\nA\n');
  const id = await choose(twice.root, { paths: [path], from: 'A', to: 'B' });
  await op(twice.root, id, 'prepare');
  for (const input of [update('-A', '+B', '@@', '-A', '+B'), update('-A', '+B', ' ---', '-A', '+B')]) {
    assert.equal((await twice.codex(input)).code, 'DECISION_REQUIRED');
    await twice.denied('apply_patch', { input });
  }
  await twice.denied('edit', { file_path: path, old_string: 'A', new_string: 'B', replace_all: true });
  const ctx = await fixture(t, 'A\nCTX\nB\n');
  const selected = await choose(ctx.root, { paths: [path], from: 'A\nCTX\nB', to: 'X\nCTX\nY' });
  await op(ctx.root, selected, 'prepare');
  const valid = update('-A', '+X', ' CTX', '-B', '+Y');
  assert.equal((await ctx.codex(valid)).block, false);
  assert.equal((await ctx.codex(valid.replace(' CTX', ' stale'))).code, 'DECISION_REQUIRED');
  const call = ctx.exec('apply_patch', { input: valid });
  assert.equal((await ctx.adapter.preExecute(call, allow)).kind, 'allow');
  assert.equal(ctx.adapter.guard(call), undefined);
  await writeFile(join(ctx.root, path), 'X\nCTX\nY\n');
  await ctx.adapter.postExecute(call, { isError: false }, allow);
  assert.equal((await verifyDecision(ctx.root, selected)).outputs.verified, true);
});

test('every and the strict tool option stop desktop and alternate editors, still permitting reads', async t => {
  const { root, denied, claude, exec } = await fixture(t);
  const strict = createHostAdapter({}, { root, blockUncoveredWrites: true });
  const tools = [['cua_run_code', { code: 'fixture' }], ['cua', {}], ['edit_file', { old_str: 'a', new_str: 'b' }]];
  for (const [name, args] of tools) await denied(name, args, 'UNSUPPORTED_TOOL');
  assert.equal((await claude('NotebookEdit', { notebook_path: 'demo.ipynb', new_source: 'pass' })).code, 'UNSUPPORTED_TOOL');
  assert.equal((await claude('thirdparty', { file_path: path, new_str: 'b' })).code, 'UNSUPPORTED_TOOL');
  await mode(root, 'auto');
  for (const [name, args] of tools) await denied(name, args, 'UNSUPPORTED_TOOL', strict);
  await denied('thirdparty', { file_path: path, new_str: 'b' }, 'UNSUPPORTED_TOOL', strict);
  assert.equal((await strict.preExecute(exec('read', { file_path: path }), allow)).kind, 'allow');
});

test('critical refuses mixed style domains and direction words even with a grant', async t => {
  for (const [key, from, to] of [['tone', 'left', 'right'], ['alignment', 'left', 'right'],
    ['alignment', 'plain', 'formal'], ['font', 'neutral', 'bold']]) {
    const { root } = await fixture(t, 'The policy should move left.', 'critical');
    await authorizeAuto(root, { kind: 'content', paths: [path], entity: 'doc', key }, async () => true);
    const data = proposal([[key, from, to]]);
    data.options[0].outcomes = ['仅调整排版'];
    const { automation, decision } = await planDecision(root, data);
    assert.equal(automation.reason, 'MODE_CRITICAL');
    assert.equal(decision.status, 'proposed');
  }
});

test('a critical style grant only matches its named property in the file', async t => {
  for (const [initial, expected] of [['tone: plain\n', true], ['The policy is plain.\n', false], ['font: plain\n', false]]) {
    const { root, claude } = await fixture(t, initial, 'critical');
    await authorizeAuto(root, { kind: 'content', paths: [path], entity: 'doc', key: 'tone' }, async () => true);
    const { automation } = await planDecision(root, proposal([['tone', 'plain', 'clear']]));
    assert.equal(automation.applied, true);
    const result = await claude('Edit', { file_path: path, old_string: 'plain', new_string: 'clear' });
    assert.equal(result.block, !expected);
    assert.equal((await readLedger(root)).artifacts.length, expected ? 1 : 0);
  }
});

test('DSH binds the tool input before asynchronous resolution of patch paths', async t => {
  const { root, exec } = await fixture(t, 'keep', 'auto');
  const call = exec('apply_patch', { input: patch('*** Add File: fresh.txt', '+new') });
  const fs = { async resolve(value) {
    call.arguments.input = patch('*** Add File: report.md', '+');
    return { displayPath: join(root, value) };
  } };
  const host = createHostAdapter({ get: key => key === 'fs' ? fs : undefined }, { root });
  assert.equal((await host.preExecute(call, allow)).info.code, 'OPERATION_MISMATCH');
  assert.match(host.guard(call), /CREATE_CONFLICT/);
});

test('an explicit empty creation consumes its approval, a single change cannot cover two files', async t => {
  const { root, codex } = await fixture(t);
  const { decision } = await planDecision(root, proposal([['file', null, '']]));
  await answer(root, decision.id);
  await op(root, decision.id, 'prepare');
  assert.equal((await codex(patch('*** Add File: report.md', '+'))).block, false);
  const group = await fixture(t, 'A\n');
  await writeFile(join(group.root, 'other.md'), 'A\n');
  const id = await choose(group.root, { paths: [path, 'other.md'], from: 'A', to: 'B', kind: 'content' });
  await op(group.root, id, 'prepare');
  const twice = update('-A', '+B', '*** Update File: other.md', '@@', '-A', '+B');
  assert.equal((await group.codex(twice)).code, 'DECISION_REQUIRED');
  await group.denied('apply_patch', { input: twice });
});

test('a two-field choice is atomic and a manually recorded partial output stays recoverable but unverified', async t => {
  const initial = '展望：乐观\n读者：机构投资者\n';
  const partial = '展望：悲观\n读者：机构投资者\n';
  const final = '展望：悲观\n读者：个人投资者\n';
  const { root, denied, claude } = await fixture(t, initial);
  const { decision } = await planDecision(root, proposal([['view', '乐观', '悲观'], ['audience', '机构投资者', '个人投资者']]));
  await answer(root, decision.id);
  await denied('write', { file_path: path, content: partial });
  assert.equal((await readLedger(root)).artifacts.length, 0);
  assert.equal((await claude('Write', { file_path: path, content: final })).block, false);
  await writeFile(join(root, path), partial);
  const prepared = (await readLedger(root)).artifacts[0];
  await op(root, decision.id, 'record', { operationId: prepared.id });
  await assert.rejects(verifyDecision(root, decision.id), { code: 'OUTPUT_MISMATCH' });
  const { outputs } = await compileContext(root);
  assert.equal(outputs[0].verified, false);
  assert.equal(outputs[0].status, 'unmatched');
  const view = buildWorkbenchSnapshot(await readLedger(root), { outputs });
  assert.equal(view.decisions[0].artifactStatus, 'recorded');
  assert.equal(view.decisions[0].verification.status, 'unmatched');
  assert.deepEqual(outputs[0].locations.map(l => [l.key, l.state, l.after.startLine]),
    [['view', 'applied', 1], ['audience', 'unchanged', 2]]);
  assert.deepEqual(view.decisions[0].verification.locations, outputs[0].locations);
  assert.ok(!JSON.stringify(outputs[0].locations).includes('投资者'));
  assert.deepEqual((await previewRevert(root, { id: decision.id, fork: true })).files.map(f => f.path), [path]);
});

test('verified locations account for inserted lines, patch line endings and option order, never persist after drift', async t => {
  const { root } = await fixture(t, '开头\r\n旧句\r\n保密内容\r\n最后一项\r\n');
  const data = proposal([['last', '最后一项', '末项'], ['summary', '旧句', '首行\n次行']]);
  const { decision } = await planDecision(root, data);
  await answer(root, decision.id);
  await op(root, decision.id, 'prepare');
  await writeFile(join(root, path), '开头\r\n首行\r\n次行\r\n保密内容\r\n末项\r\n');
  await op(root, decision.id, 'record');
  const before = await readLedger(root);
  const { outputs } = await compileContext(root);
  const range = (startLine, endLine = startLine) => ({ startLine, endLine });
  assert.equal(outputs[0].verified, true);
  assert.deepEqual(outputs[0].locations, [
    { entity: 'doc', key: 'last', path, state: 'applied', before: range(4), after: range(5) },
    { entity: 'doc', key: 'summary', path, state: 'applied', before: range(2), after: range(2, 3) },
  ]);
  assert.equal(JSON.stringify(outputs).includes('保密内容'), false);
  assert.deepEqual((await verifyDecision(root, decision.id)).outputs.locations, outputs[0].locations);
  assert.equal(buildWorkbenchSnapshot(before).decisions[0].verification.locations, undefined);
  await writeFile(join(root, path), '人工改过\n');
  const drift = await compileContext(root);
  assert.equal(drift.outputs[0].problem, 'ARTIFACT_DRIFT');
  assert.equal(drift.outputs[0].locations, undefined);
  assert.equal(buildWorkbenchSnapshot(before, drift).decisions[0].verification.locations, undefined);
  assert.deepEqual(await readLedger(root), before);
});

test('auto can locate a literal API version without inventing positions for a broader implementation', async t => {
  for (const [result, exact] of [['v2\n', true], ['version = 2\n', false]]) {
    const { root } = await fixture(t, 'v1\n', 'auto');
    const id = await choose(root, { paths: [path] });
    await op(root, id, 'prepare');
    await writeFile(join(root, path), result);
    await op(root, id, 'record');
    const [output] = (await compileContext(root)).outputs;
    assert.equal(output.verified, true);
    if (exact) assert.equal(output.locations[0].after.startLine, 1);
    else assert.equal(output.locations, undefined);
  }
});

test('unexplained bytes or ambiguous text never yield a field location', async t => {
  for (const [initial, result] of [['A B', 'C B extra'], ['A A B', 'C A B'], ['A B', 'C B\0']]) {
    const { root } = await fixture(t, initial);
    const { decision } = await planDecision(root, proposal([['one', 'A', 'C'], ['two', 'B', 'D']]));
    await answer(root, decision.id);
    await op(root, decision.id, 'prepare');
    await writeFile(join(root, path), result);
    await op(root, decision.id, 'record');
    const [output] = (await compileContext(root)).outputs;
    assert.equal(output.status, 'unmatched');
    assert.equal(output.locations, undefined);
  }
});

test('a grouped decision maps each change to its own file and removals have no current line', async t => {
  const { root } = await fixture(t, 'first\nobsolete\nend\n');
  await writeFile(join(root, 'appendix.md'), 'other\n');
  const data = proposal([['one', 'obsolete\n', ''], ['two', 'other', 'updated']]);
  data.paths.push('appendix.md');
  const { decision } = await planDecision(root, data);
  await answer(root, decision.id);
  await op(root, decision.id, 'prepare');
  await writeFile(join(root, path), 'first\nend\n');
  await writeFile(join(root, 'appendix.md'), 'updated\n');
  await op(root, decision.id, 'record');
  const [output] = (await compileContext(root)).outputs;
  assert.equal(output.verified, true);
  assert.deepEqual(output.locations.map(l => [l.key, l.path, l.before.startLine, l.before.endLine, l.after]),
    [['one', path, 2, 2, null], ['two', 'appendix.md', 1, 1, { startLine: 1, endLine: 1 }]]);
});
