import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolatedTestHomeError } from '../scripts/dsh-test-home.js';

test('DSH test-home guard rejects exact, nested, case-aliased, junction and profile overlaps', async t => {
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-home-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const safe = join(base, 'test-home');
  const nested = join(home, 'profiles', 'nested');
  await mkdir(home, { recursive: true });
  await mkdir(safe, { recursive: true });
  await mkdir(nested, { recursive: true });

  assert.equal(isolatedTestHomeError(safe, { DSH_HOME: home }), null);
  assert.notEqual(isolatedTestHomeError(home, { DSH_HOME: home }), null);
  assert.notEqual(isolatedTestHomeError(nested, { DSH_HOME: home }), null);
  assert.notEqual(isolatedTestHomeError(base, { DSH_HOME: home }), null);
  assert.notEqual(isolatedTestHomeError('', { DSH_HOME: home }), null);
  if (process.platform === 'win32') {
    assert.notEqual(isolatedTestHomeError(home.toUpperCase(), { DSH_HOME: home }), null);
  }
  const link = join(base, 'linked-home');
  await symlink(home, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(isolatedTestHomeError(link, { DSH_HOME: home }), null);
  assert.notEqual(isolatedTestHomeError(safe, { DSH_PROFILE_DIR: safe }), null);
});
