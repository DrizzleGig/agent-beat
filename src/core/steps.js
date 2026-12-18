// A local user may opt into an ordered series of exact edits. There is
// still only one artifact, with one original image and one final image.
import { fail } from './errors.js';
import { locateChanges, reviewEdits } from './edit-review.js';
import { digest, readBlob } from './snapshots.js';
import { sameImage } from './timeline.js';
import { pathKey } from './paths.js';

const unsupported = () => fail('INVALID_INPUT', '分步执行需要一个已有 UTF-8 文件和多项可唯一定位的文本替换');

export async function planSteps(root, decision, files) {
  const changes = decision.chosen.changes;
  if (files.length !== 1 || !files[0].before.existed || changes.length < 2 ||
      changes.some(c => typeof c.from !== 'string' || !c.from || typeof c.to !== 'string' ||
        !c.to || c.from === c.to || c.to.includes('\0') || Buffer.from(c.to).toString() !== c.to)) unsupported();
  const { path, before } = files[0];
  if (before.size > 1024 * 1024) unsupported();
  const bytes = await readBlob(root, before);
  const original = bytes.toString();
  if (!bytes.equals(Buffer.from(original)) || original.includes('\0')) unsupported();
  const images = [];
  let text = original;
  for (const change of changes) {
    const next = text.replace(change.from, () => change.to);
    const size = Buffer.byteLength(next);
    // Check each step as well as the original whole option. This prevents
    // a replacement from targeting a new occurrence made by an earlier step.
    if (size > 1024 * 1024 || reviewEdits([{ path, before: text, after: next }], {
      mode: 'every', decision: { ...decision, chosen: { changes: [change] } },
    }).length) unsupported();
    const image = { existed: true, hash: digest(next), mode: before.mode, size };
    if (sameImage(image, before) || images.some(i => sameImage(i, image))) unsupported();
    images.push(image);
    text = next;
  }
  const edits = [{ path, before: original, after: text }];
  if (reviewEdits(edits, { mode: 'every', decision }).length ||
      locateChanges(edits, decision, true).length !== changes.length) unsupported();
  return { images, receipts: [] };
}

export function stepImages(artifact) {
  const { receipts, images } = artifact.steps;
  return { current: images[receipts.length - 1] ?? artifact.files[0].before, next: images[receipts.length] };
}

export function stepEditProblem(artifact, edits) {
  const edit = edits?.[0];
  if (edits?.length !== 1 || typeof edit?.path !== 'string' || edit.uncertain || edit.multiple || edit.normalizesLines ||
      pathKey(edit.path) !== pathKey(artifact.files[0].path) || typeof edit.before !== 'string') return 'OPERATION_MISMATCH';
  const { current, next } = stepImages(artifact);
  if (!edit.existed || digest(edit.before) !== current.hash) return 'ARTIFACT_DRIFT';
  if (!next || typeof edit.after !== 'string' || digest(edit.after) !== next.hash) return 'OPERATION_MISMATCH';
  return null;
}

export function stepProgress(decision, artifact) {
  const completed = artifact.steps.receipts.length;
  return { completed, total: artifact.steps.images.length,
    fields: decision.chosen.changes.map(({ entity, key }, index) => ({
      entity, key, state: index < completed ? 'applied' :
        index === completed && artifact.status === 'prepared' ? 'next' : 'pending',
    })) };
}
