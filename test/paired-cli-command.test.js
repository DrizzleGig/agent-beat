import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLedger } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';
import { planPairedRollback } from '../src/hosts/paired-rollback.js';
import {
  beginPairedRollback, beginPairedRollbackConversation, markPairedRollbackFiles, readPairedRollbacks,
} from '../src/hosts/paired-rollback-journal.js';
import { pair } from '../scripts/fixture.js';

const BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));

function run(args, cwd) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  let json = null;
  try { json = result.stdout ? JSON.parse(result.stdout) : null; } catch { json = null; }
  return { ...result, json };
}

test('paired CLI lists journal records and explicitly adopts a pending child id', async t => {
  const { root, id } = await pair(t);
  const session = {
    id: 'session-cli-journal', host: 'claude-code', cwd: root,
    messages: [
      { id: 'm1', role: 'user', text: '开始' },
      { id: 'm2', role: 'assistant', text: '需要决定' },
      { id: 'm3', role: 'user', text: '后来的内容' },
    ],
  };
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  assert.equal(plan.ok, true);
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

  const ledgerBefore = await readLedger(root);
  const listed = run(['paired', '--root', root, '--json'], root);
  assert.equal(listed.status, 0);
  assert.equal(listed.json.ok, true);
  assert.equal(listed.json.records.length, 1);
  assert.equal(listed.json.records[0].id, record.id);
  assert.equal(listed.json.records[0].status, 'conversation-pending');
  assert.equal(listed.json.records[0].adopted, false);
  assert.equal(listed.json.records[0].childSessionId, null);

  const shown = run(['paired', '--root', root, '--id', record.id, '--json'], root);
  assert.equal(shown.status, 0);
  assert.equal(shown.json.records.length, 1);
  const human = run(['paired', '--root', root, '--id', record.id], root);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /conversation-pending/);
  assert.match(human.stdout, /--adopt/);

  const missingChild = run(['paired', '--root', root, '--adopt', '--id', record.id, '--json'], root);
  assert.equal(missingChild.status, 5);
  assert.equal(missingChild.json.error.code, 'INVALID_INPUT');
  const strayChild = run(['paired', '--root', root, '--child', 'child-cli', '--json'], root);
  assert.equal(strayChild.status, 5);
  assert.equal(strayChild.json.error.code, 'INVALID_INPUT');
  const missingRecord = run(['paired', '--root', root, '--id', 'pr-missing', '--json'], root);
  assert.equal(missingRecord.status, 3);
  assert.equal(missingRecord.json.error.code, 'PAIRED_ROLLBACK_NOT_FOUND');

  const adopted = run([
    'paired', '--root', root, '--adopt', '--id', record.id, '--child', 'host-child-cli', '--json',
  ], root);
  assert.equal(adopted.status, 0);
  assert.equal(adopted.json.ok, true);
  assert.equal(adopted.json.adopted, true);
  assert.equal(adopted.json.record.status, 'completed');
  assert.equal(adopted.json.record.adopted, true);
  assert.equal(adopted.json.record.childSessionId, 'host-child-cli');
  assert.equal((await readLedger(root)).revision, ledgerBefore.revision,
    'adopt is a journal operation and must not rewrite the ledger');

  const again = run([
    'paired', '--root', root, '--adopt', '--id', record.id, '--child', 'host-child-cli', '--json',
  ], root);
  assert.equal(again.status, 0);
  assert.equal(again.json.record.adopted, true);
  const conflicting = run([
    'paired', '--root', root, '--adopt', '--id', record.id, '--child', 'host-child-other', '--json',
  ], root);
  assert.notEqual(conflicting.status, 0);
  assert.equal(conflicting.json.error.code, 'PAIRED_ROLLBACK_STATE_CONFLICT');
});

test('paired CLI --abandon removes a prepared record with no committed revert', async t => {
  const { root, id } = await pair(t);
  const session = {
    id: 'session-cli-abandon', host: 'claude-code', cwd: root,
    messages: [{ id: 'm1', role: 'user', text: 'a' }, { id: 'm2', role: 'assistant', text: 'b' }],
  };
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  const record = await beginPairedRollback(root, {
    host: plan.host, decisionId: id, sessionId: session.id, atMessageId: 'm2',
    strategy: 'auto', mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision,
  });
  const result = run(['paired', '--root', root, '--abandon', '--id', record.id, '--json'], root);
  assert.equal(result.status, 0);
  assert.equal(result.json.abandoned, true);
  assert.equal(result.json.record.id, record.id);
  assert.equal((await readPairedRollbacks(root)).records.length, 0);
  const missing = run(['paired', '--root', root, '--abandon', '--json'], root);
  assert.equal(missing.status, 5);
});
