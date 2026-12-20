// Host-owned DSH session anchors and read-only branch preview. An anchor
// associates one agent-beat decision with the DSH session, tool call and event
// sequence that recorded its file write. Anchors live beside the ledger under
// .agent-beat/host/dsh/anchors.json; core stays host-agnostic.
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireLock } from '../../core/lock.js';
import { fail } from '../../core/errors.js';
import { nowIso } from '../../core/ids.js';
import { ledgerDir, readLedger } from '../../core/ledger.js';
import { previewRevert } from '../../core/rollback.js';
import { isPlainObject } from '../../core/schema.js';
import { readPrivateJson, writePrivateJsonAtomic } from '../private-json-store.js';

export const DSH_ANCHOR_SCHEMA_VERSION = 1;
const ANCHOR_FILE = 'anchors.json';
const ANCHOR_SEGMENTS = Object.freeze(['.agent-beat', 'host', 'dsh']);
const TOOL_CALL_EVENT = 'tool/call';
const FILE_KEYS = ['schemaVersion', 'projectId', 'updatedAt', 'anchors'];
const ANCHOR_KEYS = [
  'decisionId', 'sessionId', 'eventSeq', 'eventType', 'tool', 'callId', 'artifactId', 'recordedAt',
];
const CREATION_ANCHOR_KEYS = [
  'decisionId', 'sessionId', 'eventSeq', 'eventType', 'tool', 'callId', 'recordedAt',
];
const LEASE_KEYS = [
  'operationId', 'ownerId', 'pid', 'hostname', 'claimedAt', 'expiresAt',
];
export const DSH_ARTIFACT_LEASE_MS = 5 * 60_000;
const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function dshAnchorPath(root) {
  return join(ledgerDir(root), 'host', 'dsh', ANCHOR_FILE);
}

function corrupt(reason) {
  fail('DSH_ANCHOR_CORRUPT', 'DSH 会话锚点文件无效或已损坏', { reason });
}

function validTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function text(value, field, max = 300) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value !== value.trim() ||
      /[\x00-\x1f\x7f]/.test(value)) corrupt(`${field} 非法`);
  return value;
}

function validateAnchor(value, projectId) {
  if (!isPlainObject(value)) corrupt('anchor 必须是对象');
  if (Object.keys(value).some(key => !ANCHOR_KEYS.includes(key)) ||
      ANCHOR_KEYS.some(key => !Object.hasOwn(value, key))) corrupt('anchor 字段集合非法');
  text(value.decisionId, 'decisionId', 80);
  text(value.sessionId, 'sessionId', 300);
  if (!Number.isSafeInteger(value.eventSeq) || value.eventSeq < 0) corrupt('eventSeq 非法');
  if (value.eventType !== TOOL_CALL_EVENT) corrupt('eventType 非法');
  text(value.tool, 'tool', 100);
  text(value.callId, 'callId', 300);
  text(value.artifactId, 'artifactId', 200);
  if (!validTime(value.recordedAt)) corrupt('recordedAt 非法');
  if (projectId !== undefined) text(projectId, 'projectId', 200);
  return { ...value };
}

function validateCreationAnchor(value, projectId) {
  if (!isPlainObject(value)) corrupt('creationAnchor 必须是对象');
  if (Object.keys(value).some(key => !CREATION_ANCHOR_KEYS.includes(key) && key !== 'promptHash') ||
      CREATION_ANCHOR_KEYS.some(key => !Object.hasOwn(value, key))) {
    corrupt('creationAnchor 字段集合非法');
  }
  text(value.decisionId, 'decisionId', 80);
  text(value.sessionId, 'sessionId', 300);
  if (!Number.isSafeInteger(value.eventSeq) || value.eventSeq < 0) corrupt('eventSeq 非法');
  if (value.eventType === 'user/message') {
    if (value.tool !== null || value.callId !== null || typeof value.promptHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.promptHash)) corrupt('用户消息锚点非法');
  } else {
    if (value.eventType !== TOOL_CALL_EVENT || Object.hasOwn(value, 'promptHash')) corrupt('eventType 非法');
    text(value.tool, 'tool', 100);
    text(value.callId, 'callId', 300);
  }
  if (!validTime(value.recordedAt)) corrupt('recordedAt 非法');
  if (projectId !== undefined) text(projectId, 'projectId', 200);
  return { ...value };
}

function validateLease(value) {
  if (!isPlainObject(value)) corrupt('lease 必须是对象');
  if (Object.keys(value).some(key => !LEASE_KEYS.includes(key)) ||
      LEASE_KEYS.some(key => !Object.hasOwn(value, key))) corrupt('lease 字段集合非法');
  text(value.operationId, 'operationId', 80);
  if (!OPERATION_ID.test(value.operationId)) corrupt('operationId 非法');
  text(value.ownerId, 'ownerId', 80);
  if (!Number.isSafeInteger(value.pid) || value.pid <= 0) corrupt('pid 非法');
  text(value.hostname, 'hostname', 255);
  if (!validTime(value.claimedAt) || !validTime(value.expiresAt)) corrupt('lease 时间非法');
  return { ...value };
}

function validateFile(data, ledger) {
  if (!isPlainObject(data)) corrupt('根必须是对象');
  if (Object.keys(data).some(key => ![...FILE_KEYS, 'creationAnchors', 'leases'].includes(key)) ||
      FILE_KEYS.some(key => !Object.hasOwn(data, key))) corrupt('根字段集合非法');
  if (data.schemaVersion !== DSH_ANCHOR_SCHEMA_VERSION) corrupt('schemaVersion 不受支持');
  text(data.projectId, 'projectId', 200);
  if (data.projectId !== ledger.project.id) corrupt('projectId 与当前账本不一致');
  if (data.updatedAt !== null && !validTime(data.updatedAt)) corrupt('updatedAt 非法');
  if (!Array.isArray(data.anchors) || data.anchors.length > 10000) corrupt('anchors 必须是有限数组');
  data.anchors = data.anchors.map(anchor => {
    validateAnchor(anchor, data.projectId);
    return { ...anchor };
  });
  if (data.creationAnchors === undefined) data.creationAnchors = [];
  if (!Array.isArray(data.creationAnchors) || data.creationAnchors.length > 10000) {
    corrupt('creationAnchors 必须是有限数组');
  }
  data.creationAnchors = data.creationAnchors.map(anchor => {
    validateCreationAnchor(anchor, data.projectId);
    return { ...anchor };
  });
  if (data.leases === undefined) data.leases = [];
  if (!Array.isArray(data.leases) || data.leases.length > 10000) {
    corrupt('leases 必须是有限数组');
  }
  data.leases = data.leases.map(validateLease);
  return data;
}

function emptyFile(ledger) {
  return {
    schemaVersion: DSH_ANCHOR_SCHEMA_VERSION,
    projectId: ledger.project.id,
    updatedAt: null,
    anchors: [],
    creationAnchors: [],
    leases: [],
  };
}

async function loadFile(root, ledger) {
  const result = await readPrivateJson(root, {
    segments: ANCHOR_SEGMENTS,
    filename: ANCHOR_FILE,
    label: 'DSH 锚点',
    code: 'DSH_ANCHOR_CORRUPT',
  });
  return result.found ? validateFile(result.data, ledger) : emptyFile(ledger);
}

/**
 * Read and validate host-owned anchors for a verified ledger.
 * A missing file is an empty mapping, not a corrupt one.
 */
export async function readDshAnchors(root, { ledger } = {}) {
  const current = ledger ?? await readLedger(root);
  return loadFile(resolve(root), current);
}

function validInputAnchor(input, ledger) {
  if (!isPlainObject(input)) fail('INVALID_INPUT', 'DSH 锚点必须是对象');
  const allowed = new Set(ANCHOR_KEYS);
  if (Object.keys(input).some(key => !allowed.has(key))) fail('INVALID_INPUT', 'DSH 锚点字段非法');
  const anchor = {
    decisionId: input.decisionId,
    sessionId: input.sessionId,
    eventSeq: input.eventSeq,
    eventType: TOOL_CALL_EVENT,
    tool: input.tool,
    callId: input.callId,
    artifactId: input.artifactId,
    recordedAt: input.recordedAt ?? nowIso(),
  };
  try {
    validateAnchor(anchor, ledger.project.id);
  } catch (error) {
    if (error?.code === 'DSH_ANCHOR_CORRUPT') fail('INVALID_INPUT', 'DSH 锚点字段非法');
    throw error;
  }
  const decision = ledger.decisions.find(item => item.id === anchor.decisionId);
  if (!decision) fail('INVALID_INPUT', 'DSH 锚点引用了不存在的决定');
  const artifact = ledger.artifacts.find(item => item.id === anchor.artifactId);
  if (!artifact || artifact.decisionId !== anchor.decisionId) {
    fail('INVALID_INPUT', 'DSH 锚点必须引用该决定已登记的产物');
  }
  if (artifact.status !== 'recorded') {
    fail('INVALID_INPUT', 'DSH 锚点只能记录在已登记产物之后');
  }
  return anchor;
}

function validInputCreationAnchor(input, ledger) {
  if (!isPlainObject(input)) fail('INVALID_INPUT', 'DSH 创建锚点必须是对象');
  const allowed = new Set([...CREATION_ANCHOR_KEYS, 'promptHash']);
  if (Object.keys(input).some(key => !allowed.has(key))) fail('INVALID_INPUT', 'DSH 创建锚点字段非法');
  const anchor = {
    decisionId: input.decisionId,
    sessionId: input.sessionId,
    eventSeq: input.eventSeq,
    eventType: input.promptHash === undefined ? TOOL_CALL_EVENT : 'user/message',
    ...(input.promptHash === undefined ? {} : { promptHash: input.promptHash }),
    tool: input.tool,
    callId: input.callId,
    recordedAt: input.recordedAt ?? nowIso(),
  };
  try {
    validateCreationAnchor(anchor, ledger.project.id);
  } catch (error) {
    if (error?.code === 'DSH_ANCHOR_CORRUPT') fail('INVALID_INPUT', 'DSH 创建锚点字段非法');
    throw error;
  }
  const decision = ledger.decisions.find(item => item.id === anchor.decisionId);
  if (!decision) fail('INVALID_INPUT', 'DSH 创建锚点引用了不存在的决定');
  return anchor;
}

async function writeFileAtomic(root, data, lock) {
  await writePrivateJsonAtomic(root, {
    segments: ANCHOR_SEGMENTS,
    filename: ANCHOR_FILE,
    data,
    lock,
    label: 'DSH 锚点',
  });
}

/**
 * Record (or idempotently refresh) one anchor for a recorded DSH write.
 * The caller must only invoke this after the artifact recorded successfully.
 */
export async function recordDshAnchor(root, input) {
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const anchor = validInputAnchor(input, ledger);
    const data = await loadFile(absolute, ledger);
    const matching = data.anchors.filter(item =>
      item.decisionId === anchor.decisionId && item.artifactId === anchor.artifactId);
    if (matching.length > 1) fail('DSH_ANCHOR_CONFLICT', '同一产物匹配到多个 DSH 会话锚点');
    if (matching.length === 1) {
      const current = matching[0];
      if (current.sessionId === anchor.sessionId && current.eventSeq === anchor.eventSeq &&
          current.callId === anchor.callId && current.tool === anchor.tool && current.promptHash === anchor.promptHash) {
        return current;
      }
      fail('DSH_ANCHOR_CONFLICT', '同一产物已有不同的 DSH 会话锚点，拒绝覆盖');
    } else {
      data.anchors.push(anchor);
    }
    data.updatedAt = nowIso();
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return anchor;
  } finally {
    await lock.release();
  }
}

/**
 * Record the DSH session/tool call that created a decision through the
 * agent-beat MCP beat_plan tool, or the first beat_next call that presented a
 * decision created elsewhere. This is a separate mapping from the
 * artifact-write anchor: the decision may still be proposed (or auto-committed
 * under a grant) and have no snapshot/artifact yet. A decision gets at most one
 * origin anchor; a different call cannot rebind it, so an existing beat_plan
 * creation anchor wins over a later beat_next ask.
 */
export async function recordDshCreationAnchor(root, input, { expectedProjectId } = {}) {
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    if (expectedProjectId && ledger.project.id !== expectedProjectId) fail('PROJECT_CHANGED', '项目已变化');
    const anchor = validInputCreationAnchor(input, ledger);
    const data = await loadFile(absolute, ledger);
    const matching = data.creationAnchors.filter(item => item.decisionId === anchor.decisionId);
    if (matching.length > 1) fail('DSH_ANCHOR_CONFLICT', '同一决定匹配到多个 DSH 创建锚点');
    if (matching.length === 1) {
      const current = matching[0];
      if (current.sessionId === anchor.sessionId && current.eventSeq === anchor.eventSeq &&
          current.callId === anchor.callId && current.tool === anchor.tool && current.promptHash === anchor.promptHash) {
        return current;
      }
      fail('DSH_ANCHOR_CONFLICT', '同一决定已有不同的 DSH 创建锚点，拒绝覆盖');
    }
    data.creationAnchors.push(anchor);
    data.updatedAt = nowIso();
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return anchor;
  } finally {
    await lock.release();
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return error?.code === 'EPERM';
  }
}

function leaseIsStale(lease, now = Date.now()) {
  if (Date.parse(lease.expiresAt) <= now) return true;
  return lease.hostname === hostname() && !pidAlive(lease.pid);
}

function validLeaseInput(operationId, ownerId) {
  if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) {
    fail('INVALID_INPUT', 'operationId 非法');
  }
  if (typeof ownerId !== 'string' || !ownerId || ownerId.length > 80 ||
      /[\x00-\x1f\x7f]/.test(ownerId)) {
    fail('INVALID_INPUT', 'ownerId 非法');
  }
}

/**
 * Cross-process exclusive lease for a prepared DSH artifact. The in-process
 * Map only covers one adapter instance; this host-owned record closes the
 * cross-process window. A lease is released by the same owner, expires after
 * DSH_ARTIFACT_LEASE_MS, or is reclaimable when its local pid is gone.
 */
export async function claimDshArtifactLease(root, {
  operationId, ownerId, ttlMs = DSH_ARTIFACT_LEASE_MS,
} = {}) {
  validLeaseInput(operationId, ownerId);
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) fail('INVALID_INPUT', 'lease ttl 非法');
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const data = await loadFile(absolute, ledger);
    const now = Date.now();
    // A CLI may have finished a crashed host's last step. That operation
    // will never be claimed again. Sweep stale owners on the next new claim.
    const live = data.leases.filter(entry => !leaseIsStale(entry, now));
    const matching = live.filter(entry => entry.operationId === operationId);
    const blocking = matching.find(entry => entry.ownerId !== ownerId);
    if (blocking) fail('ARTIFACT_CONFLICT', '该写前快照正被另一个 DSH 调用持有租约');
    if (matching.length) return matching[0];
    data.leases = live;
    const lease = {
      operationId,
      ownerId,
      pid: process.pid,
      hostname: hostname(),
      claimedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    data.leases.push(lease);
    data.updatedAt = nowIso();
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return lease;
  } finally {
    await lock.release();
  }
}

/**
 * Release only the lease held by this owner. Another owner's lease is never
 * removed, even if this call happens after a conflict.
 */
export async function releaseDshArtifactLease(root, { operationId, ownerId } = {}) {
  validLeaseInput(operationId, ownerId);
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const data = await loadFile(absolute, ledger);
    const remaining = data.leases.filter(entry =>
      !(entry.operationId === operationId && entry.ownerId === ownerId));
    if (remaining.length === data.leases.length) return { released: false };
    data.leases = remaining;
    data.updatedAt = nowIso();
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return { released: true };
  } finally {
    await lock.release();
  }
}

// A preview belongs to one precise session boundary as well as a file plan.
export function branchStamp(planHash, anchor) {
  return createHash('sha256').update(JSON.stringify([planHash, anchor.sessionId, anchor.eventSeq,
    anchor.tool, anchor.callId, anchor.artifactId ?? null, ...(anchor.promptHash ? [anchor.promptHash] : [])])).digest('hex');
}

export function anchorForPreview(data, decisionId, artifact) {
  const candidates = data.anchors.filter(anchor => anchor.decisionId === decisionId);
  if (!candidates.length) {
    const creation = creationAnchorForPreview(data, decisionId);
    if (creation) return { ...creation, artifactId: null };
    fail('DSH_ANCHOR_NOT_FOUND', '该决定还没有记录 DSH 会话锚点');
  }
  const matching = candidates.filter(anchor => anchor.artifactId === artifact?.id);
  if (!matching.length) {
    fail('DSH_ANCHOR_STALE', 'DSH 会话锚点不对应当前登记的产物');
  }
  if (matching.length !== 1) {
    fail('DSH_ANCHOR_CONFLICT', '当前产物匹配到多个 DSH 会话锚点');
  }
  const origin = creationAnchorForPreview(data, decisionId);
  // A proposal precedes its answer. Prefer this boundary over a later write in the same conversation.
  if (origin && origin.sessionId === matching[0].sessionId && origin.eventSeq < matching[0].eventSeq) {
    return { ...origin, artifactId: null };
  }
  return matching[0];
}

function creationAnchorForPreview(data, decisionId) {
  const matching = data.creationAnchors.filter(anchor => anchor.decisionId === decisionId);
  if (matching.length > 1) fail('DSH_ANCHOR_CONFLICT', '该决定匹配到多个 DSH 创建锚点');
  return matching[0] ?? null;
}

/**
 * Read-only branch preview: validates the ledger's file/fact rollback plan and
 * returns the recorded DSH session/event anchor. It never opens a DSH session,
 * creates a fork, edits files or writes the ledger/mapping.
 */
export async function previewDshBranch(root, { id } = {}) {
  if (typeof id !== 'string' || !id.trim()) fail('INVALID_INPUT', 'dsh-branch 需要 --id');
  const absolute = resolve(root);
  const ledger = await readLedger(absolute);
  const decision = ledger.decisions.find(item => item.id === id);
  if (!decision) fail('DECISION_NOT_FOUND', `找不到决策 ${id}`);
  const anchors = await readDshAnchors(absolute, { ledger });
  const artifact = ledger.artifacts.find(item =>
    item.decisionId === id && !['aborted', 'reverted'].includes(item.status));
  const anchor = anchorForPreview(anchors, id, artifact);
  const plan = await previewRevert(absolute, { id, fork: true });
  if (plan.revision !== ledger.revision) {
    fail('REVISION_CONFLICT', '预览期间账本版本发生变化，请重新运行');
  }
  const branch = {
    forkDecisionId: plan.forkId,
    impact: plan.impact,
    planHash: plan.planHash,
    decisions: plan.decisions,
    files: plan.files,
    facts: plan.facts,
    obligations: plan.obligations,
  };
  return {
    host: 'dsh',
    previewOnly: true,
    applied: false,
    decisionId: id,
    revision: ledger.revision,
    decision: {
      id: decision.id,
      scopeId: decision.scopeId,
      title: decision.title,
      status: decision.status,
      forkedFrom: decision.forkedFrom ?? null,
    },
    anchor: { ...anchor },
    anchorSource: anchor.promptHash ? 'prompt' : anchor.artifactId === null ? 'creation' : 'write',
    creationAnchor: creationAnchorForPreview(anchors, id),
    boundary: {
      eventType: anchor.eventType,
      atSeq: anchor.eventSeq,
      inclusive: true,
      copiedParentEventCount: anchor.eventSeq + 1,
    },
    branch,
    confirmation: branchStamp(plan.planHash, anchor),
    applyInHost: {
      command: `/agent-beat branch ${id} confirm ${branchStamp(plan.planHash, anchor)}`,
      requires: 'DSH Web/Desktop profile with sessionController and sessionQuery',
      note: 'Run inside the anchored source session. The command validates the live session/event, then commits the file revert and forks; this CLI output remains read-only.',
    },
    checks: {
      anchorMatchesCurrentArtifact: true,
      sessionInspected: false,
      filesInspected: true,
    },
    warnings: ['DSH_SESSION_NOT_INSPECTED'],
  };
}
