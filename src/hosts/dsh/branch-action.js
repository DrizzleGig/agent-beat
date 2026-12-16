// DSH branch execution: validate the host anchor, commit the core file revert
// (which creates a fork decision), then ask DSH's sessionController to create
// the child conversation. The external fork is recorded in a host journal so a
// failed or uncertain result can be retried or adopted without repeating the
// file rollback.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { matchesAnchorEvent, publicText } from './observation.js';
import { fail } from '../../core/errors.js';
import { readLedger } from '../../core/ledger.js';
import { reviewRevert } from '../../core/rollback.js';
import { branchStamp, previewDshBranch, recordDshCreationAnchor } from './anchors.js';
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
    if (!matchesAnchorEvent(event, anchor)) {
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

// Read only published text. DSH also stores runtime context in user/message
// and tool calls, thinking and usage metadata in assistant/message.
export async function publicConversation(ctx, anchor, options) {
  await validateDshAnchorInHost(ctx, anchor, options);
  const lease = await observe(ctx, anchor.sessionId);
  try {
    const events = await lease.data.readEvents(Math.max(0, anchor.eventSeq - 64), anchor.eventSeq + 1);
    const result = [];
    for (const event of events) {
      if (event.seq > anchor.eventSeq) continue;
      const user = event.type === 'user/message';
      if (!user && event.type !== 'assistant/message') continue;
      const text = publicText(event).slice(0, 1200);
      if (text) result.push({ seq: event.seq, role: user ? 'user' : 'assistant', text });
    }
    return result.slice(-6);
  } finally {
    disposeObservation(lease);
  }
}

function latestUnfinishedBranch(data, decisionId) {
  for (let index = data.branches.length - 1; index >= 0; index -= 1) {
    const branch = data.branches[index];
    if (branch.decisionId === decisionId && branch.status !== 'failed') return branch;
  }
  return null;
}

function committedRevert(ledger, branch) {
  return ledger.transactions.find(tx => tx.action === 'revert' && tx.status === 'committed' &&
    tx.forkId === branch.forkDecisionId && tx.planHash === branch.planHash &&
    tx.decisionIds.at(-1) === branch.decisionId && tx.revision === branch.baseRevision + 1 &&
    (!branch.transactionId || tx.id === branch.transactionId)) ?? null;
}

function forkInputFromPreview(preview) {
  return {
    decisionId: preview.decisionId,
    forkDecisionId: preview.branch.forkDecisionId,
    parentSessionId: preview.anchor.sessionId,
    parentEventSeq: preview.anchor.eventSeq,
    ...(preview.anchor.promptHash ? { promptHash: preview.anchor.promptHash } : {}),
    tool: preview.anchor.tool,
    callId: preview.anchor.callId,
    artifactId: preview.anchor.artifactId,
    planHash: preview.branch.planHash,
    baseRevision: preview.revision,
  };
}

async function claimFork(root, branch) {
  const claim = await transitionDshBranch(root, branch.id, {
    from: branch.status, expectedUpdatedAt: branch.updatedAt, to: 'forking', patch: { errorCode: null },
  });
  return claim;
}

/**
 * Execute (or resume) a confirmed branch. The caller has already invoked a
 * human-facing DSH command; the core revert is recorded with the dedicated
 * `dsh-command` confirmer.
 */
export async function executeDshBranch(ctx, { root, decisionId, agent, confirmation,
  resume = false, retryId, confirmedBy = 'dsh-command' } = {}) {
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
  if (branch?.status === 'prepared' && !resume && !retryId) {
    const current = await readLedger(root);
    if (current.revision !== branch.baseRevision && !committedRevert(current, branch)) {
      // A crash before the commit must not pin an obsolete plan forever.
      const next = await previewDshBranch(root, { id: decisionId });
      if (confirmation !== next.confirmation) fail('PLAN_CHANGED', '请确认最新预览');
      await validateDshAnchorInHost(ctx, next.anchor, { root, agent });
      const retired = await transitionDshBranch(root, branch.id, {
        from: 'prepared', to: 'failed', patch: { errorCode: 'PLAN_CHANGED' },
      });
      if (!retired.updated) fail('DSH_BRANCH_STATE_CONFLICT', '分支状态已变化');
      branch = null;
    }
  }
  if (branch && branch.parentSessionId !== sessionId) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '该锚点属于另一个 DSH 会话；请在锚定的源会话中运行分支命令');
  }

  if (branch?.status === 'fork-failed' && retryId !== branch.id) {
    fail('DSH_BRANCH_AMBIGUOUS', '先核对是否已有子会话，不能自动重试', { branchId: branch.id });
  }
  let anchor;
  if (!branch) {
    if (resume || retryId) fail('DSH_BRANCH_NOT_FOUND', '没有等待恢复的分支');
    const preview = await previewDshBranch(root, { id: decisionId });
    if (confirmation !== preview.confirmation) fail('PLAN_CHANGED', '必须确认当前预览');
    await validateDshAnchorInHost(ctx, preview.anchor, { root, agent });
    branch = await beginDshBranch(root, forkInputFromPreview(preview));
  }
  anchor = { sessionId: branch.parentSessionId, eventSeq: branch.parentEventSeq,
    tool: branch.tool, callId: branch.callId, artifactId: branch.artifactId, promptHash: branch.promptHash };
  if (branch.parentSessionId !== sessionId) fail('DSH_ANCHOR_SESSION_MISMATCH', '必须在源会话执行');
  if (!resume && confirmation !== branchStamp(branch.planHash, anchor)) fail('PLAN_CHANGED', '分支确认已变化');
  if (retryId && (retryId !== branch.id || branch.status !== 'fork-failed')) {
    fail('DSH_BRANCH_STATE_CONFLICT', '重试编号失效');
  }
  await validateDshAnchorInHost(ctx, anchor, { root, agent });
  if (branch.status === 'prepared') {
    // Reconcile the durable core commit BEFORE looking up an artifact that is
    // necessarily retired after a successful revert.
    let tx = committedRevert(await readLedger(root), branch);
    if (!tx) {
      if (resume) fail('DSH_BRANCH_STATE_CONFLICT', '文件尚未回退，请重新预览并确认');
      try {
        const result = await reviewRevert(root, {
          id: decisionId, fork: true, expectedRevision: branch.baseRevision, expectedHash: branch.planHash,
        }, async () => true, undefined, confirmedBy);
        tx = result.transaction;
      } catch (error) {
        const latest = await readLedger(root);
        tx = committedRevert(latest, branch);
        if (!tx) {
          if (latest.revision !== branch.baseRevision || error.code === 'PLAN_CHANGED') {
            await transitionDshBranch(root, branch.id, {
              from: 'prepared', to: 'failed', patch: { errorCode: errorCode(error) },
            });
          }
          throw error;
        }
      }
    }
    if (!tx) fail('DSH_BRANCH_STATE_CONFLICT', '没有匹配的回退交易');
    branch = (await transitionDshBranch(root, branch.id, {
      from: 'prepared', to: 'rolled-back', patch: { transactionId: tx.id },
    })).branch;
  }
  if (branch.status !== 'rolled-back' && !(branch.status === 'fork-failed' && retryId === branch.id)) {
    fail('DSH_BRANCH_AMBIGUOUS', '请检查是否已有子会话');
  }
  const ledger = await readLedger(root);
  const transaction = committedRevert(ledger, branch);
  if (!transaction) fail('DSH_BRANCH_STATE_CONFLICT', '文件回退尚未完成，不能创建分支会话');
  // The fork decision was created by this anchored source event; remember its
  // host origin even though no beat_plan/beat_next tool call produced it.
  await recordDshCreationAnchor(root, {
    decisionId: branch.forkDecisionId,
    sessionId: branch.parentSessionId,
    eventSeq: branch.parentEventSeq,
    ...(branch.promptHash ? { promptHash: branch.promptHash } : {}),
    tool: branch.tool,
    callId: branch.callId,
  });

  const claimed = await claimFork(root, branch);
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
    fail('DSH_BRANCH_FORK_FAILED', '文件已回退，分叉结果待核对', { branchId: branch.id });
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
 * and still contain the matching public prompt or tool event at the anchor sequence.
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

  const inheritedEventCount = await validateDshChild(ctx, branch, childSessionId, root);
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

export async function validateDshChild(ctx, branch, childSessionId, root) {
  if (!childSessionId || childSessionId === branch.parentSessionId) fail('DSH_ANCHOR_SESSION_MISMATCH', '子会话不可用');
  const parentObservation = await observe(ctx, branch.parentSessionId);
  let parentCwd;
  try {
    parentCwd = parentObservation.header.cwd;
    if (parentObservation.header.id !== branch.parentSessionId || !insideProject(root, parentCwd)) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', '源会话项目已变化');
    }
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
    if (!matchesAnchorEvent(event, { ...branch, eventSeq: branch.parentEventSeq })) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', '子会话未继承已验证的对话边界');
    }
  } finally {
    disposeObservation(childObservation);
  }

  return inheritedEventCount;
}
