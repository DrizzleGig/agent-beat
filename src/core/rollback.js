// Preview is read-only. Local confirmation is detached from the writer lock.
import { cloneJson, OPEN_DECISION_STATUSES, assertCurrentLedger, stableStringify } from './schema.js';
import { fail } from './errors.js';
import { mutateLedger, readLedger } from './ledger.js';
import { audit, getScope, inputDecisions } from './decisions.js';
import { artifactFor, assertLocalDecision, fileKey, hasOutputs, verifyInputs } from './artifacts.js';
import { revertImpact } from './work.js';
import { affectedDecisions } from './graph.js';
import { nextDecisionId, nowIso, randomId } from './ids.js';
import { digest, expectImage, gitState, readBlob } from './snapshots.js';
import { runTransaction } from './transaction.js';
import { REVERT_CONFIRMERS, sameImage } from './timeline.js';

async function restoreFiles(root, ledger, decisions) {
  const targets = new Map();
  for (const d of decisions) {
    assertLocalDecision(d);
    const a = artifactFor(ledger, d.id);
    if (hasOutputs(d) && a?.status !== 'recorded') {
      fail('ARTIFACT_REQUIRED', '缺少完整写前与写后记录，不能撤回整条路线', { decisionId: d.id });
    }
    for (const { path, before, after } of a?.files ?? []) {
      const prior = targets.get(fileKey(path));
      if (prior && !sameImage(prior.to, after)) {
        fail('ARTIFACT_DRIFT', '两个决定之间的文件版本不连续', { path });
      }
      await readBlob(root, before);
      await readBlob(root, after);
      targets.set(fileKey(path), { path, from: prior?.from ?? after, to: before });
    }
    // Replay the historical input as it will exist after unwinding this node.
    const images = [...targets.values()].map(f => ({ path: f.path, before: f.to }));
    await verifyInputs(root, d, images);
  }
  const files = [...targets.values()];
  const conflicts = [];
  for (const file of files) {
    try {
      await expectImage(root, file.path, file.from);
    } catch (error) {
      if (error.code !== 'ARTIFACT_DRIFT') throw error;
      conflicts.push(error.details);
    }
  }
  if (conflicts.length) {
    fail('ARTIFACT_DRIFT', `存在后续编辑，整组停止 ${conflicts.map(c => c.path).join(', ')}`, { conflicts });
  }
  return files;
}

function changesFor(ledger, ids) {
  const byId = new Map(ledger.facts.map(f => [f.id, f]));
  const changed = ledger.facts.filter(f => ids.includes(f.sourceDecision) && f.status === 'active');
  return changed.map(f => {
    let previous = byId.get(f.previousFactId);
    while (previous && ids.includes(previous.sourceDecision)) previous = byId.get(previous.previousFactId);
    return { entity: f.entity, key: f.key, fromId: f.id, from: f.value,
      toId: previous?.id ?? null, to: previous?.value ?? null };
  });
}

async function buildPlan(root, ledger, { id, fork = false, expectedRevision, expectedHash }) {
  if (!id || typeof fork !== 'boolean') fail('INVALID_INPUT', '需要回退决定编号');
  assertCurrentLedger(ledger);
  if (expectedRevision !== undefined && ledger.revision !== expectedRevision) {
    fail('REVISION_CONFLICT', '账本版本已变化，请重新预览');
  }
  const target = ledger.decisions.find(d => d.id === id);
  assertLocalDecision(target);
  getScope(ledger, target.scopeId);
  const ids = affectedDecisions(ledger, id);
  const decisions = ids.map(i => ledger.decisions.find(d => d.id === i));
  const files = await restoreFiles(root, ledger, decisions);
  const paths = new Set(files.map(f => fileKey(f.path)));
  const blockers = ledger.decisions.filter(d => OPEN_DECISION_STATUSES.includes(d.status) &&
    ((fork && d.scopeId === target.scopeId) || d.dependsOn?.some(i => ids.includes(i)) ||
      d.paths?.some(p => paths.has(fileKey(p))) || d.evidence.some(e => e.uri && paths.has(fileKey(e.uri)))));
  if (blockers.length) fail('PENDING_DECISIONS', '先处理依赖本次回退的未决问题', { ids: blockers.map(d => d.id) });
  const plan = {
    id, projectId: ledger.project.id, revision: ledger.revision, ledgerHash: ledger.integrity.ledgerHash,
    fork, forkId: fork ? nextDecisionId(ledger.decisions) : null,
    decisions: decisions.map(d => ({ id: d.id, title: d.title, scopeId: d.scopeId,
      choice: d.chosen.customText ?? d.chosen.label, resolvedBy: d.resolvedBy })),
    files, facts: changesFor(ledger, ids),
    obligations: ledger.obligations.filter(o => ids.includes(o.sourceDecision) && o.status === 'open'),
    git: await gitState(root, files.map(f => ({ path: f.path, before: f.from }))),
  };
  const planHash = digest(stableStringify(plan));
  if (expectedHash !== undefined && planHash !== expectedHash) {
    fail('PLAN_CHANGED', '版本、文件或 Git 暂存区与预览不一致，已停止');
  }
  return { ...plan, planHash };
}

export async function previewRevert(root, input = {}) {
  const plan = await buildPlan(root, await readLedger(root), input);
  return { ...plan, impact: revertImpact(plan) };
}

function applyPlan(ledger, plan, confirmedBy = 'local-terminal') {
  const decisionIds = plan.decisions.map(d => d.id);
  const tx = {
    id: randomId('tx', 16), action: 'revert', status: 'committed', confirmedBy,
    revision: ledger.revision + 1, planHash: plan.planHash, decisionIds, forkId: plan.forkId,
    facts: plan.facts, waived: plan.obligations.map(o => o.id), at: nowIso(),
  };
  const actor = { host: confirmedBy, agentId: null };
  for (const id of decisionIds) {
    const d = ledger.decisions.find(d => d.id === id);
    Object.assign(d, { status: 'superseded', revertedBy: tx.id });
    const a = artifactFor(ledger, id);
    if (a) Object.assign(a, { status: 'reverted', revertedBy: tx.id });
    audit(ledger, 'revert', id, tx.id, actor);
  }
  for (const { fromId, toId } of plan.facts) {
    ledger.facts.find(f => f.id === fromId).status = 'superseded';
    if (toId) ledger.facts.find(f => f.id === toId).status = 'active';
  }
  for (const o of ledger.obligations) {
    if (tx.waived.includes(o.id)) Object.assign(o, { status: 'waived', previousStatus: 'open', revertedBy: tx.id });
  }
  if (plan.fork) {
    const original = ledger.decisions.find(d => d.id === plan.id);
    const { scopeId, title, question, kind, risk, action, options, recommendedOptionId, paths, evidence } = original;
    const fork = {
      id: plan.forkId, forkedFrom: original.id, scopeId, title, question, kind, risk, action,
      options, recommendedOptionId, paths, evidence, status: 'proposed', resolvedBy: null,
      dependsOn: inputDecisions(ledger, paths, evidence, original.dependsOn),
      draft: null, chosen: null, requestId: null, actor, createdAt: nowIso(), askedAt: null, committedAt: null,
    };
    fork.routing = { mode: ledger.participation.modeByScope[scopeId], reason: 'FORK' };
    ledger.decisions.push(fork);
    audit(ledger, 'fork', fork.id, original.id, actor);
  }
  ledger.transactions.push(tx);
  return tx;
}

// Internal terminal adapter. Neither confirmation nor failure-injection hooks
// are exposed by the package API, CLI flags or environment variables.
export async function reviewRevert(root, input, confirm, onStage, confirmedBy = 'local-terminal') {
  if (!REVERT_CONFIRMERS.includes(confirmedBy)) fail('INVALID_INPUT', '不支持的回退确认通道');
  const plan = await previewRevert(root, input);
  if (await confirm(cloneJson(plan)) !== true) return { applied: false, revision: plan.revision };
  const { ledger, result } = await mutateLedger(root, async draft => {
    const checked = await buildPlan(root, draft, {
      id: plan.id, fork: plan.fork, expectedRevision: plan.revision, expectedHash: plan.planHash,
    });
    return applyPlan(draft, checked, confirmedBy);
  }, {
    expectedRevision: plan.revision,
    transaction: context => runTransaction({ ...context, plan, onStage }),
  });
  return { applied: true, revision: ledger.revision, transaction: result };
}
