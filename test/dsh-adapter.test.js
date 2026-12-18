import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readLockInfo } from '../src/core/lock.js';
import { join } from 'node:path';
import { apply, createHostAdapter } from '../src/hosts/dsh/index.js';
import {
  artifactOperation, ledgerPath, planDecision, readLedger, verifyDecision,
} from '../src/core/index.js';
import {
  claimDshArtifactLease, previewDshBranch, readDshAnchors, releaseDshArtifactLease,
} from '../src/hosts/dsh/anchors.js';
import { after as afterBytes, answer, choose, setup } from '../scripts/fixture.js';

function fakeContext(cwd, overrides = {}) {
  const handlers = {};
  const guards = [];
  const registeredTools = [];
  return {
    handlers,
    guards,
    registeredTools,
    get(name) {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      return name === 'workingDirectory' ? { get: () => cwd } : undefined;
    },
    tools: {
      guard(handler) {
        guards.push(handler);
        return () => {};
      },
      register(tool) {
        registeredTools.push(tool);
        return () => {};
      },
    },
    on(event, handler) {
      handlers[event] = handler;
      return () => {};
    },
  };
}

function execWith(name, args, id, options = {}) {
  const session = { id: options.sessionId ?? 'session-1' };
  if (options.events) session.readEvents = async () => options.events;
  const callId = options.callId ?? `call-${id}`;
  return {
    name,
    arguments: args,
    agent: { id: options.agentId ?? 'session-1', session },
    callId,
    rootCallId: callId,
    signal: new AbortController().signal,
  };
}

function execFor(name, filePath, id, options = {}) {
  return execWith(name, { file_path: filePath, content: 'next text' }, id, options);
}

function patch(...operations) {
  return ['*** Begin Patch', ...operations, '*** End Patch'].join('\n');
}

const allow = async () => ({ kind: 'allow' });
const accept = async () => ({ kind: 'accept' });

function waitForOutput(child, needle) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${needle}: ${buffer}`)), 15000);
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.includes(needle)) {
        clearTimeout(timer);
        resolve(buffer);
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`child exited ${code}: ${buffer}`));
    });
  });
}

function proposal(paths = ['接口.txt']) {
  return {
    title: '升级接口', question: '现在切换到 v2，还是保留 v1？', kind: 'api', paths,
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '切换到 v2', action: '修改接口', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '保留 v1', action: '暂缓', statusQuo: true, noChangeReason: '兼容' },
    ],
  };
}

test('a pending decision denies DSH write/edit; after human terminal confirmation the adapter prepares, records and verifies', async t => {
  const root = await setup(t);
  await planDecision(root, proposal());
  const ctx = fakeContext(root);
  apply(ctx, {});
  const pre = ctx.handlers['tools/pre-execute'];
  const post = ctx.handlers['tools/post-execute'];
  const guard = ctx.guards[0];

  const pending = execFor('write', '接口.txt', 1);
  const denied = await pre(pending, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /PENDING_DECISIONS/);
  assert.match(guard(pending), /PENDING_DECISIONS/);
  assert.equal((await readLedger(root)).artifacts.length, 0);

  await answer(root, 'd-0001');
  assert.equal((await readLedger(root)).decisions[0].status, 'committed');
  const editing = execFor('write', '接口.txt', 2);
  const allowed = await pre(editing, allow);
  assert.deepEqual(allowed, { kind: 'allow' });
  const preparedLedger = await readLedger(root);
  assert.equal(preparedLedger.artifacts.length, 1);
  assert.equal(preparedLedger.artifacts[0].status, 'prepared');
  assert.match(preparedLedger.artifacts[0].id, /^dsh-[0-9a-f]{20}$/);
  assert.equal(guard(editing), undefined);

  await writeFile(join(root, '接口.txt'), afterBytes);
  assert.deepEqual(await post(editing, { isError: false }, accept), { kind: 'accept' });
  const recorded = await readLedger(root);
  assert.equal(recorded.artifacts[0].status, 'recorded');
  await verifyDecision(root, 'd-0001');

  const second = execFor('edit', '接口.txt', 3);
  const again = await pre(second, allow);
  assert.equal(again.kind, 'deny');
  assert.match(again.reason, /ARTIFACT_CONFLICT/);
  const still = await readLedger(root);
  assert.equal(still.artifacts.length, 1);
  assert.equal(still.revision, recorded.revision);
});

test('an already prepared single-target artifact is reused by the host adapter', async t => {
  const root = await setup(t);
  const id = await choose(root);
  await artifactOperation(root, { id, operationId: 'manual-op', phase: 'prepare' });
  const ctx = fakeContext(root);
  apply(ctx, {});
  const exec = execFor('write', '接口.txt', 10);
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](exec, allow), { kind: 'allow' });
  assert.equal(ctx.guards[0](exec), undefined);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await ctx.handlers['tools/post-execute'](exec, { isError: false }, accept);
  const ledger = await readLedger(root);
  assert.equal(ledger.artifacts[0].id, 'manual-op');
  assert.equal(ledger.artifacts[0].status, 'recorded');
});

test('ordinary writes in a project without a decision pass without writing the ledger', async t => {
  const root = await setup(t);
  const bytes = await readFile(ledgerPath(root));
  const ctx = fakeContext(root);
  apply(ctx, {});
  const exec = execFor('write', '接口.txt', 20);
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](exec, allow), { kind: 'allow' });
  assert.equal(ctx.guards[0](exec), undefined);
  assert.equal((await readLedger(root)).revision, 0);
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);
});

test('the DSH guard re-reads the ledger and denies when an external writer adds a pending decision after pre-execute', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const exec = execFor('write', '接口.txt', 30);
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](exec, allow), { kind: 'allow' });
  await planDecision(root, proposal());
  assert.match(ctx.guards[0](exec), /PENDING_DECISIONS/);
  assert.equal(await ctx.handlers['tools/pre-execute'](execFor('write', '接口.txt', 31), allow).then(d => d.kind), 'deny');
});

test('the adapter denies outside paths, junctions and a partial multi-target operation without writing files', async t => {
  const root = await setup(t);
  const outside = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const ctx = fakeContext(root);
  apply(ctx, {});
  for (const [index, value] of ['../outside.txt', 'linked/secret.txt'].entries()) {
    const exec = execFor('write', value, 40 + index);
    const decision = await ctx.handlers['tools/pre-execute'](exec, allow);
    assert.equal(decision.kind, 'deny');
    assert.match(decision.reason, /UNSAFE_PATH/);
    assert.match(ctx.guards[0](exec), /UNSAFE_PATH/);
  }
  assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'secret');

  const multiRoot = await setup(t);
  await planDecision(multiRoot, proposal(['接口.txt', 'new.md']));
  await answer(multiRoot, 'd-0001');
  const multi = fakeContext(multiRoot);
  apply(multi, {});
  const denied = await multi.handlers['tools/pre-execute'](execFor('write', '接口.txt', 50), allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /ARTIFACT_REQUIRED/);
  assert.match(denied.reason, /整组/);
  assert.equal((await readLedger(multiRoot)).artifacts.length, 0);
});

test('the adapter fails closed for corrupt ledgers and leaves unguarded tools alone', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, { root });
  for (const name of ['read', 'pwsh']) {
    const exec = execFor(name, '接口.txt', 60);
    assert.deepEqual(await ctx.handlers['tools/pre-execute'](exec, allow), { kind: 'allow' });
    assert.equal(ctx.guards[0](exec), undefined);
  }
  const exec = execFor('write', '接口.txt', 61);
  await writeFile(ledgerPath(root), `${await readFile(ledgerPath(root), 'utf8')}x`);
  const denied = await ctx.handlers['tools/pre-execute'](exec, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /LEDGER_CORRUPT/);
  assert.match(ctx.guards[0](exec), /LEDGER_CORRUPT/);
});

test('DSH apply_patch gates every target and auto-snapshots a single target or the exact multi-target group', async t => {
  const root = await setup(t);
  await planDecision(root, proposal(['接口.txt']));
  const ctx = fakeContext(root);
  apply(ctx, {});
  const pre = ctx.handlers['tools/pre-execute'];
  const post = ctx.handlers['tools/post-execute'];
  const guard = ctx.guards[0];
  const pending = execWith('apply_patch', {
    input: patch('*** Update File: 接口.txt', '@@', '-v1', '+v2'),
  }, 70);
  const denied = await pre(pending, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /PENDING_DECISIONS/);
  assert.match(guard(pending), /PENDING_DECISIONS/);

  await answer(root, 'd-0001');
  const applying = execWith('apply_patch', {
    input: patch('*** Update File: 接口.txt', '@@', '-v1', '+v2'),
  }, 71);
  assert.deepEqual(await pre(applying, allow), { kind: 'allow' });
  const prepared = await readLedger(root);
  assert.equal(prepared.artifacts.length, 1);
  assert.equal(prepared.artifacts[0].status, 'prepared');
  assert.equal(guard(applying), undefined);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await post(applying, { isError: false }, accept);
  assert.equal((await readLedger(root)).artifacts[0].status, 'recorded');

  const multiRoot = await setup(t);
  await planDecision(multiRoot, proposal(['接口.txt', 'new.md']));
  await answer(multiRoot, 'd-0001');
  const multi = fakeContext(multiRoot);
  apply(multi, {});
  const multiExec = execWith('apply_patch', {
    input: patch(
      '*** Update File: 接口.txt', '@@', '-v1', '+v2',
      '*** Add File: new.md', '+new',
    ),
  }, 72);
  assert.deepEqual(await multi.handlers['tools/pre-execute'](multiExec, allow), { kind: 'allow' });
  const multiLedger = await readLedger(multiRoot);
  assert.equal(multiLedger.artifacts.length, 1);
  assert.equal(multiLedger.artifacts[0].status, 'prepared');
  assert.equal(multiLedger.artifacts[0].files.length, 2);
  assert.equal(multi.guards[0](multiExec), undefined);
});

test('DSH apply_patch checks moves and deletes as destructive and rejects malformed patches', async t => {
  const root = await setup(t);
  await writeFile(join(root, 'gone.txt'), 'gone\n');
  const ctx = fakeContext(root);
  apply(ctx, {});
  const pre = ctx.handlers['tools/pre-execute'];
  const guard = ctx.guards[0];

  const removing = execWith('apply_patch', {
    input: patch('*** Delete File: gone.txt'),
  }, 80);
  const denied = await pre(removing, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /DECISION_REQUIRED/);
  assert.equal(await readFile(join(root, 'gone.txt'), 'utf8'), 'gone\n');

  const adding = execWith('apply_patch', {
    input: patch('*** Add File: fresh.txt', '+hello'),
  }, 81);
  assert.deepEqual(await pre(adding, allow), { kind: 'allow' });
  assert.equal(guard(adding), undefined);

  const malformed = execWith('apply_patch', { input: 'not a patch' }, 82);
  const rejected = await pre(malformed, allow);
  assert.equal(rejected.kind, 'deny');
  assert.match(rejected.reason, /INVALID_INPUT/);

  await planDecision(root, proposal(['moved.txt']));
  const moving = execWith('apply_patch', {
    input: patch('*** Update File: 接口.txt', '*** Move to: moved.txt', '@@', '-v1', '+v2'),
  }, 83);
  const movedDenied = await pre(moving, allow);
  assert.equal(movedDenied.kind, 'deny');
  assert.match(movedDenied.reason, /PENDING_DECISIONS/);
});

test('DSH apply_patch reuses a manually prepared artifact for its exact target group', async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt', 'new.md'] });
  await artifactOperation(root, { id, operationId: 'manual-group', phase: 'prepare' });
  const ctx = fakeContext(root);
  apply(ctx, {});
  const applying = execWith('apply_patch', {
    input: patch(
      '*** Update File: 接口.txt', '@@', '-v1', '+v2',
      '*** Add File: new.md', '+new',
    ),
  }, 90);
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](applying, allow), { kind: 'allow' });
  assert.equal(ctx.guards[0](applying), undefined);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await writeFile(join(root, 'new.md'), 'new\n');
  await ctx.handlers['tools/post-execute'](applying, { isError: false }, accept);
  assert.equal((await readLedger(root)).artifacts[0].status, 'recorded');
});

test('the DSH adapter records the session id and tool/call event sequence after a recorded write', async t => {
  const root = await setup(t);
  const id = await choose(root);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'tool/call', seq: 9, data: { callId: 'call-22', name: 'write', arguments: '{}' } },
  ];
  const exec = execFor('write', '接口.txt', 22, {
    sessionId: 'session-real', callId: 'call-22', events,
  });
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](exec, allow), { kind: 'allow' });
  await writeFile(join(root, '接口.txt'), afterBytes);
  await ctx.handlers['tools/post-execute'](exec, { isError: false }, accept);
  const ledger = await readLedger(root);
  const file = await readDshAnchors(root, { ledger });
  assert.equal(file.anchors.length, 1);
  assert.deepEqual({ ...file.anchors[0], recordedAt: undefined }, {
    decisionId: id,
    sessionId: 'session-real',
    eventSeq: 9,
    eventType: 'tool/call',
    tool: 'write',
    callId: 'call-22',
    artifactId: ledger.artifacts[0].id,
    recordedAt: undefined,
  });
  assert.ok(Number.isFinite(Date.parse(file.anchors[0].recordedAt)));
  const ledgerBytes = await readFile(ledgerPath(root));
  const anchorPath = join(root, '.agent-beat', 'host', 'dsh', 'anchors.json');
  const anchorBytes = await readFile(anchorPath);
  const preview = await previewDshBranch(root, { id });
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.anchor.sessionId, 'session-real');
  assert.equal(preview.boundary.atSeq, 9);
  assert.equal(preview.branch.forkDecisionId, 'd-0002');
  assert.equal(preview.branch.files[0].path, '接口.txt');
  assert.equal(preview.checks.sessionInspected, false);
  assert.deepEqual(preview.warnings, ['DSH_SESSION_NOT_INSPECTED']);
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBytes);
  assert.deepEqual(await readFile(anchorPath), anchorBytes);
});

test('a guarded DSH call targeting a non-local execution host fails closed', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const exec = execFor('write', '接口.txt', 99);
  exec.host = { host: 'ssh:example', cwd: root };
  const denied = await ctx.handlers['tools/pre-execute'](exec, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /UNSUPPORTED_TOOL/);
  assert.match(ctx.guards[0](exec), /UNSUPPORTED_TOOL/);
  assert.equal((await readLedger(root)).revision, 0);
});

test('DSH home-prefix paths and DSH-resolved outside targets cannot bypass the project gate', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const bare = execFor('write', '~/.bashrc', 210);
  const denied = await ctx.handlers['tools/pre-execute'](bare, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /INVALID_INPUT|UNSAFE_PATH/);

  const outside = await mkdtemp(join(tmpdir(), 'agent-beat-home-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const filesystem = {
    async resolve(value, opts) {
      const absolute = value.startsWith('~/') ? join(outside, value.slice(2)) : join(opts.cwd, value);
      return { displayPath: absolute, targetKey: absolute };
    },
    processPath(target) { return target.targetKey; },
  };
  const resolvedContext = fakeContext(root, { fs: filesystem });
  apply(resolvedContext, {});
  const expanded = execFor('write', '~/outside.txt', 211);
  const expandedDenied = await resolvedContext.handlers['tools/pre-execute'](expanded, allow);
  assert.equal(expandedDenied.kind, 'deny');
  assert.match(expandedDenied.reason, /UNSAFE_PATH/);
  const patched = execWith('apply_patch', {
    input: patch('*** Add File: ~/patched.txt', '+x'),
  }, 212);
  const patchDenied = await resolvedContext.handlers['tools/pre-execute'](patched, allow);
  assert.equal(patchDenied.kind, 'deny');
  assert.match(patchDenied.reason, /UNSAFE_PATH/);
  await assert.rejects(readFile(join(outside, 'outside.txt')), { code: 'ENOENT' });
});

test('pre-execute uses workingDirectory.ensure and the guard rejects a cwd that changed afterwards', async t => {
  const root = await setup(t);
  await planDecision(root, proposal(['file.txt']));
  const cwdState = { value: join(root, 'missing-subdir') };
  const directory = {
    get: () => cwdState.value,
    async ensure() { cwdState.value = root; return root; },
  };
  const ctx = fakeContext(root, { workingDirectory: directory });
  apply(ctx, {});
  const restored = execFor('write', 'file.txt', 220);
  const denied = await ctx.handlers['tools/pre-execute'](restored, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /PENDING_DECISIONS/);

  const root2 = await setup(t);
  const sub = join(root2, 'sub');
  await mkdir(sub);
  const directory2 = { get: () => sub, async ensure() { return sub; } };
  const ctx2 = fakeContext(root2, { workingDirectory: directory2 });
  apply(ctx2, {});
  const writing = execFor('write', 'file.txt', 221);
  assert.deepEqual(await ctx2.handlers['tools/pre-execute'](writing, allow), { kind: 'allow' });
  await rm(sub, { recursive: true, force: true });
  assert.match(ctx2.guards[0](writing), /DSH_CWD_CHANGED/);
});

test('ledger discovery works at a cwd more than twelve ancestors below the project root', async t => {
  const root = await setup(t);
  const parts = Array.from({ length: 14 }, (_, index) => `d${index + 1}`);
  const deep = join(root, ...parts);
  await mkdir(deep, { recursive: true });
  await planDecision(root, proposal([`${parts.join('/')}/file.txt`]));
  const ctx = fakeContext(deep);
  apply(ctx, {});
  const exec = execFor('write', 'file.txt', 230);
  const denied = await ctx.handlers['tools/pre-execute'](exec, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /PENDING_DECISIONS/);
});

test('post-execute never records or anchors error, partial-patch, or replay outcomes', async t => {
  const root = await setup(t);
  await choose(root);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const errored = execFor('write', '接口.txt', 240, {
    sessionId: 'session-error', callId: 'call-240',
    events: [{ type: 'tool/call', seq: 3, data: { callId: 'call-240', name: 'write' } }],
  });
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](errored, allow), { kind: 'allow' });
  await writeFile(join(root, '接口.txt'), afterBytes);
  await ctx.handlers['tools/post-execute'](errored, { isError: true }, accept);
  let ledger = await readLedger(root);
  assert.equal(ledger.artifacts[0].status, 'prepared');
  assert.equal((await readDshAnchors(root, { ledger })).anchors.length, 0);

  const root2 = await setup(t);
  await choose(root2);
  const ctx2 = fakeContext(root2);
  apply(ctx2, {});
  const partial = execWith('apply_patch', {
    input: patch('*** Update File: 接口.txt', '@@', '-v1', '+v2'),
  }, 241, {
    sessionId: 'session-patch', callId: 'call-241',
    events: [{ type: 'tool/call', seq: 4, data: { callId: 'call-241', name: 'apply_patch' } }],
  });
  assert.deepEqual(await ctx2.handlers['tools/pre-execute'](partial, allow), { kind: 'allow' });
  await writeFile(join(root2, '接口.txt'), afterBytes);
  await ctx2.handlers['tools/post-execute'](partial, {
    isError: false, value: { phase: 'commit', cancelled: false, operations: [{ status: 'completed' }, { status: 'failed' }] },
  }, accept);
  ledger = await readLedger(root2);
  assert.equal(ledger.artifacts[0].status, 'prepared');
  assert.equal((await readDshAnchors(root2, { ledger })).anchors.length, 0);

  const root3 = await setup(t);
  const id3 = await choose(root3);
  const ctx3 = fakeContext(root3);
  apply(ctx3, {});
  const replay = execWith('write', { file_path: '接口.txt', content: 'next' }, 242, {
    sessionId: 'session-replay', callId: 'call-242',
    events: [{ type: 'tool/call', seq: 5, data: { callId: 'call-242', name: 'write' } }],
  });
  assert.deepEqual(await ctx3.handlers['tools/pre-execute'](replay, allow), { kind: 'allow' });
  await writeFile(join(root3, '接口.txt'), afterBytes);
  const prepared = (await readLedger(root3)).artifacts[0];
  await artifactOperation(root3, { id: id3, operationId: prepared.id, phase: 'record' });
  await ctx3.handlers['tools/post-execute'](replay, { isError: false }, accept);
  ledger = await readLedger(root3);
  assert.equal(ledger.artifacts[0].status, 'recorded');
  assert.equal((await readDshAnchors(root3, { ledger })).anchors.length, 0);

  const root4 = await setup(t);
  await choose(root4);
  const ctx4 = fakeContext(root4);
  apply(ctx4, {});
  const unchanged = execFor('write', '接口.txt', 243);
  assert.deepEqual(await ctx4.handlers['tools/pre-execute'](unchanged, allow), { kind: 'allow' });
  await ctx4.handlers['tools/post-execute'](unchanged, { isError: true }, accept);
  ledger = await readLedger(root4);
  assert.equal(ledger.artifacts[0].status, 'aborted');
  assert.equal((await readDshAnchors(root4, { ledger })).anchors.length, 0);
});

test('a prepared artifact is leased to one live DSH call and the lease is released on abort', async t => {
  const root = await setup(t);
  await choose(root);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const first = execFor('write', '接口.txt', 250);
  assert.deepEqual(await ctx.handlers['tools/pre-execute'](first, allow), { kind: 'allow' });
  const artifact = (await readLedger(root)).artifacts[0];
  assert.equal(artifact.status, 'prepared');
  const second = execFor('write', '接口.txt', 251);
  const denied = await ctx.handlers['tools/pre-execute'](second, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /ARTIFACT_CONFLICT/);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await ctx.handlers['tools/post-execute'](first, { isError: false }, accept);
  assert.equal((await readLedger(root)).artifacts[0].status, 'recorded');
  const third = execFor('write', '接口.txt', 252);
  const closed = await ctx.handlers['tools/pre-execute'](third, allow);
  assert.equal(closed.kind, 'deny');
  assert.match(closed.reason, /ARTIFACT_CONFLICT/);

  const root2 = await setup(t);
  await choose(root2);
  const ctx2 = fakeContext(root2);
  apply(ctx2, {});
  const aborted = execFor('write', '接口.txt', 253);
  assert.deepEqual(await ctx2.handlers['tools/pre-execute'](aborted, allow), { kind: 'allow' });
  await ctx2.handlers['tools/post-execute'](aborted, { isError: true }, accept);
  assert.equal((await readLedger(root2)).artifacts[0].status, 'aborted');
  const retry = execFor('write', '接口.txt', 254);
  assert.deepEqual(await ctx2.handlers['tools/pre-execute'](retry, allow), { kind: 'allow' });
});

test('a successful DSH MCP beat_plan call records one creation anchor and failures cannot forge or rebind it', async t => {
  const root = await setup(t);
  const planned = await planDecision(root, proposal(['接口.txt']));
  const id = planned.decision.id;
  const ctx = fakeContext(root);
  apply(ctx, {});
  const planName = 'mcp__agentbeat__beat_plan';
  const payload = { ok: true, revision: planned.revision, decision: { id } };
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return { forwarded: true }; };
  const errored = execWith(planName, {}, 270, {
    sessionId: 'session-plan', callId: 'call-270',
    events: [{ seq: 270, type: 'tool/call', data: { callId: 'call-270', name: planName } }],
  });
  await ctx.handlers['tools/post-execute'](errored, {
    isError: true, value: { structuredContent: payload },
  }, next);
  let ledger = await readLedger(root);
  assert.equal((await readDshAnchors(root, { ledger })).creationAnchors.length, 0);

  const wrongTool = 'mcp__other__beat_plan';
  const wrong = execWith(wrongTool, {}, 271, {
    sessionId: 'session-plan', callId: 'call-271',
    events: [{ seq: 271, type: 'tool/call', data: { callId: 'call-271', name: wrongTool } }],
  });
  await ctx.handlers['tools/post-execute'](wrong, {
    isError: false, value: { structuredContent: payload },
  }, next);
  assert.equal((await readDshAnchors(root, { ledger })).creationAnchors.length, 0);

  const good = execWith(planName, {}, 272, {
    sessionId: 'session-plan', callId: 'call-272',
    events: [{ seq: 272, type: 'tool/call', data: { callId: 'call-272', name: planName } }],
  });
  assert.deepEqual(await ctx.handlers['tools/post-execute'](good, {
    isError: false, value: { structuredContent: payload },
  }, next), { forwarded: true });
  ledger = await readLedger(root);
  let anchors = await readDshAnchors(root, { ledger });
  assert.equal(anchors.anchors.length, 0);
  assert.equal(anchors.creationAnchors.length, 1);
  assert.deepEqual({ ...anchors.creationAnchors[0], recordedAt: undefined }, {
    decisionId: id,
    sessionId: 'session-plan',
    eventSeq: 272,
    eventType: 'tool/call',
    tool: planName,
    callId: 'call-272',
    recordedAt: undefined,
  });
  const saved = JSON.stringify(anchors.creationAnchors[0]);
  const nextName = 'mcp__agentbeat__beat_next';
  const afterPlan = execWith(nextName, {}, 277, {
    sessionId: 'session-plan', callId: 'call-277',
    events: [{ seq: 277, type: 'tool/call', data: { callId: 'call-277', name: nextName } }],
  });
  await ctx.handlers['tools/post-execute'](afterPlan, {
    isError: false, value: { structuredContent: payload },
  }, next);
  anchors = await readDshAnchors(root, { ledger });
  assert.equal(anchors.creationAnchors.length, 1);
  assert.equal(JSON.stringify(anchors.creationAnchors[0]), saved);

  const duplicate = execWith(planName, {}, 273, {
    sessionId: 'session-plan', callId: 'call-273',
    events: [{ seq: 273, type: 'tool/call', data: { callId: 'call-273', name: planName } }],
  });
  await ctx.handlers['tools/post-execute'](duplicate, {
    isError: false, value: { structuredContent: payload },
  }, next);
  anchors = await readDshAnchors(root, { ledger });
  assert.equal(anchors.creationAnchors.length, 1);
  assert.equal(JSON.stringify(anchors.creationAnchors[0]), saved);
  assert.equal(nextCalls, 5);
});

test('a successful DSH beat_next call records an ask anchor when the decision was not created in this session', async t => {
  const root = await setup(t);
  const planned = await planDecision(root, proposal(['接口.txt']));
  const id = planned.decision.id;
  const ctx = fakeContext(root);
  apply(ctx, {});
  const nextName = 'mcp__agentbeat__beat_next';
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return { forwarded: true }; };
  const ask = (seq, payload) => {
    const callId = `call-${seq}`;
    const exec = execWith(nextName, {}, seq, {
      sessionId: 'session-next', callId,
      events: [{ seq, type: 'tool/call', data: { callId, name: nextName } }],
    });
    return ctx.handlers['tools/post-execute'](exec, {
      isError: false, value: { structuredContent: payload },
    }, next);
  };
  await ask(274, { ok: true, decision: null });
  assert.equal((await readDshAnchors(root)).creationAnchors.length, 0);

  await ask(275, { ok: true, revision: planned.revision, decision: { id } });
  let anchors = await readDshAnchors(root);
  assert.equal(anchors.creationAnchors.length, 1);
  assert.deepEqual({ ...anchors.creationAnchors[0], recordedAt: undefined }, {
    decisionId: id,
    sessionId: 'session-next',
    eventSeq: 275,
    eventType: 'tool/call',
    tool: nextName,
    callId: 'call-275',
    recordedAt: undefined,
  });
  const saved = JSON.stringify(anchors.creationAnchors[0]);
  await ask(276, { ok: true, revision: planned.revision, decision: { id } });
  anchors = await readDshAnchors(root);
  assert.equal(anchors.creationAnchors.length, 1);
  assert.equal(JSON.stringify(anchors.creationAnchors[0]), saved);
  assert.equal(nextCalls, 3);
});

test('opt-in blockUncoveredWrites refuses known shell, terminal, workflow, run_code and alternate-editor tools inside a ledger project', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, { blockUncoveredWrites: true });
  const pre = ctx.handlers['tools/pre-execute'];
  const guard = ctx.guards[0];
  const names = ['pwsh', 'pwsh_persistent', 'bash', 'bash_persistent', 'terminal_open',
    'terminal_send', 'terminal_signal', 'terminal_close', 'workflow', 'run_code', 'str_replace_editor'];
  for (const [index, name] of names.entries()) {
    const exec = execWith(name, { command: 'echo hi' }, 280 + index);
    const denied = await pre(exec, allow);
    assert.equal(denied.kind, 'deny', name);
    assert.match(denied.reason, /UNSUPPORTED_TOOL/);
    assert.match(guard(exec), /UNSUPPORTED_TOOL/);
  }
  const writing = execFor('write', '接口.txt', 299);
  assert.deepEqual(await pre(writing, allow), { kind: 'allow' });
  assert.equal(guard(writing), undefined);

  const permissive = fakeContext(root);
  apply(permissive, {});
  const shell = execWith('pwsh', { command: 'echo hi' }, 300);
  assert.deepEqual(await permissive.handlers['tools/pre-execute'](shell, allow), { kind: 'allow' });
  assert.equal(permissive.guards[0](shell), undefined);
});

test('a durable artifact lease blocks another adapter from sharing the prepared snapshot and is released after record', async t => {
  const root = await setup(t);
  await choose(root);
  const firstContext = fakeContext(root);
  apply(firstContext, {});
  const secondContext = fakeContext(root);
  apply(secondContext, {});
  const first = execFor('write', '接口.txt', 310);
  assert.deepEqual(await firstContext.handlers['tools/pre-execute'](first, allow), { kind: 'allow' });
  const leases = (await readDshAnchors(root)).leases;
  assert.equal(leases.length, 1);
  assert.equal(leases[0].operationId, (await readLedger(root)).artifacts[0].id);
  assert.match(leases[0].expiresAt, /^\d{4}-\d\d-\d\dT/);
  const second = execFor('write', '接口.txt', 311);
  const denied = await secondContext.handlers['tools/pre-execute'](second, allow);
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /ARTIFACT_CONFLICT/);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await firstContext.handlers['tools/post-execute'](first, { isError: false }, accept);
  assert.equal((await readLedger(root)).artifacts[0].status, 'recorded');
  assert.equal((await readDshAnchors(root)).leases.length, 0);
});

test('an artifact lease blocks a second OS process until the owning process releases it', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const decisionId = await choose(root);
  const operationId = 'lease-two-processes';
  await artifactOperation(root, { id: decisionId, phase: 'prepare', operationId });
  const childScript = [
    'const cfg = JSON.parse(process.env.LEASE_TEST);',
    'const { claimDshArtifactLease, releaseDshArtifactLease } = await import(cfg.url);',
    'await claimDshArtifactLease(cfg.root, {',
    '  operationId: cfg.operationId, ownerId: cfg.ownerId, ttlMs: 60000,',
    '});',
    "process.stdout.write('READY\\n');",
    'process.stdin.setEncoding("utf8");',
    'process.stdin.once("data", async data => {',
    '  if (!data.includes("release")) process.exit(3);',
    '  await releaseDshArtifactLease(cfg.root, { operationId: cfg.operationId, ownerId: cfg.ownerId });',
    "  process.stdout.write('RELEASED\\n');",
    '  process.exit(0);',
    '});',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
    env: {
      ...process.env,
      LEASE_TEST: JSON.stringify({
        url: new URL('../src/hosts/dsh/anchors.js', import.meta.url).href,
        root, operationId, ownerId: 'child-process-owner',
      }),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  await waitForOutput(child, 'READY');
  await assert.rejects(
    claimDshArtifactLease(root, { operationId, ownerId: 'parent-process-owner' }),
    { code: 'ARTIFACT_CONFLICT' },
  );
  child.stdin.write('release\n');
  const exit = await new Promise(resolve => child.once('exit', code => resolve(code)));
  assert.equal(exit, 0);
  const lease = await claimDshArtifactLease(root, { operationId, ownerId: 'parent-process-owner' });
  assert.equal(lease.ownerId, 'parent-process-owner');
  await releaseDshArtifactLease(root, { operationId, ownerId: 'parent-process-owner' });
  assert.equal((await readDshAnchors(root)).leases.length, 0);
});

test('an artifact lease from a killed local process is reclaimable by another owner', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const decisionId = await choose(root);
  const operationId = 'lease-killed-process';
  await artifactOperation(root, { id: decisionId, phase: 'prepare', operationId });
  const childScript = [
    'const cfg = JSON.parse(process.env.LEASE_TEST);',
    'const { claimDshArtifactLease } = await import(cfg.url);',
    'await claimDshArtifactLease(cfg.root, {',
    '  operationId: cfg.operationId, ownerId: cfg.ownerId, ttlMs: 600000,',
    '});',
    "process.stdout.write('READY\\n');",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
    env: {
      ...process.env,
      LEASE_TEST: JSON.stringify({
        url: new URL('../src/hosts/dsh/anchors.js', import.meta.url).href,
        root, operationId, ownerId: 'killed-child-owner',
      }),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  await waitForOutput(child, 'READY');
  await assert.rejects(
    claimDshArtifactLease(root, { operationId, ownerId: 'recovery-owner' }),
    { code: 'ARTIFACT_CONFLICT' },
  );
  assert.equal(Number.isInteger(child.pid), true);
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.kill();
  await exited;
  await new Promise(resolve => setTimeout(resolve, 100));
  const lease = await claimDshArtifactLease(root, { operationId, ownerId: 'recovery-owner' });
  assert.equal(lease.ownerId, 'recovery-owner');
  await releaseDshArtifactLease(root, { operationId, ownerId: 'recovery-owner' });
  assert.equal((await readDshAnchors(root)).leases.length, 0);
});

test('an expired artifact lease is reclaimable by another owner', async t => {
  const root = await setup(t);
  const decisionId = await choose(root);
  const operationId = 'lease-expired';
  await artifactOperation(root, { id: decisionId, phase: 'prepare', operationId });
  const first = await claimDshArtifactLease(root, { operationId, ownerId: 'first-owner', ttlMs: 5 });
  assert.equal(first.ownerId, 'first-owner');
  await new Promise(resolve => setTimeout(resolve, 30));
  const second = await claimDshArtifactLease(root, { operationId, ownerId: 'second-owner' });
  assert.equal(second.ownerId, 'second-owner');
  await releaseDshArtifactLease(root, { operationId, ownerId: 'second-owner' });
  assert.equal((await readDshAnchors(root)).leases.length, 0);
});

test('claiming a different operation clears abandoned leases and preserves concurrent owners', async t => {
  const root = await setup(t);
  const active = await claimDshArtifactLease(root, { operationId: 'active', ownerId: 'keep' });
  await claimDshArtifactLease(root, { operationId: 'finished-by-cli', ownerId: 'old', ttlMs: 5 });
  await new Promise(resolve => setTimeout(resolve, 30));
  const fresh = await claimDshArtifactLease(root, { operationId: 'another', ownerId: 'new' });
  assert.deepEqual((await readDshAnchors(root)).leases, [active, fresh]);
  await assert.rejects(claimDshArtifactLease(root, { operationId: 'active', ownerId: 'race' }),
    { code: 'ARTIFACT_CONFLICT' });
});

test('the last guard detects user edits between preparation and dispatch', async t => {
  const root = await setup(t);
  await choose(root);
  const adapter = createHostAdapter(fakeContext(root));
  const exec = execFor('write', '接口.txt', 910);
  assert.equal((await adapter.preExecute(exec, allow)).kind, 'allow');
  assert.equal((await readDshAnchors(root)).leases.length, 1);
  await writeFile(join(root, '接口.txt'), '用户的其他编辑');
  assert.match(adapter.guard(exec), /ARTIFACT_DRIFT/);
  assert.deepEqual(await adapter.waitForRelease(exec), { released: true });
  assert.equal((await readDshAnchors(root)).leases.length, 0);
  assert.equal(await readLockInfo(root), null);
  assert.equal(await readFile(join(root, '接口.txt'), 'utf8'), '用户的其他编辑');
});

test('unplanned visible trade-offs request a proposal without treating formatting as a choice', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  await writeFile(join(root, 'notes.md'), '默认开启同步\n');
  const pre = content => ctx.handlers['tools/pre-execute'](execWith('write', { file_path: 'notes.md', content }, 911), allow);
  assert.equal((await pre('  默认开启同步   \n')).kind, 'allow');
  const denied = await pre('默认关闭同步，取消支持旧版本');
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /DECISION_REQUIRED.*beat_plan/);
  assert.equal((await readLedger(root)).decisions.length, 0);
});

test('an ordinary delegated choice receives a real file checkpoint on execution', async t => {
  const root = await setup(t);
  const { authorizeAuto } = await import('../src/core/delegations.js');
  await authorizeAuto(root, { scopeId: 'default', kind: 'content', paths: ['接口.txt'],
    entity: 'api', key: 'version', expectedRevision: (await readLedger(root)).revision },
  async () => true, 'local-terminal');
  const choice = await planDecision(root, { ...proposal(), kind: 'content' });
  assert.equal(choice.automation.applied, true);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const unrelated = execFor('write', '接口.txt', 912);
  assert.equal((await ctx.handlers['tools/pre-execute'](unrelated, allow)).info.code, 'DECISION_REQUIRED');
  assert.equal((await readLedger(root)).artifacts.length, 0);
  const exec = execWith('write', { file_path: '接口.txt', content: afterBytes.toString() }, 913);
  assert.equal((await ctx.handlers['tools/pre-execute'](exec, allow)).kind, 'allow');
  assert.equal(ctx.guards[0](exec), undefined);
  await writeFile(join(root, '接口.txt'), afterBytes);
  await ctx.handlers['tools/post-execute'](exec, { isError: false }, accept);
  const ledger = await readLedger(root);
  assert.equal(ledger.artifacts[0].decisionId, choice.decision.id);
  assert.equal(ledger.artifacts[0].status, 'recorded');
  assert.equal(ledger.requests[0].origin, 'policy');
});
test('native beat_plan records the exact proposal event without a subsequent file write', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const name = 'beat_plan';
  const args = { ...proposal([]), kind: 'content', expectedRevision: 0,
    evidence: [{ id: 'doc', kind: 'statement', quote: '采用新版术语' }] };
  const exec = execWith(name, args, 920, {
    events: [{ seq: 5, type: 'tool/call', data: { name, callId: 'call-920' } }],
  });
  const payload = await ctx.registeredTools.find(tool => tool.name === name).execute(args, exec);
  assert.equal(payload.ok, true);
  await ctx.handlers['tools/post-execute'](exec, { isError: false, value: payload }, accept);
  const [anchor] = (await readDshAnchors(root)).creationAnchors;
  assert.equal(anchor.eventSeq, 5);
  assert.equal(anchor.tool, name);
  assert.equal(anchor.decisionId, payload.decision.id);
});

test('an ordinary edit also protects intervening user changes without adding a decision', async t => {
  const root = await setup(t);
  const ctx = fakeContext(root);
  apply(ctx, {});
  const edit = execFor('write', 'notes.md', 921);
  assert.equal((await ctx.handlers['tools/pre-execute'](edit, allow)).kind, 'allow');
  await writeFile(join(root, 'notes.md'), '其他编辑');
  assert.match(ctx.guards[0](edit), /ARTIFACT_DRIFT/);
  assert.equal((await readLedger(root)).decisions.length, 0);
});

test('only a published assistant commitment suggests a conversation choice, isolated by session and revision', async t => {
  const { createHostAdapter } = await import('../src/hosts/dsh/index.js');
  const root = await setup(t);
  const adapter = createHostAdapter(fakeContext(root));
  const agent = { session: { id: 's-1', header: { cwd: root } } };
  const user = (seq, kind) => ({ seq, type: 'user/message',
    data: { source: { kind }, content: [{ type: 'text', text: '不应自动写入的问题' }] } });
  const say = (seq, content) => adapter.onSessionEvent(agent.session, { seq, type: 'assistant/message',
    data: { message: { content } } });
  adapter.onSessionEvent(agent.session, user(1, 'user'));
  adapter.onSessionEvent(agent.session, user(2, 'runtime-context'));
  const ledger = await readLedger(root);
  const text = '我决定采用按订单去重的统计口径';
  say(3, [{ type: 'thinking', text }, { type: 'tool-call', text }, { type: 'text', text: '我会读取目录。' }]);
  assert.deepEqual(adapter.suggestions.list(agent.session, ledger), []);
  say(4, [{ type: 'text', text: '```\n' + text + '\n```' }]);
  assert.deepEqual(adapter.suggestions.list(agent.session, ledger), []);
  say(5, [{ type: 'text', text: text + '。继续工作。' }]);
  const [hint] = adapter.suggestions.list(agent.session, ledger);
  assert.equal(hint.anchor.eventSeq, 1);
  assert.equal(hint.messageSeq, 5);
  assert.equal(hint.quote, text);
  assert.deepEqual(adapter.suggestions.list({ id: 's-2' }, ledger), []);
  assert.deepEqual(await readLedger(root), ledger);
  await planDecision(root, proposal());
  assert.deepEqual(adapter.suggestions.list(agent.session, await readLedger(root)), []);
});
test('separate public choices retain the right prompt, skip duplicates and stay bounded', async t => {
  const { createHostAdapter } = await import('../src/hosts/dsh/index.js');
  const root = await setup(t), ledger = await readLedger(root);
  const { onSessionEvent, suggestions } = createHostAdapter(fakeContext(root));
  const session = { id: 's-1', header: { cwd: root } };
  function ask(seq) {
    onSessionEvent(session, { seq, type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '问题' + seq }] } });
  }
  function say(seq, text) {
    onSessionEvent(session, { seq, type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text }] } } });
  }
  const first = '我决定采用按订单去重的统计口径', second = '我默认关闭公开访问';
  ask(1);
  say(2, first + '，' + second + '。' + first + '。');
  const before = suggestions.list(session, ledger);
  assert.deepEqual(before.map(s => [s.messageSeq, s.anchor.eventSeq, s.quote]), [[2, 1, first], [2, 1, second]]);
  assert.notEqual(before[0].id, before[1].id);
  ask(3);
  say(4, first + '。我改用第一人称。');
  const next = suggestions.list(session, ledger);
  assert.equal(next.length, 3);
  assert.equal(next[0].anchor.eventSeq, 3);
  assert.deepEqual(next.slice(1), before);
  assert.deepEqual(suggestions.list({ ...session }, ledger), []);
  for (let i = 5; i <= 30; ++i) say(i, '我默认开启选项' + i);
  const bounded = suggestions.list(session, ledger);
  assert.equal(bounded.length, 12);
  assert.equal(bounded[0].messageSeq, 30);
  assert.ok(bounded.every(item => item.messageSeq > 18));
  assert.deepEqual(await readLedger(root), ledger);
});

test('visible trade-offs are separate from quoted examples and routine operations', async () => {
  const { messageChoices, observeEdit } = await import('../src/hosts/dsh/observation.js');
  const cases = [
    ['我按用户汇总订单。', 'metric'],
    ['我改用第一人称。', 'direction'],
    ['We decided to drop support for version 1.', 'scope'],
    ['I will use a rolling average and group by region.', 'metric'],
    ['我们将采用付费工具。', 'cost'],
    ['我默认启用公开访问。', 'privacy'],
    ['We decided to run the tests.', null],
    ['我决定采用脚本读取文件。', null],
    ['> 示例。我默认启用公开访问。', null],
    ['我已经完成排版和拼写检查。', null],
    ['请你按用户汇总订单。', null],
  ];
  for (const [text, expected] of cases) {
    const choices = messageChoices({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } });
    if (expected === null) assert.deepEqual(choices, [], text);
    else assert.ok(choices.length === 1 && choices[0].signals.some(item => item.id === expected), text);
  }
  const edit = next => observeEdit('.', { name: 'edit', arguments: {
    old_string: '默认启用同步\n标题一', new_string: next,
  } }, ['a.txt']);
  assert.deepEqual(edit('默认启用同步\n标题二'), []);
  assert.ok(edit('标题二').some(item => item.id === 'default'));
  const input = '*** Begin Patch\n*** Update File: a.txt\n@@\n-默认启用同步\n*** Update File: b.txt\n@@\n+默认启用同步\n*** End Patch';
  const moved = observeEdit('.', { name: 'apply_patch', arguments: { input } }, ['a.txt', 'b.txt']);
  assert.deepEqual(moved.map(item => item.id), ['default']);
});
