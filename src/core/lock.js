// Cross-process single-writer lock.
// O_EXCL create + heartbeat + stale detection. No third-party dependency.
import { open, readFile, stat, unlink, writeFile, mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fail } from './errors.js';
import { nowIso } from './ids.js';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STALE_MS = 60_000;
const DEFAULT_HEARTBEAT_MS = 15_000;
const INVALID_LOCK_GRACE_MS = 5000;

export function lockPath(root) {
  return join(root, '.agent-beat', 'lock');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    // EPERM means the process exists but we cannot signal it.
    return true;
  }
}

async function readLock(file) {
  try {
    const raw = await readFile(file, 'utf8');
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

async function lockAgeMs(file) {
  try {
    const info = await stat(file);
    return Date.now() - info.mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

async function isStale(record, file, staleMs) {
  if (!record || typeof record.token !== 'string') {
    return (await lockAgeMs(file)) > INVALID_LOCK_GRACE_MS;
  }
  const heartbeat = Date.parse(record.heartbeatAt ?? record.startedAt ?? '');
  if (Number.isFinite(heartbeat) && Date.now() - heartbeat > staleMs) return true;
  if (!pidAlive(Number(record.pid))) return true;
  return false;
}

/**
 * Acquire the project lock.
 * @returns {Promise<{token: string, release: () => Promise<void>}>}
 */
export async function acquireLock(root, {
  timeoutMs = DEFAULT_TIMEOUT_MS,
  staleMs = DEFAULT_STALE_MS,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
} = {}) {
  const file = lockPath(root);
  await mkdir(dirname(file), { recursive: true });
  const token = randomBytes(8).toString('hex');
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    let handle = null;
    try {
      handle = await open(file, 'wx');
      const record = {
        pid: process.pid,
        hostname: hostname(),
        token,
        startedAt: nowIso(),
        heartbeatAt: nowIso(),
      };
      await handle.writeFile(JSON.stringify(record), 'utf8');
      await handle.close();
      handle = null;

      const interval = setInterval(async () => {
        try {
          const current = await readLock(file);
          if (!current || current.token !== token) {
            clearInterval(interval);
            return;
          }
          await writeFile(file, JSON.stringify({ ...record, heartbeatAt: nowIso() }), 'utf8');
        } catch {
          // A failed heartbeat is not fatal; the next writer will see a stale lock.
        }
      }, heartbeatMs);
      interval.unref?.();

      return {
        token,
        async release() {
          clearInterval(interval);
          try {
            const current = await readLock(file);
            if (current?.token === token) await unlink(file);
          } catch {
            // Already released or replaced; nothing to do.
          }
        },
      };
    } catch (error) {
      if (handle) {
        try { await handle.close(); } catch {}
      }
      if (error?.code !== 'EEXIST') throw error;
    }

    const current = await readLock(file);
    if (await isStale(current, file, staleMs)) {
      try { await unlink(file); } catch {}
      continue;
    }
    if (Date.now() >= deadline) {
      fail('LOCK_TIMEOUT', `拿不到写锁（${file}）；另一个 agent-beat 进程正在写账本`, {
        path: file,
        holder: current,
      });
    }
    await delay(50);
  }
}

export async function readLockInfo(root) {
  return readLock(lockPath(root));
}
