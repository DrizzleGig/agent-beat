// A durable intent precedes every project file replacement. Recovery uses
// hashes of both sides and the ledger receipt, never the last checkpoint alone.
import { readFile, realpath, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fail } from './errors.js';
import { randomId } from './ids.js';
import { pathKey, projectPath } from './paths.js';
import { stableStringify } from './schema.js';
import { currentImage, digest, exclusiveWrite, expectImage, gitState, localDirectory,
  maybeStat, readBlob, readStable } from './snapshots.js';
import { HASH, sameImage, validImage } from './timeline.js';

const metadata = root => join(resolve(root), '.agent-beat');
const journalPath = root => join(metadata(root), 'rollback.json');
const backupStage = (root, id) => join(metadata(root), id + '.backup');
const stagedPath = (root, id, index) => join(metadata(root), `${id}.stage-${index}`);
const sum = value => digest(stableStringify(value));
const quarantine = reason => fail('PROJECT_QUARANTINED', '回退状态无法安全识别，已隔离。保留日志和快照供人工核查', { reason });

async function persist(root, lock, entry) {
  await lock.assertOwned();
  await localDirectory(metadata(root));
  const tmp = join(metadata(root), randomId('journal', 16));
  await exclusiveWrite(tmp, JSON.stringify({ ...entry, checksum: sum(entry) }));
  await lock.assertOwned();
  await rename(tmp, journalPath(root));
}

async function journal(root) {
  const info = await maybeStat(journalPath(root));
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 8 * 1024 * 1024) quarantine('journal');
  try {
    const { checksum, ...row } = JSON.parse((await readStable(journalPath(root), info, 'PROJECT_QUARANTINED')).toString());
    if (sum(row) !== checksum || !/^tx_[0-9a-f]{32}$/.test(row.id) ||
        !HASH.test(row.oldHash) || !HASH.test(row.newHash) || !HASH.test(row.planHash) || !HASH.test(row.rawHash) ||
        !Array.isArray(row.decisionIds) || !row.decisionIds.length || !Array.isArray(row.files) ||
        !Number.isSafeInteger(row.started) || row.started < 0 || row.started > row.files.length ||
        !Number.isSafeInteger(row.replaced) || row.replaced < 0 || row.replaced > row.started ||
        !row.files.every(f => typeof f.path === 'string' && validImage(f.from) && f.from.existed && validImage(f.to)) ||
        row.root !== await realpath(root)) quarantine('binding');
    return row;
  } catch {
    quarantine('journal');
  }
}

export async function assertClean(root) {
  const row = await journal(root);
  if (!row) return;
  if (row.quarantined) quarantine(row.reason);
  fail('RECOVERY_REQUIRED', '回退未完成，请运行 agent-beat recover 后再继续', { id: row.id, stage: row.stage });
}

async function checkStage(file, image) {
  const info = await maybeStat(file);
  if (!info?.isFile() || info.size !== image.size || (info.mode & 0o777) !== image.mode ||
      digest(await readStable(file, info, 'SNAPSHOT_CORRUPT')) !== image.hash) {
    fail('SNAPSHOT_CORRUPT', '暂存文件未通过校验');
  }
}

async function stage(root, file, image) {
  if (!image.existed) return;
  await exclusiveWrite(file, await readBlob(root, image), image.mode);
  await checkStage(file, image);
}

async function replace(root, lock, path, from, to, staged) {
  if (sameImage(from, to)) return;
  if (to.existed) await checkStage(staged, to);
  await lock.assertOwned();
  await expectImage(root, path, from);
  const { absolute } = await projectPath(root, path, { evidence: true });
  if (to.existed) await rename(staged, absolute);
  else await unlink(absolute);
  await expectImage(root, path, to);
}

async function finish(root, lock, row, committed) {
  await lock.assertOwned();
  // Publish the rolling backup only after the new ledger is known to exist.
  // A crash before the ledger rename leaves the previous backup untouched.
  const staged = backupStage(root, row.id);
  const backup = join(metadata(root), 'ledger.json.bak');
  const info = await maybeStat(staged);
  if (info) {
    if (!info.isFile() || info.nlink !== 1 || digest(await readFile(staged)) !== row.rawHash) quarantine('backup');
    if (committed) await rename(staged, backup);
    else await unlink(staged);
  }
  if (committed && digest(await readFile(backup)) !== row.rawHash) quarantine('backup');
  for (const [i, f] of row.files.entries()) {
    const file = stagedPath(root, row.id, i);
    if (f.to.existed && !sameImage(f.from, f.to) && await maybeStat(file)) {
      await checkStage(file, f.to);
      await unlink(file);
    }
  }
  await lock.assertOwned();
  if ((await journal(root))?.id !== row.id) quarantine('journal-replaced');
  await unlink(journalPath(root));
}

function verifyBinding(ledger, row) {
  const committed = ledger.integrity.ledgerHash === row.newHash;
  const tx = ledger.transactions.find(t => t.id === row.id);
  if (ledger.project.id !== row.projectId || (!committed && ledger.integrity.ledgerHash !== row.oldHash) ||
      (committed ? tx?.planHash !== row.planHash || !isDeepStrictEqual(tx.decisionIds, row.decisionIds) : tx)) {
    quarantine('ledger');
  }
  const files = new Map();
  for (const id of row.decisionIds) {
    const d = ledger.decisions.find(d => d.id === id);
    if (!d || d.status !== (committed ? 'superseded' : 'committed')) quarantine('decision');
    if (!d.paths.length || !d.chosen.changes.length) continue;
    const a = ledger.artifacts.find(a => a.decisionId === id && a.status === (committed ? 'reverted' : 'recorded'));
    if (!a) quarantine('artifact');
    for (const { path, before, after } of a.files) {
      const previous = files.get(pathKey(path));
      if (previous && !sameImage(previous.to, after)) quarantine('chain');
      files.set(pathKey(path), { path, from: previous?.from ?? after, to: before });
    }
  }
  if (!isDeepStrictEqual([...files.values()], row.files)) quarantine('targets');
  return committed;
}

export async function recoverTransaction(root, lock, load) {
  const row = await journal(root);
  if (!row) return { recovered: false, outcome: 'clean' };
  if (row.quarantined) quarantine(row.reason);
  try {
    const ledger = await load();
    const committed = verifyBinding(ledger, row);
    const changed = [];
    // Inspect every target and both recovery images before touching any file.
    for (const [i, f] of row.files.entries()) {
      await readBlob(root, f.from);
      await readBlob(root, f.to);
      const current = await currentImage(root, f.path);
      if (committed) {
        if (!sameImage(current, f.to)) quarantine('committed-file-changed');
      } else if (!sameImage(current, f.from)) {
        // A user's edit may itself match the target (e.g. deleting a new
        // document). Never undo it if this transaction never started that file.
        if (i >= row.started) quarantine('untouched-file-changed');
        if (!sameImage(current, f.to)) quarantine('unknown-content');
        changed.push(f);
      }
    }
    for (const f of changed) {
      const temp = join(metadata(root), randomId('resume', 16));
      await stage(root, temp, f.from);
      await replace(root, lock, f.path, f.to, f.from, temp);
    }
    for (const f of row.files) await expectImage(root, f.path, committed ? f.to : f.from);
    if ((await load()).integrity.ledgerHash !== ledger.integrity.ledgerHash) quarantine('ledger-changed');
    await finish(root, lock, row, committed);
    return { recovered: true, id: row.id, outcome: committed ? 'committed' : 'restored', revision: ledger.revision };
  } catch (error) {
    await lock.assertOwned();
    row.failures++;
    row.reason = error.details?.reason ?? error.code ?? 'unknown';
    row.quarantined = row.failures >= 2 ||
      ['PROJECT_QUARANTINED', 'LEDGER_CORRUPT', 'SNAPSHOT_CORRUPT', 'UNSAFE_PATH', 'ARTIFACT_DRIFT'].includes(error.code);
    await persist(root, lock, row);
    if (row.quarantined) quarantine(row.reason);
    fail('RECOVERY_REQUIRED', '恢复中断，保留日志。请检查文件权限和剩余空间后重试', { cause: row.reason });
  }
}

export async function runTransaction({ root, lock, current, raw, draft, result, commit, load, plan, onStage }) {
  const row = {
    id: result.id, root: await realpath(root), projectId: current.project.id,
    oldHash: current.integrity.ledgerHash, newHash: draft.integrity.ledgerHash, rawHash: digest(raw),
    planHash: result.planHash, decisionIds: result.decisionIds, files: plan.files,
    started: 0, replaced: 0, failures: 0, quarantined: false,
  };
  const checkpoint = async name => {
    row.stage = name;
    await persist(root, lock, row);
    await onStage?.(name, row.replaced);
  };
  await checkpoint('prepared');
  try {
    await exclusiveWrite(backupStage(root, row.id), raw);
    for (const f of row.files) {
      await expectImage(root, f.path, f.from);
      await readBlob(root, f.from);
      await readBlob(root, f.to);
    }
    await checkpoint('snapshot');
    for (const [i, f] of row.files.entries()) {
      if (!sameImage(f.from, f.to)) await stage(root, stagedPath(root, row.id, i), f.to);
    }
    await checkpoint('staged');
    const git = await gitState(root, row.files.map(f => ({ path: f.path, before: f.from })));
    if (!isDeepStrictEqual(git, plan.git)) fail('PLAN_CHANGED', '暂存区已变化');
    if ((await load()).integrity.ledgerHash !== row.oldHash) fail('REVISION_CONFLICT', '回退前账本已变化');
    for (const f of row.files) await expectImage(root, f.path, f.from);
    for (const [i, f] of row.files.entries()) {
      row.started = i + 1;
      await checkpoint('replacing');
      await replace(root, lock, f.path, f.from, f.to, stagedPath(root, row.id, i));
      await onStage?.('replaced-unlogged', i + 1);
      row.replaced++;
      await checkpoint('artifact-replaced');
    }
    for (const f of row.files) await expectImage(root, f.path, f.to);
    await commit();
    await checkpoint('ledger-committed');
    for (const f of row.files) await expectImage(root, f.path, f.to);
    await checkpoint('committed');
    await finish(root, lock, row, true);
  } catch (error) {
    await lock.assertOwned();
    const recovery = await recoverTransaction(root, lock, load);
    if (recovery.outcome !== 'committed') throw error;
  }
}
