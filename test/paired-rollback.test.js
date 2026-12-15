import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ledgerPath, readLedger } from '../src/core/index.js';
import { previewRevert, reviewRevert } from '../src/core/rollback.js';
import {
  CONVERSATION_HOSTS, CONVERSATION_ROLLBACK_MODES as M, planConversationRollback,
} from '../src/hosts/conversation-rollback.js';
import {
  adoptPairedRollbackConversation, beginPairedRollbackConversation,
  executePairedRollbackSimulation, getPairedRollback, planPairedRollback,
  readPairedRollbacks, resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import {
  abandonPairedRollback, beginPairedRollback, markPairedRollbackFiles,
} from '../src/hosts/paired-rollback-journal.js';
import { original, pair } from '../scripts/fixture.js';

const sessionFor = host => ({
  id: `session-${host}`, host, cwd: 'D:/work/demo',
  messages: [
    { id: 'm1', role: 'user', text: '开始' },
    { id: 'm2', role: 'assistant', text: '需要决定' },
    { id: 'm3', role: 'user', text: '后来的内容' },
  ],
});

test('paired rollback preview combines the real core file plan with every host conversation route', async t => {
  const { root, id } = await pair(t);
  const ledgerBefore = await readFile(ledgerPath(root));
  const fileBefore = await readFile(join(root, '接口.txt'));
  const newFileBefore = await readFile(join(root, 'new.md'));
  const filePreview = await previewRevert(root, { id, fork: true });
  for (const host of CONVERSATION_HOSTS) {
    const session = sessionFor(host.id);
    const plan = await planPairedRollback(root, {
      host: host.id, decisionId: id, session, atMessageId: 'm2',
    });
    assert.equal(plan.ok, true, host.id);
    assert.equal(plan.previewOnly, true, host.id);
    assert.equal(plan.applied, false, host.id);
    assert.equal(plan.requiresConfirmation, true, host.id);
    assert.equal(plan.decisionId, id, host.id);
    assert.equal(plan.revision, filePreview.revision, host.id);
    assert.equal(plan.planHash, filePreview.planHash, host.id);
    assert.equal(plan.forkDecisionId, filePreview.forkId, host.id);
    assert.equal(plan.file.files.length, 2, host.id);
    assert.deepEqual(plan.file.files.map(file => file.path).sort(), ['new.md', '接口.txt'].sort());
    assert.equal(plan.file.facts.length, 1, host.id);
    assert.equal(plan.steps.length, 2, host.id);
    assert.equal(plan.steps[0].kind, 'files', host.id);
    assert.equal(plan.steps[0].confirmationRequired, true, host.id);
    assert.equal(plan.steps[1].kind, 'conversation', host.id);
    assert.equal(plan.conversation.ok, true, host.id);
    assert.equal(plan.conversation.mode,
      planConversationRollback(host.id, { session, atMessageId: 'm2' }).mode, host.id);
    assert.ok(Object.values(M).includes(plan.conversation.mode), host.id);
    assert.deepEqual(plan.conversation.boundary, {
      messageId: 'm2', messageIndex: 1, keepMessages: 2, totalMessages: 3,
    }, host.id);
  }
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
  assert.deepEqual(await readFile(join(root, '接口.txt')), fileBefore);
  assert.deepEqual(await readFile(join(root, 'new.md')), newFileBefore);
});

test('a host that lacks the requested conversation mode returns a structured non-applied result', async t => {
  const { root, id } = await pair(t);
  const ledgerBefore = await readFile(ledgerPath(root));
  const result = await planPairedRollback(root, {
    host: 'codex-cli', decisionId: id, session: sessionFor('codex-cli'),
    atMessageId: 'm2', strategy: M.FORK_AT_ANCHOR,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'CONVERSATION_MODE_UNSUPPORTED');
  assert.equal(result.applied, false);
  assert.deepEqual(result.steps, []);
  assert.equal(result.file.files.length, 2);
  assert.equal(result.conversation.ok, false);
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);

  const fallback = await planPairedRollback(root, {
    host: 'codex-cli', decisionId: id, session: sessionFor('codex-cli'), atMessageId: 'm2',
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.conversation.mode, M.CONTINUE_BRIEF);
  assert.equal(fallback.conversation.fallback, true);
  assert.ok(fallback.warnings.includes('HOST_FORK_IS_LATEST_ONLY'));
});

test('paired preview carries the surface-gated conversation mode into its plan', async t => {
  const { root, id } = await pair(t);
  const cli = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session: sessionFor('claude-code'),
    atMessageId: 'm2', surface: 'cli',
  });
  const vscode = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session: sessionFor('claude-code'),
    atMessageId: 'm2', surface: 'vscode',
  });
  assert.equal(cli.ok, true);
  assert.equal(cli.surface, 'cli');
  assert.equal(cli.capabilityScope, 'surface');
  assert.equal(cli.conversation.mode, M.REWIND_AT_ANCHOR);
  assert.equal(vscode.conversation.mode, M.FORK_AT_ANCHOR);
  await assert.rejects(planPairedRollback(root, {
    host: 'dsh', decisionId: id, session: sessionFor('dsh'),
    atMessageId: 'm2', surface: 'vscode',
  }), { code: 'UNSUPPORTED_CONVERSATION_SURFACE' });
});

test('paired preview and its persistent journal carry the host version gate', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('kiro');
  const params = {
    host: 'kiro', decisionId: id, session, atMessageId: 'm2', surface: 'ide',
    hostVersion: '1.4.214',
  };
  const preview = await planPairedRollback(root, params);
  assert.equal(preview.ok, true);
  assert.equal(preview.hostVersion, '1.4.214');
  assert.equal(preview.conversation.mode, M.CONTINUE_BRIEF);
  assert.ok(preview.warnings.includes('HOST_VERSION_BELOW_MINIMUM'));
  assert.equal(preview.versionWarnings[0].required, '1.4.215');

  const result = await executePairedRollbackSimulation(root, {
    ...params, confirm: async () => true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.conversation.mode, M.CONTINUE_BRIEF);
  const record = await getPairedRollback(root, result.rollbackId);
  assert.equal(record.hostVersion, '1.4.214');
  assert.equal(record.surface, 'ide');
  assert.equal(record.mode, M.CONTINUE_BRIEF);
});

test('paired preview and journal resolve hostVersion from a matching hostProbe when no explicit version is given', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('kiro');
  const hostProbe = { host: 'kiro', surface: 'ide', version: '1.4.214' };
  const preview = await planPairedRollback(root, {
    host: 'kiro', decisionId: id, session, atMessageId: 'm2', surface: 'ide', hostProbe,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.hostVersion, '1.4.214');
  assert.equal(preview.hostVersionSource, 'hostProbe');
  assert.equal(preview.conversation.mode, M.CONTINUE_BRIEF);
  assert.ok(preview.warnings.includes('HOST_VERSION_BELOW_MINIMUM'));

  const result = await executePairedRollbackSimulation(root, {
    host: 'kiro', decisionId: id, session, atMessageId: 'm2', surface: 'ide',
    hostProbe, confirm: async () => true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.hostVersion, '1.4.214');
  const record = await getPairedRollback(root, result.rollbackId);
  assert.equal(record.hostVersion, '1.4.214');
  assert.equal(record.mode, M.CONTINUE_BRIEF);
});

test('paired preview fails closed on file drift or a missing conversation boundary and writes nothing', async t => {
  const { root, id } = await pair(t);
  const ledgerBefore = await readFile(ledgerPath(root));
  await assert.rejects(planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session: sessionFor('claude-code'),
    atMessageId: 'missing',
  }), { code: 'CONVERSATION_BOUNDARY_NOT_FOUND' });
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);

  await writeFile(join(root, '接口.txt'), 'user edited after the preview');
  await assert.rejects(planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session: sessionFor('claude-code'),
    atMessageId: 'm2',
  }), { code: 'ARTIFACT_DRIFT' });
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
});

test('confirmed paired simulation commits the real file transaction first and then models the host conversation', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const preview = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  let seen = null;
  const result = await executePairedRollbackSimulation(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
    async confirm(plan) {
      seen = plan;
      // The confirm callback runs before any write.
      assert.equal(await readFile(join(root, '接口.txt'), 'utf8'), '用户未提交的改动\r\nv2\r\n');
      return true;
    },
  });
  assert.equal(seen.planHash, preview.planHash);
  assert.equal(result.ok, true);
  assert.equal(result.applied, true);
  assert.equal(result.fileApplied, true);
  assert.equal(result.previewOnly, false);
  assert.equal(result.journalStatus, 'completed');
  assert.equal(typeof result.rollbackId, 'string');
  assert.equal(result.forkDecisionId, preview.forkDecisionId);
  assert.equal(result.revision, preview.revision + 1);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  await assert.rejects(readFile(join(root, 'new.md')), { code: 'ENOENT' });
  assert.equal(result.conversation.mode, M.FORK_AT_ANCHOR);
  assert.deepEqual(result.conversation.resultSession.messages.map(message => message.id), ['m1', 'm2']);
  assert.deepEqual(session.messages.map(message => message.id), ['m1', 'm2', 'm3']);
  const record = await getPairedRollback(root, result.rollbackId);
  assert.equal(record.status, 'completed');
  assert.equal(record.forkDecisionId, result.forkDecisionId);
  assert.equal(record.transactionId, result.file.transactionId);
  assert.equal(record.childSessionId, 'session-claude-code~fork');
  const again = await resumePairedRollbackSimulation(root, { rollbackId: result.rollbackId });
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(again.status, 'completed');
});

test('a declined confirmation leaves the core ledger and files untouched', async t => {
  const { root, id } = await pair(t);
  const ledgerBefore = await readFile(ledgerPath(root));
  const fileBefore = await readFile(join(root, '接口.txt'));
  const result = await executePairedRollbackSimulation(root, {
    host: 'claude-code', decisionId: id, session: sessionFor('claude-code'),
    atMessageId: 'm2', confirm: async () => false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.applied, false);
  assert.equal(result.canceled, true);
  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
  assert.deepEqual(await readFile(join(root, '接口.txt')), fileBefore);
});

test('resume reconciles a crash after the file transaction but before the journal was advanced', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  const record = await beginPairedRollback(root, {
    host: plan.host, decisionId: id, sessionId: session.id, atMessageId: 'm2',
    strategy: 'auto', mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision,
  });
  await reviewRevert(root, {
    id, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
  }, async () => true, undefined, 'local-terminal');
  // Simulate process death after core committed the file transaction and
  // before markPairedRollbackFiles could run.
  assert.equal((await getPairedRollback(root, record.id)).status, 'prepared');
  const ledgerAfterFiles = await readLedger(root);
  const resumed = await resumePairedRollbackSimulation(root, {
    rollbackId: record.id, session,
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.conversation.mode, M.FORK_AT_ANCHOR);
  const updated = await getPairedRollback(root, record.id);
  assert.equal(updated.status, 'completed');
  assert.equal(updated.revision, ledgerAfterFiles.revision);
  assert.equal(updated.transactionId, ledgerAfterFiles.transactions[0].id);
  assert.equal((await readLedger(root)).revision, ledgerAfterFiles.revision,
    'resuming the conversation step must not revert files a second time');
  assert.equal((await readPairedRollbacks(root)).records.length, 1);
});

test('conversation-pending requires explicit adopt and resume never reruns the side effect', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  const record = await beginPairedRollback(root, {
    host: plan.host, decisionId: id, sessionId: session.id, atMessageId: 'm2',
    strategy: 'auto', mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision,
  });
  const fileResult = await reviewRevert(root, {
    id, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
  }, async () => true, undefined, 'local-terminal');
  await markPairedRollbackFiles(root, record.id, {
    revision: fileResult.revision, transactionId: fileResult.transaction.id,
  });
  await beginPairedRollbackConversation(root, record.id);
  assert.equal((await getPairedRollback(root, record.id)).status, 'conversation-pending');

  const before = await readLedger(root);
  const resumed = await resumePairedRollbackSimulation(root, { rollbackId: record.id, session });
  assert.equal(resumed.ok, false);
  assert.equal(resumed.status, 'conversation-pending');
  assert.equal(resumed.code, 'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT');
  assert.equal((await readLedger(root)).revision, before.revision,
    'an ambiguous conversation step must not rerun the file revert');

  await assert.rejects(
    adoptPairedRollbackConversation(root, record.id, { childSessionId: session.id }),
    { code: 'PAIRED_ROLLBACK_CHILD_NOT_NEW' },
  );
  assert.equal((await getPairedRollback(root, record.id)).status, 'conversation-pending');
  const adopted = await adoptPairedRollbackConversation(root, record.id, {
    childSessionId: 'host-child-session-123',
  });
  assert.equal(adopted.status, 'completed');
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.childSessionId, 'host-child-session-123');
  const again = await adoptPairedRollbackConversation(root, record.id, {
    childSessionId: 'host-child-session-123',
  });
  assert.equal(again.adopted, true);
  const completed = await resumePairedRollbackSimulation(root, { rollbackId: record.id });
  assert.equal(completed.ok, true);
  assert.equal(completed.already, true);
});

test('the same paired simulation drives rewind hosts and produces a core resume brief for fallback hosts', async t => {
  const rewindPair = await pair(t);
  const rewound = await executePairedRollbackSimulation(rewindPair.root, {
    host: 'gemini-cli', decisionId: rewindPair.id, session: sessionFor('gemini-cli'),
    atMessageId: 'm2', confirm: async () => true,
  });
  assert.equal(rewound.ok, true);
  assert.equal(rewound.conversation.mode, M.REWIND_AT_ANCHOR);
  assert.deepEqual(rewound.conversation.resultSession.messages.map(message => message.id), ['m1', 'm2']);
  assert.equal(rewound.conversation.originalUnchanged, false);
  assert.deepEqual(await readFile(join(rewindPair.root, '接口.txt')), original);

  const briefPair = await pair(t);
  const briefed = await executePairedRollbackSimulation(briefPair.root, {
    host: 'cursor', decisionId: briefPair.id, session: sessionFor('cursor'),
    atMessageId: 'm2', confirm: async () => true,
  });
  assert.equal(briefed.ok, true);
  assert.equal(briefed.conversation.mode, M.CONTINUE_BRIEF);
  assert.equal(briefed.conversation.originalUnchanged, true);
  assert.equal(briefed.conversation.resultSession.messages.length, 1);
  assert.equal(briefed.conversation.resultSession.messages[0].kind, 'continuation-brief');
  assert.equal(briefed.conversation.continuationBrief.decisionId, briefed.forkDecisionId);
  assert.equal(briefed.conversation.continuationBrief.awaitingReview, true);
  assert.deepEqual(await readFile(join(briefPair.root, '接口.txt')), original);
});

test('if the simulated conversation step fails after the files commit, the result reports exactly that recoverable state', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const result = await executePairedRollbackSimulation(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
    async confirm() {
      // Force the post-file host step to fail after confirmation.
      session.host = 'another-host';
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.applied, false);
  assert.equal(result.fileApplied, true);
  assert.equal(result.fileReverted, true);
  assert.equal(result.code, 'CONVERSATION_ROLLBACK_FAILED');
  assert.equal(result.conversationError.code, 'CONVERSATION_HOST_MISMATCH');
  assert.equal(typeof result.forkDecisionId, 'string');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  await assert.rejects(readFile(join(root, 'new.md')), { code: 'ENOENT' });
  // File revert is already committed: a caller retries only the conversation step.
  const retry = await resumePairedRollbackSimulation(root, {
    rollbackId: result.rollbackId,
    session: { ...session, host: 'claude-code' },
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.status, 'completed');
  assert.equal(retry.conversation.mode, M.FORK_AT_ANCHOR);
  assert.equal((await getPairedRollback(root, result.rollbackId)).status, 'completed');
});

test('journal reads are side-effect free and legacy phase-4 records normalize safely', async t => {
  const { root, id } = await pair(t);
  const hostDir = join(root, '.agent-beat', 'host');
  await assert.rejects(stat(hostDir), { code: 'ENOENT' });
  assert.equal((await readPairedRollbacks(root)).records.length, 0);
  await assert.rejects(stat(hostDir), { code: 'ENOENT' },
    'reading a missing journal must not create the host directory');
  assert.equal(await getPairedRollback(root, 'pr-missing'), null);
  await assert.rejects(stat(hostDir), { code: 'ENOENT' },
    'single-record lookup must not create the host directory either');

  const session = sessionFor('claude-code');
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  const record = await beginPairedRollback(root, {
    host: plan.host, decisionId: id, sessionId: session.id, atMessageId: 'm2',
    strategy: 'auto', mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision,
  });
  const file = join(hostDir, 'paired-rollback.json');
  const journal = JSON.parse(await readFile(file, 'utf8'));
  for (const key of ['surface', 'hostVersion', 'adopted']) delete journal.records[0][key];
  await writeFile(file, JSON.stringify(journal));
  const legacy = (await readPairedRollbacks(root)).records.find(item => item.id === record.id);
  assert.equal(legacy.surface, null);
  assert.equal(legacy.hostVersion, null);
  assert.equal(legacy.adopted, false);
  assert.equal(legacy.id, record.id);

  journal.records[0].unexpectedField = true;
  await writeFile(file, JSON.stringify(journal));
  await assert.rejects(readPairedRollbacks(root), { code: 'PAIRED_ROLLBACK_JOURNAL_CORRUPT' });
});

test('abandon frees only a prepared journal whose file revert never committed', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  const fields = {
    host: plan.host, decisionId: id, sessionId: session.id, atMessageId: 'm2',
    strategy: 'auto', mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision,
  };
  const first = await beginPairedRollback(root, fields);
  const abandoned = await abandonPairedRollback(root, first.id);
  assert.equal(abandoned.abandoned, true);
  assert.equal(abandoned.record.id, first.id);
  assert.equal((await readPairedRollbacks(root)).records.length, 0);
  const retried = await beginPairedRollback(root, fields);
  assert.equal(retried.id, first.id);

  const fileResult = await reviewRevert(root, {
    id, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
  }, async () => true, undefined, 'local-terminal');
  await markPairedRollbackFiles(root, retried.id, {
    revision: fileResult.revision, transactionId: fileResult.transaction.id,
  });
  await assert.rejects(abandonPairedRollback(root, retried.id),
    { code: 'PAIRED_ROLLBACK_STATE_CONFLICT' });
});
