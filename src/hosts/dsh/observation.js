import { randomUUID } from 'node:crypto';
import { digest } from '../../core/snapshots.js';
import { choiceSignals } from '../../core/discovery.js';
import { reviewEdits } from '../../core/edit-review.js';
import { toolEdits } from '../write-observation.js';

export function observeEdit(root, exec, paths) {
  return reviewEdits(toolEdits(root, exec.name, exec.arguments ?? {}, paths));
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
  const key = hint => digest(JSON.stringify([hint.scopeId, hint.quote, hint.paths, hint.editHash]));
  const dismissedKey = hint => digest(JSON.stringify([key(hint), hint.messageSeq]));
  function current(session, ledger) {
    const state = sessions.get(session);
    return state?.project === ledger.project.id && state.sessionId === session.id &&
      state.revision === ledger.revision ? state : undefined;
  }
  function list(session, ledger) {
    return current(session, ledger)?.items ?? [];
  }
  // Only the visible list is capped. Keep dismissed fingerprints until the
  // session or revision changes, without retaining the dismissed excerpts.
  function remember(session, ledger, items, revision = ledger.revision, dismissed = new Set()) {
    sessions.set(session, {
      project: ledger.project.id, sessionId: session.id, revision, items: items.slice(0, MAX_HINTS), dismissed,
    });
  }
  function add(session, ledger, batch) {
    if (!session?.id || !batch.length) return;
    const dismissed = current(session, ledger)?.dismissed;
    const prior = list(session, ledger);
    const present = new Set(prior.map(key));
    const additions = [];
    for (const item of batch) {
      const fingerprint = key(item);
      if (present.has(fingerprint) || dismissed?.has(dismissedKey(item))) continue;
      present.add(fingerprint);
      additions.push({ ...item, id: randomUUID() });
    }
    if (!additions.length) return;
    const items = [...additions, ...prior];
    remember(session, ledger, [...items.filter(h => h.paths.length), ...items.filter(h => !h.paths.length)],
      ledger.revision, dismissed);
  }
  function dismiss(session, ledger, id) {
    const state = current(session, ledger);
    const item = state?.items.find(h => h.id === id);
    if (!item) return;
    state.dismissed.add(dismissedKey(item));
    state.items = state.items.filter(h => h.id !== id);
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
