// One approved field per write. The artifact owns all original files until
// the last receipt or an explicit partial seal, including untouched targets.
import { fail } from './errors.js';
import { locateChanges, reviewEdits } from './edit-review.js';
import { currentImage, digest, readBlob } from './snapshots.js';
import { MAX_STEP_BYTES, sameImage, stepBaseline, stepPath } from './timeline.js';
import { pathKey } from './paths.js';

const unsupported = () => fail('INVALID_INPUT', '分步执行需要已有 UTF-8 文件，每个目标都要有变化，每项原文须在整组中唯一');

export async function planSteps(root, decision, files) {
  const changes = decision.chosen.changes;
  if (!files.length || files.length > changes.length || changes.length < 2 ||
      changes.some(c => typeof c.from !== 'string' || !c.from || typeof c.to !== 'string' ||
        !c.to || c.from === c.to || c.to.includes('\0') || Buffer.from(c.to).toString() !== c.to)) unsupported();
  const edits = [];
  for (const { path, before } of files) {
    if (!before.existed || before.size > MAX_STEP_BYTES) unsupported();
    const bytes = await readBlob(root, before);
    const text = bytes.toString();
    if (!bytes.equals(Buffer.from(text)) || text.includes('\0')) unsupported();
    edits.push({ path, before: text, after: text, mode: before.mode, hashes: new Set([before.hash]) });
  }
  const images = [];
  for (const change of changes) {
    // Resolve against the original group. A prior edit must not introduce a
    // second match, move the field to a different file, or change its meaning.
    const targets = edits.filter(e => e.before.includes(change.from));
    if (targets.length !== 1) unsupported();
    const [target] = targets;
    if (edits.some(e => e !== target && e.after.includes(change.from))) unsupported();
    const { path, after: text, mode, hashes } = target;
    const next = text.replace(change.from, () => change.to);
    const size = Buffer.byteLength(next);
    if (size > MAX_STEP_BYTES || reviewEdits([{ path, before: text, after: next }], {
      mode: 'every', decision: { ...decision, chosen: { changes: [change] } },
    }).length) unsupported();
    const hash = digest(next);
    if (hashes.has(hash)) unsupported();
    hashes.add(hash);
    target.after = next;
    images.push({ existed: true, hash, mode, size, ...(files.length > 1 && { path }) });
  }
  // Independently check the entire option against the original snapshots.
  const locations = locateChanges(edits, decision, true);
  if (edits.some(e => e.hashes.size === 1) || reviewEdits(edits, { mode: 'every', decision }).length ||
      locations.length !== changes.length || (files.length > 1 && locations.some((l, i) => l.path !== images[i].path))) {
    unsupported();
  }
  return { images, receipts: [] };
}

// A receipt is possible only when the next target matches its planned bytes
// and every other file still equals its last registered (or original) image.
export async function inspectStepFiles(root, artifact, { forDisplay = false } = {}) {
  const path = stepPath(artifact);
  const next = artifact.steps.images[artifact.steps.receipts.length];
  const conflicts = [];
  let written = false;
  for (const file of stepBaseline(artifact)) {
    let actual;
    try {
      actual = await currentImage(root, file.path);
    } catch (error) {
      // Keep the exact error for writers. The progress view must still
      // identify every affected declared path, even if one is unreadable.
      if (!forDisplay || !error.code) throw error;
      conflicts.push(file.path);
      continue;
    }
    if (sameImage(file.before, actual)) continue;
    if (file.path === path && sameImage(next, actual)) written = true;
    else conflicts.push(file.path);
  }
  if (conflicts.length) return { fileState: 'conflict', conflictPaths: conflicts };
  return { fileState: written ? 'awaiting-record' : 'current' };
}

export function stepEditProblem(artifact, edits) {
  const edit = edits?.[0];
  const path = stepPath(artifact);
  if (edits?.length !== 1 || typeof edit?.path !== 'string' || edit.uncertain || edit.multiple || edit.normalizesLines ||
      pathKey(edit.path) !== pathKey(path) || typeof edit.before !== 'string') return 'OPERATION_MISMATCH';
  const current = stepBaseline(artifact).find(f => f.path === path).before;
  const next = artifact.steps.images[artifact.steps.receipts.length];
  if (!edit.existed || digest(edit.before) !== current.hash) return 'ARTIFACT_DRIFT';
  if (!next || typeof edit.after !== 'string' || digest(edit.after) !== next.hash) return 'OPERATION_MISMATCH';
  return null;
}

export function stepProgress(decision, artifact) {
  const completed = artifact.steps.receipts.length;
  return { completed, total: artifact.steps.images.length,
    fields: decision.chosen.changes.map(({ entity, key }, index) => ({
      entity, key, path: stepPath(artifact, index), state: index < completed ? 'applied' :
        index === completed && artifact.status === 'prepared' ? 'next' : 'pending',
    })) };
}
