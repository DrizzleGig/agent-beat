// Synchronous last check for file tools. Do not follow links or claim an
// editor lock. A host with conditional writes should also bind the file version.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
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

// Parse only patches that passed parseApplyPatch. Keep contexts, hunks and
// files separate so that a delete in one place cannot justify an insertion
// in another. The caller binds operation indexes to resolved project paths.
export function patchEdits(input, paths) {
  if (typeof input !== 'string') return [];
  const edits = [];
  let index = -1, removed = [], added = [];
  function flush() {
    if (removed.length || added.length) {
      edits.push({ path: paths[index], before: removed.join('\n'), after: added.join('\n') });
    }
    removed = [];
    added = [];
  }
  for (const line of input.split(/\r?\n/)) {
    if (line.startsWith('-')) removed.push(line.slice(1));
    else if (line.startsWith('+')) added.push(line.slice(1));
    else {
      flush();
      if (/^\s*\*\*\* (?:Update|Add|Delete) File: /.test(line)) index++;
    }
  }
  flush();
  if (index + 1 !== paths.length || edits.some(edit => !edit.path)) return [];
  return edits;
}

export function toolEdits(root, name, args, paths) {
  if (name === 'apply_patch') return patchEdits(args.input, paths);
  const [path] = paths;
  if (name === 'edit') {
    return [{ path, before: args.old_string, after: args.new_string, multiple: args.replace_all === true }];
  }
  if (name !== 'write' || typeof args.content !== 'string') return [];
  const prior = inspect(root, path, true);
  if (!prior) return [];
  const before = prior.bytes?.toString('utf8') ?? '';
  if (prior.bytes && !prior.bytes.equals(Buffer.from(before))) return [];
  return [{ path, before, after: args.content }];
}
