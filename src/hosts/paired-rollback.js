// Read-only paired rollback planning: combines the core file/facts revert
// preview with the host-neutral conversation rollback contract.
//
// This module only plans. Execution (file transaction + host conversation
// fork/rewind/brief) must be wired per host and confirmed by a human. A
// conversation plan that the host cannot perform is returned as a structured
// `ok: false` result; no file or conversation state is changed.
import { resumeContext } from '../core/graph.js';
import { fail } from '../core/errors.js';
import { previewRevert, reviewRevert } from '../core/rollback.js';
import {
  planConversationRollback, simulateConversationRollback,
} from './conversation-rollback.js';
import {
  beginPairedRollback, markPairedRollbackConversation, markPairedRollbackFailed,
  markPairedRollbackFiles,
} from './paired-rollback-journal.js';

export {
  abandonPairedRollback, adoptPairedRollbackConversation, beginPairedRollbackConversation, getPairedRollback,
  pairedRollbackId, readPairedRollbacks, resumePairedRollbackSimulation,
} from './paired-rollback-journal.js';

function conversationSummary(plan) {
  return {
    ok: plan.ok,
    host: plan.host,
    requested: plan.requested,
    mode: plan.mode ?? null,
    originalPreserved: plan.originalPreserved ?? null,
    requiresNewConversation: plan.requiresNewConversation ?? null,
    boundary: plan.boundary,
    fallback: plan.fallback === true,
    fallbackReason: plan.fallbackReason ?? null,
    warnings: [...(plan.warnings ?? [])],
    ...(plan.ok ? {} : { code: plan.code, message: plan.message }),
  };
}

/**
 * Plan both halves together without writing. The file half is the existing
 * core `previewRevert({fork:true})` plan (the strongest snapshot/drift checks
 * still apply). The conversation half is the host-specific route from the
 * contract. `steps` is the intended order: commit files first; only then ask
 * the host to branch/rewind/open the new conversation. If the host cannot
 * perform the requested conversation mode, the whole result is `ok:false`.
 */
export async function planPairedRollback(root, {
  host, decisionId, session, atMessageId, strategy = 'auto', surface = null, hostVersion = null,
  hostProbe = null,
} = {}) {
  const filePlan = await previewRevert(root, { id: decisionId, fork: true });
  const conversation = planConversationRollback(host, {
    session, atMessageId, strategy, surface, hostVersion, hostProbe,
  });
  const base = {
    host: conversation.host,
    hostName: conversation.hostName,
    surface: conversation.surface ?? surface,
    capabilityScope: conversation.capabilityScope ?? null,
    hostVersion: conversation.hostVersion ?? hostVersion,
    hostVersionSource: conversation.hostVersionSource ?? null,
    versionWarnings: [...(conversation.versionWarnings ?? [])],
    decisionId,
    atMessageId,
    previewOnly: true,
    applied: false,
    requiresConfirmation: true,
    revision: filePlan.revision,
    ledgerHash: filePlan.ledgerHash,
    planHash: filePlan.planHash,
    forkDecisionId: filePlan.forkId,
    file: {
      decisions: filePlan.decisions,
      files: filePlan.files,
      facts: filePlan.facts,
      obligations: filePlan.obligations,
      git: filePlan.git,
    },
    conversation: conversationSummary(conversation),
  };
  if (!conversation.ok) {
    return {
      ...base, ok: false, code: conversation.code,
      message: conversation.message,
      steps: [],
    };
  }
  return {
    ...base,
    ok: true,
    steps: [
      {
        kind: 'files',
        action: 'reviewRevert/apply core file transaction and create the fork decision',
        confirmationRequired: true,
      },
      {
        kind: 'conversation',
        action: conversation.mode === 'rewind-at-anchor' ? 'rewind-in-place' : 'new-conversation',
        mode: conversation.mode,
        requiresNewConversation: conversation.requiresNewConversation,
      },
    ],
    warnings: [...(conversation.warnings ?? [])],
  };
}

/**
 * Shared file half of a paired rollback: create the journal record, commit the
 * real core revert transaction, and advance the journal to files-reverted.
 * Callers own the confirmation gate and the host conversation step.
 * Returns `{ ok: false, result }` when the core revert did not apply; throws
 * the original error after marking the journal failed when reviewRevert throws.
 */
export async function commitPairedFileRevert(root, {
  plan, decisionId, sessionId, atMessageId, strategy, mode, confirmedBy = 'local-terminal', cliBoundary, simulation,
} = {}) {
  const record = await beginPairedRollback(root, {
    host: plan.host, decisionId, sessionId, atMessageId,
    surface: plan.surface, hostVersion: plan.hostVersion, strategy,
    mode: mode ?? plan.conversation.mode,
    forkDecisionId: plan.forkDecisionId,
    planHash: plan.planHash, baseRevision: plan.revision, cliBoundary, simulation,
  });
  let fileResult;
  try {
    fileResult = await reviewRevert(root, {
      id: decisionId, fork: true, expectedRevision: plan.revision, expectedHash: plan.planHash,
    }, async () => true, undefined, confirmedBy);
  } catch (error) {
    await markPairedRollbackFailed(root, record.id, {
      errorCode: typeof error?.code === 'string' ? error.code : 'FILE_REVERT_FAILED',
    }).catch(() => {});
    throw error;
  }
  if (fileResult.applied !== true) {
    await markPairedRollbackFailed(root, record.id, { errorCode: 'FILE_REVERT_NOT_APPLIED' }).catch(() => {});
    return {
      ok: false,
      record,
      result: {
        ...plan, ok: false, applied: false, rollbackId: record.id,
        journalStatus: 'failed', code: 'FILE_REVERT_NOT_APPLIED',
      },
    };
  }
  await markPairedRollbackFiles(root, record.id, {
    revision: fileResult.revision, transactionId: fileResult.transaction.id,
  });
  return {
    ok: true, record, fileResult,
    revision: fileResult.revision,
    transactionId: fileResult.transaction.id,
    forkDecisionId: fileResult.transaction.forkId,
  };
}

/**
 * Execute the real core file revert transaction, then the simulated host
 * conversation step. Only call this from a local test/CLI confirmation path:
 * the `confirm` callback is the human gate. The host conversation operation
 * is deliberately still simulated here; real host adapters must replace that
 * second step and provide their own durable recovery journal.
 */
export async function executePairedRollbackSimulation(root, {
  host, decisionId, session, atMessageId, strategy = 'auto', surface = null, hostVersion = null, confirm,
  brief = undefined, confirmedBy = 'local-terminal', hostProbe = null,
} = {}) {
  if (typeof confirm !== 'function') {
    throw new TypeError('paired rollback simulation requires a confirm callback');
  }
  const plan = await planPairedRollback(root, {
    host, decisionId, session, atMessageId, strategy, surface, hostVersion, hostProbe,
  });
  if (!plan.ok) return plan;
  if (await confirm(plan) !== true) {
    return { ...plan, applied: false, canceled: true };
  }
  if (typeof session?.id !== 'string' || !session.id) {
    fail('INVALID_INPUT', '配对回退需要 session.id');
  }
  const commit = await commitPairedFileRevert(root, {
    plan, decisionId, sessionId: session.id, atMessageId, strategy,
    mode: plan.conversation.mode, confirmedBy, simulation: true,
  });
  if (!commit.ok) return commit.result;
  const { record, fileResult, forkDecisionId } = commit;
  let conversation;
  try {
    let effectiveBrief = brief;
    if (plan.conversation.mode === 'continue-brief' && effectiveBrief == null) {
      effectiveBrief = await resumeContext(root, { id: forkDecisionId });
    }
    conversation = simulateConversationRollback(host, {
      session, atMessageId, strategy, brief: effectiveBrief, surface, hostVersion, hostProbe,
    });
    if (!conversation.ok) {
      await markPairedRollbackConversation(root, record.id, {
        ok: false, errorCode: conversation.code,
      });
      return {
        ...plan, ok: false, applied: false, fileApplied: true, fileReverted: true,
        revision: fileResult.revision, forkDecisionId, code: conversation.code,
        conversation, file: { ...plan.file, transactionId: fileResult.transaction.id },
        rollbackId: record.id, journalStatus: 'conversation-failed',
      };
    }
  } catch (error) {
    const errorCode = typeof error?.code === 'string' ? error.code : 'CONVERSATION_ROLLBACK_FAILED';
    await markPairedRollbackConversation(root, record.id, { ok: false, errorCode }).catch(() => {});
    return {
      ...plan, ok: false, applied: false, fileApplied: true, fileReverted: true,
      revision: fileResult.revision, forkDecisionId,
      code: 'CONVERSATION_ROLLBACK_FAILED',
      conversationError: { code: errorCode },
      file: { ...plan.file, transactionId: fileResult.transaction.id },
      rollbackId: record.id, journalStatus: 'conversation-failed',
    };
  }
  await markPairedRollbackConversation(root, record.id, {
    ok: true, childSessionId: conversation.childSessionId ?? conversation.resultSession?.id ?? null,
  });
  return {
    ...plan, ok: true, previewOnly: false, applied: true, fileApplied: true,
    revision: fileResult.revision, forkDecisionId,
    file: { ...plan.file, transactionId: fileResult.transaction.id },
    conversation, rollbackId: record.id, journalStatus: 'completed',
  };
}
