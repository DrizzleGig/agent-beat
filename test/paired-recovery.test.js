import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { readLedger, lockPath } from '../src/core/index.js';
import { recoverProject } from '../src/core/ledger.js';
import {
  planPairedRollback, readPairedRollbacks, resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import { original, pair } from '../scripts/fixture.js';

const sessionFor = host => ({
  id: `session-${host}`, host, cwd: '/work/demo',
  messages: [
    { id: 'm1', role: 'user', text: '开始' },
    { id: 'm2', role: 'assistant', text: '需要决定' },
    { id: 'm3', role: 'user', text: '后来的内容' },
  ],
});

test('a separate process dying after the core revert commit recovers and resumes the paired journal without replaying files', async t => {
  const { root, id } = await pair(t);
  const session = sessionFor('claude-code');
  const plan = await planPairedRollback(root, {
    host: 'claude-code', decisionId: id, session, atMessageId: 'm2',
  });
  assert.equal(plan.ok, true);
  const journalModule = new URL('../src/hosts/paired-rollback-journal.js', import.meta.url).href;
  const rollbackModule = new URL('../src/core/rollback.js', import.meta.url).href;
  const childCode = [
    `import { beginPairedRollback } from ${JSON.stringify(journalModule)};`,
    `import { reviewRevert } from ${JSON.stringify(rollbackModule)};`,
    "const p = JSON.parse(process.env.AGENT_BEAT_RECOVERY_PLAN);",
    "await beginPairedRollback(process.cwd(), { host: p.host, decisionId: p.id, sessionId: p.sessionId, atMessageId: p.atMessageId, strategy: p.strategy, mode: p.mode, forkDecisionId: p.forkDecisionId, planHash: p.planHash, baseRevision: p.revision });",
    "await reviewRevert(process.cwd(), { id: p.id, fork: true, expectedRevision: p.revision, expectedHash: p.planHash }, async () => true, (stage, count) => { if (stage === 'ledger-committed' && count === 2) process.exit(73); }, 'local-terminal');",
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], {
    cwd: root, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, AGENT_BEAT_RECOVERY_PLAN: JSON.stringify({
      id, host: 'claude-code', sessionId: session.id, atMessageId: 'm2', strategy: 'auto',
      mode: plan.conversation.mode, forkDecisionId: plan.forkDecisionId,
      planHash: plan.planHash, revision: plan.revision,
    }) },
  });
  assert.equal(child.status, 73, child.stderr);
  // This worker died before releasing its heartbeat; age only the disposable
  // worker's heartbeat so the production stale-lock recovery path can run.
  const lock = JSON.parse(await readFile(lockPath(root), 'utf8'));
  assert.equal(lock.pid, child.pid);
  lock.heartbeatAt = new Date(Date.now() - 120000).toISOString();
  await writeFile(lockPath(root), JSON.stringify(lock));
  await assert.rejects(readLedger(root), { code: 'RECOVERY_REQUIRED' });

  const recovery = await recoverProject(root);
  assert.equal(recovery.outcome, 'committed');
  const ledgerAfterRecovery = await readLedger(root);
  const pending = (await readPairedRollbacks(root)).records;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, 'prepared');
  assert.equal(pending[0].transactionId, null);

  const resumed = await resumePairedRollbackSimulation(root, {
    rollbackId: pending[0].id, session,
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.conversation.mode, 'fork-at-anchor');
  assert.equal((await readLedger(root)).revision, ledgerAfterRecovery.revision,
    'resuming the journal must not commit the file revert a second time');
  const completed = (await readPairedRollbacks(root)).records[0];
  assert.equal(completed.status, 'completed');
  assert.equal(completed.revision, ledgerAfterRecovery.revision);
  assert.equal(completed.transactionId,
    ledgerAfterRecovery.transactions.find(tx => tx.action === 'revert' && tx.forkId === plan.forkDecisionId).id);
  assert.deepEqual(await readFile([root, '接口.txt'].join('/')), original);
  assert.equal(await readFile([root, 'new.md'].join('/')).then(() => true, error => error.code), 'ENOENT');
});
