import test from 'node:test';
import assert from 'node:assert/strict';
import { auditRelease } from '../scripts/release-check.js';

const pkg = {
  name: 'agent-beat',
  version: '0.1.0-alpha.0',
  license: 'MIT',
  repository: { type: 'git', url: 'https://github.com/example/agent-beat.git' },
  homepage: 'https://github.com/example/agent-beat#readme',
  bugs: { url: 'https://github.com/example/agent-beat/issues' },
  author: 'Example',
  engines: { node: '>=20' },
  files: ['bin', 'src', 'skills', 'dsh', 'README.md', 'LICENSE'],
};
const lock = { name: pkg.name, version: pkg.version, packages: { '': { ...pkg } } };
const git = {
  head: '9cc84b1', branch: 'main', remoteNames: ['origin'], clean: true,
  changed: 0, staged: 0, untracked: 0, gitStatusOk: true,
};

test('release audit checks both version fields and runtime metadata in the lockfile', () => {
  for (const stale of [undefined, { ...lock, version: '0.0.0' },
    ...[{ version: '0.0.0' }, { bin: { extra: 'entry.js' } }, { dependencies: { extra: '1.0.0' } }]
      .map(change => ({ ...lock, packages: { '': { ...pkg, ...change } } }))]) {
    const result = auditRelease({ pkg, git, lock: stale });
    assert.deepEqual(result.blockers.map(b => b.code), ['LOCKFILE_MISMATCH']);
  }
});

test('release audit requires a clean worktree, an origin remote and repository metadata', () => {
  const ready = auditRelease({ pkg, git, lock });
  assert.equal(ready.ok, true);
  assert.ok(ready.warnings.some(item => item.code === 'PRERELEASE_USE_DIST_TAG'));

  const dirty = auditRelease({ lock, pkg, git: { ...git, clean: false, changed: 2, untracked: 1 } });
  assert.equal(dirty.ok, false);
  assert.ok(dirty.blockers.some(item => item.code === 'WORKTREE_NOT_CLEAN'));
  assert.ok(dirty.blockers.some(item => item.code === 'STAGED_CHANGES') === false);
  const staged = auditRelease({ lock, pkg, git: { ...git, clean: false, staged: 1 } });
  assert.ok(staged.blockers.some(item => item.code === 'STAGED_CHANGES'));

  const noRemote = auditRelease({ lock, pkg, git: { ...git, remoteNames: [] } });
  assert.ok(noRemote.blockers.some(item => item.code === 'NO_GIT_REMOTE'));
  const noRepository = auditRelease({ lock, pkg: { ...pkg, repository: null }, git });
  assert.ok(noRepository.blockers.some(item => item.code === 'MISSING_REPOSITORY'));
  const missingFiles = auditRelease({ lock, pkg: { ...pkg, files: ['bin'] }, git });
  assert.ok(missingFiles.blockers.some(item => item.code === 'MISSING_PACKAGE_FILES'));
  const privatePackage = auditRelease({ lock, pkg: { ...pkg, private: true }, git });
  assert.ok(privatePackage.blockers.some(item => item.code === 'PACKAGE_PRIVATE'));
});
