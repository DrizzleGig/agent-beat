import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewedTasks } from '../scripts/reviewed-tasks.js';
import { reviewEdits } from '../src/core/edit-review.js';
import { createSuggestions } from '../src/hosts/dsh/observation.js';

test('ignored retries stay quiet only for the same session, revision and exact observation', () => {
  const hints = createSuggestions(), session = { id: 'session' };
  const ledger = { project: { id: 'project' }, revision: 2 };
  const write = { scopeId: 'default', paths: ['a.md'], editHash: 'first' };
  const text = { scopeId: 'default', paths: [], quote: '按月计费', messageSeq: 7 };
  hints.add(session, ledger, [write, write, text, text]);
  const items = hints.list(session, ledger);
  assert.equal(items.length, 2);
  for (const item of items) hints.dismiss(session, ledger, item.id);
  hints.add(session, ledger, [write, text]);
  assert.deepEqual(hints.list(session, ledger), []);
  hints.add(session, ledger, [{ ...write, editHash: 'different' }, { ...text, messageSeq: 8 }]);
  assert.equal(hints.list(session, ledger).length, 2);
  ledger.revision++;
  hints.add(session, ledger, [write]);
  assert.equal(hints.list(session, ledger).length, 1);
});

test('dismissing a thirteenth observation preserves earlier fingerprints without expanding the list', () => {
  const hints = createSuggestions(), session = { id: 'session' };
  const ledger = { project: { id: 'project' }, revision: 2 };
  const batch = Array.from({ length: 13 }, (_, i) => ({
    scopeId: 'default', paths: ['a.md'], editHash: String(i),
  }));
  hints.add(session, ledger, batch);
  const first = hints.list(session, ledger);
  assert.equal(first.length, 12);
  for (const item of first) hints.dismiss(session, ledger, item.id);
  hints.add(session, ledger, batch);
  const [last] = hints.list(session, ledger);
  assert.equal(last.editHash, '12');
  hints.dismiss(session, ledger, last.id);
  hints.add(session, ledger, batch);
  assert.deepEqual(hints.list(session, ledger), []);
  const other = { id: 'other' };
  hints.add(other, ledger, batch);
  assert.equal(hints.list(other, ledger).length, 12);
  ledger.revision++;
  hints.add(session, ledger, batch);
  assert.equal(hints.list(session, ledger).length, 12);
});

test('reviewed task splits isolate groups, missing observations and actual repeat prompts', () => {
  const task = { id: 'one', split: 'calibration', domain: 'writing', consent: true,
    redacted: true, blindReview: true, choices: [{ id: 'a', ask: true, from: 'a', to: 'b' }] };
  const other = { ...task, id: 'two', split: 'holdout',
    choices: [{ ...task.choices[0], id: 'b', prompts: 3 }, { ...task.choices[0], id: 'c', prompts: 0 }] };
  const data = { version: 1, tasks: [task, other] };
  assert.equal(reviewedTasks(data, 'calibration').summary.repeated, null);
  assert.deepEqual(reviewedTasks(data, 'holdout').summary, {
    split: 'holdout', tasks: 1, choices: 2, observed: 2, prompts: 3, repeated: 2 });
  for (const ext of ['md', 'txt', 'js', 'ts', 'json', 'py', 'sql', 'csv', 'yaml']) {
    const valid = { ...other, choices: [{ ...other.choices[0], ext }] };
    assert.equal(reviewedTasks({ version: 1, tasks: [task, valid] }, 'holdout').samples[0].ext, ext);
  }
  for (const ext of ['bad', '', null, '../md', ['md']]) {
    const invalid = { ...other, choices: [{ ...other.choices[0], ext }] };
    for (const split of ['calibration', 'holdout']) {
      assert.throws(() => reviewedTasks({ version: 1, tasks: [task, invalid] }, split), /choice\.ext/);
    }
  }
  for (const bad of [{ id: task.id }, { blindReview: false }, { consent: false },
    { redacted: false }, { choices: task.choices }, { choices: [{ ...other.choices[0], prompts: -1 }] }]) {
    assert.throws(() => reviewedTasks({ version: 1, tasks: [task, { ...other, ...bad }] }, 'calibration'));
  }
});

test('paired population and invoice changes signal choices without disclosing prose', () => {
  for (const [before, after, id] of [['纳入所有用户', '仅纳入活跃用户', 'population'],
    ['每天逐单开票', '按季开票', 'invoicing'], ['all records', 'only valid records', 'population']]) {
    const signals = reviewEdits([{ path: 'a.txt', before, after }]);
    assert.ok(signals.some(s => s.id === id));
    assert.ok(!JSON.stringify(signals).includes(after));
  }
});

test('SQL aggregate formatting exception excludes additional clauses and decision-bound changes', () => {
  const before = 'select sum(Amount) from Orders;';
  const check = (after, options = {}) => reviewEdits([{ path: 'a.sql', before, after, existed: true }],
    { mode: 'every', ...options });
  const formatted = 'SELECT SUM( Amount ) FROM Orders;';
  assert.deepEqual(check(formatted), []);
  for (const s of ['amount', 'Amount, cost', 'DISTINCT Amount', '/*hint*/ Amount']) {
    assert.ok(check(formatted.replace('Amount', s)).length);
  }
  for (const s of ['orders;', 'Orders; SELECT 1', 'Orders WHERE id=1;', 'Orders']) {
    assert.ok(check(formatted.replace('Orders;', s)).length);
  }
  assert.ok(check(formatted, { decision: { chosen: { changes: [{ from: 'SUM', to: 'AVG' }] } } }).length);
});
