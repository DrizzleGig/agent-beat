// Read-only data bridge for the DSH Client decision workbench. The UI never
// reads project files directly: an owner-only RPC returns a whitelisted
// snapshot of the bound project and the existing core revert preview.
import { activeGrant } from '../../core/delegations.js';
import { readLedger } from '../../core/ledger.js';
import { SAFE_MESSAGES } from '../../core/messages.js';
import { bindProject } from '../../core/project.js';
import { panelRevertPreview } from '../../panel/preview.js';
import { safeCode } from '../host-errors.js';

export const WORKBENCH_CHANNEL = '/agent-beat';

function chosenView(chosen) {
  if (chosen == null) return null;
  return {
    optionId: chosen.optionId ?? null,
    label: chosen.label ?? null,
    customText: chosen.customText ?? null,
    source: chosen.source ?? null,
  };
}

function optionView(option) {
  return {
    id: option.id, label: option.label, action: option.action,
    recommended: option.recommended === true,
    recommendationReason: option.recommendationReason ?? null,
    statusQuo: option.statusQuo === true,
    noChangeReason: option.noChangeReason ?? null,
    costs: [...(option.costs ?? [])], outcomes: [...(option.outcomes ?? [])],
    informationGain: [...(option.informationGain ?? [])], risks: [...(option.risks ?? [])],
    changes: option.changes.map(change => ({
      entity: change.entity, key: change.key, from: change.from, to: change.to,
      evidenceId: change.evidenceId ?? null,
    })),
    obligations: (option.obligations ?? []).map(item =>
      typeof item === 'string' ? { text: item, due: null } : { text: item.text, due: item.due ?? null }),
  };
}

function evidenceView(item) {
  return {
    id: item.id, kind: item.kind, uri: item.uri, hash: item.hash, size: item.size,
    ...(item.quote != null ? { quote: item.quote, offset: item.offset ?? null } : {}),
  };
}

export function buildWorkbenchSnapshot(ledger, { scopeId = 'default' } = {}) {
  const scopes = ledger.scopes.map(scope => ({ id: scope.id, title: scope.title ?? null, status: scope.status }));
  const effectiveScope = scopes.some(scope => scope.id === scopeId) ? scopeId : (scopes[0]?.id ?? scopeId);
  const grant = activeGrant(ledger, effectiveScope);
  const latest = (ledger.delegations ?? []).filter(item => item.scopeId === effectiveScope).at(-1);
  return {
    schemaVersion: 1,
    revision: ledger.revision,
    scopeId: effectiveScope,
    scopes,
    project: { name: ledger.project.name, domain: ledger.project.domain },
    counts: {
      decisions: ledger.decisions.length,
      activeFacts: ledger.facts.filter(fact => fact.status === 'active').length,
      openObligations: ledger.obligations.filter(item => item.status === 'open').length,
    },
    auto: grant ? {
      active: true, id: grant.id, kind: grant.kind, paths: [...grant.paths],
      entity: grant.entity, key: grant.key, remaining: grant.remaining,
      expiresAt: grant.expiresAt, issuedAt: grant.issuedAt, confirmedBy: grant.confirmedBy,
    } : {
      active: false,
      latest: latest ? {
        id: latest.id, revokedAt: latest.revokedAt ?? null,
        expiresAt: latest.expiresAt, maxChoices: latest.maxChoices,
      } : null,
    },
    decisions: ledger.decisions.map(decision => {
      const artifact = [...(ledger.artifacts ?? [])].reverse().find(item =>
        item.decisionId === decision.id && item.status !== 'aborted');
      const image = value => value == null ? null : {
        hash: value.hash ?? null, existed: value.existed === true, size: value.size ?? 0,
      };
      return {
        id: decision.id, scopeId: decision.scopeId, title: decision.title, question: decision.question,
        kind: decision.kind, risk: decision.risk, action: decision.action, status: decision.status,
        recommendedOptionId: decision.recommendedOptionId ?? null,
        chosen: chosenView(decision.chosen), resolvedBy: decision.resolvedBy ?? null,
        forkedFrom: decision.forkedFrom ?? null, dependsOn: [...(decision.dependsOn ?? [])],
        paths: [...(decision.paths ?? [])],
        artifactStatus: artifact?.status ?? null,
        files: (artifact?.files ?? []).map(file => ({
          path: file.path, before: image(file.before), after: image(file.after),
        })),
        options: decision.options.map(optionView),
        evidence: decision.evidence.map(evidenceView),
        createdAt: decision.createdAt ?? null, committedAt: decision.committedAt ?? null,
      };
    }),
  };
}

export function registerWorkbench(ctx, { projectForAgent, scopeId = 'default' }) {
  const install = serviceCtx => {
    const connection = (typeof serviceCtx?.get === 'function' ? serviceCtx.get('connection') : undefined) ??
      serviceCtx?.connection;
    if (!connection?.rpc || typeof connection.rpc.handle !== 'function') return;
    connection.rpc.handle(WORKBENCH_CHANNEL, async (method, payload, signal, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        return { ok: false, error: { code: 'agent-beat/forbidden', message: 'agent-beat workbench requires owner access.', details: {} } };
      }
      try {
        const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) ?? ctx.agents;
        const agent = typeof payload?.sessionId === 'string' && payload.sessionId
          ? agents?.get?.(payload.sessionId) : undefined;
        const project = agent ? projectForAgent(agent) : null;
        if (!project?.root) {
          return { ok: true, value: { initialized: false, reason: agent ? 'not-initialized' : 'session-unavailable' } };
        }
        const binding = await bindProject(project.root);
        const ledger = await readLedger(binding.root);
        if (method === 'snapshot') {
          const wantedScope = typeof payload?.scopeId === 'string' && payload.scopeId
            ? payload.scopeId : scopeId;
          return { ok: true, value: { initialized: true, ...buildWorkbenchSnapshot(ledger, { scopeId: wantedScope }) } };
        }
        if (method === 'preview') {
          if (typeof payload?.decisionId !== 'string' || !payload.decisionId) {
            return { ok: false, error: { code: 'agent-beat/INVALID_INPUT', message: '需要 decisionId', details: {} } };
          }
          signal?.throwIfAborted?.();
          const preview = await panelRevertPreview(binding.root, {
            id: payload.decisionId, fork: true,
          });
          return { ok: true, value: preview };
        }
        return { ok: false, error: { code: 'agent-beat/unknown-method', message: '未知的 workbench 操作', details: {} } };
      } catch (error) {
        const code = safeCode(error);
        return { ok: false, error: {
          code: `agent-beat/${code}`,
          message: SAFE_MESSAGES[code] ?? SAFE_MESSAGES.INTERNAL_ERROR,
          details: {},
        } };
      }
    });
  };
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], install);
  else install(ctx);
}
