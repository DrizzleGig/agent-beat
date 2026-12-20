import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  artifactOperation, ledgerPath, readLedger,
} from '../src/core/index.js';
import {
  dshAnchorPath, previewDshBranch, readDshAnchors, recordDshAnchor, recordDshCreationAnchor,
} from '../src/hosts/dsh/anchors.js';
import {
  dshBranchPath, readDshBranches,
} from '../src/hosts/dsh/branches.js';
import { adoptDshBranch, executeDshBranch } from '../src/hosts/dsh/branch-action.js';
import { executePairedRollbackDsh } from '../src/hosts/dsh/paired-host.js';
import { handleDshCommand } from '../src/hosts/dsh/command.js';
import { after, choose, original, setup } from '../scripts/fixture.js';

const CALL_ID = 'call-1';

async function anchored(t, { sessionId = 'session-source', eventSeq = 7 } = {}) {
  const root = await setup(t);
  const id = await choose(root);
  const operationId = `op-${id}`;
  await artifactOperation(root, { id, operationId, phase: 'prepare' });
  await writeFile(join(root, '接口.txt'), after);
  await artifactOperation(root, { id, operationId, phase: 'record' });
  await recordDshAnchor(root, {
    decisionId: id, sessionId, eventSeq, tool: 'write', callId: CALL_ID, artifactId: operationId,
  });
  return { root, id, operationId, sessionId, eventSeq };
}

function environment({ root, sourceSessionId, sourceEventSeq, callId = CALL_ID, tool = 'write' }) {
  const sessions = new Map();
  const state = {
    forkCalls: [], attachCalls: [], children: 0, lastChildId: null,
    failNextFork: null, throwAfterCreate: false,
  };
  sessions.set(sourceSessionId, {
    isSeeded: false, cwd: root, inheritedEventCount: 0, cursor: sourceEventSeq,
    events: [...Array.from({ length: sourceEventSeq }, (_, seq) => ({ seq, type: 'session/meta', data: {} })),
      { seq: sourceEventSeq, type: 'tool/call', data: { callId, name: tool } }],
  });
  const workspace = {
    id: 'workspace-1',
    path: root,
    sessionIds: [sourceSessionId],
    async attachSession(childId) {
      state.attachCalls.push(childId);
      if (!this.sessionIds.includes(childId)) this.sessionIds.push(childId);
    },
  };
  const ctx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          async observeSession(id) {
            const session = sessions.get(id);
            if (!session) {
              const error = new Error('not found');
              error.code = 'SESSION_QUERY_SESSION_NOT_FOUND';
              throw error;
            }
            return {
              source: 'live',
              header: { id, cwd: session.cwd, isSeeded: session.isSeeded },
              inheritedEventCount: session.inheritedEventCount,
              cursor: session.cursor,
              data: {
                async readEvents(from, toExclusive = Number.MAX_SAFE_INTEGER) {
                  return session.events.filter(event => event.seq >= from && event.seq < toExclusive);
                },
              },
              [Symbol.dispose]() {},
            };
          },
        };
      }
      if (name === 'sessionController') {
        return {
          async fork({ sessionId, atSeq }) {
            state.forkCalls.push({ sessionId, atSeq });
            if (state.failNextFork) {
              const code = state.failNextFork;
              state.failNextFork = null;
              const error = new Error('fork failed');
              error.code = code;
              throw error;
            }
            const parent = sessions.get(sessionId);
            if (!parent) {
              const error = new Error('missing parent');
              error.code = 'SESSION_QUERY_SESSION_NOT_FOUND';
              throw error;
            }
            const childId = `session-child-${++state.children}`;
            state.lastChildId = childId;
            sessions.set(childId, {
              isSeeded: true, cwd: parent.cwd, inheritedEventCount: atSeq + 1, cursor: atSeq,
              events: structuredClone(parent.events.filter(event => event.seq <= atSeq)),
            });
            if (state.throwAfterCreate) {
              state.throwAfterCreate = false;
              const error = new Error('workspace attach failed');
              error.code = 'SESSION_WORKSPACE_ATTACH_FAILED';
              throw error;
            }
            await workspace.attachSession(childId);
            return { sessionId: childId };
          },
        };
      }
      if (name === 'workspaceRegistry') return { list: () => [workspace] };
      return undefined;
    },
  };
  const agent = { session: { id: sourceSessionId, header: { cwd: root } } };
  return { ctx, state, sessions, workspace, agent };
}

test('a confirmed branch commits the file revert as dsh-command and forks the anchored live session', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const result = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation });
  assert.equal(result.ok, true);
  assert.deepEqual(env.state.forkCalls, [{ sessionId, atSeq: eventSeq }]);
  const ledger = await readLedger(root);
  const originalDecision = ledger.decisions.find(decision => decision.id === id);
  assert.equal(originalDecision.status, 'superseded');
  const transaction = ledger.transactions.at(-1);
  assert.equal(transaction.action, 'revert');
  assert.equal(transaction.confirmedBy, 'dsh-command');
  assert.equal(transaction.forkId, result.forkDecisionId);
  const fork = ledger.decisions.find(decision => decision.id === result.forkDecisionId);
  assert.equal(fork.status, 'proposed');
  assert.equal(fork.forkedFrom, id);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  const journal = await readDshBranches(root, { ledger });
  assert.equal(journal.branches.length, 1);
  const branch = journal.branches[0];
  assert.equal(branch.status, 'forked');
  assert.equal(branch.transactionId, transaction.id);
  assert.equal(branch.childSessionId, result.childSessionId);
  assert.equal(branch.childInheritedEventCount, eventSeq + 1);
  assert.deepEqual(env.workspace.sessionIds, [sessionId, result.childSessionId]);
  const anchorState = await readDshAnchors(root, { ledger });
  assert.equal(anchorState.anchors.length, 1);
  const forkAnchor = anchorState.creationAnchors.find(anchor => anchor.decisionId === result.forkDecisionId);
  assert.equal(forkAnchor.sessionId, sessionId);
  assert.equal(forkAnchor.eventSeq, eventSeq);
  assert.equal(forkAnchor.tool, 'write');
  assert.equal(forkAnchor.callId, CALL_ID);
  assert.equal((await readFile(dshAnchorPath(root))).length > 0, true);
  assert.equal((await readFile(dshBranchPath(root))).length > 0, true);
});

test('a failed DSH fork leaves the file revert committed and retry only repeats the session fork', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  env.state.failNextFork = 'session/fork-unavailable';
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation }),
    { code: 'DSH_BRANCH_FORK_FAILED' },
  );
  let ledger = await readLedger(root);
  const revision = ledger.revision;
  assert.equal(ledger.transactions.length, 1);
  let branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.status, 'fork-failed');
  assert.equal(branch.errorCode, 'session/fork-unavailable');
  assert.equal(branch.childSessionId, null);
  assert.equal(env.state.forkCalls.length, 1);

  await assert.rejects(executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, resume: true }),
    { code: 'DSH_BRANCH_AMBIGUOUS' });
  const retry = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, resume: true, retryId: branch.id });
  assert.equal(retry.ok, true);
  ledger = await readLedger(root);
  assert.equal(ledger.transactions.length, 1);
  assert.equal(ledger.revision, revision);
  assert.equal(env.state.forkCalls.length, 2);
  branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.status, 'forked');
  assert.equal(branch.childSessionId, retry.childSessionId);
});

test('a child created before an attach failure can be adopted without repeating rollback or fork', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  env.state.throwAfterCreate = true;
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation }),
    { code: 'DSH_BRANCH_AMBIGUOUS' },
  );
  const ledgerBefore = await readFile(ledgerPath(root));
  const childId = env.state.lastChildId;
  assert.ok(childId);
  assert.equal(env.workspace.sessionIds.includes(childId), false);
  const adopted = await adoptDshBranch(env.ctx, {
    root, decisionId: id, childSessionId: childId, agent: env.agent,
  });
  assert.equal(adopted.ok, true);
  assert.equal(adopted.branch.status, 'forked');
  assert.equal(adopted.branch.childSessionId, childId);
  assert.ok(env.workspace.sessionIds.includes(childId));
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
  const again = await adoptDshBranch(env.ctx, {
    root, decisionId: id, childSessionId: childId, agent: env.agent,
  });
  assert.equal(again.already, true);
  assert.equal(env.state.forkCalls.length, 1);
});

test('a persisted forking state is never blindly retried and can be resolved by adopt', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  env.state.throwAfterCreate = true;
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation }),
    { code: 'DSH_BRANCH_AMBIGUOUS' },
  );
  const childId = env.state.lastChildId;
  let ledger = await readLedger(root);
  let branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.status, 'forking');
  await assert.rejects(executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, resume: true,
    retryId: branch.id }), { code: 'DSH_BRANCH_AMBIGUOUS' });
  const before = env.state.forkCalls.length;
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, resume: true }),
    { code: 'DSH_BRANCH_AMBIGUOUS' },
  );
  assert.equal(env.state.forkCalls.length, before);
  const adopted = await adoptDshBranch(env.ctx, {
    root, decisionId: id, childSessionId: childId, agent: env.agent,
  });
  assert.equal(adopted.ok, true);
  ledger = await readLedger(root);
  branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.status, 'forked');
  assert.equal(branch.childSessionId, childId);
});

test('branch execution fails closed when the anchored session event no longer matches', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  env.sessions.get(sessionId).events.at(-1).data.callId = 'different-call';
  const ledgerBefore = await readFile(ledgerPath(root));
  const fileBefore = await readFile(join(root, '接口.txt'));
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation }),
    { code: 'DSH_ANCHOR_EVENT_MISMATCH' },
  );
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
  assert.deepEqual(await readFile(join(root, '接口.txt')), fileBefore);
  assert.equal(env.state.forkCalls.length, 0);
  assert.equal((await readDshBranches(root)).branches.length, 0);
});

test('the DSH command requires confirm, previews first, and reports completion or safe errors', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const projectForAgent = () => ({ root });
  const call = rawInput => handleDshCommand(env.ctx, projectForAgent, { rawInput, agent: env.agent });
  const help = await call('');
  assert.equal(help.kind, 'success');
  assert.match(help.text, /branch/);
  const preview = await call(`preview ${id}`);
  assert.equal(preview.kind, 'success');
  assert.match(preview.text, /只读预览/);
  assert.match(preview.text, /宿主校验：会话仍存在/);
  const withoutConfirm = await call(`branch ${id}`);
  assert.equal(withoutConfirm.kind, 'success');
  assert.match(withoutConfirm.text, /未确认前不会改文件/);
  assert.equal(env.state.forkCalls.length, 0);
  assert.equal((await call(`branch ${id} confirm`)).kind, 'error');
  const command = preview.text.split('/agent-beat ').at(-1);
  const confirmed = await call(command);
  assert.equal(confirmed.kind, 'success');
  assert.match(confirmed.text, /已回退并创建 DSH 分支/);
  assert.match(confirmed.text, new RegExp(env.state.lastChildId));
  assert.equal(env.state.forkCalls.length, 1);
  const repeated = await call(command);
  assert.equal(repeated.kind, 'error');
  assert.match(repeated.text, /DSH_BRANCH_EXISTS/);
});

test('a decision without a write anchor can preview and branch from its creation anchor', async t => {
  const root = await setup(t);
  const id = await choose(root, { option: 'b' });
  await recordDshCreationAnchor(root, {
    decisionId: id, sessionId: 'session-source', eventSeq: 7, tool: 'write', callId: CALL_ID,
  });
  const preview = await previewDshBranch(root, { id });
  assert.equal(preview.anchorSource, 'creation');
  assert.equal(preview.anchor.artifactId, null);
  assert.equal(preview.anchor.sessionId, 'session-source');
  assert.equal(preview.anchor.eventSeq, 7);
  assert.equal(preview.branch.files.length, 0);

  const env = environment({ root, sourceSessionId: 'session-source', sourceEventSeq: 7 });
  const result = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation });
  assert.equal(result.ok, true);
  assert.deepEqual(env.state.forkCalls, [{ sessionId: 'session-source', atSeq: 7 }]);
  const ledger = await readLedger(root);
  const branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.artifactId, null);
  assert.equal(branch.status, 'forked');
  const forkAnchor = (await readDshAnchors(root, { ledger })).creationAnchors
    .find(anchor => anchor.decisionId === result.forkDecisionId);
  assert.equal(forkAnchor.sessionId, 'session-source');
  assert.equal(forkAnchor.eventSeq, 7);
});

test('the DSH host branch path can be consumed through the host-neutral paired result contract', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const result = await executePairedRollbackDsh(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: (await previewDshBranch(root, { id })).confirmation });
  assert.equal(result.ok, true);
  assert.equal(result.host, 'dsh');
  assert.equal(result.applied, true);
  assert.equal(result.fileApplied, true);
  assert.equal(result.conversation.mode, 'fork-at-anchor');
  assert.equal(result.conversation.sourceSessionId, sessionId);
  assert.equal(result.journalStatus, 'forked');
  const branch = (await readDshBranches(root)).branches[0];
  assert.equal(result.conversation.childSessionId, branch.childSessionId);
  assert.equal(result.rollbackId, branch.id);
});

async function stagedBranch(root, id) {
  const { beginDshBranch } = await import('../src/hosts/dsh/branches.js');
  const view = await previewDshBranch(root, { id });
  const { anchor, branch } = view;
  await beginDshBranch(root, {
    decisionId: id, forkDecisionId: branch.forkDecisionId,
    parentSessionId: anchor.sessionId, parentEventSeq: anchor.eventSeq,
    tool: anchor.tool, callId: anchor.callId, artifactId: anchor.artifactId,
    planHash: branch.planHash, baseRevision: view.revision,
  });
  return view;
}

test('prepared DSH journal recovers the exact committed transaction without repeating file changes', async t => {
  const { reviewRevert } = await import('../src/core/rollback.js');
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const view = await stagedBranch(root, id);
  const opts = { root, decisionId: id, agent: env.agent, resume: true };
  await assert.rejects(executeDshBranch(env.ctx, opts), { code: 'DSH_BRANCH_STATE_CONFLICT' });
  await reviewRevert(root, { id, fork: true, expectedRevision: view.revision,
    expectedHash: view.branch.planHash }, async () => true, undefined, 'dsh-command');
  await writeFile(join(root, '接口.txt'), '回退后用户又做了编辑');
  const result = await executeDshBranch(env.ctx, opts);
  assert.equal(result.forkDecisionId, view.branch.forkDecisionId);
  assert.equal((await readLedger(root)).transactions.length, 1);
  assert.equal(await readFile(join(root, '接口.txt'), 'utf8'), '回退后用户又做了编辑');
  assert.equal(env.state.forkCalls.length, 1);
  await assert.rejects(executeDshBranch(env.ctx, opts), { code: 'DSH_BRANCH_EXISTS' });
  assert.equal(env.state.forkCalls.length, 1);
});

test('an older preview cannot authorize a larger rollback after a crash before commit', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const old = await stagedBranch(root, id);
  await choose(root, { paths: [], key: 'other', dependsOn: [id] });
  const act = confirmation => executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation });
  await assert.rejects(act(old.confirmation), { code: 'PLAN_CHANGED' });
  assert.equal((await readLedger(root)).transactions.length, 0);
  assert.deepEqual(await readFile(join(root, '接口.txt')), after);
  const fresh = await previewDshBranch(root, { id });
  assert.equal(fresh.branch.decisions.length, 2);
  await act(fresh.confirmation);
  assert.deepEqual((await readDshBranches(root)).branches.map(b => b.status), ['failed', 'forked']);
});

test('a proposal anchor wins over the later write and only public conversation text is displayed', async t => {
  const { publicConversation } = await import('../src/hosts/dsh/branch-action.js');
  const { root, id, sessionId } = await anchored(t);
  await recordDshCreationAnchor(root, { decisionId: id, sessionId, eventSeq: 5, tool: 'beat_plan', callId: CALL_ID });
  const view = await previewDshBranch(root, { id });
  assert.equal(view.anchorSource, 'creation');
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: 5, tool: 'beat_plan' });
  const content = text => [{ type: 'text', text }];
  env.sessions.get(sessionId).events.unshift(
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: content('偏好') } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'runtime-context' }, content: content('private') } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [
      { type: 'thinking', text: 'private' }, ...content('方案'), { type: 'tool-call', text: 'private' },
    ] } } });
  const messages = await publicConversation(env.ctx, view.anchor, { root, agent: env.agent });
  assert.deepEqual(messages.map(m => m.text), ['偏好', '方案']);
});
test('prompt-anchored branches reject changed source text and unrelated child transcripts', async t => {
  const { digest } = await import('../src/core/snapshots.js');
  const { validateDshChild } = await import('../src/hosts/dsh/branch-action.js');
  const root = await setup(t);
  const id = await choose(root, { paths: [] });
  const sessionId = 'session-source', eventSeq = 3;
  await recordDshCreationAnchor(root, {
    decisionId: id, sessionId, eventSeq, promptHash: digest('统计订单'), tool: null, callId: null,
  });
  const view = await previewDshBranch(root, { id });
  assert.equal(view.anchorSource, 'prompt');
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const event = text => ({ type: 'user/message', seq: eventSeq,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
  const setPrompt = (sid, text) => { env.sessions.get(sid).events[eventSeq] = event(text); };
  setPrompt(sessionId, '其他要求');
  const execute = () => executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent, confirmation: view.confirmation });
  await assert.rejects(execute(), { code: 'DSH_ANCHOR_EVENT_MISMATCH' });
  assert.equal((await readLedger(root)).transactions.length, 0);
  setPrompt(sessionId, '统计订单');
  const result = await execute();
  assert.equal(await validateDshChild(env.ctx, result.branch, result.childSessionId, root), 4);
  setPrompt(result.childSessionId, '另一段对话');
  await assert.rejects(validateDshChild(env.ctx, result.branch, result.childSessionId, root),
    { code: 'DSH_ANCHOR_EVENT_MISMATCH' });
});

test('an unrelated RPC result is never recorded as success, even when the tool event matches', async t => {
  const { root, id, sessionId, eventSeq } = await anchored(t, { eventSeq: 70 });
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  const { ctx, sessions, agent, workspace } = env;
  const lookup = ctx.get.bind(ctx);
  ctx.get = name => name === 'sessionController' ? {
    async fork(request) {
      const { sessionId: child } = await lookup(name).fork(request);
      sessions.get(child).events[1].data = { secret: 'unrelated' };
      return { sessionId: child };
    },
  } : lookup(name);
  const call = rawInput => handleDshCommand(ctx, () => ({ root }), { rawInput, agent });
  const { confirmation } = await previewDshBranch(root, { id });
  const failed = await call('branch ' + id + ' confirm ' + confirmation);
  assert.equal(failed.kind, 'error');
  assert.match(failed.text, /adopt/);
  assert.doesNotMatch(failed.text, /retry|unrelated/);
  const [pending] = (await readDshBranches(root)).branches;
  assert.equal(pending.status, 'forking');
  assert.equal(pending.childSessionId, null);
  const childSessionId = env.state.lastChildId;
  const adopt = () => adoptDshBranch(ctx, { root, decisionId: id, agent, childSessionId });
  await assert.rejects(adopt(), { code: 'DSH_ANCHOR_EVENT_MISMATCH' });
  sessions.get(childSessionId).events[1].data = {};
  sessions.get(sessionId).events.at(-1).data.callId = 'changed';
  await assert.rejects(adopt(), { code: 'DSH_ANCHOR_EVENT_MISMATCH' });
  sessions.get(sessionId).events.at(-1).data.callId = CALL_ID;
  sessions.get(childSessionId).inheritedEventCount++;
  await assert.rejects(adopt(), { code: 'DSH_ANCHOR_EVENT_MISMATCH' });
  sessions.get(childSessionId).inheritedEventCount--;
  workspace.sessionIds.pop();
  ctx.get = name => name === 'workspaceRegistry'
    ? { list: () => [workspace, { id: 'other', sessionIds: [childSessionId] }] } : lookup(name);
  await assert.rejects(adopt(), { code: 'DSH_ANCHOR_SESSION_MISMATCH' });
  ctx.get = lookup;
  const before = await readFile(ledgerPath(root));
  const journal = JSON.parse(await readFile(dshBranchPath(root)));
  journal.branches[0].transactionId = 'tx_unrelated';
  await writeFile(dshBranchPath(root), JSON.stringify(journal));
  await assert.rejects(adopt(), { code: 'DSH_BRANCH_STATE_CONFLICT' });
  assert.equal(workspace.sessionIds.length, 1);
  journal.branches[0].transactionId = pending.transactionId;
  await writeFile(dshBranchPath(root), JSON.stringify(journal));
  const again = await adopt();
  assert.equal(again.childSessionId, childSessionId);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  assert.equal(env.state.forkCalls.length, 1);
});

test('a resumed workbench verifies owner, source, fork and journal version before explicit adoption', async t => {
  const { registerWorkbench } = await import('../src/hosts/dsh/workbench.js');
  const { root, id, sessionId, eventSeq } = await anchored(t);
  const env = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  env.state.throwAfterCreate = true;
  await assert.rejects(executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent,
    confirmation: (await previewDshBranch(root, { id })).confirmation }), { code: 'DSH_BRANCH_AMBIGUOUS' });
  const before = await readFile(ledgerPath(root));
  const [pending] = (await readDshBranches(root)).branches;
  const restarted = environment({ root, sourceSessionId: sessionId, sourceEventSeq: eventSeq });
  for (const [sid, value] of env.sessions) restarted.sessions.set(sid, structuredClone(value));
  let handler;
  const ctx = restarted.ctx;
  ctx.agents = { get: sid => ({ session: { id: sid, header: { cwd: root } } }) };
  ctx.connection = { rpc: { handle(_, fn) { handler = fn; } } };
  registerWorkbench(ctx, { projectForAgent: () => ({ root }) });
  const rpc = (method, payload, kind = 'owner') => handler(method, payload, undefined, { principal: { kind } });
  const payload = async sid => {
    const { value } = await rpc('snapshot', { sessionId: sid });
    const node = value.decisions.find(d => d.id === pending.forkDecisionId);
    assert.equal(node.branch.inSource, sid === sessionId);
    assert.equal(node.branch.action, 'adopt');
    return { expectedRevision: value.revision, scopeId: value.scopeId, snapshotKey: value.snapshotKey,
      sessionId: sid, decisionId: node.id, branchId: node.branch.id, updatedAt: node.branch.updatedAt,
      childSessionId: env.state.lastChildId, action: 'adopt' };
  };
  const request = await payload(sessionId);
  const act = (patch, kind) => rpc('recover-branch', { ...request, ...patch }, kind);
  assert.equal((await act({}, 'guest')).ok, false);
  assert.equal((await act(await payload('other'))).ok, false);
  // After a host restart only the persisted session is available.
  ctx.agents = new Map();
  assert.equal((await rpc('snapshot', { sessionId: 'missing' })).value.initialized, false);
  restarted.workspace.path = join(root, 'missing-workspace');
  assert.equal((await rpc('snapshot', { sessionId })).value.initialized, false);
  assert.equal((await act()).ok, false);
  restarted.workspace.path = root;
  assert.deepEqual(await payload(sessionId), request);
  for (const change of [{ branchId: 'other' }, { decisionId: id }, { updatedAt: null }, { action: 'retry',
    confirmation: 'no-child' }, { action: 'resume' }, { childSessionId: sessionId }]) {
    assert.equal((await act(change)).ok, false);
  }
  assert.equal((await act()).ok, true);
  assert.equal((await act()).ok, false);
  assert.equal(restarted.state.forkCalls.length, 0);
  assert.deepEqual(restarted.workspace.sessionIds, [sessionId, env.state.lastChildId]);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});
