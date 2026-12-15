import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerPath, readLedger } from '../src/core/index.js';
import { mutateLedger } from '../src/core/ledger.js';
import { setup } from '../scripts/fixture.js';
import {
  MCP_BIN, attemptConnect, callTool, runCli, startServer, waitForExit,
} from '../scripts/mcp-fixture.js';

const TOOLS = ['beat_status', 'beat_list', 'beat_compile', 'beat_gate', 'beat_plan', 'beat_next',
  'beat_decide', 'beat_artifact', 'beat_verify', 'beat_revert'];

const OPTIONS = [
  { id: 'a', label: '切换到 v2', action: '修改接口并补迁移说明', recommended: true,
    recommendationReason: '客户端需要 v2',
    changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }], obligations: ['补迁移说明'] },
  { id: 'b', label: '保留 v1', action: '暂缓迁移', statusQuo: true, noChangeReason: '兼容旧客户端' },
];
const EVIDENCE = [{ id: 'doc', kind: 'file', path: 'contract.md' }];

test('official client lists the tools and calls beat_status over stdio without leaking the root', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  const listed = await server.client.listTools();
  assert.deepEqual(listed.tools.map(tool => tool.name).sort(), [...TOOLS].sort());
  const statusTool = listed.tools.find(tool => tool.name === 'beat_status');
  assert.ok(statusTool.inputSchema.properties.scopeId);
  assert.equal('root' in statusTool.inputSchema.properties, false);
  const planTool = listed.tools.find(tool => tool.name === 'beat_plan');
  assert.ok(planTool.inputSchema.required.includes('expectedRevision'));
  const revertTool = listed.tools.find(tool => tool.name === 'beat_revert');
  assert.equal('apply' in revertTool.inputSchema.properties, false);
  assert.equal('confirm' in revertTool.inputSchema.properties, false);

  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.isError, false);
  assert.equal(status.json.ok, true);
  assert.equal(status.json.revision, 0);
  assert.equal(status.json.scope.id, 'default');
  assert.equal(status.json.scope.counts.pending, 0);
  assert.deepEqual(status.json.project.counts, { decisions: 0, committed: 0, facts: 0, obligations: 0 });
  assert.equal(status.text.includes(root), false);
  assert.equal('root' in status.json, false);
  assert.equal('root' in status.json.project, false);
  assert.equal(status.json.project.name, root.split(/[\\/]/).at(-1));
  assert.equal(server.stderr().includes(root), false);

  const invalidScope = await callTool(server.client, 'beat_status', { scopeId: 'missing' });
  assert.equal(invalidScope.isError, true);
  assert.equal(invalidScope.json.ok, false);
  assert.equal(invalidScope.json.error.code, 'NO_ACTIVE_SCOPE');
  assert.equal(invalidScope.json.revision, 0);

  const pid = server.pid;
  await server.close();
  assert.equal(await waitForExit(pid), true, 'closing the client must end the stdio server process');
  assert.equal(await waitForExit(pid, 200), true);

  const again = await startServer(t, root);
  const reconnected = await callTool(again.client, 'beat_status');
  assert.equal(reconnected.json.revision, 0);
});

test('a modern client negotiates server/discover and still calls the same tools', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const modern = await startServer(t, root, { clientOptions: { versionNegotiation: { mode: 'auto' } } });
  assert.match(modern.client.getNegotiatedProtocolVersion(), /^2026-/);
  assert.ok(modern.client.getDiscoverResult());
  const listed = await modern.client.listTools();
  assert.equal(listed.tools.length, TOOLS.length);
  const status = await callTool(modern.client, 'beat_status');
  assert.equal(status.json.revision, 0);
  await modern.close();

  const legacy = await startServer(t, root);
  assert.match(legacy.client.getNegotiatedProtocolVersion(), /^2025-/);
  const legacyStatus = await callTool(legacy.client, 'beat_status');
  assert.equal(legacyStatus.json.revision, 0);
});

test('missing, uninitialized and linked-elsewhere projects fail before serving tools', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const missing = await attemptConnect(join(root, 'missing'));
  assert.ok(missing.error);
  assert.match(missing.stderr(), /PROJECT_UNAVAILABLE/);
  await missing.close();

  const empty = await mkdtemp(join(tmpdir(), 'agent-beat-mcp-empty-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const uninitialized = await attemptConnect(empty);
  assert.ok(uninitialized.error);
  assert.match(uninitialized.stderr(), /NOT_INITIALIZED/);
  await uninitialized.close();

  const noRoot = spawnSync(process.execPath, [MCP_BIN], { encoding: 'utf8', timeout: 15000 });
  assert.equal(noRoot.status, 2);
  assert.equal(noRoot.stdout, '');
  assert.match(noRoot.stderr, /INVALID_INPUT/);
  const unknown = spawnSync(process.execPath, [MCP_BIN, '--root', root, '--bogus'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /INVALID_INPUT/);

  const other = await setup(t);
  const ledgerBytes = await readFile(ledgerPath(other));
  const target = join(root, '.agent-beat', 'ledger.json');
  const original = await readFile(target);
  const previous = await startServer(t, root);
  assert.equal((await callTool(previous.client, 'beat_status')).json.revision, 0);
  await writeFile(target, ledgerBytes);
  const replaced = await callTool(previous.client, 'beat_status');
  assert.equal(replaced.isError, true);
  assert.equal(replaced.json.error.code, 'PROJECT_CHANGED');
  assert.equal('revision' in replaced.json, false);
  await writeFile(target, original);
  assert.equal((await callTool(previous.client, 'beat_status')).json.revision, 0);
});

test('unknown fields, root switches and bad tool names are rejected without ledger changes', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  const bytes = await readFile(ledgerPath(root));
  for (const args of [
    { root }, { root: '/tmp/other' }, { scopeId: 7 }, { mode: 'auto' }, { apply: true }, { confirmRelayed: true },
  ]) {
    const result = await callTool(server.client, 'beat_status', args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.equal(result.json.error.code, 'INVALID_INPUT');
    assert.equal(result.json.revision, 0);
    assert.equal(result.text.includes('stack'), false);
  }
  await assert.rejects(server.client.callTool({ name: 'beat_init', arguments: {} }));
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);
  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.json.revision, 0);
  assert.equal(status.json.project.counts.decisions, 0);
});

test('one resident server sees external CLI writes while another bound project stays isolated', { timeout: 90000 }, async t => {
  const a = await setup(t);
  const b = await setup(t);
  const serverA = await startServer(t, a);
  const serverB = await startServer(t, b);
  assert.equal((await callTool(serverA.client, 'beat_status')).json.revision, 0);
  assert.equal((await callTool(serverB.client, 'beat_status')).json.revision, 0);

  const planned = runCli([
    'plan', '--title', '升级接口', '--question', '现在切换到 v2，还是保留 v1？', '--kind', 'api',
    '--options', JSON.stringify(OPTIONS), '--evidence', JSON.stringify(EVIDENCE),
    '--paths', JSON.stringify(['接口.txt']), '--expected-revision', '0', '--json',
  ], a);
  assert.equal(planned.status, 0, planned.stderr);
  assert.equal(planned.json.revision, 1);
  assert.equal(planned.json.decision.id, 'd-0001');

  const statusA = await callTool(serverA.client, 'beat_status');
  assert.equal(statusA.json.revision, 1);
  assert.deepEqual(statusA.json.scope.pending.map(item => item.id), ['d-0001']);
  assert.equal(statusA.json.scope.next.id, 'd-0001');
  assert.equal(statusA.json.scope.counts.pending, 1);
  assert.equal(statusA.json.project.counts.decisions, 1);
  const listA = await callTool(serverA.client, 'beat_list');
  assert.equal(listA.json.revision, 1);
  assert.deepEqual(listA.json.decisions.map(item => item.id), ['d-0001']);
  assert.equal(listA.json.decisions[0].status, 'proposed');
  const compileA = await callTool(serverA.client, 'beat_compile');
  assert.equal(compileA.json.revision, 1);
  assert.deepEqual(compileA.json.pending.map(item => item.id), ['d-0001']);
  assert.deepEqual(compileA.json.facts, []);

  const statusB = await callTool(serverB.client, 'beat_status');
  assert.equal(statusB.json.revision, 0);
  assert.deepEqual(statusB.json.scope.pending, []);
  const listB = await callTool(serverB.client, 'beat_list');
  assert.deepEqual(listB.json.decisions, []);
  const compileB = await callTool(serverB.client, 'beat_compile');
  assert.equal(compileB.json.revision, 0);
  assert.deepEqual(compileB.json.pending, []);

  const bytes = await readFile(ledgerPath(a));
  assert.equal((await callTool(serverA.client, 'beat_status')).json.revision, 1);
  assert.equal((await callTool(serverA.client, 'beat_list')).json.revision, 1);
  assert.equal((await callTool(serverA.client, 'beat_compile')).json.revision, 1);
  const readGate = await callTool(serverA.client, 'beat_gate', { tool: 'read', path: '接口.txt' });
  assert.equal(readGate.json.allowed, true);
  assert.equal(readGate.json.revision, 1);
  const writeGate = await callTool(serverA.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(writeGate.json.allowed, false);
  assert.equal(writeGate.json.code, 'PENDING_DECISIONS');
  assert.deepEqual(writeGate.json.decisionIds, ['d-0001']);
  assert.equal(writeGate.json.coverage, 'local-check');
  const multi = await callTool(serverA.client, 'beat_gate', {
    tool: 'write', paths: ['接口.txt', 'contract.md', 'new.md'],
  });
  assert.equal(multi.json.allowed, false);
  assert.equal(multi.json.code, 'PENDING_DECISIONS');
  assert.deepEqual(multi.json.paths, ['接口.txt', 'contract.md', 'new.md']);
  assert.deepEqual(await readFile(ledgerPath(a)), bytes);

  const mismatch = await callTool(serverB.client, 'beat_gate', {
    tool: 'write', path: '接口.txt', operationId: 'no-such-operation',
  });
  assert.equal(mismatch.isError, false);
  assert.equal(mismatch.json.allowed, false);
  assert.equal(mismatch.json.code, 'OPERATION_MISMATCH');
  assert.equal(mismatch.json.operationId, 'no-such-operation');

  const escape = await callTool(serverA.client, 'beat_gate', { tool: 'write', path: '../outside.txt' });
  assert.equal(escape.isError, false);
  assert.equal(escape.json.allowed, false);
  assert.equal(escape.json.code, 'UNSAFE_PATH');

  await mutateLedger(a, ledger => ledger.scopes.push({ id: 'other', status: 'active' }));
  const revision = (await callTool(serverA.client, 'beat_status')).json.revision;
  const otherPlan = runCli([
    'plan', '--scope', 'other', '--title', '另一个任务', '--question', '要不要改？', '--kind', 'api',
    '--options', JSON.stringify(OPTIONS), '--evidence', JSON.stringify(EVIDENCE),
    '--paths', JSON.stringify(['other.txt']), '--expected-revision', String(revision), '--json',
  ], a);
  assert.equal(otherPlan.status, 0, otherPlan.stderr);
  const defaultStatus = await callTool(serverA.client, 'beat_status', { scopeId: 'default' });
  assert.deepEqual(defaultStatus.json.scope.pending.map(item => item.id), ['d-0001']);
  const otherStatus = await callTool(serverA.client, 'beat_status', { scopeId: 'other' });
  assert.deepEqual(otherStatus.json.scope.pending.map(item => item.id), ['d-0002']);
  const crossScope = await callTool(serverA.client, 'beat_gate', { tool: 'write', path: 'other.txt' });
  assert.equal(crossScope.json.allowed, false);
  assert.equal(crossScope.json.code, 'PENDING_DECISIONS');
  assert.deepEqual(crossScope.json.decisionIds, ['d-0002']);
  assert.equal((await callTool(serverB.client, 'beat_status')).json.revision, 0);
  assert.equal((await readLedger(b)).decisions.length, 0);
  assert.equal((await readLedger(a)).decisions.length, 2);
});

test('a directory junction cannot escape the bound project through beat_gate', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const outside = await mkdtemp(join(tmpdir(), 'agent-beat-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const server = await startServer(t, root);
  const result = await callTool(server.client, 'beat_gate', { tool: 'write', path: 'linked/secret.txt' });
  assert.equal(result.isError, false);
  assert.equal(result.json.allowed, false);
  assert.equal(result.json.code, 'UNSAFE_PATH');
  assert.equal(result.json.paths.length, 0);
});

test('a corrupt ledger never turns a read error into an allow verdict', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  const bytes = await readFile(ledgerPath(root));
  await writeFile(ledgerPath(root), `${bytes.toString()}x`);
  const gate = await callTool(server.client, 'beat_gate', { tool: 'write', path: '接口.txt' });
  assert.equal(gate.isError, true);
  assert.equal(gate.json.ok, false);
  assert.equal(gate.json.error.code, 'LEDGER_CORRUPT');
  assert.equal('allowed' in gate.json, false);
  const status = await callTool(server.client, 'beat_status');
  assert.equal(status.isError, true);
  assert.equal(status.json.error.code, 'LEDGER_CORRUPT');
  await writeFile(ledgerPath(root), bytes);
  const recovered = await callTool(server.client, 'beat_status');
  assert.equal(recovered.isError, false);
  assert.equal(recovered.json.revision, 0);
});

test('the official schema conversion keeps strict objects and declared limits', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const server = await startServer(t, root);
  const listed = await server.client.listTools();
  const schema = listed.tools.find(tool => tool.name === 'beat_gate').inputSchema;
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.paths.maxItems, 64);
  assert.equal(schema.properties.paths.items.anyOf[0].maxLength, 1000);
  assert.equal(schema.properties.scopeId.maxLength, 80);
  const plan = listed.tools.find(tool => tool.name === 'beat_plan').inputSchema;
  assert.deepEqual(plan.required.sort(), ['expectedRevision', 'options', 'question', 'title']);
  assert.equal(plan.properties.options.minItems, 2);
  assert.equal(plan.properties.options.maxItems, 4);
  assert.equal(plan.properties.options.items.additionalProperties, false);
});
