// Local diagnostic/recovery helper for the repeated `.git` metadata loss.
// It never touches the working tree. A healthy repository can publish the
// three critical top-level files (plus .git/logs) into a small recovery
// snapshot under .git/agent-beat-guard/; later it can detect missing metadata
// and restore that snapshot, or rebuild the minimal index from HEAD.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GIT_METADATA_FILES = Object.freeze(['HEAD', 'config', 'index']);
const GUARD_DIR = 'agent-beat-guard';
const SNAPSHOT_DIR = 'metadata';

function git(root, args) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    timeout: 15000,
  });
}

function guardDir(root) {
  return join(resolve(root), '.git', GUARD_DIR);
}

function snapshotDir(root) {
  return join(guardDir(root), SNAPSHOT_DIR);
}

async function regularFile(path) {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Check whether Git can see a repository and the three top-level metadata
 * files exist as non-empty regular files. It is strictly read-only.
 */
export async function checkGitMetadata(root) {
  const repo = resolve(root);
  const metadata = join(repo, '.git');
  let metadataPresent = false;
  try { metadataPresent = (await lstat(metadata)).isDirectory(); } catch {}
  const missing = [];
  for (const name of GIT_METADATA_FILES) {
    if (!(await regularFile(join(metadata, name)))) missing.push(name);
  }
  const probe = git(repo, ['rev-parse', '--git-dir']);
  return {
    ok: metadataPresent && missing.length === 0 && probe.status === 0,
    root: repo,
    metadataPresent,
    missing,
    gitExitCode: probe.status,
    gitError: (probe.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? null,
  };
}

/**
 * Copy HEAD/config/index into .git/agent-beat-guard/metadata. This directory
 * is inside .git, survives deletion of the top-level metadata files, and is
 * not part of the work tree or a Git reference.
 */
export async function snapshotGitMetadata(root) {
  const repo = resolve(root);
  const checked = await checkGitMetadata(repo);
  if (!checked.ok) {
    return { ok: false, root: repo, error: 'GIT_METADATA_UNHEALTHY', check: checked };
  }
  const dir = snapshotDir(repo);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of GIT_METADATA_FILES) {
    const source = join(repo, '.git', name);
    const target = join(dir, name);
    const temp = `${target}.tmp-${process.pid}`;
    await copyFile(source, temp);
    // Replacing the previous snapshot is safe only after the copy completed.
    await rename(temp, target);
    await rm(temp, { force: true });
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    files: [...GIT_METADATA_FILES],
    head: (git(repo, ['rev-parse', 'HEAD']).stdout || '').trim() || null,
  }, null, 2) + '\n');
  return { ok: true, root: repo, snapshotPath: dir, files: [...GIT_METADATA_FILES] };
}

/**
 * Repair only the missing top-level metadata. If a healthy snapshot exists it
 * is restored verbatim (preserving a staged index); otherwise Git's own
 * initialization plus `read-tree HEAD` recovers an unstaged index from the
 * surviving refs/objects. Worktree files are never read or written.
 */
export async function repairGitMetadata(root) {
  const repo = resolve(root);
  const before = await checkGitMetadata(repo);
  if (before.ok) return { ok: true, repaired: false, root: repo, check: before };
  if (!before.metadataPresent) {
    return { ok: false, repaired: false, root: repo, error: 'GIT_DIR_MISSING', check: before };
  }
  const actions = [];
  for (const name of before.missing) {
    const source = join(snapshotDir(repo), name);
    if (await regularFile(source)) {
      await copyFile(source, join(repo, '.git', name));
      actions.push(`restored ${name} from guard snapshot`);
    }
  }
  let current = await checkGitMetadata(repo);
  if (!current.ok) {
    // Fallback for a repository without a usable snapshot (the situation in
    // which this helper was first needed): recreate only missing top-level
    // files. Re-initializing an existing .git must not touch refs or objects.
    const headExists = await regularFile(join(repo, '.git', 'HEAD'));
    const configExists = await regularFile(join(repo, '.git', 'config'));
    if (!headExists || !configExists) {
      const initialized = git(repo, ['init', '--initial-branch=main', '--template=']);
      if (initialized.status !== 0) {
        return { ok: false, repaired: false, root: repo, error: 'GIT_INIT_FAILED',
          stderr: initialized.stderr.trim().slice(-500), actions, check: current };
      }
      actions.push('git init --initial-branch=main --template=');
    }
    const indexExists = await regularFile(join(repo, '.git', 'index'));
    if (!indexExists) {
      const readTree = git(repo, ['read-tree', 'HEAD']);
      if (readTree.status !== 0) {
        return { ok: false, repaired: false, root: repo, error: 'GIT_READ_TREE_FAILED',
          stderr: readTree.stderr.trim().slice(-500), actions, check: current };
      }
      actions.push('git read-tree HEAD (unstaged index reconstructed)');
    }
    current = await checkGitMetadata(repo);
  }
  return {
    ok: current.ok,
    repaired: current.ok,
    root: repo,
    actions,
    before,
    check: current,
  };
}

async function main() {
  const command = process.argv[2] ?? 'check';
  const root = resolve(process.argv[3] ?? process.cwd());
  let result;
  if (command === 'check') result = await checkGitMetadata(root);
  else if (command === 'snapshot') result = await snapshotGitMetadata(root);
  else if (command === 'repair') result = await repairGitMetadata(root);
  else {
    process.stderr.write('Usage: node scripts/git-metadata-guard.js <check|snapshot|repair> [root]\n');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
