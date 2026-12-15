// Private host-state JSON files (DSH anchors/branches, paired-rollback journal).
// They share the same safety rules: resolve every directory inside the project,
// reject symlinks/junctions, create only from write paths, write a private temp
// file with fsync, and rename only while the core writer lock is still owned.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fail } from '../core/errors.js';

export function insideRoot(rootReal, pathReal) {
  const rel = relative(rootReal, pathReal);
  return rel === '' || (rel !== '..' &&
    !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel));
}

export async function ensurePrivateDirectory(root, segments, {
  create = false, code = 'UNSAFE_PATH', label = '私有状态',
} = {}) {
  const base = resolve(root);
  const rootReal = await realpath(base);
  let current = base;
  for (const segment of segments) {
    current = join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      if (!create) return null;
      const parentReal = await realpath(dirname(current));
      if (!insideRoot(rootReal, parentReal)) fail(code, `${label}目录解析到项目外`);
      await mkdir(current, { mode: 0o700 });
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) fail(code, `${label}目录不是普通目录`);
    if (!insideRoot(rootReal, await realpath(current))) fail(code, `${label}目录解析到项目外`);
  }
  return current;
}

/**
 * Read and parse a private JSON file. Returns `{ found: false, data: null }`
 * when the directory or file is missing (read paths never create directories),
 * and `{ found: true, data }` otherwise. `found` is separate from the parsed
 * value so a JSON literal `null` is still validated as a (corrupt) payload
 * instead of being mistaken for a missing file. Path/symlink errors use `code`;
 * JSON parse errors use `invalidCode` (defaults to `code`).
 */
export async function readPrivateJson(root, {
  segments, filename, label = '私有状态', code = 'UNSAFE_PATH', invalidCode = code, missingOk = true,
} = {}) {
  const directory = await ensurePrivateDirectory(root, segments, { create: false, code, label });
  if (!directory) return missingOk ? { found: false, data: null } : fail(code, `${label}不存在`);
  const file = join(directory, filename);
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return missingOk ? { found: false, data: null } : fail(code, `${label}不存在`);
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) fail(code, `${label}不是普通文件`);
  const rootReal = await realpath(resolve(root));
  if (!insideRoot(rootReal, await realpath(file))) fail(code, `${label}解析到项目外`);
  const raw = await readFile(file, 'utf8');
  try {
    return { found: true, data: JSON.parse(raw) };
  } catch {
    fail(invalidCode, `${label}不是合法 JSON`);
  }
}

/** Atomic private write under the already-held core writer lock. */
export async function writePrivateJsonAtomic(root, {
  segments, filename, data, lock, code = 'UNSAFE_PATH', label = '私有状态',
} = {}) {
  const directory = await ensurePrivateDirectory(root, segments, { create: true, code, label });
  const file = join(directory, filename);
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile()) fail(code, `${label}不是普通文件`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const temp = `${file}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await lock.assertOwned();
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return file;
}
