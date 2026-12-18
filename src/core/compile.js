// Compile one validated ledger snapshot into a portable context for a new
// conversation. Only active facts, open obligations, pending questions and
// registered outputs are included. Alternative options, drafts, evidence
// quotes, snapshot bytes, paths outside the project and audit rows never are.
import { artifactFor, hasOutputs, verifyOutputs } from './artifacts.js';
import { fail } from './errors.js';
import { parentsOf } from './graph.js';
import { readLedger } from './ledger.js';
import { currentImage } from './snapshots.js';
import { stepImages, stepProgress } from './steps.js';
import { sameImage } from './timeline.js';
import { addOutputHistory } from './output-history.js';
import { OPEN_DECISION_STATUSES, assertCurrentLedger } from './schema.js';

const valueType = value => (value === null ? 'null' : typeof value);

function pendingEntry(decision) {
  return {
    id: decision.id,
    title: decision.title,
    question: decision.question,
    kind: decision.kind,
    risk: decision.risk,
    action: decision.action,
    status: decision.status,
    recommendedOptionId: decision.recommendedOptionId ?? null,
    forkedFrom: decision.forkedFrom ?? null,
    paths: [...(decision.paths ?? [])],
    hasDraft: Boolean(decision.draft),
    options: decision.options.map(option => ({
      id: option.id,
      label: option.label,
      action: option.action,
      recommended: option.recommended === true,
      statusQuo: option.statusQuo === true,
      recommendationReason: option.recommendationReason ?? null,
      noChangeReason: option.noChangeReason ?? null,
      changes: option.changes.map(change => ({
        entity: change.entity, key: change.key, from: change.from, to: change.to,
      })),
    })),
  };
}

function outputFor(ledger, decision) {
  const artifact = artifactFor(ledger, decision.id);
  const status = !artifact ? 'missing' : artifact.status === 'recorded' ? 'recorded' : artifact.status;
  return {
    decisionId: decision.id,
    operationId: artifact?.id ?? null,
    status,
    verified: false,
    paths: [...(decision.paths ?? [])],
    files: artifact?.files.map(file => file.path) ?? [],
    failedChecks: artifact?.results?.filter(result => result.failed).map(result => result.id) ?? [],
    legacy: Boolean(decision.importedVersion),
  };
}

/**
 * Pure conversion from a validated ledger snapshot. `compileContext` is the
 * public entry that performs the current output verification.
 */
export function compileLedger(ledger, { scopeId = 'default' } = {}) {
  assertCurrentLedger(ledger);
  const scope = ledger.scopes.find(item => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);

  const byId = new Map(ledger.decisions.map(decision => [decision.id, decision]));
  const parents = parentsOf(ledger);
  // Current route: committed decisions of this scope and the upstream
  // decisions they actually depend on (facts, explicit dependencies, inputs).
  const included = new Set();
  const queue = ledger.decisions
    .filter(decision => decision.scopeId === scopeId && decision.status === 'committed')
    .map(decision => decision.id);
  while (queue.length) {
    const id = queue.pop();
    if (included.has(id) || !byId.has(id)) continue;
    included.add(id);
    for (const parent of parents.get(id) ?? []) {
      if (parent && !included.has(parent)) queue.push(parent);
    }
  }
  const relevant = ledger.decisions.filter(decision => included.has(decision.id));

  return {
    project: ledger.project.name,
    scopeId,
    revision: ledger.revision,
    facts: ledger.facts
      .filter(fact => fact.status === 'active' && included.has(fact.sourceDecision))
      .map(fact => ({
        entity: fact.entity,
        key: fact.key,
        value: fact.value,
        valueType: valueType(fact.value),
        sourceDecision: fact.sourceDecision,
        sourceKind: byId.get(fact.sourceDecision)?.kind ?? null,
        sourceScopeId: byId.get(fact.sourceDecision)?.scopeId ?? null,
      })),
    obligations: ledger.obligations
      .filter(obligation => obligation.status === 'open' && included.has(obligation.sourceDecision))
      .map(obligation => ({
        id: obligation.id,
        text: obligation.text,
        status: obligation.status,
        due: obligation.due ?? null,
        sourceDecision: obligation.sourceDecision,
      })),
    pending: ledger.decisions
      .filter(decision => decision.scopeId === scopeId && OPEN_DECISION_STATUSES.includes(decision.status))
      .map(pendingEntry),
    outputs: relevant.filter(hasOutputs).map(decision => outputFor(ledger, decision)),
  };
}

/**
 * Read one ledger snapshot and compile it. Recorded outputs are verified
 * against the current workspace; only a successful current check is reported
 * as `verified`. A historical registration alone remains `recorded`.
 */
export async function compileLedgerContext(root, ledger, { scopeId = 'default' } = {}) {
  const context = compileLedger(ledger, { scopeId });
  const byId = new Map(ledger.decisions.map(decision => [decision.id, decision]));
  for (const output of context.outputs) {
    const decision = byId.get(output.decisionId);
    const artifact = artifactFor(ledger, decision.id);
    if (artifact?.steps) {
      output.progress = stepProgress(decision, artifact);
      if (artifact.status === 'prepared') {
        try {
          const actual = await currentImage(root, artifact.files[0].path);
          const { current, next } = stepImages(artifact);
          output.progress.fileState = sameImage(current, actual) ? 'current' :
            sameImage(next, actual) ? 'awaiting-record' : 'conflict';
        } catch (error) {
          if (!error.code) throw error;
          output.progress.fileState = 'conflict';
        }
      }
    }
    if (artifact?.status !== 'recorded') continue;
    try {
      const { outputs } = await verifyOutputs(root, decision, artifact);
      if (outputs.locations) output.locations = outputs.locations;
      output.status = 'verified';
      output.verified = true;
    } catch (error) {
      if (!error?.code) throw error;
      output.verified = false;
      output.problem = error.code;
      if (error.code === 'OUTPUT_MISMATCH' && error.details?.locations?.length) {
        output.locations = error.details.locations;
      }
      output.status = artifact.results?.some(result => result.failed) || error.code === 'CHECK_FAILED'
        ? 'check-failed' : error.code === 'OUTPUT_MISMATCH' ? 'unmatched' : 'recorded';
    }
  }
  await addOutputHistory(root, ledger, context.outputs, byId);
  return context;
}

export async function compileContext(root, { scopeId = 'default' } = {}) {
  const ledger = await readLedger(root);
  return compileLedgerContext(root, ledger, { scopeId });
}
