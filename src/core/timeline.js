// Pure integrity checks. Replay predecessor links as of each choice, including
// the times when a route was retired. A later fork may reuse an earlier fact.
import { fail } from './errors.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_STEP_BYTES = 1024 * 1024;
export const MULTI_STEPS_SCHEMA_VERSION = 6;
export const HASH = /^[0-9a-f]{64}$/;
export const OPERATION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const LOCAL_CONFIRMERS = Object.freeze(['local-terminal', 'local-panel']);
export const DECISION_CONFIRMERS = Object.freeze([...LOCAL_CONFIRMERS, 'dsh-client']);
// DSH slash commands are human-issued through the DSH UI/CLI; they are only
// accepted for a revert transaction (which may create a fork), not yet for
// confirming an ordinary decision request.
export const REVERT_CONFIRMERS = Object.freeze([...LOCAL_CONFIRMERS, 'dsh-command', 'dsh-workbench']);

function requireRow(ok, message, details) {
  if (!ok) fail('LEDGER_CORRUPT', message, details);
}

export function validImage(image) {
  if (image?.existed === false) return image.hash === null && image.size === 0 && image.mode === null;
  return image?.existed === true && typeof image.hash === 'string' && HASH.test(image.hash) &&
    Number.isSafeInteger(image.size) && image.size >= 0 && image.size <= MAX_FILE_BYTES &&
    Number.isInteger(image.mode) && image.mode >= 0 && image.mode <= 0o777;
}

export function sameImage(a, b) {
  return a.existed === b.existed && a.hash === b.hash && a.size === b.size && a.mode === b.mode;
}

// A v5 image has one implicit target. A v6 multi-file image names the
// one file that changes at this position in the ordered plan.
export function stepPath(artifact, index = artifact.steps.receipts.length) {
  const image = artifact.steps.images[index];
  return image && (artifact.files.length === 1 ? artifact.files[0].path : image.path);
}

export function stepBaseline(artifact) {
  const current = new Map(artifact.files.map(f => [f.path, f.before]));
  const { receipts, images } = artifact.steps;
  for (let i = 0; i < receipts.length; i++) current.set(stepPath(artifact, i), images[i]);
  return artifact.files.map(({ path }) => ({ path, before: current.get(path) }));
}

function validSteps(a, d, version, recorded, revision) {
  const { images, receipts, sealed } = a.steps ?? {};
  const multi = a.files.length > 1;
  if ((multi && version < MULTI_STEPS_SCHEMA_VERSION) || !Array.isArray(images) ||
      images.length < 2 || images.length !== d.chosen.changes.length || !Array.isArray(receipts) ||
      !receipts.every((r, i) => revision(r) && r > (receipts[i - 1] ?? a.preparedRevision)) ||
      (sealed !== undefined && !(sealed === true && recorded))) return false;
  const seen = new Map();
  for (const { path, before } of a.files) {
    if (!before.existed || before.size > MAX_STEP_BYTES || seen.has(path)) return false;
    seen.set(path, { mode: before.mode, hashes: new Set([before.hash]) });
  }
  for (const [i, image] of images.entries()) {
    if (!validImage(image) || !image.existed || image.size > MAX_STEP_BYTES ||
        (!multi && image.path !== undefined)) return false;
    const target = seen.get(stepPath(a, i));
    if (!target || target.hashes.has(image.hash) || image.mode !== target.mode) return false;
    target.hashes.add(image.hash);
  }
  if ([...seen.values()].some(target => target.hashes.size === 1)) return false;
  if (!recorded) return receipts.length < images.length && (a.status !== 'aborted' || !receipts.length);
  if (!receipts.length || (sealed ? receipts.length >= images.length || receipts.at(-1) >= a.recordedRevision :
    receipts.length !== images.length || receipts.at(-1) !== a.recordedRevision)) return false;
  return stepBaseline(a).every(({ before }, i) => sameImage(before, a.files[i].after));
}

export function validateTimeline(ledger, decisions) {
  const revision = n => Number.isSafeInteger(n) && n > 0 && n <= ledger.revision;
  const retired = new Map();
  const forks = new Map();
  let last = 0;
  for (const tx of ledger.transactions) {
    requireRow(tx.action === 'revert' && tx.status === 'committed' && REVERT_CONFIRMERS.includes(tx.confirmedBy) &&
      revision(tx.revision) && tx.revision > last && HASH.test(tx.planHash) &&
      Array.isArray(tx.decisionIds) && tx.decisionIds.length, '回退回执非法');
    last = tx.revision;
    for (const id of tx.decisionIds) {
      const d = decisions.get(id);
      requireRow(d?.status === 'superseded' && d.commitRevision < tx.revision && d.revertedBy === tx.id &&
        !retired.has(id), '回退回执与已撤回节点不一致');
      retired.set(id, tx);
    }
    if (tx.forkId !== null) {
      const fork = decisions.get(tx.forkId);
      requireRow(fork && !forks.has(fork.id) && fork.forkedFrom === tx.decisionIds.at(-1) &&
        fork.resolvedBy !== 'policy' && (!fork.commitRevision || fork.commitRevision > tx.revision),
      '分支起点与回退回执不一致');
      forks.set(fork.id, tx);
    }
  }

  const byKey = new Map();
  const counts = new Map();
  for (const f of ledger.facts) {
    const d = decisions.get(f.sourceDecision);
    counts.set(d.id, (counts.get(d.id) ?? 0) + 1);
    const key = JSON.stringify([f.entity, f.key]);
    const chain = byKey.get(key) ?? [];
    byKey.set(key, chain);
    const at = d.commitRevision ?? 0;
    while (chain.length && retired.get(chain.at(-1).sourceDecision)?.revision < at) chain.pop();
    const prior = chain.at(-1);
    if (d.resolvedBy !== 'legacy') {
      const change = d.chosen.changes.find(c => c.entity === f.entity && c.key === f.key);
      requireRow((prior?.id ?? null) === f.previousFactId && (!prior || prior.value === change.from),
        `事实 ${f.id} 的前一版本非法`);
    }
    chain.push(f);
  }
  for (const chain of byKey.values()) {
    const current = chain.findLast(f => !retired.has(f.sourceDecision));
    if (current && decisions.get(current.sourceDecision).resolvedBy !== 'legacy') {
      requireRow(current.status === 'active', '当前路线的最新事实必须生效');
    }
  }

  for (const d of decisions.values()) {
    const tx = retired.get(d.id);
    requireRow(!d.forkedFrom || forks.has(d.id), '分支缺少起点回执');
    if (d.importedVersion) continue;
    requireRow(Array.isArray(d.dependsOn) && d.dependsOn.every(id => {
      const parent = decisions.get(id);
      return parent && id !== d.id && (parent.commitRevision ?? 0) < (d.commitRevision ?? Infinity) &&
        (parent.status === 'committed' || (tx && retired.get(id)?.revision >= tx.revision) || !d.chosen);
    }), '节点的依赖关系错误');
    if (!d.chosen) continue;
    requireRow(revision(d.commitRevision) && (counts.get(d.id) ?? 0) === d.chosen.changes.length &&
      Boolean(tx) === (d.status === 'superseded'), '节点的事实数量、提交版本或回退记录不一致');
  }

  const bound = new Set();
  for (const a of ledger.artifacts) {
    const d = decisions.get(a.decisionId);
    const recorded = ['recorded', 'reverted'].includes(a.status);
    requireRow(OPERATION.test(a.id) && d?.chosen?.changes?.length && !d.importedVersion &&
      a.projectId === ledger.project.id && a.scopeId === d.scopeId &&
      ['prepared', 'aborted', 'recorded', 'reverted'].includes(a.status) &&
      revision(a.preparedRevision) && a.preparedRevision > d.commitRevision &&
      Array.isArray(a.checks) && Array.isArray(a.results) &&
      Array.isArray(a.files) && a.files.length && a.files.length === d.paths.length &&
      a.files.every((file, i) => file?.path === d.paths[i] && validImage(file.before) &&
        (recorded ? file.after?.existed && validImage(file.after) : file.after === null)), '文件与决定或快照不一致');
    if (a.steps !== undefined) {
      const { images, receipts } = a.steps ?? {};
      requireRow(validSteps(a, d, ledger.schemaVersion, recorded, revision),
        '分步登记与文件版本不一致，请停止写入并运行 agent-beat doctor 检查', {
          reason: 'STEP_HISTORY_MISMATCH', projectId: ledger.project.id, revision: ledger.revision,
          operationId: a.id, decisionId: a.decisionId,
          receipts: Array.isArray(receipts) ? receipts.length : null,
          total: Array.isArray(images) ? images.length : null,
        });
    }
    if (a.status === 'aborted') continue;
    requireRow(!bound.has(d.id), '同一节点重复绑定产物');
    bound.add(d.id);
    if (recorded) {
      requireRow(revision(a.recordedRevision) && a.recordedRevision > a.preparedRevision &&
        a.checks.length === a.results.length, '产物记录不完整');
    }
    const tx = retired.get(d.id);
    requireRow(tx ? a.status === 'reverted' && a.revertedBy === tx.id && a.recordedRevision < tx.revision :
      a.status !== 'reverted' && d.status === 'committed', '产物与当前路线不一致');
  }
  for (const id of retired.keys()) {
    const d = decisions.get(id);
    requireRow(!d.paths.length || !d.chosen.changes.length || bound.has(id), '回退缺少可核验产物');
  }
}
