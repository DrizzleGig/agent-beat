import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeAuto } from '../src/core/delegations.js';
import { readLedger } from '../src/core/ledger.js';
import { handleDshCommand } from '../src/hosts/dsh/command.js';
import { choose, setup } from '../scripts/fixture.js';

test('DSH /agent-beat tree renders the decision list and automatic-mode state', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const ledger = await readLedger(root);
  const title = ledger.decisions.find(decision => decision.id === id).title;
  const run = rawInput => handleDshCommand({}, () => ({ root }), {
    rawInput, agent: {},
  }, { scopeId: 'default' });

  const before = await run('tree');
  assert.equal(before.kind, 'success');
  assert.match(before.text, /agent-beat 决策树/);
  assert.ok(before.text.includes(id));
  assert.ok(before.text.includes(title));
  assert.match(before.text, /自动模式：未开启/);

  const granted = await authorizeAuto(root, {
    scopeId: 'default', kind: 'architecture', paths: ['接口.txt'],
    entity: 'api', key: 'version', expectedRevision: ledger.revision,
  }, async () => true);
  assert.equal(granted.granted, true);
  const after = await run('tree');
  assert.equal(after.kind, 'success');
  assert.match(after.text, /自动模式：开启/);
  assert.match(after.text, /剩余 5 次/);
});
