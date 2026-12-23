import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { setTimeout as delay } from 'node:timers/promises';
import { registerWorkbench } from '../src/hosts/dsh/workbench.js';
import { mutateLedger, readLedger } from '../src/core/ledger.js';
import { planDecision } from '../src/core/decisions.js';
import { setup } from '../scripts/fixture.js';

const proposal = {
  title: '汇总', question: '如何汇总订单？', kind: 'content',
  evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }], paths: ['接口.txt'],
  options: [
    { id: 'a', label: '处理', action: '按订单去重', recommended: true, recommendationReason: '避免重复',
      costs: ['重新统计'], risks: ['可能遗漏'], outcomes: ['总额下降'], informationGain: ['独立订单数'],
      obligations: [{ text: '复核', due: '明天' }],
      changes: [{ entity: 'sale', key: 'unique', from: false, to: true, evidenceId: 'doc' }] },
    { id: 'b', label: '处理', action: '不变', statusQuo: true, noChangeReason: '保留明细' },
  ],
};
const owner = { principal: { kind: 'owner' } };
function host(agents, suggestions) {
  let handle;
  const ctx = { agents, connection: { rpc: { handle(_, fn) { handle = fn; } } },
    inject(keys, fn) { assert.deepEqual(keys, ['connection', 'webServer']); fn(ctx); } };
  registerWorkbench(ctx, { projectForAgent: agent => agent, suggestions });
  return (method, input, signal) => handle(method, input, signal, owner);
}
const stamp = v => ({ sessionId: v.sessionId, scopeId: v.scopeId,
  snapshotKey: v.snapshotKey, expectedRevision: v.revision, decisionId: v.decisions[0]?.id });
const session = (id, root) => ({ session: { id }, root });

test('DSH captures a task on the selected plan and checks the snapshot again on each transition', async t => {
  const root = await setup(t);
  const rpc = host(new Map([['A', session('A', root)], ['B', session('B', root)]]));
  const get = async () => (await rpc('snapshot', { sessionId: 'A' })).value;
  const form = { ...stamp(await get()), paths: [], question: '如何统计？',
    baseline: '按笔数', alternative: '按人数', quote: '每个人只算一次', due: '明天' };
  assert.equal((await rpc('capture', form)).ok, false);
  assert.equal((await rpc('capture', { ...form, todo: '抽查样本' })).ok, true);
  assert.equal((await get()).decisions[0].tasks.length, 0);
  assert.equal((await rpc('confirm-option', { ...stamp(await get()), optionId: 'change' })).ok, true);
  const current = await get();
  const task = current.decisions[0].tasks[0];
  assert.deepEqual([task.text, task.due, task.status], ['抽查样本', '明天', 'open']);
  const data = { ...stamp(current), obligationId: task.id, action: 'done' };
  assert.equal((await rpc('task', { ...data, sessionId: 'B' })).ok, false);
  assert.equal((await rpc('task', { ...data, obligationId: 'unknown' })).ok, false);
  assert.equal((await rpc('task', data)).value.status, 'done');
  assert.equal((await rpc('task', data)).ok, false);
  const after = await get();
  assert.equal(after.decisions[0].obligations.length, 0);
  assert.equal((await rpc('task', { ...data, ...stamp(after), action: 'reopen' })).value.status, 'open');
  const waive = { ...data, ...stamp(await get()), action: 'waive' };
  assert.equal((await rpc('task', waive)).ok, false);
  assert.equal((await rpc('task', { ...waive, reason: '已并入验收' })).value.status, 'waived');
  assert.equal((await get()).decisions[0].tasks[0].history.at(-1).reason, '已并入验收');
});

test('a confirm cannot cross project, session, scope or version even with identical ids and revisions', async t => {
  const a = await setup(t), b = await setup(t);
  for (const root of [a, b]) await planDecision(root, proposal);
  const agents = new Map([['A', session('A', a)], ['B', session('B', b)], ['C', session('C', a)]]);
  const call = host(agents);
  const original = await readLedger(a);
  const old = await call('snapshot', { sessionId: 'A' });
  const data = { ...stamp(old.value), optionId: 'b' };
  for (const patch of [{ sessionId: 'B' }, { sessionId: 'C' }, { sessionId: 'missing' },
    { snapshotKey: '' }, { scopeId: 'ghost' }, { optionId: 'fake' }, { expectedRevision: 99 }]) {
    assert.equal((await call('confirm-option', { ...data, ...patch })).ok, false);
  }
  assert.equal((await call('snapshot', { sessionId: 'A', scopeId: 'ghost' })).ok, false);
  assert.deepEqual(await readLedger(a), original);
  agents.set('A', session('A', b));
  for (const method of ['confirm-option', 'set-participation', 'cancel', 'save-custom']) {
    assert.equal((await call(method, { ...data, mode: 'every' })).ok, false);
  }
  assert.equal((await readLedger(b)).revision, original.revision);
  agents.set('A', session('A', a));
  await writeFile(join(a, 'contract.md'), '外部编辑');
  assert.equal((await call('confirm-option', data)).ok, false);
  assert.deepEqual(await readLedger(a), original);
});

test('scoped snapshots hide other decisions and protect a pending custom answer', async t => {
  const root = await setup(t);
  await mutateLedger(root, l => l.scopes.push({ id: 'other', status: 'active' }));
  await planDecision(root, proposal);
  const call = host(new Map([['A', session('A', root)]]));
  const get = async () => (await call('snapshot', { sessionId: 'A', scopeId: 'other' })).value;
  const initial = await get();
  assert.equal(initial.counts.decisions, 0);
  assert.equal((await call('capture', { ...stamp(initial), question: '向谁介绍？', baseline: '读者',
    alternative: '编辑', paths: [], quote: '先确认受众' })).ok, true);
  const fresh = await get();
  assert.equal(fresh.counts.openDecisions, 1);
  const change = { ...fresh.decisions[0].options[0].changes[0], to: '作者' };
  const custom = await call('save-custom', { ...stamp(fresh), customText: '给作者', changes: [change] });
  assert.equal(custom.value.status, 'answered');
  const draft = await get();
  assert.equal(draft.decisions[0].draft.changesOrigin, 'author');
  assert.equal((await call('confirm-option', { ...stamp(draft), optionId: 'keep' })).ok, false);
  assert.equal((await call('confirm-draft', stamp(draft))).value.status, 'committed');
  const committed = await get();
  assert.equal(committed.decisions[0].chosen.customText, '给作者');
  assert.equal(committed.counts.activeFacts, 1);
  assert.equal((await call('snapshot', { sessionId: 'A' })).value.counts.activeFacts, 0);
  const view = (await call('preview', stamp(committed))).value;
  assert.ok(view.nativeUnavailable);
  const branch = { ...stamp(committed), target: 'local', confirmation: 'revert ' + view.decisionId, planHash: view.planHash };
  assert.equal((await call('branch', { ...branch, target: 'native' })).ok, false);
  assert.equal((await call('branch', { ...branch, planHash: 'bad' })).ok, false);
  const fork = await call('branch', branch);
  assert.ok(fork.ok, JSON.stringify(fork));
  const next = await get();
  assert.equal(next.decisions[1].forkedFrom, view.decisionId);
  assert.equal(next.decisions[1].originalChoice.customText, '给作者');
  assert.equal(next.decisions[1].handoff.waiting, true);
  assert.equal(next.decisions[0].handoff.to, 'history');
});

async function loadClient(call) {
  let Workbench;
  const source = await readFile(new URL('../src/hosts/dsh/client.js', import.meta.url), 'utf8');
  const window = { __ModuleLoader__: { load({ factory }) {
    const bundle = factory(key => { assert.equal(key, 'react'); return React; });
    bundle.apply({ get: () => ({ rpc: { call: (_, ...args) => call(...args) } }),
      effect: fn => fn(), sidebarRightTabs: { register() {} },
      slots: { inject: (_, fn) => fn(), register(_, component) { Workbench = component; } } });
  } } };
  Function('window', source)(window);
  return id => React.createElement(Workbench, { sessionId: id });
}

test('rendered client discards confirmations on navigation, shows the real choice and submits once', async t => {
  const a = await setup(t), b = await setup(t);
  await writeFile(join(b, '接口.txt'), 'unique=false');
  for (const root of [a, b]) await planDecision(root, proposal);
  const rpc = host(new Map([['A', session('A', a)], ['B', session('B', b)]]));
  let writes = 0;
  const client = await loadClient((method, ...args) => {
    if (method === 'confirm-option') writes++;
    return rpc(method, ...args);
  });
  let ui;
  await act(async () => { ui = Renderer.create(client('A')); });
  t.after(() => ui.unmount());
  const buttons = () => ui.root.findAllByType('button');
  const find = label => buttons().find(b => b.children[0] === label || b.props['aria-label'] === label);
  const wait = async predicate => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await act(async () => { await delay(30); });
    }
    assert.fail('UI did not settle: ' + JSON.stringify(ui.toJSON()).slice(-600));
  };
  const choose = '选择 a · 处理';
  await wait(() => find(choose));
  const content = JSON.stringify(ui.toJSON());
  for (const s of ['复核', '明天', '总额下降', '预计影响', '可能遗漏', '重新统计', '独立订单数']) assert.ok(content.includes(s), s);
  act(() => find(choose).props.onClick());
  const stale = find('选择并确认').props.onClick;
  await act(async () => ui.update(client('B')));
  await wait(() => find(choose));
  assert.equal(find('选择并确认'), undefined);
  act(() => stale());
  assert.equal(writes, 0);
  act(() => find(choose).props.onClick());
  act(() => ui.root.findByProps({ 'aria-label': '搜索问题、选项或编号' }).props.onChange({ target: { value: 'sale.unique' } }));
  assert.equal(find('选择并确认'), undefined);
  act(() => find(choose).props.onClick());
  const confirm = find('选择并确认').props.onClick;
  act(() => { confirm(); confirm(); });
  await wait(() => JSON.stringify(ui.toJSON()).includes('选择已记录，文件待执行'));
  assert.equal(find('查看改选影响'), undefined);
  assert.equal(writes, 1);
  assert.equal((await readLedger(a)).decisions[0].status, 'proposed');
  assert.equal((await readLedger(b)).decisions[0].chosen.optionId, 'a');
  assert.equal(ui.root.findAllByProps({ className: 'ab-option ab-option-chosen' }).length, 1);
  assert.equal(await readFile(join(b, '接口.txt'), 'utf8'), 'unique=false');
  const { op } = await import('../scripts/fixture.js');
  const { id } = (await readLedger(b)).decisions[0];
  await op(b, id, 'prepare');
  await writeFile(join(b, '接口.txt'), 'unique=true');
  await op(b, id, 'record');
  await act(async () => { find('刷新').props.onClick(); });
  await wait(() => find('查看改选影响'));
  assert.equal(writes, 1);
});

test('reviewing one suggestion preserves the others without mixing scopes or consuming stale ids', async t => {
  const { createSuggestions } = await import('../src/hosts/dsh/observation.js');
  const root = await setup(t);
  await mutateLedger(root, l => l.scopes.push({ id: 'other', status: 'active' }));
  const ledger = await readLedger(root);
  const agent = session('A', root);
  const hints = createSuggestions();
  const rpc = host(new Map([['A', agent]]), hints);
  const get = async (scopeId = 'default') => (await rpc('snapshot', { sessionId: 'A', scopeId })).value;
  const initial = await get();
  const add = (quote, messageSeq) => hints.add(agent.session, ledger, [
    { scopeId: 'default', paths: [], signals: [{ label: '指标' }], messageSeq, quote },
  ]);
  add('按订单', 2);
  add('按用户', 3);
  add('按天', 4);
  const v = await get();
  assert.equal(v.suggestions.length, 3);
  assert.equal((await get('other')).suggestions.length, 0);
  assert.notEqual(initial.noticeKey, v.noticeKey);
  const [ignore, use, other] = v.suggestions;
  const dismiss = suggestionId => rpc('dismiss-suggestion', { ...stamp(v), suggestionId });
  assert.equal((await dismiss(ignore.id)).ok, true);
  assert.equal((await dismiss(ignore.id)).ok, false);
  assert.deepEqual(await readLedger(root), ledger);
  const submit = hint => rpc('capture', { ...stamp(v), suggestionId: hint.id, quote: hint.quote, paths: [],
    question: '如何去重？', baseline: '保留明细', alternative: '按用户', todo: '抽查明细' });
  assert.equal((await submit(ignore)).ok, false);
  assert.equal((await submit(use)).ok, true);
  const pending = await get();
  assert.deepEqual(pending.suggestions, [other]);
  assert.equal(pending.decisions[0].evidence[0].quote, use.quote);
  assert.equal((await dismiss(other.id)).ok, false);
  assert.equal((await rpc('confirm-option', { ...stamp(pending), optionId: 'change' })).ok, true);
  const committed = await get();
  assert.deepEqual(committed.suggestions, [other]);
  assert.equal((await rpc('task', { ...stamp(committed), obligationId: committed.decisions[0].tasks[0].id,
    action: 'done' })).ok, true);
  const after = await get();
  assert.deepEqual(after.suggestions, [other]);
  assert.equal(after.counts.openDecisions, 0);
  assert.equal((await rpc('capture', { ...stamp(after), suggestionId: other.id, quote: other.quote,
    question: '另一个问题', baseline: '全部', alternative: '去重', paths: [] })).ok, true);
  assert.deepEqual((await get()).suggestions, []);
  assert.deepEqual((await readLedger(root)).decisions.map(d => d.evidence[0].quote), [use.quote, other.quote]);
});


test('a folded or filtered fork stays reachable, preserving input but never an old confirmation', async t => {
  const root = await setup(t);
  const rpc = host(new Map([['A', session('A', root)]]));
  const get = async () => (await rpc('snapshot', { sessionId: 'A' })).value;
  await rpc('capture', { ...stamp(await get()), paths: [], question: '要采用哪种口径？',
    baseline: '按笔数', alternative: '按人数', quote: '每个人只算一次' });
  await rpc('confirm-option', { ...stamp(await get()), optionId: 'change' });
  const recorded = await get();
  const preview = (await rpc('preview', stamp(recorded))).value;
  const forked = await rpc('branch', { ...stamp(recorded), target: 'local',
    confirmation: 'revert ' + preview.decisionId, planHash: preview.planHash });
  assert.equal(forked.ok, true);
  const model = await get();
  const [old, fork] = model.decisions;
  assert.equal(fork.forkedFrom, old.id);
  const calls = [];
  const build = await loadClient(async method => {
    calls.push(method);
    return { ok: true, value: model };
  });
  let ui;
  await act(async () => { ui = Renderer.create(build('A')); });
  t.after(() => ui.unmount());
  const buttons = () => ui.root.findAllByType('button');
  const find = label => buttons().find(b => b.props['aria-label'] === label || b.children.includes(label));
  const press = label => act(() => find(label).props.onClick());
  const input = (label, value) => act(() => ui.root.findByProps({ 'aria-label': label }).props.onChange({ target: { value } }));
  const current = () => buttons().find(b => b.props.className?.startsWith('ab-node ') && b.props['aria-pressed']);
  const jump = '交给你决定，前往 ' + fork.title;
  const option = '选择 change · 按人数';
  assert.equal(current().props.title, fork.id + ' · ' + fork.question);
  input('自定义原文', '按活跃账号');
  input('目标值', '账号');
  press(option);
  const previousConfirm = find('选择并确认').props.onClick;
  press('收起分支 ' + old.id);
  assert.ok(current().props.title.startsWith(old.id));
  assert.equal(find('选择并确认'), undefined);
  press('历史');
  input('搜索问题、选项或编号', '无此结果');
  assert.equal(current(), undefined);
  press(jump);
  assert.ok(current().props.title.startsWith(fork.id));
  assert.ok(find('收起分支 ' + old.id));
  assert.equal(ui.root.findByProps({ 'aria-label': '自定义原文' }).props.value, '按活跃账号');
  assert.equal(ui.root.findByProps({ 'aria-label': '目标值' }).props.value, '账号');
  assert.equal(find('选择并确认'), undefined);
  act(() => previousConfirm());
  assert.deepEqual(calls, ['snapshot']);

  press(option);
  const first = find('选择并确认').props.onClick;
  press('选择 keep · 按笔数');
  assert.equal(find(option).props['aria-pressed'], false);
  act(() => first());
  press('结果与依据');
  assert.equal(find('选择并确认'), undefined);
  press('选择方案');
  assert.equal(ui.root.findByProps({ 'aria-label': '目标值' }).props.value, '账号');
  act(() => current().props.onKeyDown({ key: 'ArrowUp', preventDefault() {} }));
  assert.ok(current().props.title.startsWith(old.id));
  press('下一个决策');
  assert.ok(current().props.title.startsWith(fork.id));
  press(option);
  act(() => ui.root.findByProps({ 'aria-label': '决策详情' }).props.onKeyDown({ key: 'Escape', stopPropagation() {} }));
  assert.equal(find('选择并确认'), undefined);
  assert.deepEqual(calls, ['snapshot']);
  await act(async () => { find('刷新').props.onClick(); });
  assert.equal(ui.root.findByProps({ 'aria-label': '自定义原文' }).props.value, '');
  assert.deepEqual(calls, ['snapshot', 'snapshot']);
  assert.equal((await readLedger(root)).revision, model.revision);
});

test('workbench shows the next step target, a pending receipt and an external change in a different file', async t => {
  const { answer, op } = await import('../scripts/fixture.js');
  const { enableSteps, first, multiPlan, original, outline, path, setting } = await import('../scripts/step-fixture.js');
  const root = await setup(t);
  await enableSteps(root, { multiSteps: true });
  await writeFile(join(root, path), original);
  await writeFile(join(root, outline), setting);
  const { decision: { id } } = await planDecision(root, multiPlan);
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  await writeFile(join(root, path), first);
  const call = host(new Map([['A', session('A', root)]]));
  const client = await loadClient(call);
  const details = async () => {
    let ui;
    await act(async () => { ui = Renderer.create(client('A')); });
    try {
      const button = label => ui.root.findAllByType('button').find(b => b.children.includes(label));
      for (let i = 0; i < 100 && !button('结果与依据'); i++) await act(async () => { await delay(30); });
      act(() => button('结果与依据').props.onClick());
      return JSON.stringify(ui.toJSON());
    } finally {
      act(() => ui.unmount());
    }
  };
  const receipt = await details();
  assert.match(receipt, /待登记.*scene\.season.*report\.md.*未执行.*scene\.place.*outline\.md/);
  assert.match(receipt, /agent-beat artifact --id d-0001 --operation op-d-0001 --phase record --expected-revision \d+/);
  assert.doesNotMatch(receipt, /查看改选影响/);
  await op(root, id, 'record');
  assert.match(await details(), /下一步.*scene\.place.*outline\.md/);
  await writeFile(join(root, path), first + '作者补充');
  const content = await details();
  assert.match(content, /核对外部修改。.*report\.md/);
  assert.doesNotMatch(content, /作者补充|agent-beat artifact|查看改选影响/);
});

test('workbench line search follows a retained field and drops the hit on conflicting workspace text', async t => {
  const { choose } = await import('../scripts/fixture.js');
  const { saveOutput } = await import('../scripts/route-fixture.js');
  const root = await setup(t);
  const path = 'report.txt';
  await writeFile(join(root, path), '开头\nv1\n');
  const id = await choose(root, { paths: [path] });
  await saveOutput(root, id, { [path]: '开头\nv2\n' });
  const later = await choose(root, { paths: [path], key: 'preface' });
  await saveOutput(root, later, { [path]: '前言\n开头\nv2\n' });
  const rpc = host(new Map([['A', session('A', root)]]));
  for (const drift of [false, true]) {
    if (drift) await writeFile(join(root, path), '作者补充\n前言\n开头\nv2\n');
    const model = await rpc('snapshot', { sessionId: 'A' });
    const build = await loadClient(async () => model);
    let ui;
    await act(async () => { ui = Renderer.create(build('A')); });
    try {
      const search = value => act(() => ui.root.findByProps({ 'aria-label': '搜索问题、选项或编号' }).props.onChange({ target: { value } }));
      const hit = () => ui.root.findAllByType('button').some(b => b.props.title?.startsWith(id + ' ·'));
      search('report.txt:2');
      assert.equal(hit(), false);
      search('report.txt:3');
      assert.equal(hit(), !drift);
      if (!drift) assert.match(JSON.stringify(ui.toJSON()), /旧版第 2 行 → 当前第 3 行/);
    } finally {
      act(() => ui.unmount());
    }
  }
});

test('the workbench serves route text on demand only for the bound fork, session and revision', async t => {
  const { exampleRoutes } = await import('../scripts/route-fixture.js');
  const root = await setup(t);
  const { right, appendix, after } = await exampleRoutes(root);
  const call = host(new Map([['A', session('A', root)], ['B', session('B', root)]]));
  const snapshot = async () => (await call('snapshot', { sessionId: 'A' })).value;
  const view = await snapshot();
  const request = { ...stamp(view), decisionId: right, route: true };
  assert.doesNotMatch(JSON.stringify(view), /改选终稿|原路线终稿|改选附录/);
  for (const change of [{ sessionId: 'B' }, { expectedRevision: 0 }, { decisionId: after }, { route: 1 }]) {
    assert.equal((await call('compare', { ...request, ...change })).ok, false);
  }
  const result = await call('compare', request);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.route.rightIds, [right, after, appendix]);
  assert.match(JSON.stringify(result), /改选终稿/);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /改选终稿|原路线终稿|改选附录/);
  assert.equal((await readLedger(root)).revision, view.revision);
});

test('workbench renders later registrations and still identifies an externally changed sibling', async t => {
  const { pair, choose, op } = await import('../scripts/fixture.js');
  const { root, id } = await pair(t);
  const next = await choose(root, { from: 2, to: 3 });
  await op(root, next, 'prepare');
  await writeFile(join(root, '接口.txt'), 'v3');
  await op(root, next, 'record');
  const call = host(new Map([['A', session('A', root)]]));
  const client = await loadClient(call);
  const details = async () => {
    const { value } = await call('snapshot', { sessionId: 'A' });
    const v = value.decisions.find(d => d.id === id).verification;
    assert.equal(v.problem, 'ARTIFACT_DRIFT');
    assert.equal(v.verified, false);
    let ui;
    await act(async () => { ui = Renderer.create(client('A')); });
    try {
      const button = fn => ui.root.findAllByType('button').find(fn);
      const node = () => button(b => b.props.title?.startsWith(id + ' ·'));
      for (let i = 0; i < 100 && !node(); i++) await act(async () => { await delay(30); });
      act(() => node().props.onClick());
      act(() => button(b => b.children.includes('查看核验详情')).props.onClick());
      return JSON.stringify(ui.toJSON());
    } finally {
      act(() => ui.unmount());
    }
  };
  const clean = await details();
  assert.match(clean, /文件已有后续登记/);
  assert.match(clean, /工作区与最新登记一致/);
  assert.doesNotMatch(clean, /文件已变化|请先核对后续修改|ARTIFACT_DRIFT/);
  await writeFile(join(root, 'new.md'), 'external');
  const mixed = await details();
  assert.match(mixed, /文件已变化/);
  assert.match(mixed, /请核对工作区文件　new\.md/);
  assert.match(mixed, /工作区与最新登记一致/);
});

test('workbench separates registration, failed assertions, current verification and later drift', async t => {
  const { choose, op } = await import('../scripts/fixture.js');
  const { buildWorkbenchSnapshot } = await import('../src/hosts/dsh/workbench.js');
  const agents = new Map(), call = host(agents);
  const checks = [{ id: 'shape', kind: 'test', test: 'json-equals', path: 'a.json', keys: ['v'], expected: 2 }];
  const snapshot = async sessionId => (await call('snapshot', { sessionId })).value.decisions[0];
  for (const name of ['failed', 'passed', 'none']) {
    const root = await setup(t);
    agents.set(name, session(name, root));
    const id = await choose(root, { paths: ['a.json'] });
    await op(root, id, 'prepare', { checks: name === 'none' ? [] : checks });
    await writeFile(join(root, 'a.json'), name === 'failed' ? '{"v":"2"}' : '{"v":2}');
    await op(root, id, 'record');
    const ledger = await readLedger(root);
    const saved = buildWorkbenchSnapshot(ledger).decisions[0];
    const current = await snapshot(name);
    assert.equal(current.artifactStatus, 'recorded');
    assert.equal(saved.verification.verified, false);
    assert.equal(current.verification.checkCount, name === 'none' ? 0 : 1);
    if (name === 'failed') {
      assert.equal(saved.verification.status, 'check-failed');
      assert.equal(current.verification.problem, 'CHECK_FAILED');
      assert.equal(current.verification.failures[0].id, 'shape');
      assert.equal(current.verification.failures[0].code, 'EVIDENCE_STALE');
      assert.ok(!JSON.stringify(current.verification).includes('expected'));
      const client = await loadClient(call);
      let ui;
      await act(async () => { ui = Renderer.create(client(name)); });
      try {
        const details = () => ui.root.findAllByType('button').find(b => b.children.includes('查看核验详情'));
        for (let i = 0; i < 100 && !details(); i++) await act(async () => { await delay(30); });
        assert.ok(details());
        act(() => details().props.onClick());
        const content = JSON.stringify(ui.toJSON());
        for (const s of ['产物检查失败', '文件记录 · 已登记', 'shape', 'JSON 格式', 'EVIDENCE_STALE']) assert.ok(content.includes(s), s);
      } finally {
        act(() => ui.unmount());
      }
    } else {
      assert.equal(saved.verification.status, 'unchecked');
      assert.equal(current.verification.verified, true);
      await writeFile(join(root, 'a.json'), '{"v":3}');
      const drift = await snapshot(name);
      assert.equal(drift.verification.status, 'drift');
      assert.equal(drift.verification.problem, 'ARTIFACT_DRIFT');
    }
    assert.deepEqual(await readLedger(root), ledger);
  }
});
