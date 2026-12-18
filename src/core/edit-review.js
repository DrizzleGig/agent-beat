// Only local evidence can discharge an uncertain edit. Keep raw text out of
// errors, hints and the ledger. Hosts supply ordered pairs per file.
import { choiceSignals, presentationOnly, styleChange } from './discovery.js';

const unknown = { id: 'unknown', label: '无法确认这次改动是否影响结果' };
const outside = { id: 'outside', label: '实际变化与已选方案不完全对应，请拆分或补提决策' };

// Strip only identical leading/trailing lines. A set difference would lose
// reordering, duplicate lines and the file to which an edit belongs.
function changeWindow(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return [a.slice(start, endA).join('\n'), b.slice(start, endB).join('\n')];
}

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function insideNumber(left, right) {
  return /(?:\d|[.+-]|\d[,\u202f]|\d[eE])$/.test(left) || /^(?:\d|[.,\u202f]\d|[eE][+-]?\d)/.test(right);
}

function extraSignal(left, value, right) {
  if (!left && !right) return false;
  if (left.length + value.length + right.length > 1000) return true;
  const owned = choiceSignals(value);
  return choiceSignals(left + value + right).some(signal => !owned.some(s => s.id === signal.id));
}

// Bind each literal to one location in the original file. Return the indexes
// consumed by the complete edit, never partial credit for an extra replacement.
function matchingChanges(before, after, changes, localStyle) {
  const replacements = [];
  for (const [index, change] of changes.entries()) {
    const from = String(change.from ?? ''), to = String(change.to ?? '');
    const start = before.indexOf(from);
    if (start < 0 || (!from && before) || (from && before.indexOf(from, start + 1) !== -1)) continue;
    const end = start + from.length;
    const lineEnd = before.indexOf('\n', end);
    const left = before.slice(start ? before.lastIndexOf('\n', start - 1) + 1 : 0, start);
    const right = before.slice(end, lineEnd < 0 ? before.length : lineEnd);
    if ((numeric.test(from) || numeric.test(to)) && insideNumber(left, right)) continue;
    if (extraSignal(left, from, right) || extraSignal(left, to, right)) continue;
    if (localStyle && styleChange(change) &&
        (left.trim().replace(/\s*[:=]$/, '').toLowerCase() !== change.key.toLowerCase() ||
         !/[:=]\s*$/.test(left) || right.trim())) continue;
    replacements.push({ index, start, end, to });
  }
  let offset = 0, expected = '';
  for (const { start, end, to } of replacements.sort((a, b) => a.start - b.start)) {
    if (start < offset) return [];
    expected += before.slice(offset, start) + to;
    offset = end;
  }
  return expected + before.slice(offset) === after ? replacements.map(r => r.index) : [];
}

export function requiresLiteralChanges(decision, mode = decision?.routing?.mode) {
  return mode === 'every' || mode === 'critical' || decision?.kind === 'content' ||
    decision?.chosen?.changes?.length > 1;
}

export function reviewEdits(edits, { mode = 'auto', decision } = {}) {
  const strict = mode === 'every' || mode === 'critical';
  const changes = decision?.chosen?.changes ?? [];
  const localStyle = decision?.resolvedBy === 'policy' && decision.routing?.mode === 'critical';
  const signals = new Map(), used = new Set();
  const add = signal => signals.set(signal.id, signal);
  const matched = new Set(), unexplained = new Set();
  if (!edits?.length) return strict || decision ? [unknown] : [];
  for (const edit of edits) {
    const { path, multiple, uncertain, existed } = edit;
    const { before, after } = edit;
    if (typeof before !== 'string' || typeof after !== 'string' ||
        before.includes('\0') || after.includes('\0')) {
      if (strict || decision || uncertain) add(unknown);
      continue;
    }
    if (uncertain || multiple) {
      const [oldText, newText] = changeWindow(before, after);
      for (const signal of choiceSignals(newText + '\n' + oldText, [path])) add(signal);
      if (strict || decision || existed) add(unknown);
      continue;
    }
    if (before === after && existed !== false) continue;
    const consumed = matchingChanges(before, after, changes, localStyle);
    if (!consumed.length && edit.patch && !existed && after.endsWith('\n')) {
      consumed.push(...matchingChanges(before, after.slice(0, -1), changes, localStyle));
    }
    if (consumed.length) {
      for (const index of consumed) {
        if (used.has(index)) add(outside);
        used.add(index);
      }
      matched.add(path);
      continue;
    }
    if (before.trim() && !after.trim()) add(outside);
    if (before.length + after.length > 2 * 1024 * 1024) {
      if (decision || strict) add(unknown);
      else for (const signal of choiceSignals(after, [path])) add(signal);
      continue;
    }
    if (existed !== false && presentationOnly(before, after, path)) continue;
    const [oldText, newText] = changeWindow(before, after);
    unexplained.add(path);
    const found = choiceSignals(newText + '\n' + oldText, [path]);
    for (const signal of found) add(signal);
    const partial = changes.some(c => c.from != null && c.from !== '' && oldText.includes(String(c.from)) &&
      (typeof c.from === 'string' || newText.includes(String(c.to))));
    if ((strict || partial) && !found.length) add(decision ? outside : unknown);
  }
  // One artifact closes the decision. A partial first write would strand
  // the remaining fields and could be reported as a verified result.
  if (changes.length && used.size !== changes.length && (strict || requiresLiteralChanges(decision))) {
    add(changes.length > 1 ? { id: 'incomplete', label: '请在同一次写入中落实已选方案的全部变化' } : outside);
  }
  if ([...matched].some(path => unexplained.has(path))) add(outside);
  return [...signals.values()];
}
