// Real CLI fork-latest command builders and result parsers for hosts whose
// isolated CLI path was verified in Phase 4E (Claude Code and Codex CLI).
// This module does not spawn a process and never signs in; callers provide
// an already isolated executable/env. It is the reusable adapter boundary for
// the verification scripts and future durable paired host adapters.
import { fail } from '../core/errors.js';

function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) fail('INVALID_INPUT', `${name} 必须是非空字符串`);
  return value;
}

export function buildClaudeCodeForkArgs({
  sessionId, prompt, model = null, bare = false,
} = {}) {
  required(sessionId, 'sessionId');
  required(prompt, 'prompt');
  const args = [];
  if (bare === true) args.push('--bare');
  if (model != null) args.push('--model', required(model, 'model'));
  args.push('--output-format', 'json', '--resume', sessionId, '--fork-session', '-p', prompt);
  return args;
}

export function parseClaudeCodeForkOutput(stdout) {
  const text = String(stdout ?? '').trim();
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    try { parsed = JSON.parse(text.split(/\r?\n/).filter(Boolean).at(-1) ?? ''); } catch {
      fail('CLI_FORK_OUTPUT_INVALID', 'Claude Code fork 输出不是合法 JSON');
    }
  }
  if (typeof parsed?.session_id !== 'string' || !parsed.session_id) {
    fail('CLI_FORK_OUTPUT_INVALID', 'Claude Code fork 输出缺少 session_id');
  }
  return { childSessionId: parsed.session_id, subtype: parsed.subtype ?? null, isError: parsed.is_error === true };
}

export function buildCodexCliForkArgs({
  sessionId, prompt, model = null, skipGitRepoCheck = true,
  bypassApprovalsAndSandbox = false,
} = {}) {
  required(sessionId, 'sessionId');
  required(prompt, 'prompt');
  const args = ['exec', 'fork', '--json'];
  if (skipGitRepoCheck === true) args.push('--skip-git-repo-check');
  if (model != null) args.push('-m', required(model, 'model'));
  if (bypassApprovalsAndSandbox === true) args.push('--dangerously-bypass-approvals-and-sandbox');
  args.push(sessionId, prompt);
  return args;
}

export function parseCodexCliForkOutput(stdout) {
  let childSessionId = null;
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === 'thread.started' && typeof event.thread_id === 'string') {
      childSessionId = event.thread_id;
      break;
    }
  }
  if (!childSessionId) fail('CLI_FORK_OUTPUT_INVALID', 'Codex fork JSONL 中没有 thread.started.thread_id');
  return { childSessionId };
}

export function buildOpenCodeCliForkArgs({
  sessionId, prompt, model = null,
} = {}) {
  required(sessionId, 'sessionId');
  required(prompt, 'prompt');
  const args = ['run', '--format', 'json'];
  if (model != null) args.push('--model', required(model, 'model'));
  args.push('--session', sessionId, '--fork', prompt);
  return args;
}

export function parseOpenCodeCliForkOutput(stdout) {
  let childSessionId = null;
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (typeof event?.sessionID === 'string' && event.sessionID) {
      childSessionId = event.sessionID;
      break;
    }
  }
  if (!childSessionId) fail('CLI_FORK_OUTPUT_INVALID', 'OpenCode run JSONL 中没有 sessionID');
  return { childSessionId };
}

export const CLI_FORK_ADAPTERS = Object.freeze({
  'claude-code': Object.freeze({
    host: 'claude-code', surface: 'cli', mode: 'fork-latest',
    buildArgs: buildClaudeCodeForkArgs,
    parseOutput: parseClaudeCodeForkOutput,
  }),
  'codex-cli': Object.freeze({
    host: 'codex-cli', surface: 'cli', mode: 'fork-latest',
    buildArgs: buildCodexCliForkArgs,
    parseOutput: parseCodexCliForkOutput,
  }),
  'opencode': Object.freeze({
    host: 'opencode', surface: 'cli', mode: 'fork-latest',
    buildArgs: buildOpenCodeCliForkArgs,
    parseOutput: parseOpenCodeCliForkOutput,
  }),
});

export function getCliForkAdapter(hostId) {
  const adapter = CLI_FORK_ADAPTERS[hostId];
  if (!adapter) fail('CLI_FORK_ADAPTER_UNSUPPORTED', `没有已验证 CLI fork-latest 的宿主：${String(hostId)}`);
  return adapter;
}

export function buildCliForkArgs(hostId, input) {
  return getCliForkAdapter(hostId).buildArgs(input);
}

export function parseCliForkOutput(hostId, stdout) {
  return getCliForkAdapter(hostId).parseOutput(stdout);
}

/** Pure consistency check after a fork: a successful child must be a new id. */
export function validateForkResult({ sourceSessionId, childSessionId } = {}) {
  required(sourceSessionId, 'sourceSessionId');
  required(childSessionId, 'childSessionId');
  if (sourceSessionId === childSessionId) fail('CLI_FORK_NOT_NEW', 'fork 返回的 child session 与 source 相同');
  return { ok: true, sourceSessionId, childSessionId, originalPreserved: true };
}
