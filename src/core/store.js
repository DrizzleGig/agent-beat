// Project discovery and diagnostics.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readLedger, ledgerPath, backupPath, ledgerDir } from './ledger.js';
import { lockPath, readLockInfo } from './lock.js';
import { validateLedger } from './schema.js';

export function resolveProjectRoot(start = process.cwd()) {
  const absolute = resolve(start);
  let current = absolute;
  for (let depth = 0; depth < 12; depth += 1) {
    if (existsSync(ledgerPath(current)) || existsSync(join(ledgerDir(current), 'config.json'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  current = absolute;
  for (let depth = 0; depth < 12; depth += 1) {
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return absolute;
}

export function projectPaths(root) {
  const absolute = resolve(root);
  return {
    root: absolute,
    dir: ledgerDir(absolute),
    ledger: ledgerPath(absolute),
    backup: backupPath(absolute),
    lock: lockPath(absolute),
  };
}

export async function doctor(root) {
  const absolute = resolve(root);
  const paths = projectPaths(absolute);
  const checks = [];
  const push = (name, ok, detail = null) => checks.push({ name, ok, detail });

  push('project directory', existsSync(absolute), absolute);
  push('.agent-beat directory', existsSync(paths.dir), paths.dir);
  push('ledger file', existsSync(paths.ledger), paths.ledger);
  try {
    const lock = await readLockInfo(absolute);
    const detail = lock?.pid ? `${lock.state} · ${lock.hostname} · pid ${lock.pid}` : lock?.state ?? 'free';
    push('lock', !lock || ['held', 'live-delayed'].includes(lock.state), detail);
  } catch (error) {
    push('lock', false, `unreadable (${error.code})`);
  }

  let ledger = null;
  if (existsSync(paths.ledger)) {
    try {
      ledger = await readLedger(absolute);
      push('schema/ledgerHash', true, `schemaVersion=${ledger.schemaVersion}, revision=${ledger.revision}`);
    } catch (error) {
      push('schema/ledgerHash', false, `${error?.code ?? 'ERROR'}: ${error?.message ?? error}`);
      return { ok: false, checks, ledger: null };
    }
  }

  if (ledger) {
    push('scopes', ledger.scopes.length > 0, ledger.scopes.map((scope) => scope.id).join(', '));
    const pending = ledger.decisions.filter((decision) => ['proposed', 'asked', 'answered'].includes(decision.status));
    // Pending decisions are a normal state, not an integrity failure.
    push('pending decisions', true, pending.map((decision) => decision.id).join(', ') || 'none');
    if (ledger.revision === 0 && !existsSync(paths.backup)) {
      push('backup', true, 'initial revision');
    } else {
      try {
        const backup = JSON.parse(await readFile(paths.backup, 'utf8'));
        validateLedger(backup);
        const previous = backup.project.id === ledger.project.id && backup.revision === ledger.revision - 1;
        push('backup', previous, previous ? paths.backup : 'project or revision mismatch');
      } catch (error) {
        push('backup', false, `${paths.backup} (${error.code ?? 'invalid JSON'})`);
      }
    }
  }

  return {
    ok: checks.every((check) => check.ok),
    checks,
    ledger: ledger
      ? {
          project: ledger.project,
          schemaVersion: ledger.schemaVersion,
          revision: ledger.revision,
          decisions: ledger.decisions.length,
          facts: ledger.facts.length,
          obligations: ledger.obligations.length,
        }
      : null,
  };
}
