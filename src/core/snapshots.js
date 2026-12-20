// Binary, content-addressed snapshots. No decoding and no Git checkout.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fail } from './errors.js';
import { randomId } from './ids.js';
import { pathKey, projectPath } from './paths.js';
import { MAX_FILE_BYTES, sameImage, validImage } from './timeline.js';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const missing = { existed: false, size: 0, hash: null, mode: null };

export async function maybeStat(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function localDirectory(dir, create = false) {
  if (create) {
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      pathKey(await realpath(dir)) !== pathKey(join(await realpath(dirname(dir)), basename(dir)))) {
    fail('UNSAFE_PATH', '元数据目录必须是项目内的真实目录');
  }
  return dir;
}

export async function readStable(file, info, code) {
  const handle = await open(file, 'r');
  try {
    const start = await handle.stat();
    const matches = stat => stat.isFile() && stat.dev === info.dev && stat.ino === info.ino &&
      stat.size === info.size && stat.nlink === 1 && stat.mode === info.mode &&
      stat.mtimeMs === info.mtimeMs && stat.ctimeMs === info.ctimeMs;
    if (!matches(start)) fail(code, '打开文件期间状态改变');
    const bytes = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== info.size || !matches(await handle.stat()) || !matches(await lstat(file))) {
      fail(code, '读取文件期间状态改变');
    }
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}

export async function exclusiveWrite(file, bytes, mode = 0o600) {
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    if (mode !== 0o600) await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function snapshotDir(root, create) {
  const dir = await localDirectory(join(resolve(root), '.agent-beat'));
  return localDirectory(join(dir, 'snapshots'), create);
}

export async function readBlob(root, image) {
  if (!validImage(image)) fail('SNAPSHOT_CORRUPT', '快照描述无效');
  if (!image.existed) return null;
  try {
    const file = join(await snapshotDir(root, false), image.hash);
    const info = await lstat(file);
    if (info.isFile() && info.size === image.size && info.nlink === 1) {
      const bytes = await readStable(file, info, 'SNAPSHOT_CORRUPT');
      if (digest(bytes) === image.hash) return bytes;
    }
  } catch (error) {
    if (error.code === 'UNSAFE_PATH') throw error;
    if (error.code === 'ENOENT') fail('SNAPSHOT_CORRUPT', '缺少本地快照，停止恢复', { hash: image.hash, missing: true });
  }
  fail('SNAPSHOT_CORRUPT', '无法核验本地快照，停止恢复', { hash: image.hash });
}

async function saveBlob(root, image, bytes) {
  const dir = await snapshotDir(root, true);
  const target = join(dir, image.hash);
  if (!(await maybeStat(target))) {
    const temp = join(dir, randomId('incoming', 16));
    await exclusiveWrite(temp, bytes);
    try {
      await link(temp, target);
    } finally {
      await unlink(temp);
    }
  }
  await readBlob(root, image);
}

export async function currentImage(root, path, { save = false, expectedSize } = {}) {
  const { absolute, info } = await projectPath(root, path, { evidence: true });
  if (!info) {
    if (!(await maybeStat(dirname(absolute)))?.isDirectory()) {
      fail('UNSAFE_PATH', '文件父目录必须已经存在', { path });
    }
    return { ...missing };
  }
  if (!info.isFile() || info.mode & 0o7000) fail('UNSAFE_PATH', '快照仅支持普通文件', { path });
  if (expectedSize !== undefined && info.size !== expectedSize) fail('ARTIFACT_DRIFT', '文件大小已变化', { path });
  if (info.size > MAX_FILE_BYTES) fail('ARTIFACT_TOO_LARGE', '单文件快照上限为 10 MiB', { path });
  const bytes = await readStable(absolute, info, 'ARTIFACT_DRIFT');
  const image = { existed: true, size: bytes.length, hash: digest(bytes), mode: info.mode & 0o777 };
  if (save) await saveBlob(root, image, bytes);
  return image;
}

export async function expectImage(root, path, expected) {
  const actual = await currentImage(root, path);
  if (!sameImage(actual, expected)) fail('ARTIFACT_DRIFT', `文件已变化，停止操作 ${path}`, { path, expected, actual });
}

// Read the index directly through Git plumbing. No status refresh, diff drivers,
// hooks or clean filters. Raw blob comparison deliberately preserves CRLF.
function readGitIndex(root) {
  const env = { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  try {
    if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })) return null;
    return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '--stage', '-z'],
      { cwd: root, env, windowsHide: true, stdio: 'pipe', timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
  } catch {
    fail('GIT_UNAVAILABLE', '无法只读核对项目的 Git 暂存区，操作已停止');
  }
}

export function checkGitIndexSync(root, baseline) {
  const index = readGitIndex(root);
  if ((index === null ? null : digest(index)) !== (baseline?.indexHash ?? null)) {
    fail('GIT_CHANGED', '写前登记后暂存区已改变');
  }
}

export async function gitState(root, files) {
  const index = readGitIndex(root);
  if (index === null) return null;
  try {
    const entries = new Map();
    for (const line of index.toString('utf8').split('\0')) {
      if (!line) continue;
      const tab = line.indexOf('\t');
      const [, hash, stage] = line.slice(0, tab).split(' ');
      entries.set(pathKey(line.slice(tab + 1)), { hash, stage });
    }
    const targets = [];
    for (const { path, before } of files) {
      const entry = entries.get(pathKey(path));
      if (entry && entry.stage !== '0') fail('GIT_CONFLICT', '目标在 Git 暂存区中存在冲突', { path });
      let state = before.existed ? 'untracked' : 'absent';
      if (entry) {
        state = 'missing';
        if (before.existed) {
          const hash = createHash(entry.hash.length === 64 ? 'sha256' : 'sha1')
            .update(`blob ${before.size}\0`).update(await readBlob(root, before)).digest('hex');
          state = hash === entry.hash ? 'same-bytes' : 'different-bytes';
        }
      }
      targets.push({ path, state, indexBlob: entry?.hash ?? null });
    }
    return { indexHash: digest(index), targets };
  } catch (error) {
    if (error.code === 'GIT_CONFLICT') throw error;
    fail('GIT_UNAVAILABLE', '无法只读核对项目的 Git 暂存区，操作已停止');
  }
}
