import { fileKey } from './artifacts.js';
import { locateChanges } from './edit-review.js';
import { currentImage, readBlob } from './snapshots.js';
import { sameImage } from './timeline.js';
import { lineTrace, mapLines, mapSpan, textLines, unmapped } from './line-map.js';

async function matchesWorkspace(root, path, image) {
  try { return sameImage(image, await currentImage(root, path)); }
  catch (error) { if (!error.code) throw error; return false; }
}

// Compose the line mapping in reverse registration order, once per edge.
// Reappearing text after an intervening edit must not regain its attribution.
async function trace(root, entry, budget) {
  if (!entry.latest.current) return 'drift';
  if (entry.latest.broken) return 'discontinuous';
  const pending = [];
  for (let item = entry; item.next && !item.mapping; item = item.next) pending.push(item);
  for (const item of pending.reverse()) {
    const next = item.next;
    if (typeof next.mapping === 'string') { item.mapping = next.mapping; continue; }
    if (item.image.size + next.image.size > budget.bytes) { item.mapping = 'limit'; continue; }
    budget.bytes -= item.image.size + next.image.size;
    try {
      const from = textLines(await readBlob(root, item.image)), to = textLines(await readBlob(root, next.image));
      if (!from || !to) item.mapping = 'binary';
      else if (from.length > 2000 || to.length > 2000 || from.length + to.length > budget.lines) item.mapping = 'limit';
      else {
        budget.lines -= from.length + to.length;
        item.mapping = mapLines(from, to, next.mapping);
      }
    } catch (error) {
      if (!error.code) throw error;
      item.mapping = 'snapshot';
    }
  }
  return entry.mapping;
}

// A historical position is kept apart from verified live locations.
export async function addOutputHistory(root, ledger, outputs, decisions, { diagnosticId } = {}) {
  const visible = new Map(outputs.map(o => [o.decisionId, o]));
  const newer = new Map();
  let remaining = 4 * 1024 * 1024;
  const budget = { bytes: 4 * 1024 * 1024, lines: 40000 };
  const ordered = ledger.artifacts.filter(a => a.status === 'recorded')
    .sort((a, b) => b.recordedRevision - a.recordedRevision);
  for (const artifact of ordered) {
    const d = decisions.get(artifact.decisionId);
    const output = visible.get(d.id);
    const links = [];
    for (const file of artifact.files) {
      const key = fileKey(file.path);
      const next = newer.get(key);
      const linked = next && next.scopeId === d.scopeId && sameImage(file.after, next.before);
      const latest = linked ? next.latest : { id: d.id, image: file.after, broken: Boolean(next) };
      newer.set(key, { id: d.id, scopeId: d.scopeId, before: file.before, image: file.after, latest, next: linked ? next : null });
      if (!linked || !output || !visible.has(next.id) || (diagnosticId && d.id !== diagnosticId)) continue;
      if (diagnosticId && latest.broken) return;
      latest.current ??= await matchesWorkspace(root, file.path, latest.image);
      links.push({ path: file.path, nextDecisionId: next.id, latestDecisionId: latest.id, current: latest.current });
    }
    if (!links.length) continue;
    output.history = links;
    // Verification stops at the first mismatch. A later registration of one
    // file cannot account for changes to its unlinked siblings.
    if (output.problem === 'ARTIFACT_DRIFT') {
      const linked = new Map(links.map(link => [link.path, link.current]));
      output.reviewPaths = [];
      for (const file of artifact.files) {
        const current = linked.get(file.path) ?? await matchesWorkspace(root, file.path, file.after);
        if (!current) output.reviewPaths.push(file.path);
      }
    }
    if (diagnosticId) return;
    const size = artifact.files.reduce((n, f) => n + f.before.size + f.after.size, 0);
    if (size > remaining) {
      for (const link of links) link.mappingIssue = unmapped('limit');
      continue;
    }
    remaining -= size;
    // Old positions are kept apart from searchable live locations.
    const edits = [];
    try {
      for (const file of artifact.files) {
        const prior = await readBlob(root, file.before), saved = await readBlob(root, file.after);
        const before = prior?.toString() ?? '', after = saved.toString();
        if (before.includes('\0') || after.includes('\0') ||
            (prior && !prior.equals(Buffer.from(before))) || !saved.equals(Buffer.from(after))) break;
        edits.push({ path: file.path, before, after, existed: file.before.existed });
      }
    } catch (error) {
      if (!error.code) throw error;
      for (const link of links) link.mappingIssue = unmapped('snapshot');
      continue;
    }
    if (edits.length !== artifact.files.length) {
      for (const link of links) link.mappingIssue = unmapped('binary');
      continue;
    }
    const old = locateChanges(edits, d, true);
    for (const link of links) {
      if (!old.length) link.mappingIssue = unmapped('unlocated');
      link.locations = old.filter(loc => loc.path === link.path && loc.after)
        .map(({ entity, key, after }) => ({ entity, key, ...after }));
      if (!link.locations.length) continue;
      const mapping = await trace(root, newer.get(fileKey(link.path)), budget);
      for (const loc of link.locations) {
        loc.mapping = mapSpan(mapping, loc);
        loc.trace = lineTrace(loc, loc.mapping);
      }
    }
  }
}

// Explain a failed fork check only. The original snapshot still failed and
// the result must never authorize a resume, write or rollback.
export async function registeredSuccessors(root, ledger, decision) {
  const outputs = ledger.decisions.filter(d => d.status === 'committed' && d.scopeId === decision.scopeId)
    .map(d => ({ decisionId: d.id, problem: 'ARTIFACT_DRIFT' }));
  const target = outputs.find(o => o.decisionId === decision.id);
  if (!target) return [];
  await addOutputHistory(root, ledger, outputs, new Map(ledger.decisions.map(d => [d.id, d])), { diagnosticId: decision.id });
  if (target.reviewPaths?.length !== 0) return [];
  const ids = [...new Set(target.history.map(link => link.latestDecisionId))];
  return ids.every(id => /^d-[0-9]+$/.test(id)) ? ids : [];
}
