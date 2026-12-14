// Ledger I/O: one mutation boundary, atomic write, backup, revision, hash.
import { copyFile, mkdir, open, readFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fail } from './errors.js';
import { nowIso } from './ids.js';
import {
  cloneJson,
  computeLedgerHash,
  emptyLedger,
  toPosix,
  validateLedger,
} from './schema.js';
import { acquireLock } from './lock.js';

export function ledgerDir(root) {
  return join(resolve(root), '.agent-beat');
}

export function ledgerPath(root) {
  return join(ledgerDir(root), 'ledger.json');
}

export function backupPath(root) {
  return join(ledgerDir(root), 'ledger.json.bak');
}

export async function initLedger({ root, name, domain = 'code' } = {}) {
  const absoluteRoot = resolve(root ?? process.cwd());
  const file = ledgerPath(absoluteRoot);
  if (existsSync(file)) {
    fail('ALREADY_INITIALIZED', `账本已存在：${file}`);
  }
  await mkdir(dirname(file), { recursive: true });
  const projectName = name ?? absoluteRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? 'project';
  const data = emptyLedger({ name: projectName, root: toPosix(absoluteRoot), domain });
  data.audit.push({
    id: 'au-0001',
    at: nowIso(),
    actor: { host: 'cli', agentId: null },
    action: 'init',
    target: data.project.id,
    reason: null,
  });
  data.integrity.ledgerHash = computeLedgerHash(data);
  validateLedger(data);
  await writeLedgerAtomic(absoluteRoot, data);
  return data;
}

export async function readLedger(root, { verifyHash = true } = {}) {
  const absoluteRoot = resolve(root ?? process.cwd());
  const file = ledgerPath(absoluteRoot);
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      fail('NOT_INITIALIZED', `没有找到账本：${file}。先运行 agent-beat init`, { path: file });
    }
    throw error;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    fail('LEDGER_CORRUPT', `账本不是合法 JSON：${file}`, { cause: String(error?.message ?? error) });
  }
  validateLedger(data, { verifyHash });
  return data;
}

async function writeFileDurable(file, text) {
  const handle = await open(file, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeLedgerAtomic(root, data) {
  const absoluteRoot = resolve(root ?? process.cwd());
  const file = ledgerPath(absoluteRoot);
  await mkdir(dirname(file), { recursive: true });
  data.project.root = toPosix(absoluteRoot);
  data.integrity.ledgerHash = computeLedgerHash(data);
  validateLedger(data);
  if (existsSync(file)) {
    await copyFile(file, backupPath(absoluteRoot));
  }
  const temp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await writeFileDurable(temp, `${JSON.stringify(data, null, 2)}\n`);
  await rename(temp, file);
  const readBack = JSON.parse(await readFile(file, 'utf8'));
  validateLedger(readBack);
  return data;
}

/**
 * The only write boundary. The callback receives a deep clone; it must not
 * change `revision` itself. On success the ledger is validated, revision is
 * incremented by exactly one, and the file is atomically replaced.
 */
export async function mutateLedger(root, mutate) {
  const absoluteRoot = resolve(root ?? process.cwd());
  const lock = await acquireLock(absoluteRoot);
  try {
    const current = await readLedger(absoluteRoot);
    const baseRevision = current.revision;
    const draft = cloneJson(current);
    const result = await mutate(draft);
    if (draft.revision !== baseRevision) {
      fail('LEDGER_CORRUPT', 'mutate 回调不能修改 revision');
    }
    draft.revision = baseRevision + 1;
    draft.project.updatedAt = nowIso();
    draft.integrity.ledgerHash = computeLedgerHash(draft);
    validateLedger(draft);
    await writeLedgerAtomic(absoluteRoot, draft);
    return { ledger: draft, result };
  } finally {
    await lock.release();
  }
}
