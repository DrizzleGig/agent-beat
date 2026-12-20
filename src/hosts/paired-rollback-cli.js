// Real CLI fork-latest orchestration on top of the paired rollback journal.
// The file revert is still the real core transaction; the host step invokes
// the verified CLI adapter (Claude Code, Codex CLI or OpenCode). Callers supply an
// already isolated executable/env (a real account or a local mock endpoint).
// If the process times out or its result cannot be parsed, the journal stays
// conversation-pending and the caller must adopt the host child id explicitly.
import { spawn } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { cliSource } from './session-boundary.js';
import { fail } from '../core/errors.js';
import { buildCliForkArgs, parseCliForkOutput, validateForkResult } from './cli-fork-adapters.js';
import { commitPairedFileRevert, planPairedRollback } from './paired-rollback.js';
import {
  beginPairedRollbackConversation, getPairedRollback, markPairedRollbackConversation, reconcilePairedFiles,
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
    } catch {
      finish({ notStarted: true, error: 'CLI_FORK_NOT_STARTED' });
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
      finish({ notStarted: child.pid == null, error: 'CLI_FORK_PROCESS_FAILED' });
    });
    child.on('close', status => {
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
function invocation(root, options, host, sessionId) {
  const { cwd = root, prompt, executable, model = null, bare = false,
    env = process.env, timeoutMs = 180000, runProcess = runCliProcess,
    skipGitRepoCheck = true, bypassApprovalsAndSandbox = false } = options;
  if (typeof executable !== 'string' || !executable.trim() || typeof cwd !== 'string' ||
      relative(root, cwd) || typeof runProcess !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    fail('INVALID_INPUT', '需要当前项目目录、有效的宿主程序和超时设置');
  }
  const args = buildCliForkArgs(host, { sessionId, prompt, model, bare, skipGitRepoCheck, bypassApprovalsAndSandbox });
  if (host === 'opencode') args.splice(1, 0, '--standalone');
  return { host, sessionId, args, prompt, executable, env, timeoutMs, runProcess };
}

async function checkSource(root, call, boundary) {
  const source = await cliSource(root, call);
  if (source.cliBoundary !== boundary) fail('SESSION_EVIDENCE_LINK_MISMATCH', '源会话或续接消息已变化');
}

export async function executePairedRollbackCli(root, options = {}) {
  const { host, session, decisionId, hostSessionId, surface = 'cli', hostVersion, hostProbe, confirm } = options;
  if (typeof confirm !== 'function') throw new TypeError('paired CLI rollback requires a confirm callback');
  if (!session?.id || (session.host !== undefined && session.host !== host) ||
      (hostSessionId !== undefined && hostSessionId !== session.id) || surface !== 'cli' ||
      typeof session.cwd !== 'string' || relative(root, session.cwd)) {
    fail('CONVERSATION_HOST_MISMATCH', '宿主、来源会话和项目必须一致');
  }
  const call = invocation(root, options, host, session.id);
  const source = await cliSource(root, call);
  const atMessageId = options.atMessageId === 'latest' ? source.messages.at(-1).id : options.atMessageId;
  const plan = await planPairedRollback(root, {
    host, decisionId, session: { id: call.sessionId, host, messages: source.messages },
    atMessageId, strategy: 'fork-latest', surface, hostVersion, hostProbe,
  });
  if (!plan.ok) return plan;
  if (plan.conversation.mode !== 'fork-latest') fail('CLI_FORK_MODE_REQUIRED', '仅支持复制会话末尾');
  plan.conversation.sourceSessionId = call.sessionId;
  if (await confirm(structuredClone(plan)) !== true) return { ...plan, applied: false, canceled: true };
  await checkSource(root, call, source.cliBoundary);
  const commit = await commitPairedFileRevert(root, {
    plan, decisionId, sessionId: call.sessionId, atMessageId, cliBoundary: source.cliBoundary,
    strategy: 'fork-latest', mode: 'fork-latest',
  });
  if (!commit.ok) return commit.result;
  const record = await getPairedRollback(root, commit.record.id);
  if (record?.status !== 'files-reverted' || record.cliBoundary !== source.cliBoundary ||
      record.transactionId !== commit.fileResult.transaction.id) fail('PAIRED_ROLLBACK_STATE_CONFLICT', '配对操作已改变');
  return dispatch(root, plan, record, commit.fileResult, call);
}

// Resume only a proven pre-launch interruption or a failure to spawn. The
// executable, prompt, environment and human confirmation are supplied anew.
export async function resumePairedRollbackCli(root, options = {}) {
  let record = await getPairedRollback(root, options.rollbackId);
  if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有对应的配对回退记录');
  if (record.status === 'completed') return { ok: true, already: true, journalStatus: record.status, record };
  if (record.status === 'conversation-pending') return { ok: false, journalStatus: record.status,
    code: record.cliBoundary ? 'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT' : 'SESSION_EVIDENCE_NOT_FOUND', record };
  if (!record.cliBoundary || !['prepared', 'files-reverted', 'conversation-failed'].includes(record.status) ||
      (record.status === 'conversation-failed' && record.errorCode !== 'CLI_FORK_NOT_STARTED') ||
      options.host !== record.host || options.session?.id !== record.sessionId ||
      (options.hostSessionId !== undefined && options.hostSessionId !== record.sessionId) ||
      (options.surface !== undefined && options.surface !== record.surface) ||
      (options.decisionId !== undefined && options.decisionId !== record.decisionId) ||
      (options.forkDecisionId !== undefined && options.forkDecisionId !== record.forkDecisionId) ||
      (options.session.host != null && options.session.host !== record.host) ||
      typeof options.session.cwd !== 'string' || relative(root, options.session.cwd) ||
      (options.atMessageId != null && !['latest', record.atMessageId].includes(options.atMessageId))) {
    fail('PAIRED_ROLLBACK_STATE_CONFLICT', '无法用该宿主或来源恢复当前分叉');
  }
  const call = invocation(root, options, record.host, record.sessionId);
  await checkSource(root, call, record.cliBoundary);
  record = await reconcilePairedFiles(root, record);
  const plan = { host: record.host, decisionId: record.decisionId, forkDecisionId: record.forkDecisionId,
    revision: record.revision, fileApplied: true, rollbackId: record.id,
    file: { transactionId: record.transactionId }, conversation: { mode: record.mode,
      sourceSessionId: record.sessionId, boundary: { messageId: record.atMessageId } } };
  if (await options.confirm?.(structuredClone(plan)) !== true) return { ...plan, applied: false, canceled: true };
  return dispatch(root, plan, record, { revision: record.revision,
    transaction: { id: record.transactionId, forkId: record.forkDecisionId } }, call);
}

async function dispatch(root, plan, record, fileResult, call) {
  const { host, executable, args, env, timeoutMs, runProcess, sessionId: sourceSessionId } = call;
  const unknown = code => unknownResult(root, plan, fileResult, record.id, code);
  try { await checkSource(root, call, record.cliBoundary); }
  catch {
    return { ...unknown('SESSION_EVIDENCE_LINK_MISMATCH'), journalStatus: record.status };
  }
  await beginPairedRollbackConversation(root, record.id, { expected: record });
  let outcome;
  try { outcome = await runProcess(executable, args, { cwd: resolve(root), env, timeoutMs }); }
  catch { return unknown('CLI_FORK_PROCESS_FAILED'); }
  if (outcome?.notStarted === true) {
    await markPairedRollbackConversation(root, record.id, { ok: false, errorCode: 'CLI_FORK_NOT_STARTED' });
    return { ...unknown('CLI_FORK_NOT_STARTED'), journalStatus: 'conversation-failed' };
  }
  if (!outcome || outcome.timedOut) return unknown('CLI_FORK_TIMEOUT');
  if (outcome.error || outcome.status !== 0) return unknown('CLI_FORK_PROCESS_FAILED');
  let parsed;
  try { parsed = parseCliForkOutput(host, outcome.stdout); } catch { return unknown('CLI_FORK_OUTPUT_INVALID'); }
  if (parsed.isError) return unknown('CLI_FORK_PROCESS_FAILED');
  try { validateForkResult({ sourceSessionId, childSessionId: parsed.childSessionId }); }
  catch { return unknown('CLI_FORK_NOT_NEW'); }
  try {
    await markPairedRollbackConversation(root, record.id, {
      ok: true, childSessionId: parsed.childSessionId, env, executable,
    });
  } catch (error) {
    if (!error.code?.startsWith('SESSION_EVIDENCE_')) throw error;
    return unknown(error.code);
  }
  return {
    ...plan, ok: true, previewOnly: false, applied: true, fileApplied: true,
    revision: fileResult.revision, forkDecisionId: fileResult.transaction.forkId,
    file: { ...plan.file, transactionId: fileResult.transaction.id },
    rollbackId: record.id, journalStatus: 'completed', adopted: false,
    conversation: {
      ...plan.conversation, ok: true, host, surface: 'cli', mode: 'fork-latest', adapter: 'cli-fork-latest',
      sourceSessionId, childSessionId: parsed.childSessionId, evidenceVerified: true,
      originalPreserved: true, requiresNewConversation: true, applied: true,
    },
  };
}
