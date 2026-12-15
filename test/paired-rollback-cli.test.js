import test from 'node:test';
import assert from 'node:assert/strict';
import { readLedger } from '../src/core/index.js';
import {
  adoptPairedRollbackConversation, getPairedRollback, readPairedRollbacks,
  resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import { executePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';
import { pair } from '../scripts/fixture.js';

const sessionFor = host => ({
  id: `host-session-${host}`, host, cwd: 'D:/work/demo',
  messages: [
    { id: 'm1', role: 'user', text: '开始' },
    { id: 'm2', role: 'assistant', text: '需要决定' },
    { id: 'm3', role: 'user', text: '最新一轮' },
  ],
});

const claudeOutput = child => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, session_id: child,
});

test('CLI execution commits real files, records pending, then completes with the parsed child id', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  let called = null;
  const result = await executePairedRollbackCli(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm3', prompt: '继续最新一轮',
    executable: 'fake-claude', confirm: async plan => plan.conversation.mode === 'fork-latest',
    runProcess: async (command, args, options) => {
      called = { command, args, options };
      const during = await readPairedRollbacks(root);
      assert.equal(during.records.length, 1);
      assert.equal(during.records[0].status, 'conversation-pending');
      return { status: 0, stdout: claudeOutput('child-claude-1'), stderr: '', error: null, timedOut: false };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.applied, true);
  assert.equal(result.journalStatus, 'completed');
  assert.equal(result.conversation.mode, 'fork-latest');
  assert.equal(result.conversation.childSessionId, 'child-claude-1');
  assert.equal(result.adopted, false);
  assert.equal(called.command, 'fake-claude');
  assert.ok(called.args.includes('--fork-session'));
  assert.ok(called.args.includes('--resume'));
  assert.equal(called.args.at(-1), '继续最新一轮');
  const record = await getPairedRollback(root, result.rollbackId);
  assert.equal(record.status, 'completed');
  assert.equal(record.childSessionId, 'child-claude-1');
  assert.equal(record.adopted, false);
  assert.equal(record.strategy, 'fork-latest');
  assert.equal(record.surface, 'cli');
  assert.equal((await readLedger(root)).revision, result.revision);
});

test('Codex CLI execution uses exec fork JSONL parsing and completes the journal', async t => {
  const { root, id } = await pair(t);
  let argsSeen = null;
  const result = await executePairedRollbackCli(root, {
    host: 'codex-cli', decisionId: id, session: sessionFor('codex-cli'), atMessageId: 'm3',
    prompt: '继续 codex', executable: 'fake-codex', confirm: async () => true,
    runProcess: async (command, args) => {
      argsSeen = args;
      return {
        status: 0, stderr: '', error: null, timedOut: false,
        stdout: [
          JSON.stringify({ type: 'thread.started', thread_id: 'child-codex-1' }),
          JSON.stringify({ type: 'turn.completed' }),
        ].join('\n'),
      };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.conversation.childSessionId, 'child-codex-1');
  assert.deepEqual(argsSeen.slice(0, 3), ['exec', 'fork', '--json']);
  assert.equal(argsSeen.at(-2), 'host-session-codex-cli');
  assert.equal(argsSeen.at(-1), '继续 codex');
  const record = await getPairedRollback(root, result.rollbackId);
  assert.equal(record.status, 'completed');
  assert.equal(record.adopted, false);
});

test('a failed CLI process leaves conversation-pending for explicit adopt instead of retrying', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const result = await executePairedRollbackCli(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm3', prompt: '继续',
    executable: 'fake-claude', confirm: async () => true,
    runProcess: async () => ({ status: 1, stdout: '', stderr: 'simulated CLI failure', error: null, timedOut: false }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.fileApplied, true);
  assert.equal(result.journalStatus, 'conversation-pending');
  assert.equal(result.code, 'CLI_FORK_PROCESS_FAILED');
  const pending = await getPairedRollback(root, result.rollbackId);
  assert.equal(pending.status, 'conversation-pending');
  const before = await readLedger(root);
  const retry = await resumePairedRollbackSimulation(root, {
    rollbackId: result.rollbackId, session,
  });
  assert.equal(retry.ok, false);
  assert.equal(retry.code, 'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT');
  assert.equal((await readLedger(root)).revision, before.revision);
  const adopted = await adoptPairedRollbackConversation(root, result.rollbackId, {
    childSessionId: 'externally-observed-child',
  });
  assert.equal(adopted.status, 'completed');
  assert.equal(adopted.adopted, true);
});
