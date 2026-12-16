// Thin adapter exposing the DSH host branch path through the host-neutral
// paired-rollback result contract. DSH still needs its live context (ctx) and
// its host-specific anchors/branch journal; the shared conversation contract
// is used for routing, while this wrapper normalizes the execution/adopt shape.
import { readLedger } from '../../core/ledger.js';
import { previewDshBranch } from './anchors.js';
import { adoptDshBranch, executeDshBranch } from './branch-action.js';

export async function executePairedRollbackDsh(ctx, { root, decisionId, agent, confirmation } = {}) {
  const preview = await previewDshBranch(root, { id: decisionId });
  const result = await executeDshBranch(ctx, { root, decisionId, agent, confirmation });
  const ledger = await readLedger(root);
  return {
    ok: true, host: 'dsh', previewOnly: false, applied: true, fileApplied: true,
    decisionId, forkDecisionId: result.forkDecisionId,
    revision: ledger.revision,
    rollbackId: result.branch?.id ?? null,
    journalStatus: result.branch?.status ?? 'forked',
    file: { decisions: preview.branch.decisions, files: preview.branch.files,
      facts: preview.branch.facts, obligations: preview.branch.obligations },
    conversation: {
      ok: true, host: 'dsh', mode: 'fork-at-anchor', sourceSessionId: result.parentSessionId,
      childSessionId: result.childSessionId, originalPreserved: true,
      requiresNewConversation: true, applied: true,
    },
  };
}

export async function adoptPairedRollbackDsh(ctx, { root, decisionId, childSessionId, agent } = {}) {
  const result = await adoptDshBranch(ctx, { root, decisionId, childSessionId, agent });
  return {
    ok: true, host: 'dsh', adopted: true, already: result.already === true,
    decisionId, rollbackId: result.branch?.id ?? null,
    journalStatus: result.branch?.status ?? 'forked',
    conversation: {
      ok: true, host: 'dsh', mode: 'fork-at-anchor',
      childSessionId: result.childSessionId, applied: true,
    },
  };
}
