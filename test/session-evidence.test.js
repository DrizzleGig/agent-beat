import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  verifyClaudeSessionFile, verifyCodexSessionFile, verifyOpenCodeSessionExport,
} from '../src/hosts/session-evidence.js';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-beat-session-evidence-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Claude session evidence requires an actual non-empty JSONL under config', async t => {
  const configDir = await tempDir(t);
  await mkdir(join(configDir, 'projects', 'encoded'), { recursive: true });
  const file = join(configDir, 'projects', 'encoded', 'child-session.jsonl');
  await writeFile(file, '{"type":"a","sessionId":"child-session"}\n{"type":"b","sessionId":"child-session"}\n');
  const evidence = await verifyClaudeSessionFile({ configDir, sessionId: 'child-session' });
  assert.equal(evidence.ok, true);
  assert.equal(evidence.host, 'claude-code');
  assert.equal(evidence.sessionId, 'child-session');
  assert.equal(evidence.lineCount, 2);
  assert.equal(evidence.relativePath, 'projects/encoded/child-session.jsonl');
  await assert.rejects(verifyClaudeSessionFile({ configDir, sessionId: 'missing' }),
    { code: 'SESSION_EVIDENCE_NOT_FOUND' });

  // A different file whose name only shares a suffix must not satisfy a session id.
  await writeFile(join(configDir, 'projects', 'encoded', 'xmissing.jsonl'),
    '{"type":"a","sessionId":"missing"}\n');
  await assert.rejects(verifyClaudeSessionFile({ configDir, sessionId: 'missing' }),
    { code: 'SESSION_EVIDENCE_NOT_FOUND' });
  const empty = join(configDir, 'projects', 'encoded', 'empty-session.jsonl');
  await writeFile(empty, '\n');
  await assert.rejects(verifyClaudeSessionFile({ configDir, sessionId: 'empty-session' }),
    { code: 'SESSION_EVIDENCE_INVALID' });
  const malformed = join(configDir, 'projects', 'encoded', 'bad-json.jsonl');
  await writeFile(malformed, '{not json}\n');
  await assert.rejects(verifyClaudeSessionFile({ configDir, sessionId: 'bad-json' }),
    { code: 'SESSION_EVIDENCE_INVALID' });
  const mismatched = join(configDir, 'projects', 'encoded', 'wrong-session.jsonl');
  await writeFile(mismatched, JSON.stringify({ type: 'a', sessionId: 'someone-else' }) + '\n');
  await assert.rejects(verifyClaudeSessionFile({ configDir, sessionId: 'wrong-session' }),
    { code: 'SESSION_EVIDENCE_INVALID' });
});

test('Codex session evidence checks session_meta.id and forked_from_id', async t => {
  const codexHome = await tempDir(t);
  const sessionDir = join(codexHome, 'sessions', '2026', '12', '15');
  await mkdir(sessionDir, { recursive: true });
  const file = join(sessionDir, 'rollout-2026-12-15T00-00-00-child-thread.jsonl');
  await writeFile(file, JSON.stringify({
    type: 'session_meta',
    payload: { id: 'child-thread', forked_from_id: 'source-thread', forked_from_ordinal_exclusive: 18 },
  }) + '\n' + JSON.stringify({ type: 'event_msg' }) + '\n');
  const evidence = await verifyCodexSessionFile({
    codexHome, sessionId: 'child-thread', parentSessionId: 'source-thread',
  });
  assert.equal(evidence.ok, true);
  assert.equal(evidence.host, 'codex-cli');
  assert.equal(evidence.forkedFromId, 'source-thread');
  assert.equal(evidence.forkedFromOrdinalExclusive, 18);
  assert.equal(evidence.parentLinked, true);
  await assert.rejects(verifyCodexSessionFile({
    codexHome, sessionId: 'child-thread', parentSessionId: 'other-thread',
  }), { code: 'SESSION_EVIDENCE_LINK_MISMATCH' });
  await assert.rejects(verifyCodexSessionFile({ codexHome, sessionId: 'missing' }),
    { code: 'SESSION_EVIDENCE_NOT_FOUND' });
});

test('OpenCode export evidence verifies session id and message array', () => {
  const exported = { info: { id: 'ses_child' }, messages: [{ info: { role: 'user' } }, { info: { role: 'assistant' } }] };
  const evidence = verifyOpenCodeSessionExport({ exported, sessionId: 'ses_child' });
  assert.equal(evidence.ok, true);
  assert.equal(evidence.messageCount, 2);
  assert.equal(evidence.host, 'opencode');
  assert.throws(() => verifyOpenCodeSessionExport({ exported, sessionId: 'ses_other' }),
    { code: 'SESSION_EVIDENCE_INVALID' });
  assert.throws(() => verifyOpenCodeSessionExport({
    exported: { info: { id: 'ses_child' }, messages: [] }, sessionId: 'ses_child', minMessages: 1,
  }), { code: 'SESSION_EVIDENCE_INVALID' });
});
