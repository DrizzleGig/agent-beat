const BOOLEAN_FLAGS = new Set([
  'json',
  'help',
  'confirm-relayed',
  'dry-run',
  'verbose',
]);

export function parseArgv(argv) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      const key = body.slice(0, eq);
      flags[key] = body.slice(eq + 1);
      continue;
    }
    const key = body;
    const next = argv[index + 1];
    if (BOOLEAN_FLAGS.has(key) || next === undefined || next.startsWith('--')) {
      flags[key] = true;
      continue;
    }
    flags[key] = next;
    index += 1;
  }
  return { command: positional[0] ?? 'help', positional: positional.slice(1), flags };
}

export function flagString(flags, key, fallback = null) {
  const value = flags[key];
  if (value === undefined || value === null || value === true || value === false) return fallback;
  return String(value);
}

export function flagBool(flags, key, fallback = false) {
  const value = flags[key];
  if (value === undefined) return fallback;
  if (value === true) return true;
  if (value === false) return false;
  return String(value).toLowerCase() !== 'false' && String(value) !== '0';
}

export function flagInt(flags, key, fallback = null) {
  const value = flagString(flags, key, null);
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return parsed;
}
