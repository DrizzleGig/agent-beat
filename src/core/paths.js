import { lstatSync, realpathSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fail } from './errors.js';
import { toPosix } from './schema.js';

const internal = new Set(['.git', '.agent-beat', '.dsh-novel-beat', '.novel-beat']);
const devices = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function pathKey(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function relativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1000) fail('INVALID_INPUT', '需要项目相对路径');
  const path = toPosix(value);
  if (path.startsWith('/') || /[\x00-\x1f:*?"<>|]/.test(path)) fail('UNSAFE_PATH', '路径必须相对于当前项目');
  const parts = path.split('/');
  if (parts[0] === '.') parts.shift();
  if (!parts.length || parts.some(p => !p || p === '.' || p === '..' || /[ .]$/.test(p) ||
      devices.test(p) || internal.has(p.toLowerCase()))) {
    fail('UNSAFE_PATH', '不能访问父目录、元数据或特殊设备路径');
  }
  return parts.join('/');
}

export function sensitivePath(path) {
  return /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519)|credentials(?:\.json)?|[^/]+\.(?:pem|pfx|p12|key))(?:\/|$)/i.test(path);
}

// Resolve each existing ancestor, including the parent of a new file.
// The caller still needs a new check immediately before any future write.
export async function projectPath(root, value, { evidence = false } = {}) {
  const path = relativePath(value);
  if (evidence && sensitivePath(path)) fail('UNSAFE_PATH', '敏感文件不能用作证据');
  const base = await realpath(resolve(root));
  let absolute = base;
  let info = null;
  let missing = false;
  const parts = path.split('/');
  for (const [i, segment] of parts.entries()) {
    absolute = join(absolute, segment);
    if (missing) continue;
    try {
      info = await lstat(absolute);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing = true;
      info = null;
      continue;
    }
    if (info.isSymbolicLink()) fail('UNSAFE_PATH', '不支持符号链接或目录联接');
    const actual = relative(base, await realpath(absolute));
    if (isAbsolute(actual) || pathKey(toPosix(actual)) !== pathKey(parts.slice(0, i + 1).join('/'))) {
      fail('UNSAFE_PATH', '目标解析到了其他路径');
    }
    if (i < parts.length - 1 && !info.isDirectory()) fail('UNSAFE_PATH', '目标父级不是目录');
    if (info.isFile() && info.nlink > 1) fail('UNSAFE_PATH', '不支持多重硬链接文件');
  }
  return { path, absolute, info };
}

// Synchronous sibling used by host guards, which must decide before an async
// boundary. It mirrors projectPath; callers should still re-check before writes.
export function projectPathSync(root, value, { evidence = false } = {}) {
  const path = relativePath(value);
  if (evidence && sensitivePath(path)) fail('UNSAFE_PATH', '敏感文件不能用作证据');
  const base = realpathSync(resolve(root));
  let absolute = base;
  let info = null;
  let missing = false;
  const parts = path.split('/');
  for (const [i, segment] of parts.entries()) {
    absolute = join(absolute, segment);
    if (missing) continue;
    try {
      info = lstatSync(absolute);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing = true;
      info = null;
      continue;
    }
    if (info.isSymbolicLink()) fail('UNSAFE_PATH', '不支持符号链接或目录联接');
    const actual = relative(base, realpathSync(absolute));
    if (isAbsolute(actual) || pathKey(toPosix(actual)) !== pathKey(parts.slice(0, i + 1).join('/'))) {
      fail('UNSAFE_PATH', '目标解析到了其他路径');
    }
    if (i < parts.length - 1 && !info.isDirectory()) fail('UNSAFE_PATH', '目标父级不是目录');
    if (info.isFile() && info.nlink > 1) fail('UNSAFE_PATH', '不支持多重硬链接文件');
  }
  return { path, absolute, info };
}

export async function projectPathsForDecision(root, paths = []) {
  if (!Array.isArray(paths) || paths.length > 64) fail('INVALID_INPUT', 'paths 需要不超过 64 个项目相对路径');
  const checked = [];
  const seen = new Set();
  for (const input of paths) {
    const { path, info } = await projectPath(root, input);
    if (info && !info.isFile()) fail('UNSAFE_PATH', '决策目标必须是文件');
    if (seen.has(pathKey(path))) fail('INVALID_INPUT', 'paths 包含重复目标');
    seen.add(pathKey(path));
    checked.push(path);
  }
  return checked;
}
