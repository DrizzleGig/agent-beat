// Offline release-readiness audit for GitHub and npm.
// It never commits, pushes, tags, publishes, fetches, or reads credentials.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REQUIRED_FILES = ['bin', 'src', 'skills', 'dsh', 'README.md', 'LICENSE'];
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function runGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message) : null,
  };
}

export function readGitState(cwd = ROOT) {
  const head = runGit(['rev-parse', 'HEAD'], cwd);
  const branch = runGit(['branch', '--show-current'], cwd);
  const remotes = runGit(['remote'], cwd);
  const status = runGit(['status', '--porcelain=v1', '-uall'], cwd);
  const lines = status.stdout.split(/\r?\n/).filter(Boolean);
  const untracked = lines.filter(line => line.startsWith('??')).length;
  const staged = lines.filter(line => !line.startsWith('??') && line[0] !== ' ').length;
  const changed = lines.length - untracked - staged;
  return {
    head: head.ok ? head.stdout.trim() : null,
    branch: branch.ok ? branch.stdout.trim() : null,
    remoteNames: remotes.ok ? remotes.stdout.split(/\r?\n/).map(item => item.trim()).filter(Boolean) : [],
    clean: status.ok && lines.length === 0,
    changed,
    staged,
    untracked,
    gitStatusOk: status.ok,
  };
}

export function auditRelease({ pkg, git, lock } = {}) {
  const blockers = [];
  const warnings = [];
  const blocker = (code, message) => blockers.push({ code, message });
  const warning = (code, message) => warnings.push({ code, message });
  if (!pkg || typeof pkg !== 'object') {
    blocker('PACKAGE_METADATA_MISSING', 'package.json could not be read');
    return { ok: false, blockers, warnings };
  }
  if (!pkg.name) blocker('MISSING_PACKAGE_NAME', 'package.json has no name');
  const locked = lock?.packages?.[''];
  if (!locked || lock.name !== pkg.name || lock.version !== pkg.version ||
      !['name', 'version', 'bin', 'engines', 'dependencies', 'devDependencies'].every(key =>
        isDeepStrictEqual(locked[key], pkg[key]))) {
    blocker('LOCKFILE_MISMATCH', 'package-lock.json is missing or its root metadata differs from package.json');
  }
  if (pkg.private === true) blocker('PACKAGE_PRIVATE', 'package.json is marked private');
  if (!SEMVER.test(String(pkg.version ?? ''))) blocker('INVALID_VERSION', 'package.json version is not semver');
  if (!pkg.license) blocker('MISSING_LICENSE', 'package.json has no license');
  if (pkg.version && String(pkg.version).includes('-')) {
    warning('PRERELEASE_USE_DIST_TAG',
      'prerelease version: publish with an explicit dist-tag (for example --tag alpha) instead of moving latest');
  }
  if (!pkg.repository || !(pkg.repository.url || typeof pkg.repository === 'string')) {
    blocker('MISSING_REPOSITORY', 'package.json has no repository URL');
  }
  if (!pkg.homepage) warning('MISSING_HOMEPAGE', 'package.json has no homepage');
  if (!pkg.bugs) warning('MISSING_BUGS', 'package.json has no bugs URL');
  if (!pkg.author) warning('MISSING_AUTHOR', 'package.json has no author');
  if (!pkg.engines?.node) warning('MISSING_ENGINES_NODE', 'package.json has no Node engines range');
  const files = Array.isArray(pkg.files) ? pkg.files : [];
  const missingFiles = REQUIRED_FILES.filter(entry => !files.includes(entry));
  if (missingFiles.length) {
    blocker('MISSING_PACKAGE_FILES', `files[] is missing: ${missingFiles.join(', ')}`);
  }
  if (!git || typeof git !== 'object') {
    blocker('GIT_STATE_MISSING', 'git state was not supplied');
  } else {
    if (!git.head) blocker('MISSING_GIT_HEAD', 'git HEAD is missing');
    if (!git.clean) {
      blocker('WORKTREE_NOT_CLEAN',
        `worktree has ${git.changed ?? 0} changed, ${git.untracked ?? 0} untracked and ${git.staged ?? 0} staged files`);
    }
    if (!git.remoteNames?.length) blocker('NO_GIT_REMOTE', 'no git remote is configured (add the GitHub origin first)');
    if (git.branch && git.branch !== 'main') warning('NON_MAIN_BRANCH', `current branch is ${git.branch}`);
    if (git.staged) blocker('STAGED_CHANGES', 'staged changes need an explicit commit decision');
  }
  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    package: {
      name: pkg.name ?? null,
      version: pkg.version ?? null,
      license: pkg.license ?? null,
    },
    git: git ?? null,
  };
}

function readMetadata(name) {
  try {
    return JSON.parse(readFileSync(join(ROOT, name), 'utf8'));
  } catch {
    return null;
  }
}

function main(argv) {
  const pkg = readMetadata('package.json');
  const lock = readMetadata('package-lock.json');
  const git = readGitState();
  const audit = auditRelease({ pkg, git, lock });
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  } else {
    process.stdout.write(`release readiness: ${audit.ok ? 'READY' : 'NOT READY'}\n`);
    if (audit.package) {
      process.stdout.write(`package: ${audit.package.name}@${audit.package.version} (${audit.package.license})\n`);
    }
    if (git.head) process.stdout.write(`git: ${git.branch ?? 'detached'} ${git.head.slice(0, 12)} · ` +
      `changed ${git.changed} · untracked ${git.untracked} · staged ${git.staged} · remotes ${git.remoteNames.length}\n`);
    if (audit.blockers.length) {
      process.stdout.write('Blockers:\n');
      for (const item of audit.blockers) process.stdout.write(`  - ${item.code}: ${item.message}\n`);
    }
    if (audit.warnings.length) {
      process.stdout.write('Warnings:\n');
      for (const item of audit.warnings) process.stdout.write(`  - ${item.code}: ${item.message}\n`);
    }
    process.stdout.write('This audit never commits, pushes, tags, publishes or contacts the registry.\n');
    process.stdout.write('See docs/release-checklist.md for the human authorization steps.\n');
  }
  process.exitCode = audit.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
