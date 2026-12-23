// A fork describes lineage. Data dependencies describe what has to be redone.
import { artifactFor, fileKey, hasOutputs, verifyOutputs } from './artifacts.js';
import { fail } from './errors.js';
import { readLedger } from './ledger.js';
import { registeredSuccessors } from './output-history.js';

export function parentsOf(ledger) {
  const byFact = new Map(ledger.facts.map(f => [f.id, f.sourceDecision]));
  const graph = new Map(ledger.decisions.map(d => [d.id, new Set(d.dependsOn)]));
  for (const f of ledger.facts) {
    if (f.previousFactId) graph.get(f.sourceDecision).add(byFact.get(f.previousFactId));
  }
  // Reconcile cross-scope commits that landed after a card was created.
  const lastWriter = new Map();
  for (const d of activeOrder(ledger)) {
    if (d.importedVersion) continue;
    const inputs = [...d.paths, ...d.evidence.map(e => e.uri).filter(Boolean)];
    for (const path of inputs) {
      const prior = lastWriter.get(fileKey(path));
      if (prior) graph.get(d.id).add(prior);
    }
    if (hasOutputs(d)) for (const p of d.paths) lastWriter.set(fileKey(p), d.id);
  }
  return graph;
}

function activeOrder(ledger) {
  return ledger.decisions.filter(d => d.status === 'committed')
    .sort((a, b) => (a.commitRevision ?? 0) - (b.commitRevision ?? 0));
}

export function affectedDecisions(ledger, id) {
  const parents = parentsOf(ledger);
  const affected = new Set();
  for (const d of activeOrder(ledger)) {
    if (d.id === id || [...parents.get(d.id)].some(p => affected.has(p))) affected.add(d.id);
  }
  if (!affected.size) fail('DECISION_CLOSED', '需要当前路线中已提交的决定');
  return [...affected].reverse();
}

export function decisionTreeFromLedger(ledger, { path } = {}) {
  const parents = parentsOf(ledger);
  const key = path == null ? null : fileKey(path);
  const nodes = ledger.decisions.map(d => {
    const a = artifactFor(ledger, d.id);
    return {
      id: d.id, scopeId: d.scopeId, title: d.title, question: d.question, status: d.status,
      recommended: d.recommendedOptionId ?? null, selected: d.chosen?.optionId ?? null,
      answer: d.chosen?.customText ?? d.chosen?.label ?? null, resolvedBy: d.resolvedBy ?? null,
      options: d.options.map(o => ({ id: o.id, label: o.label, action: o.action,
        recommended: o.recommended === true, reason: o.recommendationReason ?? o.noChangeReason,
        risks: o.risks ?? [], changes: o.changes })),
      changes: d.chosen?.changes ?? [],
      evidence: d.evidence.map(e => ({ id: e.id, uri: e.uri, hash: e.hash })),
      files: a?.files?.map(f => ({ path: f.path, before: f.before, after: f.after })) ?? [],
      dependsOn: [...parents.get(d.id)], forkedFrom: d.forkedFrom ?? null, revertedBy: d.revertedBy ?? null,
      operationId: a?.id ?? null, artifactStatus: a?.status ?? null,
      paths: d.paths ?? [], match: Boolean(key && d.paths?.some(p => fileKey(p) === key)),
    };
  });
  const included = new Set(nodes.filter(n => !key || n.match).map(n => n.id));
  const byId = new Map(nodes.map(n => [n.id, n]));
  for (const id of included) {
    const n = byId.get(id);
    for (const parent of [...n.dependsOn, n.forkedFrom]) if (parent) included.add(parent);
  }
  return { project: ledger.project.name, revision: ledger.revision, path: path ?? null,
    nodes: nodes.filter(n => included.has(n.id)) };
}

export async function decisionTree(root, options = {}) {
  return decisionTreeFromLedger(await readLedger(root), options);
}

// A portable context for a NEW conversation. Never include retired choices,
// unselected alternatives, draft content, raw evidence, or executable commands.
export async function resumeContext(root, { id } = {}) {
  const ledger = await readLedger(root);
  const d = ledger.decisions.find(row => row.id === id);
  if (!d?.forkedFrom || ['cancelled', 'superseded'].includes(d.status)) {
    fail('INVALID_INPUT', '需要当前路线上的改选节点编号');
  }
  const parents = parentsOf(ledger);
  const relevant = new Set(ledger.decisions.filter(row => row.scopeId === d.scopeId &&
    row.status === 'committed').map(row => row.id));
  relevant.add(d.id);
  for (const current of relevant) for (const parent of parents.get(current)) relevant.add(parent);
  const artifact = artifactFor(ledger, id);
  let coverage;
  if (artifact?.status === 'recorded') {
    try {
      coverage = (await verifyOutputs(root, d, artifact)).outputs.coverage;
    } catch (error) {
      if (error.code !== 'ARTIFACT_DRIFT') throw error;
      const ids = await registeredSuccessors(root, ledger, d);
      if (!ids.length) throw error;
      fail(error.code, '当前文件与后续登记 ' + ids.join('、') +
        ' 一致。原改选节点已是历史版本，暂停生成摘要。请用 agent-beat compile 核对当前路线。',
      { ...error.details, reason: 'registered-successor', successorIds: ids });
    }
  }
  const choice = d.status === 'committed' && ledger.facts.every(f => f.sourceDecision !== id || f.status === 'active')
    ? d.chosen.customText ?? d.chosen.label : null;
  return {
    mode: 'new-conversation', project: ledger.project.name, scopeId: d.scopeId, revision: ledger.revision,
    decisionId: d.id, question: d.question, choice, awaitingReview: d.status !== 'committed',
    ...(coverage && { coverage }),
    paths: d.paths, output: artifact?.status === 'recorded' ? 'verified' :
      artifact?.status ?? (hasOutputs(d) ? 'missing' : 'none'),
    facts: ledger.facts.filter(f => relevant.has(f.sourceDecision) && f.status === 'active')
      .map(({ entity, key, value, sourceDecision }) => ({ entity, key, value, sourceDecision })),
    obligations: ledger.obligations.filter(o => relevant.has(o.sourceDecision) && o.status === 'open')
      .map(({ text, sourceDecision }) => ({ text, sourceDecision })),
  };
}
