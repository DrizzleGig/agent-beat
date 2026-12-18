import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { answer, op, setup } from '../scripts/fixture.js';
import {
  classifyDecisionPoint, decisionTree, gateProject, gateProjectSync, planDecision, readLedger, verifyDecision,
} from '../src/core/index.js';
import { activeGrant, authorizeAuto } from '../src/core/delegations.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { reviewEdits } from '../src/core/edit-review.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';
import { claudePreToolUse } from '../src/hosts/claude.js';
import { codexPreToolUse } from '../src/hosts/codex.js';

const path = 'report.md', original = '乐观情景、机构投资者', changed = '悲观情景、个人投资者';
const impact = '全文结论从扩张转为收缩，可能影响个人投资者判断';
const allow = async () => ({ kind: 'allow' });
const write = content => ({ file_path: path, content });
const edit = (old_string, new_string) => ({ file_path: path, old_string, new_string });
const patch = (from, to) => ['*** Begin Patch', '*** Update File: report.md', '@@', '-' + from,
  ...to.split('\n').map(line => '+' + line), '*** End Patch'].join('\n');

function proposal(statement = false) {
  return {
    title: '报告情景', question: 'report.md 采用哪一种情景？', kind: 'content',
    paths: statement ? [] : [path],
    evidence: [statement ? { id: 'doc', kind: 'statement', quote: '原定使用乐观展望' }
      : { id: 'doc', kind: 'file', path }],
    options: [
      { id: 'a', label: '改为悲观展望', action: '采用悲观展望', recommended: true,
        recommendationReason: '最新资料支持这一情景', outcomes: [impact],
        changes: [{ entity: 'report', key: 'scenario', from: '乐观展望', to: '悲观展望', evidenceId: 'doc' }] },
      { id: 'b', label: '保留乐观展望', action: '保持原文', statusQuo: true, noChangeReason: '沿用原有情景' },
    ],
  };
}
async function create(t, mode = 'every', initial = original) {
  const root = await setup(t);
  await writeFile(join(root, path), initial);
  if (mode === 'critical') await authorizeAuto(root, { kind: 'content', entity: 'report', key: 'scenario',
    paths: [path], expectedRevision: (await readLedger(root)).revision }, async () => true);
  await setParticipationMode(root, { mode, expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
  const session = { id: 'session-test' };
  const adapter = createHostAdapter({ get: key => key === 'workingDirectory' ? { get: () => root } : undefined });
  let i = 0;
  const exec = (name, args) => ({ name, arguments: args, agent: { session }, callId: 'audit-' + ++i,
    rootCallId: 'audit-' + i, signal: new AbortController().signal });
  const claude = (content, autoPrepare = false) => claudePreToolUse(root, {
    hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: root, tool_input: write(content),
    session_id: session.id, tool_use_id: 'test',
  }, { autoPrepare });
  const codex = content => codexPreToolUse(root, { hook_event_name: 'PreToolUse', tool_name: 'apply_patch',
    cwd: root, tool_input: { command: patch(initial, content) } });
  return { root, adapter, session, exec, claude, codex };
}

test('every blocks unplanned choices across hosts, deduplicates hints and permits mechanical prose edits', async t => {
  const { root, adapter, session, exec, claude, codex } = await create(t);
  const input = { tool: 'write', path };
  assert.equal((await gateProject(root, input)).code, 'DECISION_REQUIRED');
  assert.equal(gateProjectSync(root, input).code, 'DECISION_REQUIRED');
  const before = await readLedger(root);
  for (const event of [exec('write', write(changed)), exec('edit', edit(original, changed)),
    exec('apply_patch', { input: patch(original, changed) })]) {
    const pre = await adapter.preExecute(event, allow);
    assert.equal(pre.kind, 'deny');
    assert.match(pre.reason, /DECISION_REQUIRED.*beat_plan/);
    assert.match(adapter.guard(event), /DECISION_REQUIRED/);
    assert.ok(!pre.reason.includes(changed));
  }
  assert.equal(adapter.suggestions.list(session, before).length, 1);
  await adapter.preExecute(exec('write', write('中性情景、个人投资者')), allow);
  assert.equal(adapter.suggestions.list(session, before).length, 2);
  assert.ok(!JSON.stringify(adapter.suggestions.list(session, before)).includes(changed));
  for (const check of [claude, codex]) {
    assert.equal((await check(changed)).code, 'DECISION_REQUIRED');
    assert.equal((await check('  ' + original)).block, false);
  }
  const whitespace = exec('write', write('  ' + original));
  assert.equal((await adapter.preExecute(whitespace, allow)).kind, 'allow');
  assert.equal(adapter.guard(whitespace), undefined);
  assert.equal(await readFile(join(root, path), 'utf8'), original);
  assert.deepEqual(await readLedger(root), before);
});

test('auto pauses observable changes of outlook and audience across hosts, then honors the exact choice', async t => {
  const { root, adapter, session, exec, claude, codex } = await create(t, 'auto');
  const before = await readLedger(root);
  for (const call of [exec('write', write(changed)), exec('edit', edit(original, changed)),
    exec('apply_patch', { input: patch(original, changed) })]) {
    assert.equal((await adapter.preExecute(call, allow)).info.code, 'DECISION_REQUIRED');
    assert.match(adapter.guard(call), /DECISION_REQUIRED/);
  }
  for (const hook of [claude, codex]) assert.equal((await hook(changed)).code, 'DECISION_REQUIRED');
  const cards = adapter.suggestions.list(session, before);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].signals.map(s => s.id), ['outlook', 'audience']);
  assert.ok(!JSON.stringify(cards).includes('投资者'));
  assert.deepEqual(await readLedger(root), before);

  await authorizeAuto(root, { kind: 'content', paths: [path], entity: 'report', key: 'scenario' }, async () => true);
  const data = proposal();
  Object.assign(data.options[0].changes[0], { from: original, to: changed });
  const { decision, automation } = await planDecision(root, data);
  assert.equal(automation.applied, true);
  assert.equal(decision.resolvedBy, 'policy');
  const call = exec('write', write(changed));
  assert.equal((await adapter.preExecute(call, allow)).kind, 'allow');
  assert.equal(adapter.guard(call), undefined);
  await writeFile(join(root, path), changed);
  await adapter.postExecute(call, { isError: false }, allow);
  assert.equal((await verifyDecision(root, decision.id)).outputs.verified, true);
  assert.deepEqual((await decisionTree(root)).nodes.map(n => n.id), [decision.id]);
});

test('auto compares paired values in the same file, ignoring unchanged markers and routine reformatting', () => {
  const ids = (path, before, after) => reviewEdits([{ path, before, after }]).map(s => s.id);
  assert.deepEqual(ids('config.yaml', 'allow_guests: false', 'allow_guests: true'), ['access']);
  assert.deepEqual(ids('settings.json', '{"timeoutMs":500}', '{"timeoutMs": 750}'), ['limit']);
  assert.deepEqual(ids('src/index.ts', 'export const maxRetries = 1', 'export const maxRetries = 3'), ['limit']);
  assert.deepEqual(ids('orders.sql', 'select count(id) where units >= 3', 'select max(id) where units > 3'),
    ['aggregation', 'filter']);
  assert.deepEqual(ids('orders.sql', 'select count(id) where units >= 3', 'SELECT COUNT( id ) WHERE units>=3'), []);
  assert.deepEqual(ids('clean.py', 's.dropna()', 's.interpolate()'), ['missing-data']);
  assert.deepEqual(ids('memo.txt', 'We expect growth.', 'We expect decline.'), ['outlook']);
  assert.deepEqual(ids('memo.md', '审阅前，预测为乐观。', '复核前，预测为乐观。'), []);
  assert.deepEqual(ids('settings.json', '{"visibility":"private"}', '{ "visibility": "private" }'), []);
  assert.deepEqual(ids('settings.json', '{"first":true}', '{"first":false}'), []);
  assert.deepEqual(ids('notes.md', '示例 avg(x)', '示例 sum(x)'), []);
  assert.deepEqual(reviewEdits([{ path, before: '乐观', after: '新标题' },
    { path: 'other.md', before: '旧标题', after: '悲观' }]), []);
});

test('only complete JSON files with exactly the same tokens may bypass a formatting pause', () => {
  for (const mode of ['critical', 'every']) {
    const review = (before, after, path = 'settings.json', decision) =>
      reviewEdits([{ path, before, after, existed: true }], { mode, decision });
    const before = '{"name":"one \\"two\\"","id":1}';
    const after = '{\n  "name": "one \\"two\\"", "id": 1\n}\n';
    assert.deepEqual(review(before, after), []);
    assert.ok(review(before, after.replace('one ', 'one')).length);
    assert.ok(review(before, after, 'settings.js').length);
    assert.ok(review(before, after, 'settings.json', { chosen: { changes: [{ from: 1, to: 2 }] } }).length);
    assert.ok(review('{"x":1,"x":2}', '{"x":2,"x":2}').length);
    assert.ok(review('{"x":1.0}', '{"x":1}').length);
    assert.ok(review('{"x":"a"}', '{"x":"\\u0061"}').length);
    assert.ok(review('{"x": 1,}', '{"x":1,}').length);
    assert.ok(review('{"x":1,"y":2}', '{"y":2,"x":1}').length);
  }
});

test('every blocks uncovered shell and write-shaped tools, leaving reads and proposals available', async t => {
  const { root, adapter, exec } = await create(t);
  for (const name of ['pwsh', 'bash', 'run_code', 'terminal_send', 'thirdparty_save']) {
    const call = exec(name, name === 'thirdparty_save' ? write(changed) : { command: 'example' });
    assert.equal((await adapter.preExecute(call, allow)).info.code, 'UNSUPPORTED_TOOL');
    assert.match(adapter.guard(call), /UNSUPPORTED_TOOL/);
  }
  for (const hook of [claudePreToolUse, codexPreToolUse]) {
    for (const tool_name of ['Bash', 'shell_command', 'thirdparty_save']) {
      const result = await hook(root, { hook_event_name: 'PreToolUse', tool_name,
        tool_input: tool_name === 'thirdparty_save' ? write(changed) : { command: 'example' } });
      assert.equal(result.code, 'UNSUPPORTED_TOOL');
    }
  }
  for (const name of ['read', 'beat_plan']) {
    assert.equal((await adapter.preExecute(exec(name, { file_path: path }), allow)).kind, 'allow');
  }
});

test('pending discussion names a report without gaining file authority or locking unrelated work', async t => {
  const { root, adapter, exec, claude, codex } = await create(t);
  const { decision } = await planDecision(root, proposal(true));
  assert.deepEqual(decision.paths, []);
  const input = { tool: 'write', path };
  assert.equal((await gateProject(root, input)).code, 'PENDING_DECISIONS');
  assert.equal(gateProjectSync(root, input).code, 'PENDING_DECISIONS');
  assert.equal((await adapter.preExecute(exec('write', write(changed)), allow)).info.code, 'PENDING_DECISIONS');
  for (const check of [claude, codex]) assert.equal((await check(changed)).code, 'PENDING_DECISIONS');
  await setParticipationMode(root, { mode: 'auto', expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
  assert.equal((await gateProject(root, input)).code, 'PENDING_DECISIONS');
  for (const file of ['other.md', 'myreport.md', 'report.md.bak']) {
    assert.equal((await gateProject(root, { tool: 'write', path: file })).allowed, true);
  }
});

test('critical holds an outcome reversal even with a valid grant and treats unknown impact conservatively', async t => {
  const { root } = await create(t, 'critical', '乐观展望');
  const result = await planDecision(root, proposal());
  const point = classifyDecisionPoint(result.decision);
  assert.equal(point.level, 'material');
  assert.match(point.reasons.join(' '), /结论.*人群/);
  assert.equal(result.automation.reason, 'MODE_CRITICAL');
  assert.equal(result.automation.applied, false);
  assert.equal(activeGrant(await readLedger(root), 'default').remaining, 5);
  assert.equal((await decisionTree(root)).nodes[0].status, 'proposed');
  const data = proposal();
  Object.assign(data.options[0], { label: '调整', action: '调整', outcomes: [] });
  Object.assign(data.options[0].changes[0], { key: 'setting', from: 'A', to: 'B' });
  assert.equal(classifyDecisionPoint(data).level, 'material');
  data.options[0].outcomes = ['永久保留'];
  assert.match(classifyDecisionPoint(data).reasons.join(' '), /回退/);
});

test('an existing approval covers the chosen edit only, even with an already prepared artifact', async t => {
  const { root, adapter, exec, claude, codex } = await create(t, 'every', '乐观展望');
  const { decision } = await planDecision(root, proposal());
  await answer(root, decision.id);
  for (const extra of ['默认开启公开访问', '个人投资者']) {
    const text = '悲观展望\n' + extra;
    assert.equal((await claude(text, true)).code, 'DECISION_REQUIRED');
    assert.equal((await codex(text)).code, 'DECISION_REQUIRED');
    for (const event of [exec('write', write(text)), exec('edit', edit('乐观展望', text)),
      exec('apply_patch', { input: patch('乐观展望', text) })]) {
      assert.equal((await adapter.preExecute(event, allow)).info.code, 'DECISION_REQUIRED');
      assert.match(adapter.guard(event), /DECISION_REQUIRED/);
    }
  }
  assert.equal((await readLedger(root)).artifacts.length, 0);
  await op(root, decision.id, 'prepare');
  const before = await readLedger(root);
  const unexpected = '悲观展望\n默认开启公开访问';
  assert.equal((await adapter.preExecute(exec('write', write(unexpected)), allow)).kind, 'deny');
  for (const check of [claude, codex]) {
    assert.equal((await check(unexpected)).code, 'DECISION_REQUIRED');
    assert.equal((await check('悲观展望')).block, false);
  }
  assert.deepEqual(await readLedger(root), before);
  const authorized = exec('write', write('悲观展望'));
  assert.equal((await adapter.preExecute(authorized, allow)).kind, 'allow');
  assert.equal(adapter.guard(authorized), undefined);
  await writeFile(join(root, path), '悲观展望');
  await adapter.postExecute(authorized, { isError: false }, allow);
  assert.equal((await verifyDecision(root, decision.id)).outputs.verified, true);
});

test('strict review preserves order, multiplicity, code whitespace and only recognizes chosen replacements', () => {
  const signals = (before, after, file = path, decision) => reviewEdits([{ before, after, path: file }], { mode: 'every', decision });
  assert.ok(signals('A\nB', 'B\nA').length);
  assert.ok(signals('A\nB', 'A\nB\nB').length);
  assert.ok(signals('x', '  x', 'a.py').length);
  assert.ok(signals('A B', 'AB').length);
  assert.ok(signals('x', undefined).length);
  assert.deepEqual(signals('隐私说明', '隐私说明。'), []);
  assert.deepEqual(signals('统计口径', '**统计口径**'), []);
  const decision = { chosen: { changes: [{ from: '默认开启同步', to: '默认关闭同步' }] } };
  assert.deepEqual(signals('默认开启同步', '默认关闭同步', path, decision), []);
  assert.ok(signals('默认开启同步', '默认关闭同步并公开访问', path, decision).length);
  const both = { chosen: { changes: [
    { from: '乐观情景', to: '悲观情景' }, { from: '机构投资者', to: '个人投资者' },
  ] } };
  assert.deepEqual(signals(original, changed, path, both), []);
  assert.ok(reviewEdits([{ path, before: original, after: changed }, { path, before: '', after: '增加附加限制' }],
    { mode: 'auto', decision: both }).length);
  assert.ok(signals(original, changed + '并开通转发', path, both).length);
  assert.ok(reviewEdits([{ path, before: original, after: changed + '\n附加' }],
    { mode: 'auto', decision: both }).length);
  assert.ok(signals('v10', 'v20', path, { chosen: { changes: [{ from: 1, to: 2 }] } }).length);
  assert.ok(signals('默认关闭公开访问', '默认开启公开访问', path,
    { chosen: { changes: [{ from: '关闭', to: '开启' }] } }).length);
});
