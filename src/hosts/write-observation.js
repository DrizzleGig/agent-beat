// Synchronous last check for file tools. Do not follow links or claim an
// editor lock. A host with conditional writes should also bind the file version.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { parseApplyPatch } from './apply-patch.js';
import { projectPathSync } from '../core/paths.js';
import { MAX_FILE_BYTES, sameImage } from '../core/timeline.js';
import { digest } from '../core/snapshots.js';
import { fail } from '../core/errors.js';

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

function readText(root, path) {
  const prior = inspect(root, path, true);
  if (!prior) return null;
  const before = prior.bytes?.toString('utf8') ?? '';
  if (prior.bytes && !prior.bytes.equals(Buffer.from(before))) return null;
  return { path, before, existed: prior.image.existed };
}

// Reconstruct only exact, ordered patches. Never guess a fuzzy match. Anchors
// and unchanged lines select the original window, not a new approval per hunk.
function applyHunks(before, hunks) {
  const source = '\n' + before.replaceAll('\r\n', '\n');
  const text = source.endsWith('\n') ? source : source + '\n';
  let cursor = 0;
  const chunks = [];
  for (const hunk of hunks) {
    let start = cursor;
    if (hunk.anchor) {
      const anchor = '\n' + hunk.anchor + '\n';
      const at = text.indexOf(anchor, start);
      if (at < 0 || text.indexOf(anchor, at + 1) >= 0) return null;
      start = at + anchor.length - 1;
    }
    if (hunk.before.length) {
      const needle = '\n' + hunk.before.join('\n') + '\n';
      const at = hunk.eof ? text.length - needle.length : text.indexOf(needle, start);
      if (at < start || !text.startsWith(needle, at) ||
          (!hunk.eof && text.indexOf(needle, at + 1) >= 0)) return null;
      chunks.push(text.slice(cursor, at));
      cursor = at + needle.length - 1;
    } else {
      // A pure insertion without context is appended by the patch hosts.
      if (hunk.anchor) return null;
      chunks.push(text.slice(cursor, -1));
      cursor = text.length - 1;
    }
    if (hunk.after.length) chunks.push('\n' + hunk.after.join('\n'));
  }
  const result = (chunks.join('') + text.slice(cursor)).slice(1);
  return result && !result.endsWith('\n') ? result + '\n' : result;
}

export function patchEdits(root, parsed, paths) {
  if (!parsed.ok || parsed.bodies.length !== paths.length) return [];
  return parsed.bodies.map((body, i) => {
    const path = paths[i];
    if (body.kind === 'add') {
      if (projectPathSync(root, path).info) fail('CREATE_CONFLICT', '新增目标已存在');
      return { path, existed: false, before: '', after: body.added.join('\n') + '\n', patch: true };
    }
    if (body.kind !== 'update' || body.moveTo != null) return { path, uncertain: true };
    const file = readText(root, path);
    const after = file?.existed ? applyHunks(file.before, body.hunks) : null;
    if (after === null) {
      // Fragments still supply hints, but cannot authorize an observed change.
      return { path, uncertain: true, existed: file?.existed ?? true, before: body.hunks.flatMap(h => h.before).join('\n'),
        after: body.hunks.flatMap(h => h.after).join('\n') };
    }
    const before = file.before.replaceAll('\r\n', '\n');
    // The hosts add a terminal line break. Use the same logical change as
    // Write/Edit for matching and for the session's retry fingerprint.
    return { path, existed: true, before, normalizesLines: before !== file.before ||
      (!before.endsWith('\n') && after.endsWith('\n')), after: !before.endsWith('\n') && after.endsWith('\n')
      ? after.slice(0, -1) : after };
  });
}

export function toolEdits(root, name, args, paths) {
  if (name === 'apply_patch') return patchEdits(root, parseApplyPatch(args.input), paths);
  const [path] = paths;
  if (name !== 'edit' && name !== 'write') return [];
  const file = readText(root, path);
  if (!file) return [{ path, uncertain: true }];
  if (name === 'write') return [{ ...file, after: args.content }];
  const { old_string: from, new_string: to } = args;
  if (typeof from !== 'string' || typeof to !== 'string') return [{ path, uncertain: true }];
  if (!file.existed && from === '') return [{ ...file, after: to }];
  const start = file.before.indexOf(from);
  if (!from || start < 0 || file.before.indexOf(from, start + 1) >= 0 || args.replace_all === true) {
    return [{ path, before: from, after: to, existed: file.existed, uncertain: true }];
  }
  return [{ ...file, after: file.before.slice(0, start) + to + file.before.slice(start + from.length) }];
}
