// Synchronous last check for DSH tools. Do not follow links or claim an
// editor lock. A host with conditional writes should also bind the file version.
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { projectPathSync } from '../../core/paths.js';
import { MAX_FILE_BYTES, sameImage } from '../../core/timeline.js';
import { digest } from '../../core/snapshots.js';
import { fail } from '../../core/errors.js';
import { choiceSignals } from '../../core/discovery.js';

function inspect(root, path, optional = false) {
  const { info, absolute } = projectPathSync(root, path, { evidence: true });
  if (!info) return { image: { existed: false, size: 0, hash: null, mode: null }, bytes: null };
  if (optional && info.size > MAX_FILE_BYTES) return null;
  if (!info.isFile() || info.size > MAX_FILE_BYTES) fail('ARTIFACT_DRIFT', '无法核实文件基线');
  const fd = openSync(absolute, 'r');
  try {
    const stable = stat => ['dev', 'ino', 'size', 'ctimeMs', 'mtimeMs', 'mode', 'nlink'].every(k => stat?.[k] === info[k]);
    if (!stable(fstatSync(fd))) fail('ARTIFACT_DRIFT', '文件已改变');
    const bytes = Buffer.alloc(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) fail('ARTIFACT_DRIFT', '文件已改变');
      offset += n;
    }
    if (!stable(fstatSync(fd)) || !stable(projectPathSync(root, path).info)) fail('ARTIFACT_DRIFT', '文件已改变');
    return { image: { existed: true, size: bytes.length, hash: digest(bytes), mode: info.mode & 0o777 }, bytes };
  } finally { closeSync(fd); }
}

export function checkBaseline(root, files) {
  for (const file of files) {
    if (!sameImage(inspect(root, file.path).image, file.before)) fail('ARTIFACT_DRIFT', '写前版本已变化');
  }
}

// Ordinary work does not generate a ledger entry. Keep only stat metadata
// until the last guard, so a concurrent change also stops an untracked edit.
export function fileVersions(root, paths) {
  return JSON.stringify(paths.map(path => {
    const { info } = projectPathSync(root, path);
    return info && [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, info.mode, info.nlink];
  }));
}

// Inspect only changed lines, ignoring indentation and unchanged context.
// Do this per file: removing a default from A and adding it to B is a choice.
function changedLines(before, after) {
  const compact = s => s.replace(/\s+/g, '');
  const existing = new Set(before.map(compact)), incoming = new Set(after.map(compact));
  return [...after.filter(line => !existing.has(compact(line))),
    ...before.filter(line => !incoming.has(compact(line)))].join('\n');
}

export function observeEdit(root, exec, paths) {
  const args = exec.arguments ?? {};
  let text = '';
  if (exec.name === 'apply_patch') {
    const files = (args.input ?? '').split(/^\*\*\* (?:Update|Add|Delete) File: /m);
    text = files.map(file => {
      const lines = file.split(/\r?\n/).slice(1);
      const changed = prefix => lines.filter(line => line.startsWith(prefix)).map(line => line.slice(1));
      return changedLines(changed('-'), changed('+'));
    }).join('\n');
  } else if (exec.name === 'edit') {
    const old = args.old_string ?? '', next = args.new_string ?? '';
    if (typeof next === 'string' && typeof old === 'string') text = changedLines(old.split(/\r?\n/), next.split(/\r?\n/));
  } else if (exec.name === 'write' && typeof args.content === 'string') {
    const prior = inspect(root, paths[0], true);
    if (!prior) return [];
    text = changedLines((prior.bytes?.toString('utf8') ?? '').split(/\r?\n/), args.content.split(/\r?\n/));
  }
  return choiceSignals(text, paths);
}

// DSH uses user/message for both human text and runtime context. Only these
// sender kinds and published text blocks may appear in the workbench.
export function publicText(event) {
  const user = event?.type === 'user/message';
  if (!user && event?.type !== 'assistant/message') return '';
  const message = user ? event.data : event.data?.message;
  if (user && !['user', 'prompt', 'human'].includes(message?.source?.kind)) return '';
  return Array.isArray(message?.content) ? message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n').trim() : '';
}

export function matchesAnchorEvent(event, anchor) {
  if (!event || event.seq !== anchor.eventSeq) return false;
  if (anchor.promptHash) {
    const text = publicText(event);
    return event.type === 'user/message' && text.length > 0 && digest(text) === anchor.promptHash;
  }
  return event.type === 'tool/call' && event.data?.name === anchor.tool && event.data?.callId === anchor.callId;
}

const MAX_HINTS = 12;

export function messageChoices(event) {
  if (event?.type !== 'assistant/message') return [];
  const commitment = /我(?:们)?(?:已|将|会|最终)?(?:决定|选择|采用|改用|默认|假设|按|放弃|优先)|决定采用|默认(?:启用|关闭|开启|使用|采用)|(?:I|we) (?:chose|chose to|decided|assume|will use|will drop|opted for)\b/i;
  const material = publicText(event).slice(0, 16000)
    .replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^\s*>.*$/gm, '');
  const seen = new Set(), choices = [];
  const sentences = material.split(/(?:[。！？；;\n]|(?<=[.?!])\s+|[，,]\s*(?=我(?:们)?|(?:I|we)\s))/i);
  for (const line of sentences) {
    const quote = line.trim().slice(0, 500);
    if (seen.has(quote) || !commitment.test(quote) || /^[>`]/.test(quote)) continue;
    const signals = choiceSignals(quote);
    if (!signals.length) continue;
    if (signals.every(s => s.id === 'alternative') &&
        /(?:读取(?:文件|目录)|运行测试|执行测试|检查语法|查看日志|\b(?:run (?:the )?tests|read (?:the )?files?|check (?:the )?logs)\b)/i.test(quote)) continue;
    seen.add(quote);
    choices.push({ quote, signals });
    if (choices.length === MAX_HINTS) break;
  }
  return choices;
}

// These are unconfirmed excerpts, kept only for this live DSH session. A
// human may review them one at a time, with just one pending ledger decision.
export function createSuggestions() {
  const sessions = new WeakMap();
  function list(session, ledger) {
    const state = sessions.get(session);
    return state?.project === ledger.project.id && state.sessionId === session.id &&
      state.revision === ledger.revision ? state.items : [];
  }
  function remember(session, ledger, items, revision = ledger.revision) {
    sessions.set(session, {
      project: ledger.project.id, sessionId: session.id, revision, items: items.slice(0, MAX_HINTS),
    });
  }
  function add(session, ledger, batch) {
    if (!session?.id || !batch.length) return;
    const key = hint => JSON.stringify([hint.scopeId, hint.quote, hint.paths]);
    const prior = list(session, ledger);
    const present = new Set(prior.map(key));
    const additions = batch.filter(item => !present.has(key(item))).map(item => ({ ...item, id: randomUUID() }));
    if (!additions.length) return;
    const items = [...additions, ...prior];
    remember(session, ledger, [...items.filter(h => h.paths.length), ...items.filter(h => !h.paths.length)]);
  }
  function dismiss(session, ledger, id) {
    remember(session, ledger, list(session, ledger).filter(h => h.id !== id));
  }
  function reviewed(session, ledger, revision, scopeId, consumedId) {
    // Carry forward only unrelated public quotes after an acknowledged human
    // action. Writes and external ledger revisions invalidate earlier hints.
    const prior = list(session, ledger);
    if (!prior.length || revision !== ledger.revision + 1) return;
    const keep = prior.filter(h => h.scopeId === scopeId && !h.paths.length && h.id !== consumedId);
    remember(session, ledger, keep, revision);
  }
  return { list, add, dismiss, reviewed };
}
