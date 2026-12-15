// Real CLI fork-latest orchestration on top of the paired rollback journal.
// The file revert is still the real core transaction; the host step invokes
// the verified CLI adapter (Claude Code / Codex CLI). Callers must provide an
// already isolated executable/env (a real account or a local mock endpoint).
// If the process times out or its result cannot be parsed, the journal stays
// conversation-pending and the caller must adopt the host child id explicitly.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fail } from '../core/errors.js';
import { buildCliForkArgs, parseCliForkOutput, validateForkResult } from './cli-fork-adapters.js';
import { commitPairedFileRevert, planPairedRollback } from './paired-rollback.js';
import {
  beginPairedRollbackConversation, markPairedRollbackConversation,
} from './paired-rollback-journal.js';

function runCliProcess(command, args, { cwd, env, timeoutMs }) {
  return new Promise(resolveRun => {
    let settled = false;
    let child;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolveRun(value);
    };
    try {
      child = spawn(command, args, {
        cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch (error) {
      finish({ status: null, stdout: '', stderr: '', timedOut: false, error: String(error?.message ?? error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      finish({ status: null, stdout, stderr, timedOut: true, error: 'CLI_FORK_TIMEOUT' });
    }, timeoutMs);
    child.on('error', error => {
      clearTimeout(timer);
      finish({ status: null, stdout, stderr, timedOut: false, error: String(error?.message ?? error) });
    });
    child.on('exit', status => {
      clearTimeout(timer);
      finish({ status, stdout, stderr, timedOut: false, error: null });
    });
  });
}

function unknownResult(root, plan, fileResult, rollbackId, code, extra = {}) {
  return {
    ...plan, ok: false, previewOnly: false, applied: false, fileApplied: true,
    fileReverted: true, revision: fileResult.revision,
    forkDecisionId: fileResult.transaction.forkId,
    file: { ...plan.file, transactionId: fileResult.transaction.id },
    rollbackId, journalStatus: 'conversation-pending', code, ...extra,
  };
}

/**
 * Execute a paired rollback whose conversation mode is CLI fork-latest.
 * `confirm(plan)` is the human/local confirmation gate. The caller supplies a
 * local executable and environment; this module never supplies credentials.
 */
export async function executePairedRollbackCli(root, {
  host, decisionId, session, atMessageId, hostSessionId = undefined,
  surface = 'cli', hostVersion = null, hostProbe = null, confirm,
  prompt, executable, cwd = root, env = process.env, model = null,
  bare = false, skipGitRepoCheck = true, bypassApprovalsAndSandbox = false,
  timeoutMs = 180000, runProcess = runCliProcess,
} = {}) {
  if (typeof confirm !== 'function') {
    throw new TypeError('paired CLI rollback requires a confirm callback');
  }
  const plan = await planPairedRollback(root, {
    host, decisionId, session, atMessageId, strategy: 'fork-latest', surface, hostVersion, hostProbe,
  });
  if (!plan.ok) return plan;
  if (plan.conversation.mode !== 'fork-latest') {
    return { ...plan, ok: false, applied: false, code: 'CLI_FORK_MODE_REQUIRED' };
  }
  if (typeof prompt !== 'string' || !prompt.trim()) fail('INVALID_INPUT', 'CLI fork-latest 需要 prompt');
  if (typeof executable !== 'string' || !executable.trim()) fail('INVALID_INPUT', 'CLI fork-latest 需要 executable');
  if (await confirm(plan) !== true) {
    return { ...plan, applied: false, canceled: true };
  }
  if (typeof session?.id !== 'string' || !session.id) fail('INVALID_INPUT', '配对回退需要 session.id');
  const sourceSessionId = hostSessionId ?? session.id;
  if (typeof sourceSessionId !== 'string' || !sourceSessionId.trim()) {
    fail('INVALID_INPUT', 'CLI fork-latest 需要 source host session id');
  }
  const commit = await commitPairedFileRevert(root, {
    plan, decisionId, sessionId: sourceSessionId, atMessageId,
    strategy: 'fork-latest', mode: 'fork-latest',
  });
  if (!commit.ok) return commit.result;
  const { record, fileResult } = commit;
  await beginPairedRollbackConversation(root, record.id);

  let args;
  try {
    args = buildCliForkArgs(host, {
      sessionId: sourceSessionId, prompt, model, bare,
      skipGitRepoCheck, bypassApprovalsAndSandbox,
    });
  } catch (error) {
    return unknownResult(root, plan, fileResult, record.id,
      typeof error?.code === 'string' ? error.code : 'CLI_FORK_ARGS_INVALID');
  }
  let outcome;
  try {
    outcome = await runProcess(executable, args, {
      cwd: typeof cwd === 'string' ? cwd : resolve(root), env, timeoutMs,
    });
  } catch (error) {
    return unknownResult(root, plan, fileResult, record.id, 'CLI_FORK_PROCESS_FAILED');
  }
  if (!outcome || outcome.timedOut) {
    return unknownResult(root, plan, fileResult, record.id, 'CLI_FORK_TIMEOUT');
  }
  if (outcome.error || outcome.status !== 0) {
    return unknownResult(root, plan, fileResult, record.id, 'CLI_FORK_PROCESS_FAILED');
  }
  let parsed;
  try { parsed = parseCliForkOutput(host, outcome.stdout); } catch {
    return unknownResult(root, plan, fileResult, record.id, 'CLI_FORK_OUTPUT_INVALID');
  }
  try {
    validateForkResult({ sourceSessionId, childSessionId: parsed.childSessionId });
  } catch {
    return unknownResult(root, plan, fileResult, record.id, 'CLI_FORK_NOT_NEW');
  }
  const updated = await markPairedRollbackConversation(root, record.id, {
    ok: true, childSessionId: parsed.childSessionId,
  });
  return {
    ...plan, ok: true, previewOnly: false, applied: true, fileApplied: true,
    revision: fileResult.revision, forkDecisionId: fileResult.transaction.forkId,
    file: { ...plan.file, transactionId: fileResult.transaction.id },
    rollbackId: record.id, journalStatus: 'completed',
    conversation: {
      ok: true, host, surface: 'cli', mode: 'fork-latest', adapter: 'cli-fork-latest',
      sourceSessionId, childSessionId: parsed.childSessionId,
      originalPreserved: true, requiresNewConversation: true, applied: true,
    },
    adopted: updated.adopted,
  };
}
