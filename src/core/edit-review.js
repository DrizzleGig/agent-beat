// Only local evidence can discharge an uncertain edit. Keep raw text out of
// errors, hints and the ledger. Hosts supply ordered pairs per file or hunk.
import { choiceSignals, presentationOnly } from './discovery.js';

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

// Apply disjoint replacements to the original text exactly once. Matching a
// desired word somewhere in the result does not cover an extra line or hunk.
function covered(before, after, changes) {
  if (!changes.length) return false;
  const replacements = [];
  for (const change of changes) {
    const from = String(change.from ?? ''), to = String(change.to ?? '');
    if (before === from && after === to) return true;
    if (!from || from === to) continue;
    const start = before.indexOf(from);
    if (start < 0 || before.indexOf(from, start + 1) !== -1) continue;
    const end = start + from.length;
    if (typeof change.from === 'number' && (/\d/.test(before[start - 1]) || /\d/.test(before[end]))) continue;
    // A small token inside an unrelated sensitive setting does not
    // authorize the setting. Require the decision to cover that context.
    const context = before.slice(before.lastIndexOf('\n', start - 1) + 1, start);
    if (choiceSignals(context + to).some(signal => !choiceSignals(to).some(s => s.id === signal.id))) continue;
    replacements.push({ start, end, to });
  }
  let offset = 0, expected = '';
  for (const { start, end, to } of replacements.sort((a, b) => a.start - b.start)) {
    if (start < offset) return false;
    expected += before.slice(offset, start) + to;
    offset = end;
  }
  return offset > 0 && expected + before.slice(offset) === after;
}

export function reviewEdits(edits, { mode = 'auto', decision } = {}) {
  const strict = mode === 'every' || mode === 'critical';
  const changes = decision?.chosen?.changes ?? [];
  const signals = new Map();
  const add = signal => signals.set(signal.id, signal);
  const matched = new Set(), unexplained = new Set();
  if (!edits?.length) return strict || decision ? [unknown] : [];
  for (const { path, before, after, multiple } of edits) {
    if (typeof before !== 'string' || typeof after !== 'string' ||
        before.includes('\0') || after.includes('\0')) {
      if (strict || decision) add(unknown);
      continue;
    }
    if (before === after) continue;
    if (!multiple && covered(before, after, changes)) { matched.add(path); continue; }
    if (before.length + after.length > 2 * 1024 * 1024) {
      if (decision || strict) add(unknown);
      else for (const signal of choiceSignals(after, [path])) add(signal);
      continue;
    }
    const [oldText, newText] = changeWindow(before, after);
    if (!multiple && covered(oldText, newText, changes)) { matched.add(path); continue; }
    if (presentationOnly(before, after, path)) continue;
    unexplained.add(path);
    const found = choiceSignals(newText + '\n' + oldText, [path]);
    for (const signal of found) add(signal);
    // Even under auto, a concrete substitution plus unrelated edits is
    // different from the recorded substitution alone.
    const partial = changes.some(c => typeof c.from === 'string' && c.from && oldText.includes(c.from));
    if ((strict || partial) && !found.length) add(decision ? outside : unknown);
  }
  // A second, explicitly listed file may contain ordinary implementation
  // work under auto. Detect extra hunks on the file with the substitution.
  if (!signals.size && [...matched].some(path => unexplained.has(path))) add(outside);
  return [...signals.values()];
}
