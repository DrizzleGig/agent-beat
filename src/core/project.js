// Bind a host adapter to one explicit, trusted project directory. Every call
// re-reads the real path and re-checks the project identity; no ledger data
// or root switch is cached.
import { lstat, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fail } from './errors.js';
import { readLedger } from './ledger.js';
import { pathKey } from './paths.js';
import { toPosix } from './schema.js';

export function sameProjectPath(left, right) {
  return pathKey(toPosix(left)) === pathKey(toPosix(right));
}

async function realDirectory(root, code) {
  let stat;
  try {
    stat = await lstat(root);
  } catch {
    fail(code, '项目根目录不能访问');
  }
  if (!stat.isDirectory()) fail(code, '项目根必须是目录');
  try {
    return await realpath(root);
  } catch {
    fail(code, '项目根目录的真实路径不能解析');
  }
}

export async function bindProject(rootInput) {
  if (typeof rootInput !== 'string' || !rootInput.trim()) {
    fail('INVALID_INPUT', '需要显式的 --root 项目目录');
  }
  const requested = resolve(rootInput);
  const real = await realDirectory(requested, 'PROJECT_UNAVAILABLE');
  const ledger = await readLedger(real);
  let ledgerRoot;
  try {
    ledgerRoot = await realpath(ledger.project.root);
  } catch {
    fail('PROJECT_MISMATCH', '账本记录的项目根目录不可访问');
  }
  if (!sameProjectPath(ledgerRoot, real)) {
    fail('PROJECT_MISMATCH', '账本不属于这个项目根目录');
  }
  return { root: real, projectId: ledger.project.id, projectName: ledger.project.name };
}

export async function loadBoundLedger(binding) {
  const real = await realDirectory(binding.root, 'PROJECT_CHANGED');
  if (!sameProjectPath(real, binding.root)) fail('PROJECT_CHANGED', '绑定目录已指向其他位置');
  const stat = await lstat(binding.root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail('PROJECT_CHANGED', '绑定目录已不是真实目录');
  const ledger = await readLedger(binding.root);
  if (ledger.project.id !== binding.projectId) fail('PROJECT_CHANGED', '项目身份已经改变');
  let ledgerRoot;
  try {
    ledgerRoot = await realpath(ledger.project.root);
  } catch {
    fail('PROJECT_CHANGED', '账本记录的项目根目录不可访问');
  }
  if (!sameProjectPath(ledgerRoot, binding.root)) fail('PROJECT_CHANGED', '账本项目根目录已改变');
  return ledger;
}
