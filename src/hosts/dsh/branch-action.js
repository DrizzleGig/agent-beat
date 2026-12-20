// DSH branch execution: validate the host anchor, commit the core file revert
// (which creates a fork decision), then ask DSH's sessionController to create
// the child conversation. The external fork is recorded in a host journal so a
// failed or uncertain result can be retried or adopted without repeating the
// file rollback.
import { isAbsolute, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { realpath } from 'node:fs/promises';
import { activeRevert, committedRevert } from '../revert-link.js';
import { matchesAnchorEvent, publicText } from './observation.js';
import { fail } from '../../core/errors.js';
import { readLedger } from '../../core/ledger.js';
import { reviewRevert } from '../../core/rollback.js';
import { anchorForPreview, branchStamp, previewDshBranch, readDshAnchors, recordDshCreationAnchor } from './anchors.js';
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

async function insideProject(root, cwd) {
  if (typeof root !== 'string' || !isAbsolute(root) || typeof cwd !== 'string' || !isAbsolute(cwd)) return false;
  try {
    const rel = relative(await realpath(root), await realpath(cwd));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  } catch { return false; }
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

// A restarted DSH can display a stored session without a running agent.
// Use only the host's own session and workspace data, never a client path.
export async function storedWorkbenchSession(ctx, sessionId, projectForAgent) {
  const registry = service(ctx, 'workspaceRegistry');
  if (typeof registry?.list !== 'function' || typeof sessionId !== 'string' || !sessionId ||
      sessionId.length > 300 || /[\s\x00-\x1f\x7f]/.test(sessionId)) return null;
  const spaces = (await registry.list()).filter(s => s.sessionIds.includes(sessionId));
  if (spaces.length !== 1) return null;
  let lease;
  try {
    lease = await observe(ctx, sessionId);
    const header = lease.header;
    if (header?.id !== sessionId || header.parentSession != null || ['subagent', 'side'].includes(header.origin) ||
        !await insideProject(spaces[0].path, header.cwd)) return null;
    const agent = { session: { id: sessionId, header: { id: sessionId, cwd: header.cwd } } };
    const project = projectForAgent(agent);
    if (!await insideProject(project?.root, header.cwd)) return null;
    return { agent, project };
  } catch (error) {
    if (['DSH_SESSION_NOT_FOUND', 'DSH_SESSION_QUERY_UNAVAILABLE'].includes(error.code)) return null;
    throw error;
  } finally {
    disposeObservation(lease);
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
    if (!await insideProject(root, header.cwd) || (agent?.session?.header?.cwd &&
        relative(agent.session.header.cwd, header.cwd) !== '')) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', '锚定的 DSH 会话不在当前项目目录内');
    }
    if (!Number.isSafeInteger(anchor.eventSeq) || anchor.eventSeq < 0 ||
        !Number.isSafeInteger(observation.cursor) || observation.cursor < anchor.eventSeq) {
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

// Only errors thrown by the DSH controller before it starts creating the
// child are known failures. A transport error can hide a successful fork.
const rejected = new Set(['session/fork-unavailable', 'session/not-found', 'session/migration-required']);

export function recoveryAction(branch) {
  if (branch.status === 'forked') return 'done';
  if (['prepared', 'rolled-back'].includes(branch.status)) return 'resume';
  if (branch.status === 'fork-failed' && rejected.has(branch.errorCode)) return 'retry';
  return 'adopt';
}

function sourceAnchor(branch) {
  return { sessionId: branch.parentSessionId, eventSeq: branch.parentEventSeq,
    tool: branch.tool, callId: branch.callId, artifactId: branch.artifactId, promptHash: branch.promptHash };
}

async function checkOrigin(root, branch, ledger) {
  const anchors = await readDshAnchors(root, { ledger });
  const artifact = ledger.artifacts.find(a => a.decisionId === branch.decisionId && a.status !== 'aborted');
  const expected = anchorForPreview(anchors, branch.decisionId, artifact);
  if (branchStamp(branch.planHash, expected) !== branchStamp(branch.planHash, sourceAnchor(branch))) {
    fail('DSH_ANCHOR_STALE', '原决定的会话或边界与分支日志不一致');
  }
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
  if (branch && branch.parentSessionId !== sessionId) fail('DSH_ANCHOR_SESSION_MISMATCH', '必须在锚定的源会话中恢复');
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
  if (branch?.status === 'fork-failed' && (retryId !== branch.id || recoveryAction(branch) !== 'retry')) {
    fail('DSH_BRANCH_AMBIGUOUS', '先核对是否已有子会话，不能自动重试',
      { branchId: branch.id, retryable: recoveryAction(branch) === 'retry' });
  }
  if (!branch) {
    if (resume || retryId) fail('DSH_BRANCH_NOT_FOUND', '没有等待恢复的分支');
    const preview = await previewDshBranch(root, { id: decisionId });
    if (confirmation !== preview.confirmation) fail('PLAN_CHANGED', '必须确认当前预览');
    await validateDshAnchorInHost(ctx, preview.anchor, { root, agent });
    branch = await beginDshBranch(root, forkInputFromPreview(preview));
  }
  const anchor = sourceAnchor(branch);
  await checkOrigin(root, branch, await readLedger(root));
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
  const transaction = activeRevert(ledger, branch);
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
  } catch (error) {
    const certain = rejected.has(error?.code);
    await transitionDshBranch(root, branch.id, {
      from: 'forking', to: certain ? 'fork-failed' : 'forking',
      patch: { errorCode: certain ? error.code : 'UNCONFIRMED' },
    }).catch(() => {});
    fail(certain ? 'DSH_BRANCH_FORK_FAILED' : 'DSH_BRANCH_AMBIGUOUS', '文件已回退，请核对子会话',
      { branchId: branch.id, retryable: certain });
  }
  // A returned id is a candidate. Use the same validation as explicit adoption.
  try {
    branch = (await finishFork(ctx, root, branch, childSessionId)).branch;
  } catch {
    fail('DSH_BRANCH_AMBIGUOUS', '尚未核实子会话，请在源会话中认领', { branchId: branch.id });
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
  if (!['forking', 'fork-failed', 'forked'].includes(branch.status)) {
    fail('DSH_BRANCH_STATE_CONFLICT', '当前分支状态不能认领子会话');
  }
  if (branch.status === 'forked' && branch.childSessionId !== childSessionId) {
    fail('DSH_BRANCH_EXISTS', '该决定已经绑定另一个子会话');
  }
  const result = await finishFork(ctx, root, branch, childSessionId);
  return { ok: true, ...result, decisionId, childSessionId };
}

async function finishFork(ctx, root, branch, childSessionId) {
  const count = await validateDshChild(ctx, branch, childSessionId, root, { attach: branch.status !== 'forked' });
  if (branch.status === 'forked') return { branch, already: true };
  const moved = await transitionDshBranch(root, branch.id, {
    from: branch.status, expectedUpdatedAt: branch.updatedAt, to: 'forked',
    patch: { childSessionId, childInheritedEventCount: count, errorCode: null },
  });
  if (!moved.updated && (moved.branch.status !== 'forked' || moved.branch.childSessionId !== childSessionId)) {
    fail('DSH_BRANCH_STATE_CONFLICT', '另一个分支操作已改变日志，请刷新');
  }
  return { branch: moved.branch, already: !moved.updated };
}

async function checkWorkspace(ctx, branch, childId, attach) {
  const registry = service(ctx, 'workspaceRegistry');
  if (typeof registry?.list !== 'function') return;
  const spaces = await registry.list();
  const parents = spaces.filter(s => s.sessionIds.includes(branch.parentSessionId));
  const children = spaces.filter(s => s.sessionIds.includes(childId));
  if (parents.length !== 1 || children.some(s => s !== parents[0])) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '子会话与源会话的工作区不一致');
  }
  if (children.length) return;
  if (!attach || typeof parents[0].attachSession !== 'function') {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '未确认子会话所在的工作区');
  }
  await parents[0].attachSession(childId);
  await checkWorkspace(ctx, branch, childId, false);
}

export async function validateDshChild(ctx, branch, childSessionId, root, { attach = false } = {}) {
  if (typeof childSessionId !== 'string' || !childSessionId.trim() || childSessionId.length > 300 ||
      /[\s\x00-\x1f\x7f]/.test(childSessionId) || childSessionId === branch.parentSessionId ||
      (branch.childSessionId && branch.childSessionId !== childSessionId)) {
    fail('DSH_ANCHOR_SESSION_MISMATCH', '子会话不可用');
  }
  const ledger = await readLedger(root);
  if (!branch.transactionId || !activeRevert(ledger, branch)) {
    fail('DSH_BRANCH_STATE_CONFLICT', '文件事务或改选节点已变化');
  }
  await checkOrigin(root, branch, ledger);
  const { branches } = await readDshBranches(root, { ledger });
  if (branches.some(b => b.id !== branch.id && b.childSessionId === childSessionId)) {
    fail('DSH_BRANCH_EXISTS', '该子会话已经被其他分支使用');
  }
  const source = await observe(ctx, branch.parentSessionId);
  let child;
  const count = branch.parentEventSeq + 1;
  try {
    child = await observe(ctx, childSessionId);
    const header = child.header;
    if (source.header?.id !== branch.parentSessionId || !await insideProject(root, source.header.cwd) ||
        header?.id !== childSessionId || header.isSeeded !== true || header.cwd !== source.header.cwd ||
        header.parentSession != null || ['subagent', 'side'].includes(header.origin)) {
      fail('DSH_ANCHOR_SESSION_MISMATCH', '请核对子会话身份、类型与工作目录');
    }
    if (child.inheritedEventCount !== count || ![source, child].every(o => Number.isSafeInteger(o.cursor) && o.cursor >= count - 1)) {
      fail('DSH_ANCHOR_EVENT_MISMATCH', '子会话的继承前缀长度与锚点边界不一致');
    }
    // Ordinary DSH forks have no parentSession. Check every inherited event
    // in bounded pages, including the source event, without logging its body.
    for (let start = 0; start < count; start += 64) {
      const end = Math.min(start + 64, count);
      const [a, b] = await Promise.all([source, child].map(o => o.data.readEvents(start, end)));
      if (a.length !== end - start || b.length !== a.length ||
          a.some((event, i) => event.seq !== start + i || b[i]?.seq !== event.seq ||
            event.type !== b[i].type || !isDeepStrictEqual(event.data, b[i].data)) ||
          (end === count && !matchesAnchorEvent(a.at(-1), sourceAnchor(branch)))) {
        fail('DSH_ANCHOR_EVENT_MISMATCH', '源会话与继承事件不一致');
      }
    }
  } finally {
    disposeObservation(child);
    disposeObservation(source);
  }
  await checkWorkspace(ctx, branch, childSessionId, attach);
  return count;
}
