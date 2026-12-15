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
  dshBranchPath, readDshBranches, transitionDshBranch,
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
    events: [{ seq: sourceEventSeq, type: 'tool/call', data: { callId, name: tool } }],
  });
  const workspace = {
    id: 'workspace-1',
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
              events: parent.events.filter(event => event.seq <= atSeq),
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
  const result = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent });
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
  env.state.failNextFork = 'FORK_TRANSPORT';
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent }),
    { code: 'DSH_BRANCH_FORK_FAILED' },
  );
  let ledger = await readLedger(root);
  const revision = ledger.revision;
  assert.equal(ledger.transactions.length, 1);
  let branch = (await readDshBranches(root, { ledger })).branches[0];
  assert.equal(branch.status, 'fork-failed');
  assert.equal(branch.errorCode, 'FORK_TRANSPORT');
  assert.equal(branch.childSessionId, null);
  assert.equal(env.state.forkCalls.length, 1);

  const retry = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent });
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
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent }),
    { code: 'DSH_BRANCH_FORK_FAILED' },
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
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent }),
    { code: 'DSH_BRANCH_FORK_FAILED' },
  );
  const childId = env.state.lastChildId;
  let ledger = await readLedger(root);
  let branch = (await readDshBranches(root, { ledger })).branches[0];
  const moved = await transitionDshBranch(root, branch.id, {
    from: 'fork-failed', to: 'forking', patch: { errorCode: null },
  });
  assert.equal(moved.updated, true);
  const before = env.state.forkCalls.length;
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent }),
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
  env.sessions.get(sessionId).events[0].data.callId = 'different-call';
  const ledgerBefore = await readFile(ledgerPath(root));
  const fileBefore = await readFile(join(root, '接口.txt'));
  await assert.rejects(
    executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent }),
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
  const confirmed = await call(`branch ${id} confirm`);
  assert.equal(confirmed.kind, 'success');
  assert.match(confirmed.text, /已回退并创建 DSH 分支/);
  assert.match(confirmed.text, new RegExp(env.state.lastChildId));
  assert.equal(env.state.forkCalls.length, 1);
  const repeated = await call(`branch ${id} confirm`);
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
  const result = await executeDshBranch(env.ctx, { root, decisionId: id, agent: env.agent });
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
  const result = await executePairedRollbackDsh(env.ctx, { root, decisionId: id, agent: env.agent });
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
