// Optional, read-only handoff check. Never load project modules or touch a ledger.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const rows = readFileSync(join(here, '1b.sha256'), 'utf8').trim().split(/\r?\n/);
const seen = new Set();
const changed = [];
const unavailable = [];
for (const row of rows) {
  const match = /^([a-f0-9]{64})  (\.gitattributes|\.gitignore|LICENSE|README\.md|package\.json|(?:src|test|bin|docs|examples|scripts)(?:\/[\w-][\w.-]*)+)$/.exec(row);
  if (!match || seen.has(match[2]) || rows.length !== 72) throw new Error('旧版文件清单有误，请核对交接副本');
  const [, expected, path] = match;
  seen.add(path);
  try {
    let file = root;
    const parts = path.split('/');
    for (const [i, part] of parts.entries()) {
      file = join(file, part);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) {
        throw new Error('路径不是常规目录或文件');
      }
    }
    const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (actual !== expected) changed.push(path);
  } catch (error) {
    unavailable.push({ path, problem: error.code ?? error.message });
  }
}
console.log(JSON.stringify({
  baseline: 'agent-beat 1B 2026-12-14',
  checked: seen.size, identical: seen.size - changed.length - unavailable.length,
  changed, unavailable,
}, null, 2));
// Later development normally produces changed files. It is never a reason to reset.
if (unavailable.length) process.exitCode = 1;
