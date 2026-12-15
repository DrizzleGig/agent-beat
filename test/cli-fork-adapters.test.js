import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCliForkArgs, buildClaudeCodeForkArgs, buildCodexCliForkArgs, getCliForkAdapter,
  parseClaudeCodeForkOutput, parseCliForkOutput, parseCodexCliForkOutput, validateForkResult,
  buildOpenCodeCliForkArgs, parseOpenCodeCliForkOutput,
} from '../src/hosts/cli-fork-adapters.js';

test('Claude Code fork-latest command uses --resume and --fork-session', () => {
  const args = buildClaudeCodeForkArgs({
    sessionId: 'source-id', prompt: 'continue here', model: 'claude-sonnet-4-5', bare: true,
  });
  assert.deepEqual(args.slice(0, 3), ['--bare', '--model', 'claude-sonnet-4-5']);
  assert.ok(args.includes('--output-format'));
  assert.ok(args.includes('--resume'));
  assert.equal(args[args.indexOf('--resume') + 1], 'source-id');
  assert.ok(args.includes('--fork-session'));
  assert.equal(args.at(-1), 'continue here');
  assert.deepEqual(
    buildCliForkArgs('claude-code', { sessionId: 's', prompt: 'p' }),
    buildClaudeCodeForkArgs({ sessionId: 's', prompt: 'p' }),
  );
});

test('Claude Code output parser requires a session_id and maps result errors', () => {
  const parsed = parseClaudeCodeForkOutput(JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, session_id: 'child-id',
  }));
  assert.equal(parsed.childSessionId, 'child-id');
  assert.equal(parsed.isError, false);
  assert.throws(() => parseClaudeCodeForkOutput('{"type":"result"}'), { code: 'CLI_FORK_OUTPUT_INVALID' });
  assert.throws(() => parseClaudeCodeForkOutput('not-json'), { code: 'CLI_FORK_OUTPUT_INVALID' });
});

test('Codex CLI fork command puts flags before session id and prompt', () => {
  const args = buildCodexCliForkArgs({
    sessionId: 'thread-id', prompt: 'continue', model: 'gpt-6.3-astra',
    skipGitRepoCheck: true, bypassApprovalsAndSandbox: true,
  });
  assert.deepEqual(args.slice(0, 3), ['exec', 'fork', '--json']);
  assert.ok(args.includes('--skip-git-repo-check'));
  assert.ok(args.includes('-m'));
  assert.ok(args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.equal(args.at(-2), 'thread-id');
  assert.equal(args.at(-1), 'continue');
  assert.deepEqual(buildCliForkArgs('codex-cli', {
    sessionId: 't', prompt: 'p', model: null, skipGitRepoCheck: false,
  }), ['exec', 'fork', '--json', 't', 'p']);
});

test('Codex output parser reads thread.started.thread_id from JSONL', () => {
  const stdout = [
    'not json',
    JSON.stringify({ type: 'thread.started', thread_id: 'new-thread' }),
    JSON.stringify({ type: 'turn.started' }),
  ].join('\n');
  assert.equal(parseCodexCliForkOutput(stdout).childSessionId, 'new-thread');
  assert.equal(parseCliForkOutput('codex-cli', stdout).childSessionId, 'new-thread');
  assert.throws(() => parseCodexCliForkOutput('{"type":"turn.started"}'), { code: 'CLI_FORK_OUTPUT_INVALID' });
});

test('adapter lookup and fork result validation fail closed', () => {
  assert.equal(getCliForkAdapter('claude-code').mode, 'fork-latest');
  assert.throws(() => getCliForkAdapter('gemini-cli'), { code: 'CLI_FORK_ADAPTER_UNSUPPORTED' });
  assert.equal(validateForkResult({ sourceSessionId: 'a', childSessionId: 'b' }).originalPreserved, true);
  assert.throws(() => validateForkResult({ sourceSessionId: 'a', childSessionId: 'a' }), { code: 'CLI_FORK_NOT_NEW' });
});

test('OpenCode fork command uses run --session --fork and parses top-level sessionID', () => {
  const args = buildOpenCodeCliForkArgs({
    sessionId: 'ses_source', prompt: 'continue', model: 'mock/mock-model',
  });
  assert.deepEqual(args.slice(0, 3), ['run', '--format', 'json']);
  assert.equal(args[args.indexOf('--session') + 1], 'ses_source');
  assert.ok(args.includes('--fork'));
  assert.equal(args[args.indexOf('--model') + 1], 'mock/mock-model');
  assert.equal(args.at(-1), 'continue');
  assert.equal(getCliForkAdapter('opencode').mode, 'fork-latest');
  const parsed = parseOpenCodeCliForkOutput([
    JSON.stringify({ type: 'step_start', sessionID: 'ses_child', part: {} }),
    JSON.stringify({ type: 'text', sessionID: 'ses_child', part: { text: 'ACK' } }),
  ].join('\n'));
  assert.equal(parsed.childSessionId, 'ses_child');
  assert.throws(() => parseOpenCodeCliForkOutput('{"type":"text"}'), { code: 'CLI_FORK_OUTPUT_INVALID' });
});
