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
  await wait(() => find('查看改选影响'));
  assert.equal(writes, 1);
  assert.equal((await readLedger(a)).decisions[0].status, 'proposed');
  assert.equal((await readLedger(b)).decisions[0].chosen.optionId, 'a');
  assert.equal(ui.root.findAllByProps({ className: 'ab-option ab-option-chosen' }).length, 1);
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
    question: '如何去重？', baseline: '保留明细', alternative: '按用户' });
  assert.equal((await submit(ignore)).ok, false);
  assert.equal((await submit(use)).ok, true);
  const pending = await get();
  assert.deepEqual(pending.suggestions, [other]);
  assert.equal(pending.decisions[0].evidence[0].quote, use.quote);
  assert.equal((await dismiss(other.id)).ok, false);
  assert.equal((await rpc('confirm-option', { ...stamp(pending), optionId: 'change' })).ok, true);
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
