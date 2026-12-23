// The MCP adapter. It exposes a narrow, audited view of core operations.
// No tool accepts a root, writes files, confirms a decision, executes a
// revert, or manages locks/ledgers directly.
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { artifactOperation } from '../core/artifacts.js';
import { compileLedgerContext } from '../core/compile.js';
import { stepPath } from '../core/timeline.js';
import {
  gateProject,
  listDecisionsFromLedger,
  planDecision,
  statusFromLedger,
  verifyDecision,
} from '../core/decisions.js';
import { fail } from '../core/errors.js';
import { decideDecision, nextDecision } from '../core/requests.js';
import { previewRevert } from '../core/rollback.js';
import { fileEffect } from '../core/work.js';
import { changeView, draftView, autoView } from '../core/views.js';
import { errorEnvelope } from './errors.js';
import { loadBoundLedger } from './project.js';
import { inputSchemas } from './schemas.js';

const imageView = image => (image == null ? null : {
  existed: image.existed === true,
  size: image.size ?? 0,
  hash: image.hash ?? null,
});

const chosenView = chosen => (chosen == null ? null : {
  optionId: chosen.optionId ?? null,
  label: chosen.label ?? null,
  customText: chosen.customText ?? null,
  source: chosen.source ?? null,
});

const decisionView = decision => ({
  id: decision.id,
  scopeId: decision.scopeId,
  title: decision.title,
  question: decision.question,
  kind: decision.kind,
  risk: decision.risk,
  action: decision.action,
  status: decision.status,
  recommendedOptionId: decision.recommendedOptionId ?? null,
  resolvedBy: decision.resolvedBy ?? null,
  forkedFrom: decision.forkedFrom ?? null,
  dependsOn: [...(decision.dependsOn ?? [])],
  paths: [...(decision.paths ?? [])],
  chosen: chosenView(decision.chosen),
  createdAt: decision.createdAt ?? null,
  committedAt: decision.committedAt ?? null,
});

const optionView = option => ({
  id: option.id,
  label: option.label,
  action: option.action,
  costs: [...(option.costs ?? [])],
  outcomes: [...(option.outcomes ?? [])],
  informationGain: [...(option.informationGain ?? [])],
  risks: [...(option.risks ?? [])],
  changes: option.changes.map(changeView),
  obligations: (option.obligations ?? []).map(item => ({ text: item.text, due: item.due ?? null })),
  statusQuo: option.statusQuo === true,
  noChangeReason: option.noChangeReason ?? null,
  recommended: option.recommended === true,
  recommendationReason: option.recommendationReason ?? null,
});

const evidenceView = item => ({
  id: item.id,
  kind: item.kind,
  uri: item.uri,
  hash: item.hash,
  size: item.size,
  ...(item.quote != null ? { quote: item.quote, offset: item.offset ?? null } : {}),
  ...(item.kind === 'command' ? { command: item.command, exitCode: item.exitCode ?? null } : {}),
  ...(item.kind === 'test' ? { test: item.test, keys: [...(item.keys ?? [])], passed: item.passed === true } : {}),
});

const cardView = decision => ({
  ...decisionView(decision),
  options: decision.options.map(optionView),
  evidence: decision.evidence.map(evidenceView),
  draft: draftView(decision.draft),
});

const pendingView = decision => ({
  id: decision.id,
  title: decision.title,
  status: decision.status,
  risk: decision.risk,
});

function statusView(status) {
  const scope = status.scope;
  return {
    ok: true,
    revision: status.revision,
    schemaVersion: status.schemaVersion,
    migrationRequired: status.migrationRequired,
    policy: status.policy,
    project: {
      name: status.project.name,
      domain: status.project.domain,
      counts: {
        decisions: status.counts.decisions,
        committed: status.counts.committed,
        facts: status.counts.facts,
        obligations: status.counts.obligations,
      },
      outputs: status.outputs.map(output => ({
        decisionId: output.decisionId,
        operationId: output.operationId ?? null,
        status: output.status,
        failedChecks: output.failedChecks === true,
      })),
    },
    scope: scope == null ? null : {
      id: scope.id,
      title: scope.title ?? null,
      status: scope.status,
      counts: { pending: status.counts.pending },
      pending: status.pending.map(pendingView),
      next: status.next == null ? null : pendingView(status.next),
    },
    participation: status.participation,
    auto: autoView(status.auto),
  };
}

function listView(ledger, filters) {
  const rows = listDecisionsFromLedger(ledger, filters);
  return {
    ok: true,
    revision: ledger.revision,
    scopeId: filters.scopeId ?? null,
    status: filters.status ?? null,
    decisions: rows.map(row => ({
      id: row.id,
      scopeId: row.scopeId,
      title: row.title,
      kind: row.kind,
      risk: row.risk,
      status: row.status,
      recommendedOptionId: row.recommendedOptionId,
      chosen: row.chosen == null ? null : {
        optionId: row.chosen.optionId ?? null,
        label: row.chosen.label ?? null,
        customText: row.chosen.customText ?? null,
        source: row.chosen.source ?? null,
      },
      resolvedBy: row.resolvedBy,
      createdAt: row.createdAt ?? null,
      committedAt: row.committedAt ?? null,
    })),
  };
}

function gateView(verdict, args) {
  return {
    ok: true,
    allowed: verdict.allowed === true,
    code: verdict.code,
    message: verdict.message,
    risk: verdict.risk,
    action: verdict.action,
    revision: verdict.revision,
    scopeId: args.scopeId ?? 'default',
    tool: args.tool ?? null,
    coverage: verdict.coverage ?? 'local-check',
    paths: [...(verdict.paths ?? [])],
    decisionIds: [...(verdict.decisionIds ?? [])],
    advisoryDecisionIds: [...(verdict.advisoryDecisionIds ?? [])],
    ...(args.operationId !== undefined ? { operationId: args.operationId } : {}),
  };
}

function planView(result) {
  return {
    ok: true,
    revision: result.revision,
    decision: decisionView(result.decision),
    automation: {
      applied: result.automation?.applied === true,
      reason: result.automation?.reason ?? null,
    },
    policy: {
      risk: result.policy.risk,
      action: result.policy.action,
    },
  };
}

function nextView(result) {
  return {
    ok: true,
    revision: result.revision,
    decision: result.decision == null ? null : cardView(result.decision),
    request: result.request == null ? null : {
      id: result.request.id,
      status: result.request.status,
      expectedRevision: result.request.expectedRevision,
      expiresAt: result.request.expiresAt,
    },
    alreadyAsked: result.alreadyAsked === true,
    reused: result.reused === true,
  };
}

function decideView(result) {
  return {
    ok: true,
    revision: result.revision,
    pendingConfirmation: result.pendingConfirmation === true,
    decision: {
      ...decisionView(result.decision),
      draft: draftView(result.decision.draft),
    },
    note: 'This is only a relayed draft. A human must confirm it in an independent interactive terminal; the model cannot approve it.',
  };
}

function artifactView(result) {
  const artifact = result.artifact;
  return {
    ok: true,
    revision: result.revision,
    replay: result.replay === true,
    artifact: {
      id: artifact.id,
      decisionId: artifact.decisionId,
      status: artifact.status,
      ...(artifact.steps && { completed: artifact.steps.receipts.length, total: artifact.steps.images.length }),
      ...(artifact.steps && artifact.status === 'prepared' && { nextPath: stepPath(artifact) }),
      files: artifact.files.map(file => ({
        path: file.path,
        before: imageView(file.before),
        after: imageView(file.after),
      })),
      results: (artifact.results ?? []).map(item => ({
        id: item.id,
        passed: item.failed !== true,
        code: item.failed === true ? (item.code ?? 'CHECK_FAILED') : null,
      })),
    },
  };
}

function verifyView(result) {
  return {
    ok: true,
    revision: result.revision,
    decisionId: result.decisionId,
    evidence: (result.evidence ?? []).map(item => ({
      id: item.id,
      kind: item.kind,
      hash: item.hash,
      verified: item.verified === true,
    })),
    outputs: result.outputs == null ? null : {
      operationId: result.outputs.operationId,
      verified: result.outputs.verified === true,
      coverage: result.outputs.coverage,
      files: result.outputs.files.map(file => ({
        path: file.path,
        before: imageView(file.before),
        after: imageView(file.after),
      })),
      checks: result.outputs.checks.map(item => ({
        id: item.id,
        kind: item.kind,
        hash: item.hash,
        verified: item.verified === true,
      })),
    },
  };
}

function revertView(plan) {
  return {
    ok: true,
    applied: false,
    decisionId: plan.id,
    revision: plan.revision,
    fork: plan.fork === true,
    forkId: plan.forkId ?? null,
    planHash: plan.planHash,
    impact: plan.impact,
    decisions: plan.decisions.map(decision => ({
      id: decision.id,
      title: decision.title,
      scopeId: decision.scopeId,
      choice: decision.choice,
      resolvedBy: decision.resolvedBy,
    })),
    files: plan.files.map(file => ({
      effect: fileEffect(file),
      path: file.path,
      from: imageView(file.from),
      to: imageView(file.to),
    })),
    facts: plan.facts.map(fact => ({
      entity: fact.entity,
      key: fact.key,
      fromId: fact.fromId,
      toId: fact.toId ?? null,
      from: fact.from,
      to: fact.to ?? null,
    })),
    obligations: plan.obligations.map(item => ({
      id: item.id,
      text: item.text,
      status: item.status,
      due: item.due ?? null,
      sourceDecision: item.sourceDecision,
    })),
  };
}

function ensureScope(ledger, scopeId) {
  if (!ledger.scopes.some(scope => scope.id === scopeId)) {
    fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  }
}

// The SDK's JSON Schema conversion still sees the strict Zod schema, while
// validation is done by our handler so invalid input gets the same redacted
// error envelope and usable revision as every other business error.
function passthroughSchema(schema) {
  const standard = schema['~standard'];
  return {
    '~standard': {
      ...standard,
      validate(value) {
        return { value };
      },
      jsonSchema: {
        input(options) {
          return standard.jsonSchema.input(options);
        },
        output(options) {
          return standard.jsonSchema.output(options);
        },
      },
    },
  };
}

function success(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function failure(error, revision) {
  const payload = errorEnvelope(error, revision);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function guarded(service, handler) {
  return async (args) => {
    try {
      return success(await handler(args ?? {}));
    } catch (error) {
      let revision;
      try {
        revision = (await loadBoundLedger(service.binding)).revision;
      } catch {
        revision = undefined;
      }
      return failure(error, revision);
    }
  };
}

async function assertBound(service) {
  // Each write re-reads the project identity before entering the writer lock.
  const ledger = await loadBoundLedger(service.binding);
  return ledger;
}

const TOOLS = [
  {
    name: 'beat_status',
    schema: inputSchemas.status,
    annotations: { readOnlyHint: true },
    description:
      'Read the current agent-beat ledger revision, project-wide counts and output states, and this scope\'s pending question. Read-only; use this to poll. The server is bound to one project root and accepts no root parameter.',
    run: service => async ({ scopeId = 'default' }) => {
      const ledger = await loadBoundLedger(service.binding);
      ensureScope(ledger, scopeId);
      return statusView(statusFromLedger(ledger, { scopeId }));
    },
  },
  {
    name: 'beat_list',
    schema: inputSchemas.list,
    annotations: { readOnlyHint: true },
    description:
      'List decisions in the bound project with their recommended and actual choices. Optional scope and status filters. Read-only; returns the ledger revision from the same verified snapshot.',
    run: service => async ({ scopeId, status }) => {
      const ledger = await loadBoundLedger(service.binding);
      if (scopeId !== undefined) ensureScope(ledger, scopeId);
      return listView(ledger, { scopeId: scopeId ?? null, status: status ?? null });
    },
  },
  {
    name: 'beat_compile',
    schema: inputSchemas.compile,
    annotations: { readOnlyHint: true },
    description:
      'Compile selected facts, open obligations, pending questions and output states. work.items lists checks in priority order within the selected scope. No item authorizes a write. History locations do not verify old outputs. verified covers snapshots, evidence and configured checks only. Inspect coverage.needsReview for unlocated changes. Facts are selected goals, not proof of implementation. Read-only.',
    run: service => async ({ scopeId = 'default' }) => {
      const ledger = await loadBoundLedger(service.binding);
      const context = await compileLedgerContext(service.binding.root, ledger, { scopeId });
      return { ok: true, ...context };
    },
  },
  {
    name: 'beat_gate',
    schema: inputSchemas.gate,
    annotations: { readOnlyHint: true },
    description:
      'Check an operation without writing. A successful call may return allowed=false. Use tool="read" for reads. For ordinary writes pass the operationId and complete group. For ordered writes in current state pass the operationId and only the next field’s path from beat_compile. This checks paths and baselines. File hooks check the actual edit.',
    run: service => async (args) => {
      const ledger = await loadBoundLedger(service.binding);
      const scopeId = args.scopeId ?? 'default';
      ensureScope(ledger, scopeId);
      const { scopeId: _scope, ...operation } = args;
      const verdict = await gateProject(service.binding.root, { ...operation, scopeId }, { ledger });
      return gateView(verdict, { ...args, scopeId });
    },
  },
  {
    name: 'beat_plan',
    schema: inputSchemas.plan,
    annotations: { readOnlyHint: false, destructiveHint: false },
    description:
      'Before committing to a result-changing tradeoff, propose its actual alternatives, evidence, costs, risks and targets. For conversation-only decisions use a statement quote with no paths. Wait for a choice before acting. Requires expectedRevision (from beat_status) so a retried call cannot duplicate the proposal or consume a user delegation twice. The core may auto-commit only under an existing user grant; this tool cannot grant, expand or lower authorization and never writes project files.',
    run: service => async (args) => {
      await assertBound(service);
      const { scopeId = 'default', ...input } = args;
      const result = await planDecision(service.binding.root, { ...input, scopeId });
      return planView(result);
    },
  },
  {
    name: 'beat_next',
    schema: inputSchemas.next,
    annotations: { readOnlyHint: false, destructiveHint: false },
    description:
      'Reserve or reuse the pending review request for a scope and return the card for review. This may write a request, so do not poll it; use beat_status to poll. Reading the card is not presentation or approval. A draft shown here still requires an independent human confirmation.',
    run: service => async ({ scopeId = 'default', expectedRevision }) => {
      await assertBound(service);
      const result = await nextDecision(service.binding.root, { scopeId, expectedRevision });
      return nextView(result);
    },
  },
  {
    name: 'beat_decide',
    schema: inputSchemas.decide,
    annotations: { readOnlyHint: false, destructiveHint: false },
    description:
      'Relay an option, a custom answer, or structured changes as a pending draft. It never confirms a decision and never supplies an approval receipt: a human must confirm in an independent interactive terminal. It cannot overwrite a pending draft except by supplementing an identical custom text with structured changes. Identity claims, approval flags and unknown fields are rejected.',
    run: service => async (args) => {
      await assertBound(service);
      const result = await decideDecision(service.binding.root, {
        id: args.id,
        optionId: args.optionId ?? undefined,
        customText: args.customText ?? undefined,
        changes: args.changes ?? undefined,
        source: args.source,
        expectedRevision: args.expectedRevision,
      });
      return decideView(result);
    },
  },
  {
    name: 'beat_artifact',
    schema: inputSchemas.artifact,
    annotations: { readOnlyHint: false, destructiveHint: false },
    description:
      'Prepare a write-group baseline or record the resulting files for a committed decision. Reuse the id and operationId. For locally prepared ordered edits, record one awaiting-record step with expectedRevision, then recheck beat_compile. Only prepare and record are available here. This tool never performs the edit and cannot execute commands.',
    run: service => async (args) => {
      await assertBound(service);
      const result = await artifactOperation(service.binding.root, {
        id: args.id,
        operationId: args.operationId,
        phase: args.phase,
        checks: args.checks ?? undefined,
        expectedRevision: args.expectedRevision,
      });
      return artifactView(result);
    },
  },
  {
    name: 'beat_verify',
    schema: inputSchemas.verify,
    annotations: { readOnlyHint: true },
    description:
      'Recheck evidence and registered outputs against the current workspace. verified covers snapshots, evidence and configured checks. Inspect coverage.needsReview before reporting a selected change as implemented. Text locations do not establish behavior. Read-only.',
    run: service => async ({ id }) => {
      await assertBound(service);
      const result = await verifyDecision(service.binding.root, id);
      return verifyView({ ...result, decisionId: result.decisionId ?? id });
    },
  },
  {
    name: 'beat_revert',
    schema: inputSchemas.revert,
    annotations: { readOnlyHint: true },
    description:
      'Preview which decisions, files, facts and obligations a revert would affect. Optionally preview a fork that creates a new pending question. Preview only: it never applies a revert and never edits files. A human performs an actual revert in an independent terminal.',
    run: service => async (args) => {
      await assertBound(service);
      const result = await previewRevert(service.binding.root, {
        id: args.id,
        fork: args.fork ?? false,
        expectedRevision: args.expectedRevision,
      });
      return revertView(result);
    },
  },
];

export function createService(binding, version = '0.0.0') {
  return { binding, version };
}

/**
 * Host-neutral catalog for adapters that register agent-beat's tools natively
 * (DSH). The JSON Schema is projected from the same strict Zod inputs used by
 * the MCP boundary; invocation still re-parses with the original schema.
 */
export function toolCatalog() {
  return TOOLS.map(tool => {
    const parameters = z.toJSONSchema(tool.schema, { io: 'input' });
    delete parameters.$schema;
    return {
      name: tool.name, description: tool.description,
      annotations: tool.annotations, parameters,
    };
  });
}

/** Run one catalog tool through the exact MCP handler and input validation. */
export async function invokeTool(service, name, rawArgs) {
  const tool = TOOLS.find(item => item.name === name);
  if (!tool) fail('INVALID_INPUT', '未知的 agent-beat 工具');
  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) fail('INVALID_INPUT', '输入不符合工具参数约束');
  return tool.run(service)(parsed.data);
}

export function buildServer(service) {
  const server = new McpServer(
    { name: 'agent-beat', version: service.version ?? '0.0.0' },
    {
      capabilities: { tools: {} },
      instructions:
        'agent-beat records and reviews important decisions. This server is bound to one local project root, accepts no root parameter, and never approves or executes user decisions. Use beat_status to poll, then beat_plan/beat_next, relay only with beat_decide, and leave human confirmation, automatic grants and revert execution to the independent local terminal.',
      maxToolInputElements: 4000,
      logger: {
        debug() {},
        info() {},
        warn() { process.stderr.write('[agent-beat-mcp] warning\n'); },
        error() { process.stderr.write('[agent-beat-mcp] internal warning\n'); },
      },
    },
  );
  for (const tool of TOOLS) {
    const run = tool.run(service);
    server.registerTool(
      tool.name,
      {
        title: tool.name,
        description: tool.description,
        inputSchema: passthroughSchema(tool.schema),
        annotations: tool.annotations,
      },
      guarded(service, async (raw) => {
        const parsed = tool.schema.safeParse(raw ?? {});
        if (!parsed.success) fail('INVALID_INPUT', '输入不符合工具参数约束');
        return run(parsed.data);
      }),
    );
  }
  return server;
}

export const MCP_TOOL_NAMES = Object.freeze(TOOLS.map(tool => tool.name));
