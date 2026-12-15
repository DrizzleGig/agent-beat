import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactOperation } from '../src/core/artifacts.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { readLedger } from '../src/core/ledger.js';
import {
  buildWorkbenchSnapshot, registerWorkbench, WORKBENCH_CHANNEL,
} from '../src/hosts/dsh/workbench.js';
import { after, choose, setup } from '../scripts/fixture.js';

test('workbench snapshot exposes a safe decision tree, details, counts and auto state', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const ledger = await readLedger(root);
  const before = buildWorkbenchSnapshot(ledger, { scopeId: 'default' });
  assert.equal(before.revision, ledger.revision);
  assert.equal(before.scopeId, 'default');
  assert.equal(before.auto.active, false);
  const decision = before.decisions.find(item => item.id === id);
  assert.equal(decision.options.length, 2);
  assert.ok(decision.evidence.length >= 1);
  assert.ok(decision.chosen);
  assert.ok(!JSON.stringify(before).includes(root));

  const grant = await authorizeAuto(root, {
    scopeId: 'default', kind: 'architecture', paths: ['接口.txt'],
    entity: 'api', key: 'version', expectedRevision: ledger.revision,
  }, async () => true);
  assert.equal(grant.granted, true);
  const after = buildWorkbenchSnapshot(await readLedger(root), { scopeId: 'default' });
  assert.equal(after.auto.active, true);
  assert.equal(after.auto.remaining, 5);
  assert.equal(after.auto.kind, 'architecture');
});

test('workbench RPC is owner-only and serves snapshot plus fork impact preview', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const operationId = `op-${id}`;
  await artifactOperation(root, { id, operationId, phase: 'prepare' });
  await writeFile(join(root, '接口.txt'), after);
  await artifactOperation(root, { id, operationId, phase: 'record' });
  let handler;
  const fakeCtx = {
    get(name) {
      if (name === 'agents') return { get: sessionId => sessionId === 'session-1' ? {} : undefined };
      if (name === 'connection') return { rpc: { handle(channel, fn) { handler = { channel, fn }; } } };
      return undefined;
    },
    inject(_deps, callback) { callback(fakeCtx); },
  };
  registerWorkbench(fakeCtx, { projectForAgent: () => ({ root, cwd: root }), scopeId: 'default' });
  assert.equal(handler.channel, WORKBENCH_CHANNEL);
  const signal = new AbortController().signal;
  const owner = { principal: { kind: 'owner' } };
  const denied = await handler.fn('snapshot', { sessionId: 'session-1' }, signal, { principal: { kind: 'guest' } });
  assert.equal(denied.ok, false);
  assert.match(denied.error.code, /forbidden/);

  const snapshot = await handler.fn('snapshot', { sessionId: 'session-1' }, signal, owner);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.value.initialized, true);
  assert.ok(snapshot.value.decisions.some(item => item.id === id));
  const snapshotDecision = snapshot.value.decisions.find(item => item.id === id);
  assert.equal(snapshotDecision.artifactStatus, 'recorded');
  assert.equal(snapshotDecision.files[0].path, '接口.txt');
  assert.ok(snapshotDecision.files[0].before.hash);
  assert.ok(snapshotDecision.files[0].after.hash);

  const preview = await handler.fn('preview', { sessionId: 'session-1', decisionId: id }, signal, owner);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.value.previewOnly, true);
  assert.equal(preview.value.decisionId, id);
  assert.ok(Array.isArray(preview.value.files));
});

test('the DSH manifest declares the client half of the workbench', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./client'], './src/hosts/dsh/client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  const client = await readFile(fileURLToPath(new URL('../src/hosts/dsh/client.js', import.meta.url)), 'utf8');
  assert.match(client, /sidebarRightTabs/);
  assert.match(client, /sidebar\.right\.pane\.tab/);
  assert.match(client, /guide:/);
  assert.doesNotMatch(client, /conversation\.session\.header\.utilities/);
  assert.match(client, /搜索问题、选项或编号/);
  assert.match(client, /全部文件/);
  assert.match(client, /当时采用/);
  assert.match(client, /查看改选影响/);
  assert.match(client, /文件与依据/);
});
