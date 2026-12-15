// Cooperative single-writer lock for a local filesystem.
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from './errors.js';
import { nowIso } from './ids.js';
import { localDirectory } from './snapshots.js';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STALE_MS = 60_000;
const DEFAULT_HEARTBEAT_MS = 15_000;

export function lockPath(root) {
  return join(root, '.agent-beat', 'lock');
}

// An empty or truncated record can be an acquisition in progress. Never steal it.
async function readLock(file) {
  try {
    const record = JSON.parse(await readFile(file, 'utf8'));
    return record && typeof record === 'object' ? record : {};
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

function validTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function lockState(record, staleMs) {
  if (!record) return 'free';
  const { token, pid, hostname: host, heartbeatAt } = record;
  if (typeof token !== 'string' || !token.trim() || !Number.isSafeInteger(pid) || pid <= 0 ||
      typeof host !== 'string' || !host || !validTime(record.startedAt) || !validTime(heartbeatAt)) return 'invalid';
  if (host !== hostname()) return 'foreign';
  const expired = Date.now() - Date.parse(heartbeatAt) > staleMs;
  try {
    process.kill(pid, 0);
    return expired ? 'live-delayed' : 'held';
  } catch (error) {
    if (error.code !== 'ESRCH') return 'unknown';
    return expired ? 'stale' : 'waiting-for-expiry';
  }
}

function describeLock(record, state) {
  if (!record) return null;
  if (state === 'invalid') return { state };
  const { pid, hostname, startedAt, heartbeatAt } = record;
  return { state, pid, hostname, startedAt, heartbeatAt };
}

// Serialize recovery for this specific generation. A delayed second contender
// must reread the path after claiming it, even when it saw the same stale lock.
async function recoverStale(file, old, staleMs) {
  const generation = createHash('sha256').update(old.token).digest('hex');
  const claim = `${file}.recover-${generation}`;
  let guard;
  for (let attempt = 0; attempt < 2 && !guard; attempt += 1) {
    try {
      guard = await open(claim, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let claimInfo;
      try {
        claimInfo = await stat(claim);
      } catch (statError) {
        if (statError.code === 'ENOENT') continue;
        throw statError;
      }
      // Only an abandoned recovery lease is reclaimable. A fresh claim means
      // another contender is recovering this generation right now.
      if (Date.now() - claimInfo.mtimeMs <= staleMs) return false;
      try {
        await unlink(claim);
      } catch (unlinkError) {
        if (unlinkError.code !== 'ENOENT') throw unlinkError;
      }
    }
  }
  if (!guard) return false;
  try {
    const current = await readLock(file);
    if (current?.token !== old.token || lockState(current, staleMs) !== 'stale') return false;
    await unlink(file);
    return true;
  } finally {
    await guard.close();
    await unlink(claim);
  }
}

function heldLock(file, handle, record, heartbeatMs) {
  let pending;
  let releasing;
  let lost = false;
  function isOwner(current) {
    return current?.token === record.token && current.pid === record.pid &&
      current.hostname === record.hostname && current.startedAt === record.startedAt;
  }

  async function assertOwned() {
    const current = await readLock(file);
    if (lost || releasing || !isOwner(current) || !validTime(current.heartbeatAt)) {
      lost = true;
      fail('REVISION_CONFLICT', '已失去账本写锁，请重新读取当前版本', { reason: 'lock-lost' });
    }
  }

  async function heartbeat() {
    await assertOwned();
    // All timestamps are fixed-width ISO strings. Write through the original
    // descriptor without truncating or reopening a possibly replaced path.
    record.heartbeatAt = nowIso();
    await handle.write(JSON.stringify(record), 0, 'utf8');
  }

  const timer = setInterval(() => {
    if (pending) return;
    pending = heartbeat().catch(() => {
      lost = true;
      clearInterval(timer);
    }).finally(() => { pending = undefined; });
  }, heartbeatMs);
  timer.unref();

  async function release() {
    clearInterval(timer);
    await pending;
    await handle.close();
    if (isOwner(await readLock(file))) await unlink(file);
  }

  return { token: record.token, assertOwned, release: () => releasing ??= release() };
}

async function tryAcquire(file, staleMs) {
  try {
    return { handle: await open(file, 'wx', 0o600) };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const current = await readLock(file);
  const state = lockState(current, staleMs);
  if (state === 'stale' && await recoverStale(file, current, staleMs)) return { state: 'free' };
  return { state, holder: describeLock(current, state) };
}

export async function acquireLock(root, {
  timeoutMs = DEFAULT_TIMEOUT_MS,
  staleMs = DEFAULT_STALE_MS,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
} = {}) {
  const file = lockPath(root);
  await mkdir(dirname(file), { recursive: true });
  await localDirectory(dirname(file));
  const deadline = performance.now() + timeoutMs;
  let backoff = 10;
  for (;;) {
    let attempt;
    try {
      attempt = await tryAcquire(file, staleMs);
    } catch (error) {
      // Windows can deny open while a previous handle is pending deletion.
      // Retry acquisition only. Never retry a mutation or steal an unreadable lock.
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      attempt = { state: 'inaccessible', holder: { state: 'inaccessible', code: error.code } };
    }
    const { handle, state, holder } = attempt;
    if (!handle) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        fail('LOCK_TIMEOUT', `等待账本写锁超时（${state}），请运行 agent-beat doctor`, {
          path: file, holder,
        });
      }
      if (state !== 'free') await delay(Math.min(backoff, remaining));
      backoff = Math.min(backoff * 2, 100);
      continue;
    }

    const now = nowIso();
    const record = {
      pid: process.pid, hostname: hostname(), token: randomBytes(16).toString('hex'),
      startedAt: now, heartbeatAt: now,
    };
    try {
      await handle.writeFile(JSON.stringify(record), 'utf8');
      return heldLock(file, handle, record, heartbeatMs);
    } catch (error) {
      await handle.close();
      await unlink(file);
      throw error;
    }
  }
}

export async function readLockInfo(root) {
  const record = await readLock(lockPath(root));
  return describeLock(record, lockState(record, DEFAULT_STALE_MS));
}
