// File/export-level evidence for host-created child sessions. These helpers do
// not spawn CLIs or accept arbitrary "exists" flags: they inspect the actual
// Claude/Codex session files or the parsed OpenCode export supplied by caller.
import { readdir, readFile, lstat } from 'node:fs/promises';
import { basename, join, relative, resolve, isAbsolute } from 'node:path';
import { fail } from '../core/errors.js';

async function walkFiles(dir, out = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
    if (error?.code === 'ENOENT') return out;
    throw error;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function safeRelative(base, file) {
  const rel = relative(resolve(base), resolve(file));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    fail('SESSION_EVIDENCE_OUTSIDE_ROOT', 'session 证据文件解析到配置目录之外');
  }
  return rel.replaceAll('\\', '/');
}

async function assertRegularNotLink(file) {
  const info = await lstat(file).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    fail('SESSION_EVIDENCE_NOT_FOUND', 'session 证据文件不存在或不是普通文件');
  }
}

/** Find `<sessionId>.jsonl` under Claude's isolated CLAUDE_CONFIG_DIR. */
export async function verifyClaudeSessionFile({ configDir, sessionId } = {}) {
  if (typeof configDir !== 'string' || !configDir.trim()) fail('INVALID_INPUT', '需要 configDir');
  if (typeof sessionId !== 'string' || !sessionId.trim()) fail('INVALID_INPUT', '需要 sessionId');
  const files = await walkFiles(resolve(configDir));
  const expected = `${sessionId}.jsonl`;
  const match = files.find(file => basename(file) === expected);
  if (!match) fail('SESSION_EVIDENCE_NOT_FOUND', `Claude session 文件不存在：${sessionId}`);
  await assertRegularNotLink(match);
  const text = await readFile(match, 'utf8');
  const lines = text.split(/\r?\n/).filter(line => line.trim());
  if (lines.length === 0) fail('SESSION_EVIDENCE_INVALID', 'Claude session 文件为空');
  let recordHasSessionId = false;
  for (const [index, line] of lines.entries()) {
    let record;
    try { record = JSON.parse(line); } catch {
      fail('SESSION_EVIDENCE_INVALID', `Claude session 第 ${index + 1} 行不是 JSON`);
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      fail('SESSION_EVIDENCE_INVALID', `Claude session 第 ${index + 1} 行不是 JSON 对象`);
    }
    if (record.sessionId === sessionId) recordHasSessionId = true;
  }
  if (!recordHasSessionId) {
    fail('SESSION_EVIDENCE_INVALID', 'Claude session 记录中缺少匹配的 sessionId');
  }
  return {
    ok: true, host: 'claude-code', sessionId,
    relativePath: safeRelative(configDir, match), bytes: Buffer.byteLength(text),
    lineCount: lines.length,
    // Claude's fork JSONL was observed to copy the conversation; the sampled
    // files did not expose a stable parent-session field we can require here.
    parentLinked: null,
  };
}

/**
 * Find a Codex rollout JSONL and require its first `session_meta` payload to
 * identify the child and, when given, the source fork id recorded by Codex.
 */
export async function verifyCodexSessionFile({ codexHome, sessionId, parentSessionId = null } = {}) {
  if (typeof codexHome !== 'string' || !codexHome.trim()) fail('INVALID_INPUT', '需要 codexHome');
  if (typeof sessionId !== 'string' || !sessionId.trim()) fail('INVALID_INPUT', '需要 sessionId');
  const sessionsDir = join(resolve(codexHome), 'sessions');
  const files = await walkFiles(sessionsDir);
  const match = files.find(file => file.endsWith('.jsonl') && file.includes(sessionId));
  if (!match) fail('SESSION_EVIDENCE_NOT_FOUND', `Codex session 文件不存在：${sessionId}`);
  await assertRegularNotLink(match);
  const text = await readFile(match, 'utf8');
  const firstLine = text.split(/\r?\n/).find(Boolean) ?? '';
  let meta;
  try { meta = JSON.parse(firstLine); } catch { fail('SESSION_EVIDENCE_INVALID', 'Codex rollout 首行不是 JSON'); }
  if (meta?.type !== 'session_meta' || meta?.payload?.id !== sessionId) {
    fail('SESSION_EVIDENCE_INVALID', 'Codex rollout 的 session_meta.id 与 child id 不一致');
  }
  const forkLink = meta.payload.forked_from_id ?? null;
  if (parentSessionId && forkLink !== parentSessionId) {
    fail('SESSION_EVIDENCE_LINK_MISMATCH', 'Codex rollout 的 forked_from_id 不匹配 source session');
  }
  return {
    ok: true, host: 'codex-cli', sessionId,
    relativePath: safeRelative(codexHome, match), bytes: Buffer.byteLength(text),
    forkedFromId: forkLink,
    forkedFromOrdinalExclusive: meta.payload.forked_from_ordinal_exclusive ?? null,
    parentLinked: parentSessionId ? forkLink === parentSessionId : null,
  };
}

/** Verify a parsed `opencode export <sessionID>` object identifies the child. */
export function verifyOpenCodeSessionExport({ exported, sessionId, minMessages = 1 } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) fail('INVALID_INPUT', '需要 sessionId');
  if (!exported || typeof exported !== 'object') fail('SESSION_EVIDENCE_INVALID', '需要 OpenCode export 对象');
  if (exported.info?.id !== sessionId) fail('SESSION_EVIDENCE_INVALID', 'OpenCode export 的 session id 不一致');
  if (!Array.isArray(exported.messages)) fail('SESSION_EVIDENCE_INVALID', 'OpenCode export 缺 messages 数组');
  if (exported.messages.length < minMessages) {
    fail('SESSION_EVIDENCE_INVALID', 'OpenCode export 消息数低于要求');
  }
  return {
    ok: true, host: 'opencode', sessionId, messageCount: exported.messages.length,
    parentLinked: null,
  };
}
