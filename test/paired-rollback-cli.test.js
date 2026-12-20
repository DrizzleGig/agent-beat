import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLedger, ledgerPath } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';
import { join, dirname } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import {
  adoptPairedRollbackConversation, getPairedRollback, readPairedRollbacks,
  planPairedRollback, resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import {
  beginPairedRollback, beginPairedRollbackConversation, markPairedRollbackFiles, readPairedRecovery,
} from '../src/hosts/paired-rollback-journal.js';
import { cliSource } from '../src/hosts/session-boundary.js';
import { executePairedRollbackCli, resumePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';
import { pair } from '../scripts/fixture.js';

const bin = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));

async function hostFiles(root, host) {
  const session = { host, cwd: root, id: 'host-session-' + host };
  const home = join(root, 'private-home');
  const env = { CODEX_HOME: home, CLAUDE_CONFIG_DIR: home };
  const save = async (id, rows) => {
    const path = join(home, host === 'codex-cli' ? 'sessions' : 'projects', id + '.jsonl');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  };
  const transcript = async (id, prompt, { cwd = root, first = 'secret prompt', parent = session.id, ordinal = 4 } = {}) => {
    const messages = [['user', first], ['assistant', 'private response'], ['assistant', 'third']];
    if (host === 'codex-cli') {
      const meta = { id, cwd, ...(prompt && { forked_from_id: parent, forked_from_ordinal_exclusive: ordinal }) };
      return save(id, [{ type: 'session_meta', payload: meta },
        ...(prompt ? [['user', prompt]] : messages).map(([role, text], i) => ({
          type: 'response_item', payload: { type: 'message', role, id: 'm' + (i + 1),
            content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
        }))]);
    }
    if (prompt) messages.push(['user', prompt]);
    await save(id, messages.map(([type, text], i) => ({ type, sessionId: id, cwd, uuid: 'm' + (i + 1),
      parentUuid: i ? 'm' + i : null, message: { role: type, content: text } })));
  };
  await transcript(session.id);
  return { session, env, transcript };
}

const claudeOutput = child => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, session_id: child,
});

test('CLI execution commits real files, records pending, then completes with the parsed child id', async t => {
  const { root, id } = await pair(t);
  const { session, env, transcript } = await hostFiles(root, 'claude-code');
  let called = null;
  const result = await executePairedRollbackCli(root, {
    host: 'claude-code', decisionId: id, session, env, atMessageId: 'm3', prompt: '继续最新一轮',
    executable: 'fake-claude', confirm: async plan => plan.conversation.mode === 'fork-latest',
    runProcess: async (command, args, options) => {
      called = { command, args, options };
      const during = await readPairedRollbacks(root);
      assert.equal(during.records.length, 1);
      assert.equal(during.records[0].status, 'conversation-pending');
      await transcript('child-claude-1', args.at(-1));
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
  const { session, env, transcript } = await hostFiles(root, 'codex-cli');
  let argsSeen = null;
  const result = await executePairedRollbackCli(root, {
    host: 'codex-cli', decisionId: id, session, env, atMessageId: 'm3',
    prompt: '继续 codex', executable: 'fake-codex', confirm: async () => true,
    runProcess: async (command, args) => {
      argsSeen = args;
      await transcript('child-codex-1', args.at(-1));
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
  const { session, env, transcript } = await hostFiles(root, 'claude-code');
  const result = await executePairedRollbackCli(root, {
    host: 'claude-code', decisionId: id, session, env, atMessageId: 'm3', prompt: '继续',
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
  const adopt = () => adoptPairedRollbackConversation(root, result.rollbackId, { childSessionId: 'found', env });
  await assert.rejects(adopt(), { code: 'SESSION_EVIDENCE_NOT_FOUND' });
  for (const patch of [{ first: 'different' }, { cwd: dirname(root) }]) {
    await transcript('found', '继续', patch);
    await assert.rejects(adopt(), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  }
  await transcript('found', 'wrong continuation');
  await assert.rejects(adopt(), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  await transcript('found', '继续');
  const adopted = await adopt();
  assert.equal(adopted.status, 'completed');
  assert.equal(adopted.adopted, true);
  assert.deepEqual(await adopt(), adopted);
  assert.doesNotMatch(JSON.stringify(adopted), /secret prompt|private response|继续/);
});

test('the observed CLI source must match before confirmation and again immediately before reverting', async t => {
  const { root, id } = await pair(t);
  const { session, env, transcript } = await hostFiles(root, 'claude-code');
  const before = await readFile(ledgerPath(root));
  const options = { host: session.host, session, env, atMessageId: 'latest', decisionId: id,
    prompt: 'next', executable: 'fake', confirm: () => true, runProcess() { assert.fail('must not launch'); } };
  for (const change of [{ hostSessionId: 'other' }, { session: { ...session, cwd: dirname(root) } },
    { surface: 'desktop' }, { cwd: dirname(root) }]) {
    await assert.rejects(executePairedRollbackCli(root, { ...options, ...change }));
  }
  const early = await executePairedRollbackCli(root, { ...options, atMessageId: 'm2' });
  assert.equal(early.ok, false);
  await assert.rejects(executePairedRollbackCli(root, { ...options, confirm: async plan => {
    assert.equal(plan.atMessageId, 'm3');
    await transcript(session.id, 'late edit');
    return true;
  } }), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  assert.deepEqual((await readPairedRollbacks(root)).records, []);
});

test('a mismatched Codex child remains pending until a verified explicit adoption', async t => {
  const { root, id } = await pair(t);
  const { session, env, transcript } = await hostFiles(root, 'codex-cli');
  const result = await executePairedRollbackCli(root, { host: session.host, session, env,
    atMessageId: 'latest', decisionId: id, prompt: 'next', executable: 'fake', confirm: () => true,
    runProcess: async () => {
      await transcript('child', 'next', { parent: 'other' });
      return { status: 0, stdout: JSON.stringify({ type: 'thread.started', thread_id: 'child' }) };
    } });
  assert.equal(result.journalStatus, 'conversation-pending');
  assert.equal(result.code, 'SESSION_EVIDENCE_LINK_MISMATCH');
  const before = await readFile(ledgerPath(root));
  const adopt = () => adoptPairedRollbackConversation(root, result.rollbackId, { env, childSessionId: 'child' });
  await assert.rejects(adopt(), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  await transcript('child', 'next', { ordinal: 3 });
  await assert.rejects(adopt(), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  assert.equal((await resumePairedRollbackCli(root, { rollbackId: result.rollbackId })).code,
    'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT');
  await transcript('child', 'next');
  const run = args => execFileSync(process.execPath, [bin, ...args],
    { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true });
  const show = ['paired', '--id', result.rollbackId];
  const { recovery, records } = JSON.parse(run([...show, '--json']));
  assert.equal(recovery[0].action, 'verify-and-adopt');
  assert.equal(recovery[0].brief, 'agent-beat resume --id ' + records[0].forkDecisionId);
  assert.match(run(show), /请勿重试/);
  const brief = run(['resume', '--id', records[0].forkDecisionId]);
  assert.match(brief, /等待人工选择/);
  assert.doesNotMatch(brief, /secret prompt|private response/);
  const adopted = JSON.parse(run([...show, '--adopt', '--child', 'child', '--json']));
  assert.equal(adopted.evidenceVerified, true);
  assert.equal(adopted.record.childSessionId, 'child');
  assert.equal((await adopt()).adopted, true);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('a legacy CLI fork without a boundary retains its brief and cannot adopt an arbitrary id', async t => {
  const { root, id } = await pair(t);
  const { session, env } = await hostFiles(root, 'claude-code');
  const options = { host: session.host, sessionId: session.id, decisionId: id, surface: 'cli',
    atMessageId: 'm3', strategy: 'fork-latest', mode: 'fork-latest' };
  const { messages } = await cliSource(root, { ...options, env, prompt: 'next' });
  const plan = await planPairedRollback(root, { ...options, session: { ...session, messages } });
  const record = await beginPairedRollback(root, { ...options, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision });
  const { revision, transaction } = await reviewRevert(root, {
    id, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
  }, async () => true, undefined, 'local-terminal');
  await assert.rejects(markPairedRollbackFiles(root, record.id, { revision, transactionId: 'wrong' }),
    { code: 'PAIRED_ROLLBACK_STATE_CONFLICT' });
  await markPairedRollbackFiles(root, record.id, { revision, transactionId: transaction.id });
  await beginPairedRollbackConversation(root, record.id);
  const before = await readFile(ledgerPath(root));
  const [advice] = (await readPairedRecovery(root, record.id)).recovery;
  assert.equal(advice.action, 'brief');
  assert.equal(advice.brief, 'agent-beat resume --id ' + transaction.forkId);
  assert.equal((await resumePairedRollbackCli(root, { rollbackId: record.id })).code, 'SESSION_EVIDENCE_NOT_FOUND');
  await assert.rejects(adoptPairedRollbackConversation(root, record.id, { childSessionId: 'guess', env }),
    { code: 'PAIRED_ROLLBACK_STATE_CONFLICT' });
  assert.equal((await getPairedRollback(root, record.id)).status, 'conversation-pending');
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('a CLI restart reconciles a committed prepared record and only one caller can fork', async t => {
  const { root, id } = await pair(t);
  const { session, env, transcript } = await hostFiles(root, 'claude-code');
  const host = session.host, prompt = 'next';
  const source = await cliSource(root, { host, sessionId: session.id, env, prompt });
  const options = { host, decisionId: id, atMessageId: 'm3', strategy: 'fork-latest', surface: 'cli' };
  const plan = await planPairedRollback(root, { ...options, session: { ...session, messages: source.messages } });
  const record = await beginPairedRollback(root, { ...options, sessionId: session.id,
    mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId, planHash: plan.planHash,
    baseRevision: plan.revision, cliBoundary: source.cliBoundary });
  const advice = async () => (await readPairedRecovery(root, record.id)).recovery[0].action;
  assert.equal(await advice(), 'abandon-uncommitted');
  const revert = await reviewRevert(root, {
    id, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
  }, async () => true, undefined, 'local-terminal');
  assert.equal(await advice(), 'confirm-conversation');
  assert.equal((await getPairedRollback(root, record.id)).status, 'prepared');
  assert.equal((await resumePairedRollbackSimulation(root, { rollbackId: record.id, session })).code,
    'PAIRED_CLI_REQUIRED');
  const before = await readFile(ledgerPath(root));
  let calls = 0;
  const resume = confirm => resumePairedRollbackCli(root, {
    host, session, env, prompt, executable: 'fake', confirm, rollbackId: record.id,
    runProcess: async () => {
      calls++;
      await transcript('only-child', prompt);
      return { status: 0, stdout: claudeOutput('only-child') };
    },
  });
  await assert.rejects(resume(async recovery => {
    assert.equal(recovery.file.transactionId, revert.transaction.id);
    assert.equal((await resume(() => true)).journalStatus, 'completed');
    return true;
  }), { code: 'PAIRED_ROLLBACK_STATE_CONFLICT' });
  assert.equal(calls, 1);
  assert.equal(await advice(), 'completed');
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});

test('a spawn failure is explicitly retryable once with the same source and prompt, without file replay', async t => {
  const { root, id } = await pair(t);
  const { session, env, transcript } = await hostFiles(root, 'claude-code');
  const options = { host: session.host, session, env, atMessageId: 'm3', decisionId: id,
    prompt: 'next', executable: join(root, 'missing-program'), confirm: () => true };
  const failed = await executePairedRollbackCli(root, options);
  assert.equal(failed.journalStatus, 'conversation-failed');
  const before = await readFile(ledgerPath(root));
  const file = join(root, '接口.txt');
  await writeFile(file, '作者自己的补充');
  let attempts = 0;
  const resume = patch => resumePairedRollbackCli(root, { ...options, rollbackId: failed.rollbackId,
    runProcess: async () => {
      attempts++;
      await transcript('retried', 'next');
      return { status: 0, stdout: claudeOutput('retried') };
    }, ...patch });
  assert.equal((await resume({ confirm: () => false })).canceled, true);
  for (const change of [{ hostSessionId: 'wrong-source' }, { surface: 'desktop' },
    { decisionId: 'd-1000' }, { forkDecisionId: 'd-1001' }]) {
    await assert.rejects(resume(change), { code: 'PAIRED_ROLLBACK_STATE_CONFLICT' });
  }
  await assert.rejects(resume({ prompt: 'different' }), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  assert.equal((await resume()).journalStatus, 'completed');
  assert.equal((await resume()).already, true);
  assert.equal(attempts, 1);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
  assert.equal(await readFile(file, 'utf8'), '作者自己的补充');
});
