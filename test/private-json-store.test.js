import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLedger } from '../src/core/index.js';
import { readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { readDshBranches } from '../src/hosts/dsh/branches.js';
import { readPairedRollbacks } from '../src/hosts/paired-rollback-journal.js';

test('literal JSON null in private host state files is corrupt, not a missing file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-private-json-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });

  // Missing files are still empty state.
  assert.equal((await readDshAnchors(root)).anchors.length, 0);
  assert.equal((await readDshBranches(root)).branches.length, 0);
  assert.equal((await readPairedRollbacks(root)).records.length, 0);

  await mkdir(join(root, '.agent-beat', 'host', 'dsh'), { recursive: true });
  await writeFile(join(root, '.agent-beat', 'host', 'dsh', 'anchors.json'), 'null');
  await writeFile(join(root, '.agent-beat', 'host', 'dsh', 'branches.json'), 'null');
  await writeFile(join(root, '.agent-beat', 'host', 'paired-rollback.json'), 'null');

  await assert.rejects(readDshAnchors(root), { code: 'DSH_ANCHOR_CORRUPT' });
  await assert.rejects(readDshBranches(root), { code: 'DSH_BRANCH_CORRUPT' });
  await assert.rejects(readPairedRollbacks(root), { code: 'PAIRED_ROLLBACK_JOURNAL_CORRUPT' });
});
