import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseClaudeCliObservations, parseCodexCliObservations, parseGeminiCliObservations,
  parseOpenCodeCliObservations,
} from '../scripts/conversation-host-probes.js';
import * as scriptProbes from '../scripts/conversation-host-probes.js';
import * as packageProbes from '../src/hosts/conversation-probes.js';

test('probe parsers are exported from the package source and re-exported by the script wrapper', () => {
  assert.equal(scriptProbes.parseClaudeCliObservations, packageProbes.parseClaudeCliObservations);
  assert.equal(scriptProbes.parseCodexCliObservations, packageProbes.parseCodexCliObservations);
  assert.equal(scriptProbes.parseOpenCodeCliObservations, packageProbes.parseOpenCodeCliObservations);
  assert.equal(scriptProbes.parseGeminiCliObservations, packageProbes.parseGeminiCliObservations);
  assert.equal(typeof packageProbes.probeLocalConversationHosts, 'function');
});

test('Claude CLI help/version observations map to CLI-only fork-latest', () => {
  const parsed = parseClaudeCliObservations({
    versionText: '2.1.327 (Claude Code)\n',
    helpText: [
      '  --resume <value>                    Resume a conversation by session ID or name',
      '  --continue                          Continue the most recent conversation',
      '  --fork-session                      When resuming, create a new session ID instead of reusing the original',
    ].join('\n'),
  });
  assert.equal(parsed.host, 'claude-code');
  assert.equal(parsed.surface, 'cli');
  assert.equal(parsed.version, '2.1.327');
  assert.deepEqual(parsed.observedModes, ['fork-latest']);
  assert.equal(parsed.observed.forkLatest, true);
  assert.equal(parsed.observed.resume, true);
  assert.equal(parsed.observed.continue, true);
  assert.match(parsed.notes.join(' '), /--help only/);
});

test('Codex CLI help observes fork/resume subcommands but no old-point mode', () => {
  const parsed = parseCodexCliObservations({
    versionText: 'codex-cli 0.177.4',
    helpText: [
      'Commands:',
      '  exec     Run Codex non-interactively',
      '  resume   Resume a previous interactive session',
      '  fork     Fork a previous interactive session',
    ].join('\n'),
  });
  assert.equal(parsed.host, 'codex-cli');
  assert.equal(parsed.version, '0.177.4');
  assert.equal(parsed.observed.forkCommand, true);
  assert.equal(parsed.observed.resumeCommand, true);
  assert.deepEqual(parsed.observedModes, ['fork-latest']);
  assert.equal(parsed.observedModes.includes('fork-at-anchor'), false);
});

test('missing/old help cannot invent a fork capability', () => {
  const parsed = parseClaudeCliObservations({ versionText: '2.1.327', helpText: '--resume only' });
  assert.deepEqual(parsed.observedModes, []);
  assert.equal(parsed.observed.forkLatest, false);
  const codex = parseCodexCliObservations({ versionText: '0.0.1', helpText: '  exec  only' });
  assert.deepEqual(codex.observedModes, []);
});

test('OpenCode run help observes --fork, --session and json format', () => {
  const parsed = parseOpenCodeCliObservations({
    versionText: '1.19.6\n',
    helpText: [
      'Options:',
      '  -s, --session      session id to continue',
      '      --fork         fork the session before continuing (requires --continue or --session)',
      '      --format       format: default (formatted) or json (raw JSON events)',
    ].join('\n'),
  });
  assert.equal(parsed.host, 'opencode');
  assert.equal(parsed.surface, 'cli');
  assert.equal(parsed.version, '1.19.6');
  assert.deepEqual(parsed.observedModes, ['fork-latest']);
  assert.deepEqual(parsed.observed, { fork: true, session: true, json: true });
  const noFork = parseOpenCodeCliObservations({ versionText: '1.19.6', helpText: '--session only' });
  assert.deepEqual(noFork.observedModes, []);
});

test('Gemini CLI help observes resume/session flags but no fork or rewind flag', () => {
  const parsed = parseGeminiCliObservations({
    versionText: '0.73.0\n',
    helpText: [
      '  -r, --resume                    Resume a previous session.',
      '      --session-file              Load a session from a JSON file',
      '      --session-id                Start a new session with a manually provided UUID.',
      '      --list-sessions             List available sessions for the current project and exit.',
    ].join('\n'),
  });
  assert.equal(parsed.host, 'gemini-cli');
  assert.equal(parsed.surface, 'cli');
  assert.equal(parsed.version, '0.73.0');
  assert.equal(parsed.observed.resume, true);
  assert.equal(parsed.observed.sessionFile, true);
  assert.equal(parsed.observed.sessionId, true);
  assert.equal(parsed.observed.listSessions, true);
  assert.equal(parsed.observed.fork, false);
  assert.equal(parsed.observed.rewind, false);
  assert.deepEqual(parsed.observedModes, []);
});
