// Guard shared by the DSH verification scripts: a test home must be
// canonical-path distinct from and non-overlapping with the user's DSH_HOME
// (and the active DSH profile directory). This catches case-only aliases,
// junctions and symlinks on Windows as well as their POSIX equivalents.
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function needed(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/**
 * Canonicalize a possibly not-yet-existing path by resolving its nearest
 * existing ancestor through realpath and then re-attaching the missing suffix.
 */
export function canonicalTestPath(path) {
  let current = resolve(path);
  const suffix = [];
  for (;;) {
    try {
      const real = realpathSync.native ? realpathSync.native(current) : realpathSync(current);
      return suffix.length ? join(real, ...suffix.reverse()) : real;
    } catch (error) {
      if (error?.code !== 'ENOENT') return current;
      const parent = dirname(current);
      if (parent === current) return current;
      suffix.push(basename(current));
      current = parent;
    }
  }
}

function folded(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function insideOrEqual(child, parent) {
  const rel = relative(folded(parent), folded(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * @returns an error message, or null when the test home is safe to use.
 */
export function isolatedTestHomeError(testHome, env = process.env) {
  if (typeof testHome !== 'string' || !testHome.trim() || testHome.includes('\0')) {
    return 'Set DSH_TEST_HOME to a dedicated isolated directory.';
  }
  const test = canonicalTestPath(testHome);
  const userHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? canonicalTestPath(env.DSH_HOME) : null;
  if (userHome && (insideOrEqual(test, userHome) || insideOrEqual(userHome, test))) {
    return 'Refusing to touch a directory that overlaps the user DSH_HOME. Set DSH_TEST_HOME to a dedicated isolated directory.';
  }
  const profileDir = typeof env.DSH_PROFILE_DIR === 'string' && env.DSH_PROFILE_DIR.trim()
    ? canonicalTestPath(env.DSH_PROFILE_DIR) : null;
  if (profileDir && (insideOrEqual(test, profileDir) || insideOrEqual(profileDir, test))) {
    return 'Refusing to touch a directory that overlaps the user DSH_PROFILE_DIR. Set DSH_TEST_HOME to a dedicated isolated directory.';
  }
  return null;
}

export function assertIsolatedTestHome(testHome, env = process.env) {
  const error = isolatedTestHomeError(testHome, env);
  if (error) needed(error);
}
