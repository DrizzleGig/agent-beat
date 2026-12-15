import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkGitMetadata, repairGitMetadata, snapshotGitMetadata,
} from '../scripts/git-metadata-guard.js';

const git = (root, ...args) => spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
  cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
});

async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-git-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(git(root, 'init', '-q', '--initial-branch=main').status, 0);
  await writeFile(join(root, 'tracked.txt'), 'initial\n');
  assert.equal(git(root, 'add', '--', 'tracked.txt').status, 0);
  assert.equal(git(root, '-c', 'user.name=Guard Test', '-c', 'user.email=guard@example.invalid',
    'commit', '-q', '-m', 'init').status, 0);
  return root;
}

test('the metadata guard snapshots HEAD/config/index and restores them without touching the worktree', async t => {
  const root = await repo(t);
  const before = await checkGitMetadata(root);
  assert.equal(before.ok, true);
  assert.deepEqual(before.missing, []);
  await writeFile(join(root, 'tracked.txt'), 'staged change\n');
  assert.equal(git(root, 'add', '--', 'tracked.txt').status, 0);
  const snapshot = await snapshotGitMetadata(root);
  assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
  const indexBytes = await readFile(join(root, '.git', 'index'));
  const worktree = await readFile(join(root, 'tracked.txt'), 'utf8');
  for (const name of ['HEAD', 'config', 'index']) {
    await rm(join(root, '.git', name));
  }
  let check = await checkGitMetadata(root);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, ['HEAD', 'config', 'index']);
  const repaired = await repairGitMetadata(root);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  assert.equal(repaired.repaired, true);
  assert.match(repaired.actions.join('\n'), /restored HEAD/);
  assert.match(repaired.actions.join('\n'), /restored config/);
  assert.match(repaired.actions.join('\n'), /restored index/);
  check = await checkGitMetadata(root);
  assert.equal(check.ok, true);
  assert.deepEqual(await readFile(join(root, '.git', 'index')), indexBytes);
  assert.equal(await readFile(join(root, 'tracked.txt'), 'utf8'), worktree);
  assert.equal(git(root, 'diff', '--cached', '--name-only').stdout.trim(), 'tracked.txt');
  assert.equal((await repairGitMetadata(root)).repaired, false);
});

test('without a snapshot the guard rebuilds the index from surviving refs/objects and leaves worktree files alone', async t => {
  const root = await repo(t);
  await writeFile(join(root, 'tracked.txt'), 'unstaged change\n');
  const worktree = await readFile(join(root, 'tracked.txt'), 'utf8');
  await rm(join(root, '.git', 'agent-beat-guard'), { recursive: true, force: true });
  for (const name of ['HEAD', 'config', 'index']) {
    await rm(join(root, '.git', name));
  }
  const repaired = await repairGitMetadata(root);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  assert.equal(repaired.repaired, true);
  assert.match(repaired.actions.join('\n'), /git init/);
  assert.match(repaired.actions.join('\n'), /git read-tree HEAD/);
  assert.equal((await checkGitMetadata(root)).ok, true);
  assert.equal(await readFile(join(root, 'tracked.txt'), 'utf8'), worktree);
  assert.equal(git(root, 'diff', '--cached', '--name-only').stdout.trim(), '');
  assert.equal(git(root, 'status', '--short').stdout.trim(), 'M tracked.txt');
});

test('check is read-only and the CLI reports missing metadata with a non-zero exit', async t => {
  const root = await repo(t);
  await rm(join(root, '.git', 'config'));
  const before = await checkGitMetadata(root);
  assert.deepEqual(before.missing, ['config']);
  assert.equal(before.ok, false);
  const cli = spawnSync(process.execPath, ['scripts/git-metadata-guard.js', 'check', root], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
  });
  assert.equal(cli.status, 1);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.missing, ['config']);
  assert.equal((await checkGitMetadata(root)).ok, false);
});
