// Only names, counts and fingerprints leave the verifier. Never persist messages,
// source paths, host environment variables or a command in a rollback journal.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { digest, readStable } from '../core/snapshots.js';
import { fail } from '../core/errors.js';

const run = promisify(execFile);
const limit = 32 * 1024 * 1024;
const hash = value => digest(JSON.stringify(value));
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,299}$/.test(id);
const mismatch = () => fail('SESSION_EVIDENCE_LINK_MISMATCH', '无法核实会话来源、项目目录或消息边界');

function checkDirectory(root, cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || relative(root, cwd) !== '') mismatch();
}

async function records(home, dir, id) {
  if (!home || !isAbsolute(home)) fail('SESSION_EVIDENCE_NOT_FOUND', '需要明确的宿主会话目录');
  const base = join(await realpath(home), dir);
  const files = [];
  let remaining = 50000;
  async function visit(folder, depth) {
    if (depth > 10 || relative(folder, await realpath(folder))) mismatch();
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (--remaining < 0) fail('SESSION_EVIDENCE_INVALID', '会话目录过大，无法确认唯一记录');
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await visit(path, depth + 1);
      if (entry.isFile() && (entry.name === id + '.jsonl' ||
          (dir === 'sessions' && entry.name.startsWith('rollout-') && entry.name.endsWith('-' + id + '.jsonl')))) {
        files.push(path);
      }
    }
  }
  await visit(base, 0);
  if (!files.length) fail('SESSION_EVIDENCE_NOT_FOUND', '没有找到对应的会话记录');
  if (files.length !== 1) mismatch();
  const stat = await lstat(files[0]);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) mismatch();
  const bytes = await readStable(files[0], stat, 'SESSION_EVIDENCE_INVALID');
  const lines = bytes.toString('utf8').split(/\r?\n/).filter(line => line.trim());
  return lines.map(line => JSON.parse(line));
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content) && content.length === 1 && ['text', 'input_text'].includes(content[0]?.type)) {
    return content[0].text;
  }
  return null;
}

async function claude(root, id, env) {
  const rows = await records(env.CLAUDE_CONFIG_DIR, 'projects', id);
  const messages = rows.filter(r => ['user', 'assistant'].includes(r.type)).map(r => {
    checkDirectory(root, r.cwd);
    if (r.sessionId !== id || r.isSidechain || r.type !== r.message?.role || !validId(r.uuid)) mismatch();
    return { id: r.uuid, role: r.type, text: textOf(r.message.content),
      fingerprint: hash([r.uuid, r.parentUuid, r.type, r.message.content]) };
  });
  return { messages };
}

async function codex(root, id, env) {
  const rows = await records(env.CODEX_HOME, 'sessions', id);
  const meta = rows[0]?.payload;
  if (rows[0]?.type !== 'session_meta' || meta?.id !== id || rows.slice(1).some(r => r.type === 'session_meta')) mismatch();
  checkDirectory(root, meta.cwd);
  const messages = [];
  for (const [i, row] of rows.entries()) {
    const p = row.payload;
    if (row.type !== 'response_item' || p?.type !== 'message' || !['user', 'assistant'].includes(p.role)) continue;
    const text = textOf(p.content);
    if (p.role === 'user' && text?.startsWith('<environment_context>')) continue;
    messages.push({ id: p.id ?? 'item-' + i, role: p.role, text, fingerprint: hash([i, p]) });
  }
  return { messages, count: rows.length, parent: meta.forked_from_id,
    ordinal: meta.forked_from_ordinal_exclusive, log: hash(rows) };
}

// OpenCode 2.x rewrites message identifiers when copying a conversation.
// Its export retains the source id and the exact inclusive cut, including
// a trailing idle event. The notice following this cut belongs to the child.
async function openCode(root, id, env, executable = env.OPENCODE_BIN) {
  if (!executable || !isAbsolute(executable)) fail('SESSION_EVIDENCE_NOT_FOUND', '请指定 OpenCode CLI 的绝对路径');
  const { stdout } = await run(executable, ['session', 'export', '--standalone', id],
    { cwd: root, env, maxBuffer: limit, timeout: 120000, windowsHide: true });
  const { info, messages } = JSON.parse(stdout);
  if (info?.id !== id || !info.projectID || !Array.isArray(messages)) mismatch();
  checkDirectory(root, info.location?.directory);
  return {
    project: info.projectID, parent: info.fork?.sessionID,
    boundary: info.fork?.boundary?.type === 'through' ? info.fork.boundary.messageID : null,
    messages: messages.map(m => ({ id: m.id, role: m.type, text: m.text,
      fingerprint: hash([m.type, m.text, m.files, m.content, m.outcome]) })),
  };
}

async function inspect(root, host, id, env, executable) {
  if (!validId(id)) mismatch();
  try {
    const result = host === 'claude-code' ? await claude(root, id, env) :
      host === 'codex-cli' ? await codex(root, id, env) :
        host === 'opencode' ? await openCode(root, id, env, executable) : null;
    if (!result?.messages.length || result.messages.some(m => !validId(m.id))) mismatch();
    return result;
  } catch (error) {
    if (error?.code?.startsWith?.('SESSION_EVIDENCE_')) throw error;
    fail('SESSION_EVIDENCE_INVALID', '无法读取并验证宿主会话记录');
  }
}

function fingerprint(host, sessionId, source, prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) mismatch();
  return hash([host, sessionId, source.log, source.messages.map(m => [m.id, m.fingerprint]), prompt]);
}

export async function cliSource(root, { host, sessionId, env, executable, prompt }) {
  const source = await inspect(root, host, sessionId, env, executable);
  return {
    cliBoundary: fingerprint(host, sessionId, source, prompt),
    messages: source.messages.map(({ id, role }) => ({ id, role })),
  };
}

export async function verifyCliChild(root, record, { childSessionId, env, executable }) {
  const { host, sessionId, atMessageId, cliBoundary } = record;
  if (!childSessionId || childSessionId === sessionId) mismatch();
  const source = await inspect(root, host, sessionId, env, executable);
  const child = await inspect(root, host, childSessionId, env, executable);
  if (source.messages.at(-1).id !== atMessageId) mismatch();
  let next;
  if (host === 'codex-cli') {
    if (child.parent !== sessionId || child.ordinal !== source.count) mismatch();
    next = child.messages[0];
  } else {
    if (source.messages.some((m, i) => m.fingerprint !== child.messages[i]?.fingerprint)) mismatch();
    let index = source.messages.length;
    if (host === 'opencode') {
      if (child.project !== source.project || child.parent !== sessionId || child.boundary !== atMessageId) mismatch();
      const notice = child.messages[index];
      if (notice?.role === 'synthetic' && notice.id === 'msg_fork_notice_' + childSessionId) index++;
    }
    next = child.messages[index];
  }
  if (next?.role !== 'user' || fingerprint(host, sessionId, source, next.text) !== cliBoundary) mismatch();
}
