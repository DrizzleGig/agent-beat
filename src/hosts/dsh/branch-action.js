// DSH branch execution: validate the host anchor, commit the core file revert
// (which creates a fork decision), then ask DSH's sessionController to create
// the child conversation. The external fork is recorded in a host journal so a
// failed or uncertain result can be retried or adopted without repeating the
// file rollback.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fail } from '../../core/errors.js';
import { readLedger } from '../../core/ledger.js';
import { reviewRevert } from '../../core/rollback.js';
import { previewDshBranch, recordDshCreationAnchor } from './anchors.js';
import {
  beginDshBranch, readDshBranches, transitionDshBranch,
} from './branches.js';

function service(ctx, name) {
  if (!ctx) return undefined;
  if (typeof ctx.get === 'function') {
    try { return ctx.get(name); } catch { return undefined; }
  }
  return ctx[name];
}

function errorCode(error) {
  return typeof error?.code === 'string' && error.code ? error.code.slice(0, 100) : 'UNEXPECTED';
}

function insideProject(root, cwd) {
  if (typeof cwd !== 'string' || !cwd) return false;
  let rel;
  try { rel = relative(resolve(root), resolve(cwd)); } catch { return false; }
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function disposeObservation(observation) {
  try {
    const dispose = observation?.[Symbol.dispose];
    if (typeof dispose === 'function') dispose.call(observation);
  } catch {
    // The observation lease is advisory for this short read.
  }
}

async function observe(ctx, sessionId) {
  const query = service(ctx, 'sessionQuery');
  if (!query || typeof query.observeSession !== 'function') {
    fail('DSH_SESSION_QUERY_UNAVAILABLE', '当前 DSH profile 没有 sessionQuery 服务，无法校验锚点');
  }
  try {
    return await query.observeSession(sessionId, { projectionMode: 'none' });
  } catch (error) {
    if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      fail('DSH_SESSION_NOT_FOUND', '找不到该 DSH 会话');
    }
    throw error;
  }
}

/**
 * Verify that the anchored session still exists, belongs under the project,
 * and that the recorded event sequence is still the matching tool/call event.
 * This is the host-side check that the offline CLI preview cannot perform.
 */
export async function validateDshAnchorInHost(ctx, anchor, { root, agent } = {}) {
  if (!anchor || typeof anchor.sessionId !== 'string' || !anchor.sessionId) {
    fail('INVALID_INPUT', 'DSH 锚点缺少 session id');
  }
  if (agent?.session?.id !== undefined && agent.session.id !== anchor.sessionId) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '该锚点属于另一个 DSH 会话；请在锚定的源会话中运行分支命令');
  }
  const observation = await observe(ctx, anchor.sessionId);
  try {
    const header = observation.header;
    if (!header || header.id !== anchor.sessionId) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', 'DSH 会话身份与锚点不一致');
    }
    if (!insideProject(root, header.cwd)) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', '锚定的 DSH 会话不在当前项目目录内');
    }
    if (!Number.isSafeInteger(anchor.eventSeq) || anchor.eventSeq < 0 ||
        observation.cursor < anchor.eventSeq) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', 'DSH 会话已没有锚点事件序号');
    }
    const events = await observation.data.readEvents(anchor.eventSeq, anchor.eventSeq + 1);
    const event = events[0];
    if (!event || event.seq !== anchor.eventSeq || event.type !== 'tool/call' ||
        event.data?.callId !== anchor.callId || event.data?.name !== anchor.tool) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', 'DSH 会话锚点事件已变化');
    }
    return {
      ok: true,
      source: observation.source,
      sessionId: anchor.sessionId,
      eventSeq: anchor.eventSeq,
      eventType: event.type,
      tool: anchor.tool,
      callId: anchor.callId,
      cwd: header.cwd,
    };
  } finally {
    disposeObservation(observation);
  }
}

function latestUnfinishedBranch(data, decisionId) {
  for (let index = data.branches.length - 1; index >= 0; index -= 1) {
    const branch = data.branches[index];
    if (branch.decisionId === decisionId && branch.status !== 'failed') return branch;
  }
  return null;
}

function revertTransactionFor(ledger, forkDecisionId) {
  return ledger.transactions.find(tx => tx.action === 'revert' && tx.status === 'committed' &&
    tx.forkId === forkDecisionId) ?? null;
}

function forkInputFromPreview(preview) {
  return {
    decisionId: preview.decisionId,
    forkDecisionId: preview.branch.forkDecisionId,
    parentSessionId: preview.anchor.sessionId,
    parentEventSeq: preview.anchor.eventSeq,
    tool: preview.anchor.tool,
    callId: preview.anchor.callId,
    artifactId: preview.anchor.artifactId,
    planHash: preview.branch.planHash,
    baseRevision: preview.revision,
  };
}

async function claimFork(root, branch) {
  const claim = await transitionDshBranch(root, branch.id, {
    from: ['rolled-back', 'fork-failed'], to: 'forking', patch: { errorCode: null },
  });
  return claim;
}

/**
 * Execute (or resume) a confirmed branch. The caller has already invoked a
 * human-facing DSH command; the core revert is recorded with the dedicated
 * `dsh-command` confirmer.
 */
export async function executeDshBranch(ctx, { root, decisionId, agent } = {}) {
  if (typeof decisionId !== 'string' || !decisionId.trim()) fail('INVALID_INPUT', '需要 decision id');
  const sessionId = agent?.session?.id;
  if (typeof sessionId !== 'string' || !sessionId) fail('INVALID_INPUT', '当前 DSH 会话没有可用身份');
  const controller = service(ctx, 'sessionController');
  if (!controller || typeof controller.fork !== 'function') {
    fail('DSH_SESSION_FORK_UNAVAILABLE', '当前 DSH profile 没有 sessionController，不能在宿主内执行分支');
  }

  let branch = latestUnfinishedBranch(await readDshBranches(root), decisionId);
  if (branch?.status === 'forked') fail('DSH_BRANCH_EXISTS', '该决定已经有完成的 DSH 分支');
  if (branch?.status === 'forking') {
    fail('DSH_BRANCH_AMBIGUOUS', `请检查 DSH 会话列表并用 /agent-beat branch ${decisionId} adopt <childSessionId> 绑定子会话`);
  }
  if (branch && branch.parentSessionId !== sessionId) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '该锚点属于另一个 DSH 会话；请在锚定的源会话中运行分支命令');
  }

  let preview = null;
  let anchor;
  if (!branch) {
    preview = await previewDshBranch(root, { id: decisionId });
    anchor = preview.anchor;
    await validateDshAnchorInHost(ctx, anchor, { root, agent });
    branch = await beginDshBranch(root, forkInputFromPreview(preview));
  } else {
    anchor = {
      sessionId: branch.parentSessionId, eventSeq: branch.parentEventSeq,
      tool: branch.tool, callId: branch.callId, artifactId: branch.artifactId,
    };
  }

  if (branch.status === 'prepared') {
    if (!preview) preview = await previewDshBranch(root, { id: decisionId });
    const samePlan = preview.anchor.sessionId === branch.parentSessionId &&
      preview.anchor.eventSeq === branch.parentEventSeq &&
      preview.anchor.callId === branch.callId && preview.anchor.tool === branch.tool &&
      preview.branch.planHash === branch.planHash && preview.revision === branch.baseRevision;
    if (!samePlan) {
      await transitionDshBranch(root, branch.id, {
        from: 'prepared', to: 'failed', patch: { errorCode: 'PLAN_CHANGED' },
      }).catch(() => {});
      preview = await previewDshBranch(root, { id: decisionId });
      branch = await beginDshBranch(root, forkInputFromPreview(preview));
      anchor = preview.anchor;
    }
    await validateDshAnchorInHost(ctx, anchor, { root, agent });

    let ledger = await readLedger(root);
    let tx = revertTransactionFor(ledger, branch.forkDecisionId);
    if (!tx) {
      try {
        const result = await reviewRevert(root, {
          id: decisionId, fork: true,
          expectedRevision: preview.revision,
          expectedHash: preview.branch.planHash,
        }, async () => true, undefined, 'dsh-command');
        if (result?.applied !== true) fail('DSH_BRANCH_STATE_CONFLICT', '核心回退没有提交');
        tx = result.transaction;
      } catch (error) {
        ledger = await readLedger(root).catch(() => null);
        tx = ledger ? revertTransactionFor(ledger, branch.forkDecisionId) : null;
        if (!tx) {
          await transitionDshBranch(root, branch.id, {
            from: 'prepared', to: 'failed', patch: { errorCode: errorCode(error) },
          }).catch(() => {});
          throw error;
        }
      }
    }
    if (!tx || tx.forkId !== branch.forkDecisionId) {
      fail('DSH_BRANCH_STATE_CONFLICT', '分支日志与核心回退交易不对应');
    }
    const moved = await transitionDshBranch(root, branch.id, {
      from: 'prepared', to: 'rolled-back', patch: { transactionId: tx.id },
    });
    branch = moved.branch;
    if (branch.status === 'failed') fail('DSH_BRANCH_STATE_CONFLICT', '分支操作已失败');
    if (branch.status === 'forked') fail('DSH_BRANCH_EXISTS', '该决定已经有完成的 DSH 分支');
    if (branch.status === 'forking') {
      fail('DSH_BRANCH_AMBIGUOUS', `请检查 DSH 会话列表并用 /agent-beat branch ${decisionId} adopt <childSessionId> 绑定子会话`);
    }
  } else {
    if (branch.status === 'failed') fail('DSH_BRANCH_STATE_CONFLICT', '分支操作已失败');
    if (branch.status === 'forked') fail('DSH_BRANCH_EXISTS', '该决定已经有完成的 DSH 分支');
    await validateDshAnchorInHost(ctx, anchor, { root, agent });
  }

  let ledger = await readLedger(root);
  const transaction = revertTransactionFor(ledger, branch.forkDecisionId);
  if (!transaction) fail('DSH_BRANCH_STATE_CONFLICT', '文件回退尚未完成，不能创建分支会话');
  // The fork decision was created by this anchored source event; remember its
  // host origin even though no beat_plan/beat_next tool call produced it.
  await recordDshCreationAnchor(root, {
    decisionId: branch.forkDecisionId,
    sessionId: branch.parentSessionId,
    eventSeq: branch.parentEventSeq,
    tool: branch.tool,
    callId: branch.callId,
  });

  let claimed;
  try {
    claimed = await claimFork(root, branch);
  } catch (error) {
    throw error;
  }
  branch = claimed.branch;
  if (!claimed.updated) {
    if (branch.status === 'forked') fail('DSH_BRANCH_EXISTS', '该决定已经有完成的 DSH 分支');
    if (branch.status === 'forking') {
      fail('DSH_BRANCH_AMBIGUOUS', `上一次分叉结果不确定；请检查 DSH 会话列表并用 /agent-beat branch ${decisionId} adopt <childSessionId>`);
    }
    fail('DSH_BRANCH_STATE_CONFLICT', '无法取得分支执行权');
  }

  let childSessionId;
  try {
    const value = await controller.fork({
      sessionId: branch.parentSessionId,
      atSeq: branch.parentEventSeq,
    });
    childSessionId = value?.sessionId;
    if (typeof childSessionId !== 'string' || !childSessionId) {
      fail('DSH_BRANCH_FORK_FAILED', 'sessionController 没有返回子会话 id');
    }
  } catch (error) {
    const code = errorCode(error);
    await transitionDshBranch(root, branch.id, {
      from: 'forking', to: 'fork-failed', patch: { errorCode: code },
    }).catch(() => {});
    fail('DSH_BRANCH_FORK_FAILED',
      `文件已回退，但 DSH 会话分叉失败（${code}）。在源会话重新运行 /agent-beat branch ${decisionId} confirm 可仅重试分叉，或用 adopt 绑定已创建的子会话。`);
  }

  let childInheritedEventCount = null;
  try {
    const observation = await observe(ctx, childSessionId);
    try { childInheritedEventCount = observation.inheritedEventCount; } finally { disposeObservation(observation); }
  } catch {
    // The child was created; an observational failure must not hide that.
  }
  const done = await transitionDshBranch(root, branch.id, {
    from: 'forking', to: 'forked', patch: {
      childSessionId, childInheritedEventCount:
        Number.isSafeInteger(childInheritedEventCount) ? childInheritedEventCount : null,
    },
  });
  branch = done.branch;
  if (!done.updated && branch.status !== 'forked') {
    fail('DSH_BRANCH_STATE_CONFLICT', 'DSH 已创建子会话，但分支日志状态不一致');
  }
  return {
    ok: true,
    branch,
    decisionId,
    forkDecisionId: branch.forkDecisionId,
    transactionId: transaction.id,
    parentSessionId: branch.parentSessionId,
    parentEventSeq: branch.parentEventSeq,
    childSessionId: branch.childSessionId,
  };
}

/**
 * Attach an already-created child session after an uncertain/failed fork.
 * The child must be seeded, carry the expected inherited prefix length and cwd,
 * and still contain the matching tool/call event at the anchor sequence.
 */
export async function adoptDshBranch(ctx, { root, decisionId, childSessionId, agent } = {}) {
  if (typeof childSessionId !== 'string' || !childSessionId.trim()) {
    fail('INVALID_INPUT', '需要 child session id');
  }
  const sessionId = agent?.session?.id;
  const branch = latestUnfinishedBranch(await readDshBranches(root), decisionId);
  if (!branch) fail('DSH_BRANCH_NOT_FOUND', '没有可认领的 DSH 分支操作');
  if (branch.parentSessionId !== sessionId) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '请在锚定的源会话中认领分支');
  }
  if (branch.status === 'forked') {
    if (branch.childSessionId === childSessionId) {
      return { ok: true, branch, already: true };
    }
    fail('DSH_BRANCH_EXISTS', '该决定已经绑定另一个子会话');
  }
  if (!['forking', 'fork-failed'].includes(branch.status)) {
    fail('DSH_BRANCH_STATE_CONFLICT', '当前分支状态不能认领子会话');
  }

  const parentObservation = await observe(ctx, branch.parentSessionId);
  let parentCwd;
  try {
    parentCwd = parentObservation.header.cwd;
  } finally {
    disposeObservation(parentObservation);
  }
  const childObservation = await observe(ctx, childSessionId);
  let inheritedEventCount;
  try {
    const header = childObservation.header;
    if (header.id !== childSessionId || header.isSeeded !== true ||
        header.cwd !== parentCwd) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', '子会话不是该源会话/目录的 fork');
    }
    inheritedEventCount = childObservation.inheritedEventCount;
    if (!Number.isSafeInteger(inheritedEventCount) || inheritedEventCount !== branch.parentEventSeq + 1) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', '子会话的继承前缀长度与锚点边界不一致');
    }
    const events = await childObservation.data.readEvents(branch.parentEventSeq, branch.parentEventSeq + 1);
    const event = events[0];
    if (!event || event.seq !== branch.parentEventSeq || event.type !== 'tool/call' ||
        event.data?.callId !== branch.callId || event.data?.name !== branch.tool) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', '子会话继承前缀不包含匹配的 tool/call 事件');
    }
  } finally {
    disposeObservation(childObservation);
  }

  const registry = service(ctx, 'workspaceRegistry');
  if (registry && typeof registry.list === 'function') {
    const workspaces = registry.list();
    const already = workspaces.find(workspace => workspace.sessionIds.includes(childSessionId));
    if (!already) {
      const parentWorkspace = workspaces.find(workspace => workspace.sessionIds.includes(branch.parentSessionId));
      if (parentWorkspace && typeof parentWorkspace.attachSession === 'function') {
        await parentWorkspace.attachSession(childSessionId);
      }
    }
  }

  const moved = await transitionDshBranch(root, branch.id, {
    from: ['forking', 'fork-failed'], to: 'forked', patch: {
      childSessionId, childInheritedEventCount: inheritedEventCount, errorCode: null,
    },
  });
  if (!moved.updated && moved.branch.status !== 'forked') {
    fail('DSH_BRANCH_STATE_CONFLICT', '无法认领该子会话');
  }
  return { ok: true, branch: moved.branch, decisionId, childSessionId, already: false };
}
