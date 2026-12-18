import { fileKey } from './artifacts.js';
import { locateChanges } from './edit-review.js';
import { currentImage, readBlob } from './snapshots.js';
import { sameImage } from './timeline.js';

// Follow only contiguous active registrations. A link is not a claim that
// a particular field survived edits, or that an older output still verifies.
export async function addOutputHistory(root, ledger, outputs, decisions) {
  const visible = new Map(outputs.map(o => [o.decisionId, o]));
  const newer = new Map();
  let remaining = 4 * 1024 * 1024;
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
      const latest = linked ? next.latest : { id: d.id, image: file.after };
      newer.set(key, { id: d.id, scopeId: d.scopeId, before: file.before, latest });
      if (!linked || !output || !visible.has(next.id)) continue;
      if (latest.current === undefined) {
        try { latest.current = sameImage(latest.image, await currentImage(root, file.path)); }
        catch (error) { if (!error.code) throw error; latest.current = false; }
      }
      links.push({ path: file.path, nextDecisionId: next.id, latestDecisionId: latest.id, current: latest.current });
    }
    if (!links.length) continue;
    output.history = links;
    const size = artifact.files.reduce((n, f) => n + f.before.size + f.after.size, 0);
    if (size > remaining) continue;
    remaining -= size;
    // Old positions are kept apart from searchable live locations.
    const edits = [];
    try {
      for (const file of artifact.files) {
        const prior = await readBlob(root, file.before), saved = await readBlob(root, file.after);
        const before = prior?.toString() ?? '', after = saved.toString();
        if ((prior && !prior.equals(Buffer.from(before))) || !saved.equals(Buffer.from(after))) break;
        edits.push({ path: file.path, before, after, existed: file.before.existed });
      }
    } catch (error) {
      if (!error.code) throw error;
      continue;
    }
    if (edits.length !== artifact.files.length) continue;
    const old = locateChanges(edits, d, true);
    for (const link of links) {
      link.locations = old.filter(loc => loc.path === link.path && loc.after)
        .map(({ entity, key, after }) => ({ entity, key, ...after }));
    }
  }
}
