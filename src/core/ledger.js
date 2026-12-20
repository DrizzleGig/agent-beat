// Ledger I/O: one mutation boundary, atomic replacement, backup, revision, hash.
import { link, open, readFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fail } from './errors.js';
import { nowIso } from './ids.js';
import {
  cloneJson,
  computeLedgerHash,
  emptyLedger,
  assertCurrentLedger,
  toPosix,
  validateLedger,
} from './schema.js';
import { acquireLock } from './lock.js';
import { assertClean, recoverTransaction } from './transaction.js';
import { describeMigration, upgradeLedger } from './migration.js';

export function ledgerDir(root) {
  return join(resolve(root), '.agent-beat');
}

export function ledgerPath(root) {
  return join(ledgerDir(root), 'ledger.json');
}

export function backupPath(root) {
  return join(ledgerDir(root), 'ledger.json.bak');
}

async function withWriter(root, work, recovering = false) {
  const lock = await acquireLock(root);
  try {
    if (!recovering) await assertClean(root);
    return await work(lock);
  } finally {
    await lock.release();
  }
}

export async function initLedger({ root, name, domain = 'code' } = {}) {
  const absoluteRoot = resolve(root ?? process.cwd());
  const parts = absoluteRoot.split(sep).map(part => part.toLowerCase());
  if (parts.includes('.git') || parts.includes('node_modules') || relative(tmpdir(), absoluteRoot) === '') {
    fail('INVALID_INPUT', '请将项目建在 .git、node_modules 和系统临时根目录之外');
  }
  return withWriter(absoluteRoot, async (lock) => {
    const file = ledgerPath(absoluteRoot);
    if (existsSync(file)) fail('ALREADY_INITIALIZED', `账本已存在：${file}`);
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
    await writeLedgerAtomic(absoluteRoot, data, lock);
    return data;
  });
}

function notInitialized(file) {
  fail('NOT_INITIALIZED', `没有找到账本：${file}。先运行 agent-beat init`, { path: file });
}

async function readSnapshot(root, { verifyHash = true } = {}) {
  const file = ledgerPath(root);
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') notInitialized(file);
    throw error;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    fail('LEDGER_CORRUPT', `账本不是合法 JSON：${file}`, { cause: error.message });
  }
  validateLedger(data, { verifyHash });
  return { data, raw };
}

export async function readLedger(root = process.cwd(), options) {
  await assertClean(root);
  const { data } = await readSnapshot(root, options);
  await assertClean(root);
  return data;
}

// Recovery alone may inspect a ledger while the workspace is between versions.
export async function recoverProject(root) {
  const absolute = resolve(root);
  if (!existsSync(ledgerPath(absolute))) notInitialized(ledgerPath(absolute));
  return withWriter(absolute, lock => recoverTransaction(absolute, lock,
    async () => (await readSnapshot(absolute)).data), true);
}

async function stage(file, text, temps) {
  const temp = `${file}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
  const handle = await open(temp, 'wx', 0o600);
  temps.push(temp);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  return temp;
}

// Internal only. Both initialization and later changes require the same live lock.
async function writeLedgerAtomic(root, data, lock, previousRaw, archive, deferBackup = false) {
  const file = ledgerPath(root);
  data.project.root = toPosix(root);
  data.integrity.ledgerHash = computeLedgerHash(data);
  validateLedger(data);
  const targetHash = data.integrity.ledgerHash;
  const temps = [];
  try {
    const next = await stage(file, `${JSON.stringify(data, null, 2)}\n`, temps);
    if (previousRaw !== undefined) {
      if (await readFile(file, 'utf8') !== previousRaw) {
        fail('REVISION_CONFLICT', '持锁期间账本被外部修改，请刷新后重试', { reason: 'ledger-changed' });
      }
      if (archive) {
        // Publish an independent flushed copy without replacing an existing original.
        const original = await stage(archive, previousRaw, temps);
        await lock.assertOwned();
        try {
          await link(original, archive);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
        if (await readFile(archive, 'utf8') !== previousRaw) {
          fail('MIGRATION_BLOCKED', '已保存的旧版原件与本次内容不同，拒绝覆盖');
        }
      }
      if (!deferBackup) {
        const backup = await stage(backupPath(root), previousRaw, temps);
        await lock.assertOwned();
        await rename(backup, backupPath(root));
      }
    } else if (existsSync(file)) {
      fail('ALREADY_INITIALIZED', `账本已存在：${file}`);
    }
    await lock.assertOwned();
    await rename(next, file);
    const { data: readBack } = await readSnapshot(root);
    if (readBack.integrity.ledgerHash !== targetHash) {
      fail('LEDGER_CORRUPT', '写入后读回的账本哈希与提交目标不一致');
    }
  } finally {
    await Promise.all(temps.map(temp => rm(temp, { force: true })));
  }
}

/**
 * Check the caller's base under the lock, before running any user callback.
 * Existing audit entries are immutable. No-op reads keep their original revision.
 */
export async function mutateLedger(root, mutate, { expectedRevision, transaction } = {}) {
  return changeLedger(root, mutate, expectedRevision, undefined, transaction);
}

export async function migrateLedger(root, { apply = false, steps = false, multiSteps = false, expectedRevision, expectedHash } = {}) {
  if (apply === false) return { ...describeMigration(await readLedger(root), steps, multiSteps), applied: false };
  if (apply !== true || expectedRevision === undefined || typeof expectedHash !== 'string'
      || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    fail('INVALID_INPUT', '执行升级需要预览中的 expectedRevision 和 expectedHash');
  }
  const version = (await readLedger(root)).schemaVersion;
  const archive = join(ledgerDir(root), `ledger.v${version}.original.json`);
  const { ledger, result } = await changeLedger(root, draft => {
    if (draft.schemaVersion !== version) fail('REVISION_CONFLICT', '账本格式已变化，请重新预览');
    return upgradeLedger(draft, expectedHash, steps, multiSteps);
  }, expectedRevision, archive);
  return { ...result, applied: true, archive, revision: ledger.revision, hash: ledger.integrity.ledgerHash };
}

async function changeLedger(root, mutate, expectedRevision, archive, transaction) {
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  const absoluteRoot = resolve(root ?? process.cwd());
  const file = ledgerPath(absoluteRoot);
  if (!existsSync(file)) notInitialized(file);
  return withWriter(absoluteRoot, async (lock) => {
    const { data: current, raw } = await readSnapshot(absoluteRoot);
    if (!archive) assertCurrentLedger(current);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      fail('REVISION_CONFLICT', `预期版本 ${expectedRevision}，当前版本 ${current.revision}，请刷新后重试`, {
        expectedRevision, actualRevision: current.revision,
      });
    }
    const draft = cloneJson(current);
    const result = await mutate(draft);
    if (!archive) {
      for (const scope of draft.scopes) {
        if (!current.scopes.some(s => s.id === scope.id) && !Object.hasOwn(draft.participation.modeByScope, scope.id)) {
          Object.defineProperty(draft.participation.modeByScope, scope.id,
            { value: 'auto', writable: true, enumerable: true, configurable: true });
        }
      }
    }
    await lock.assertOwned();
    if (draft.revision !== current.revision || (!archive && draft.schemaVersion !== current.schemaVersion)) {
      fail('LEDGER_CORRUPT', 'mutate 回调不能修改 revision 或 schemaVersion');
    }
    assertCurrentLedger(draft);
    if (!Array.isArray(draft.audit) || !isDeepStrictEqual(draft.audit.slice(0, current.audit.length), current.audit)) {
      fail('LEDGER_CORRUPT', '已有审计记录只能保留，不能删改或重排');
    }
    if (isDeepStrictEqual(draft, current)) return { ledger: current, result };
    draft.revision = current.revision + 1;
    draft.project.updatedAt = nowIso();
    const commit = () => writeLedgerAtomic(absoluteRoot, draft, lock, raw, archive, Boolean(transaction));
    if (transaction) {
      draft.project.root = toPosix(absoluteRoot);
      draft.integrity.ledgerHash = computeLedgerHash(draft);
      validateLedger(draft);
      await transaction({ root: absoluteRoot, current, raw, draft, result, lock, commit,
        load: async () => (await readSnapshot(absoluteRoot)).data });
    } else {
      await commit();
    }
    return { ledger: draft, result };
  });
}
