// Explicit local comparison only. No snapshot text in compile, tree, MCP
// or the periodic workbench payload. The caller binds the ledger and scope.
import { artifactFor, fileKey } from './artifacts.js';
import { fail } from './errors.js';
import { readBlob, currentImage } from './snapshots.js';
import { sameImage } from './timeline.js';
import { assertCurrentLedger } from './schema.js';

function lines(bytes) {
  const text = bytes.toString('utf8');
  if (!bytes.equals(Buffer.from(text)) || text.includes('\0')) return null;
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Align by text, then show line-ending changes on their original pair.
function difference(a, b, budget) {
  const n = a.length, m = b.length;
  if (n + m > 2000 || (budget.cells -= (n + 1) * (m + 1)) < 0) return { status: 'limit' };
  const lengths = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  const content = line => line.replace(/\r?\n$/, '');
  const left = a.map(content), right = b.map(content);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lengths[i][j] = left[i] === right[j] ? lengths[i + 1][j + 1] + 1 :
      Math.max(lengths[i + 1][j], lengths[i][j + 1]);
  }
  const cell = (line, index) => {
    const text = content(line);
    return { line: index + 1, text: text.slice(0, 240), clipped: text.length > 240,
      ending: line.endsWith('\r\n') ? 'CRLF' : line.endsWith('\n') ? 'LF' : 'EOF' };
  };
  const rows = [];
  let i = 0, j = 0, truncated = false, unchanged = 0;
  while (i < n || j < m) {
    if (a[i] === b[j]) { i++; j++; unchanged++; continue; }
    let x = i, y = j;
    if (left[i] === right[j]) { i++; j++; }
    else while ((i < n || j < m) && left[i] !== right[j]) {
      if (j === m || (i < n && lengths[i + 1][j] >= lengths[i][j + 1])) i++;
      else j++;
    }
    while (x < i || y < j) {
      if (!budget.rows) { truncated = true; break; }
      budget.rows--;
      rows.push({ left: x < i ? cell(a[x], x++) : null, right: y < j ? cell(b[y], y++) : null });
    }
  }
  return { status: 'changed', removed: n - unchanged, added: m - unchanged, truncated, rows };
}

export async function compareBranch(root, ledger, { id, scopeId = 'default', expectedRevision }) {
  assertCurrentLedger(ledger);
  if (ledger.revision !== expectedRevision) fail('REVISION_CONFLICT', '请刷新后重新对照');
  const child = ledger.decisions.find(d => d.id === id && d.scopeId === scopeId);
  const parent = ledger.decisions.find(d => d.id === child?.forkedFrom && d.scopeId === scopeId);
  if (!child || !parent || !ledger.transactions.some(tx => tx.forkId === id && tx.id === parent.revertedBy)) {
    fail('DECISION_NOT_FOUND', '请选择当前范围中的改选分支');
  }
  const left = artifactFor(ledger, parent.id), right = artifactFor(ledger, id);
  if (left?.status !== 'reverted' || !['recorded', 'reverted'].includes(right?.status)) {
    fail('ARTIFACT_REQUIRED', '需要两条路线均已登记文件结果');
  }
  const budget = { cells: 1000000, rows: 120, bytes: 512 * 1024 };
  const files = [];
  for (const prior of left.files) {
    const file = right.files.find(f => fileKey(f.path) === fileKey(prior.path));
    if (!file) fail('OPERATION_MISMATCH', '两个分支的目标文件不同');
    const result = { path: file.path, sameBaseline: sameImage(prior.before, file.before),
      modeChanged: prior.after.mode !== file.after.mode };
    files.push(result);
    if ((budget.bytes -= prior.after.size + file.after.size) < 0) { result.status = 'limit'; continue; }
    const oldBytes = await readBlob(root, prior.after);
    const newBytes = await readBlob(root, file.after);
    if (right.status === 'recorded') {
      try { result.current = sameImage(file.after, await currentImage(root, file.path)); }
      catch (error) { if (!error.code) throw error; result.current = false; }
    }
    if (oldBytes.equals(newBytes)) { result.status = 'identical'; continue; }
    const a = lines(oldBytes), b = lines(newBytes);
    if (!a || !b) { result.status = 'binary'; continue; }
    Object.assign(result, difference(a, b, budget));
  }
  return { revision: ledger.revision, left: parent.id, right: id, files };
}
