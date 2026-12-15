import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONVERSATION_HOSTS, CONVERSATION_ROLLBACK_MODES, compareHostVersions, getConversationHost,
  getConversationSurfaceSupport, listConversationHosts, parseHostVersion,
  planConversationRollback, simulateConversationRollback,
} from '../src/hosts/conversation-rollback.js';

const M = CONVERSATION_ROLLBACK_MODES;
const sample = host => ({
  id: 'session-0001', host, cwd: 'D:/work/demo',
  messages: [
    { id: 'm1', role: 'user', text: '开始' },
    { id: 'm2', role: 'assistant', text: '需要决定' },
    { id: 'm3', role: 'user', text: '后来的内容' },
  ],
});

test('the mainstream conversation rollback matrix has a declared route for every host', () => {
  const hosts = listConversationHosts();
  assert.equal(hosts.length, 15);
  const ids = hosts.map(item => item.id);
  assert.deepEqual(ids, [
    'dsh', 'claude-code', 'codex-cli', 'gemini-cli', 'antigravity', 'kiro', 'opencode',
    'cline', 'roo-code', 'cursor', 'windsurf', 'github-copilot', 'continue', 'aider', 'doubao',
  ]);
  for (const host of hosts) {
    assert.equal(typeof host.name, 'string');
    assert.equal(typeof host.maturity, 'string');
    assert.equal(Array.isArray(host.supports), true);
    for (const mode of host.supports) {
      assert.ok([M.FORK_AT_ANCHOR, M.REWIND_AT_ANCHOR, M.FORK_LATEST].includes(mode));
    }
    assert.equal(new Set(host.supports).size, host.supports.length);
  }
  assert.deepEqual(hosts.filter(host => host.supports.includes(M.FORK_AT_ANCHOR)).map(host => host.id),
    ['dsh', 'claude-code', 'antigravity', 'kiro']);
  assert.deepEqual(hosts.filter(host => host.supports.includes(M.REWIND_AT_ANCHOR)).map(host => host.id),
    ['claude-code', 'gemini-cli', 'antigravity', 'opencode', 'cline', 'roo-code']);
  assert.deepEqual(hosts.filter(host => host.supports.includes(M.FORK_LATEST)).map(host => host.id),
    ['claude-code', 'codex-cli', 'antigravity', 'opencode']);
  assert.equal(CONVERSATION_HOSTS.length, 15);
});

test('auto chooses fork, in-place rewind or the portable brief according to the host', () => {
  const expected = {
    dsh: M.FORK_AT_ANCHOR,
    'claude-code': M.FORK_AT_ANCHOR,
    antigravity: M.FORK_AT_ANCHOR,
    kiro: M.FORK_AT_ANCHOR,
    'gemini-cli': M.REWIND_AT_ANCHOR,
    opencode: M.REWIND_AT_ANCHOR,
    cline: M.REWIND_AT_ANCHOR,
    'roo-code': M.REWIND_AT_ANCHOR,
    'codex-cli': M.CONTINUE_BRIEF,
    cursor: M.CONTINUE_BRIEF,
    windsurf: M.CONTINUE_BRIEF,
    'github-copilot': M.CONTINUE_BRIEF,
    continue: M.CONTINUE_BRIEF,
    aider: M.CONTINUE_BRIEF,
    doubao: M.CONTINUE_BRIEF,
  };
  for (const host of CONVERSATION_HOSTS) {
    const session = sample(host.id);
    const plan = planConversationRollback(host.id, { session, atMessageId: 'm2' });
    assert.equal(plan.ok, true, host.id);
    assert.equal(plan.mode, expected[host.id], host.id);
    assert.equal(plan.originalPreserved, expected[host.id] !== M.REWIND_AT_ANCHOR, host.id);
    assert.equal(plan.requiresNewConversation, expected[host.id] !== M.REWIND_AT_ANCHOR, host.id);
    assert.deepEqual(plan.boundary, { messageId: 'm2', messageIndex: 1, keepMessages: 2, totalMessages: 3 });
    assert.deepEqual(session, sample(host.id), `${host.id} planning must not mutate the session`);
  }
  assert.equal(planConversationRollback('codex-cli', {
    session: sample('codex-cli'), atMessageId: 'm2',
  }).fallbackReason, 'HOST_FORK_IS_LATEST_ONLY');
  assert.equal(planConversationRollback('cursor', {
    session: sample('cursor'), atMessageId: 'm2',
  }).fallbackReason, 'HOST_HAS_NO_ANCHORED_CONVERSATION_ROLLBACK');
});

test('fork preserves the original and copies the prefix; rewind truncates the current conversation', () => {
  const forkSession = sample('claude-code');
  const fork = simulateConversationRollback('claude-code', {
    session: forkSession, atMessageId: 'm2', strategy: M.FORK_AT_ANCHOR,
  });
  assert.equal(fork.ok, true);
  assert.equal(fork.mode, M.FORK_AT_ANCHOR);
  assert.equal(fork.resultSession.id, 'session-0001~fork');
  assert.equal(fork.resultSession.parentSessionId, 'session-0001');
  assert.deepEqual(fork.resultSession.messages.map(message => message.id), ['m1', 'm2']);
  assert.deepEqual(forkSession.messages.map(message => message.id), ['m1', 'm2', 'm3']);
  assert.equal(fork.originalUnchanged, true);

  const rewindSession = sample('gemini-cli');
  const rewind = simulateConversationRollback('gemini-cli', {
    session: rewindSession, atMessageId: 'm2', strategy: M.REWIND_AT_ANCHOR,
  });
  assert.equal(rewind.ok, true);
  assert.equal(rewind.mode, M.REWIND_AT_ANCHOR);
  assert.equal(rewind.originalUnchanged, false);
  assert.equal(rewind.resultSession.id, 'session-0001');
  assert.deepEqual(rewind.resultSession.messages.map(message => message.id), ['m1', 'm2']);
  assert.equal(rewind.resultSession.rewoundAtMessageId, 'm2');
  assert.deepEqual(rewindSession.messages.map(message => message.id), ['m1', 'm2', 'm3'],
    'the pure simulator must not mutate its input session');
});

test('fork-latest only works at the end; an older anchor returns a structured unsupported result', () => {
  const session = sample('codex-cli');
  const latest = simulateConversationRollback('codex-cli', {
    session, atMessageId: 'm3', strategy: M.FORK_LATEST,
  });
  assert.equal(latest.ok, true);
  assert.equal(latest.mode, M.FORK_LATEST);
  assert.deepEqual(latest.resultSession.messages.map(message => message.id), ['m1', 'm2', 'm3']);
  assert.equal(latest.resultSession.id, 'session-0001~fork');

  const old = planConversationRollback('codex-cli', {
    session, atMessageId: 'm2', strategy: M.FORK_LATEST,
  });
  assert.equal(old.ok, false);
  assert.equal(old.code, 'CONVERSATION_FORK_LATEST_ONLY');
  assert.equal(old.supported, false);

  const unsupported = planConversationRollback('dsh', {
    session: sample('dsh'), atMessageId: 'm2', strategy: M.REWIND_AT_ANCHOR,
  });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.code, 'CONVERSATION_MODE_UNSUPPORTED');
});

test('continue-brief is the universal fallback and returns a new brief-only simulated conversation', () => {
  for (const host of ['codex-cli', 'cursor', 'doubao', 'dsh']) {
    const session = sample(host);
    const brief = { project: 'demo', decisionId: 'd-0001', facts: [] };
    const result = simulateConversationRollback(host, {
      session, atMessageId: 'm2', brief, strategy: M.CONTINUE_BRIEF,
    });
    assert.equal(result.ok, true, host);
    assert.equal(result.mode, M.CONTINUE_BRIEF, host);
    assert.equal(result.originalUnchanged, true, host);
    assert.equal(result.inheritedMessages, 0, host);
    assert.deepEqual(result.resultSession.messages, [{
      id: 'continuation-brief', role: 'system', kind: 'continuation-brief', text: JSON.stringify(brief),
    }]);
    assert.deepEqual(result.continuationBrief, brief);
    assert.deepEqual(session, sample(host));
  }
  assert.throws(
    () => simulateConversationRollback('codex-cli', { session: sample('codex-cli'), atMessageId: 'm2' }),
    { code: 'INVALID_INPUT' },
  );
});

test('invalid hosts, boundaries and host mismatches fail with structured errors', () => {
  assert.throws(() => getConversationHost('not-a-host'), { code: 'UNSUPPORTED_CONVERSATION_HOST' });
  assert.throws(() => planConversationRollback('dsh', {
    session: sample('dsh'), atMessageId: 'missing',
  }), { code: 'CONVERSATION_BOUNDARY_NOT_FOUND' });
  assert.throws(() => planConversationRollback('dsh', {
    session: sample('cursor'), atMessageId: 'm2',
  }), { code: 'CONVERSATION_HOST_MISMATCH' });
  assert.throws(() => planConversationRollback('dsh', {
    session: sample('dsh'), atMessageId: 'm2', strategy: 'magic',
  }), { code: 'INVALID_INPUT' });
});

test('surface-specific gating does not let CLI or headless inherit UI-only capabilities', () => {
  assert.deepEqual(getConversationSurfaceSupport('dsh', { surface: 'headless' }).supports, []);
  assert.deepEqual(getConversationSurfaceSupport('dsh', { surface: 'web' }).supports, [M.FORK_AT_ANCHOR]);

  const dshHeadless = planConversationRollback('dsh', {
    session: sample('dsh'), atMessageId: 'm2', surface: 'headless',
  });
  assert.equal(dshHeadless.ok, true);
  assert.equal(dshHeadless.mode, M.CONTINUE_BRIEF);
  assert.equal(dshHeadless.surface, 'headless');
  assert.equal(dshHeadless.capabilityScope, 'surface');
  assert.equal(dshHeadless.fallbackReason, 'HOST_HAS_NO_ANCHORED_CONVERSATION_ROLLBACK');

  const claudeCli = planConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm2', surface: 'cli',
  });
  const claudeVscode = planConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm2', surface: 'vscode',
  });
  assert.equal(claudeCli.mode, M.REWIND_AT_ANCHOR);
  assert.equal(claudeVscode.mode, M.FORK_AT_ANCHOR);
  assert.equal(claudeCli.requested, 'auto');
  const claudeCliFork = planConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm3', strategy: M.FORK_LATEST, surface: 'cli',
  });
  assert.equal(claudeCliFork.ok, true);
  assert.equal(claudeCliFork.mode, M.FORK_LATEST);

  const antigravityCli = planConversationRollback('antigravity', {
    session: sample('antigravity'), atMessageId: 'm2', surface: 'cli',
  });
  const antigravityApp = planConversationRollback('antigravity', {
    session: sample('antigravity'), atMessageId: 'm2', surface: 'app',
  });
  assert.equal(antigravityCli.mode, M.REWIND_AT_ANCHOR);
  assert.equal(antigravityApp.mode, M.FORK_AT_ANCHOR);

  assert.throws(() => planConversationRollback('dsh', {
    session: sample('dsh'), atMessageId: 'm2', surface: 'vscode',
  }), { code: 'UNSUPPORTED_CONVERSATION_SURFACE' });
  assert.equal(getConversationSurfaceSupport('cursor', { surface: 'any' }).scope, 'host-default');
  const cliSimulation = simulateConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm2', surface: 'cli',
  });
  assert.equal(cliSimulation.mode, M.REWIND_AT_ANCHOR);
  assert.deepEqual(cliSimulation.resultSession.messages.map(message => message.id), ['m1', 'm2']);
});

test('host version gates remove Kiro IDE fork below 1.4.215 and keep it at or above the minimum', () => {
  assert.equal(parseHostVersion('Kiro 1.4.215 (IDE)'), '1.4.215');
  assert.equal(compareHostVersions('1.4.214', '1.4.215'), -1);
  assert.equal(compareHostVersions('1.4.215', '1.4.215'), 0);

  const old = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostVersion: '1.4.214',
  });
  assert.equal(old.ok, true);
  assert.equal(old.mode, M.CONTINUE_BRIEF);
  assert.equal(old.capabilityScope, 'surface');
  assert.equal(old.hostVersion, '1.4.214');
  assert.equal(old.fallbackReason, 'HOST_HAS_NO_ANCHORED_CONVERSATION_ROLLBACK');
  assert.ok(old.warnings.includes('HOST_VERSION_BELOW_MINIMUM'));
  assert.equal(old.versionWarnings.length, 1);
  assert.equal(old.versionWarnings[0].mode, M.FORK_AT_ANCHOR);
  assert.equal(old.versionWarnings[0].required, '1.4.215');

  const exact = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostVersion: '1.4.215',
  });
  assert.equal(exact.ok, true);
  assert.equal(exact.mode, M.FORK_AT_ANCHOR);
  assert.deepEqual(exact.versionWarnings, []);

  const oldCli = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'cli', hostVersion: '1.4.214',
  });
  assert.equal(oldCli.mode, M.FORK_AT_ANCHOR, 'the documented IDE gate does not gate Kiro CLI');

  const explicitOld = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostVersion: '1.4.214',
    strategy: M.FORK_AT_ANCHOR,
  });
  assert.equal(explicitOld.ok, false);
  assert.equal(explicitOld.code, 'CONVERSATION_MODE_UNSUPPORTED');
  assert.throws(() => planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostVersion: 'not-a-version',
  }), { code: 'INVALID_INPUT' });

  const claudeVersion = planConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm2', surface: 'cli',
    hostVersion: 'Claude Code 2.1.327',
  });
  assert.equal(claudeVersion.hostVersion, '2.1.327');
  assert.throws(() => planConversationRollback('claude-code', {
    session: sample('claude-code'), atMessageId: 'm2', surface: 'cli', hostVersion: 'not-a-version',
  }), { code: 'INVALID_INPUT' });
  assert.throws(() => getConversationSurfaceSupport('cursor', { hostVersion: 'unknown' }),
    { code: 'INVALID_INPUT' });
});

test('hostProbe injects a matching probed version; explicit hostVersion wins and mismatches fail closed', () => {
  const probe = { host: 'kiro', surface: 'ide', version: '1.4.214' };
  const fromProbe = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostProbe: probe,
  });
  assert.equal(fromProbe.hostVersion, '1.4.214');
  assert.equal(fromProbe.hostVersionSource, 'hostProbe');
  assert.equal(fromProbe.mode, M.CONTINUE_BRIEF);
  assert.ok(fromProbe.warnings.includes('HOST_VERSION_BELOW_MINIMUM'));

  const explicit = planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide', hostVersion: '1.4.215', hostProbe: probe,
  });
  assert.equal(explicit.hostVersion, '1.4.215');
  assert.equal(explicit.hostVersionSource, 'hostVersion');
  assert.equal(explicit.mode, M.FORK_AT_ANCHOR);

  assert.throws(() => planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide',
    hostProbe: { ...probe, host: 'claude-code' },
  }), { code: 'INVALID_INPUT' });
  assert.throws(() => planConversationRollback('kiro', {
    session: sample('kiro'), atMessageId: 'm2', surface: 'ide',
    hostProbe: { ...probe, surface: 'cli' },
  }), { code: 'INVALID_INPUT' });

  const unavailable = getConversationSurfaceSupport('claude-code', {
    surface: 'cli', hostProbe: { host: 'claude-code', surface: 'cli', version: null },
  });
  assert.equal(unavailable.hostVersion, null);
  assert.equal(unavailable.hostVersionSource, 'hostProbe');
  const parsed = getConversationSurfaceSupport('claude-code', {
    surface: 'cli', hostProbe: { host: 'claude-code', surface: 'cli', version: 'Claude Code 2.1.327' },
  });
  assert.equal(parsed.hostVersion, '2.1.327');
});
