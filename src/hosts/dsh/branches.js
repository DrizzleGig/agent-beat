// Host-owned DSH branch-operation journal. It links an original decision to
// the fork decision created by core revert and (once executed) to the child DSH
// session. The journal is deliberately outside the ledger schema and survives
// a process crash so a failed/uncertain fork can be retried or adopted.
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { activeRevert } from '../revert-link.js';
import { acquireLock } from '../../core/lock.js';
import { fail } from '../../core/errors.js';
import { nowIso } from '../../core/ids.js';
import { ledgerDir, readLedger } from '../../core/ledger.js';
import { isPlainObject } from '../../core/schema.js';
import { readPrivateJson, writePrivateJsonAtomic } from '../private-json-store.js';

export const DSH_BRANCH_SCHEMA_VERSION = 1;
export const DSH_BRANCH_STATUSES = Object.freeze([
  'prepared', 'rolled-back', 'fork-failed', 'forking', 'forked', 'failed',
]);
const ACTIVE_STATUSES = new Set(['prepared', 'rolled-back', 'fork-failed', 'forking']);
const BRANCH_FILE = 'branches.json';
const BRANCH_SEGMENTS = Object.freeze(['.agent-beat', 'host', 'dsh']);
const FILE_KEYS = ['schemaVersion', 'projectId', 'updatedAt', 'branches'];
const BRANCH_KEYS = [
  'id', 'decisionId', 'forkDecisionId', 'parentSessionId', 'parentEventSeq',
  'tool', 'callId', 'artifactId', 'planHash', 'baseRevision', 'status',
  'transactionId', 'childSessionId', 'childInheritedEventCount', 'errorCode',
  'createdAt', 'updatedAt',
];

export function dshBranchPath(root) {
  return join(ledgerDir(root), 'host', 'dsh', BRANCH_FILE);
}

function corrupt(reason) {
  fail('DSH_BRANCH_CORRUPT', 'DSH 分支日志文件无效或已损坏', { reason });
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

function nullableText(value, field, max = 300) {
  if (value === null) return null;
  return text(value, field, max);
}

function validateBranch(value, ledger) {
  if (!isPlainObject(value)) corrupt('branch 必须是对象');
  if (Object.keys(value).some(key => !BRANCH_KEYS.includes(key) && key !== 'promptHash') ||
      BRANCH_KEYS.some(key => !Object.hasOwn(value, key))) corrupt('branch 字段集合非法');
  text(value.id, 'id', 80);
  text(value.decisionId, 'decisionId', 80);
  text(value.forkDecisionId, 'forkDecisionId', 80);
  text(value.parentSessionId, 'parentSessionId', 300);
  if (!Number.isSafeInteger(value.parentEventSeq) || value.parentEventSeq < 0) corrupt('parentEventSeq 非法');
  if (Object.hasOwn(value, 'promptHash')) {
    if (value.tool !== null || value.callId !== null || value.artifactId !== null ||
        typeof value.promptHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.promptHash)) corrupt('用户消息锚点非法');
  } else {
    text(value.tool, 'tool', 100);
    text(value.callId, 'callId', 300);
  }
  nullableText(value.artifactId, 'artifactId', 200);
  if (typeof value.planHash !== 'string' || !/^[0-9a-f]{64}$/.test(value.planHash)) corrupt('planHash 非法');
  if (!Number.isSafeInteger(value.baseRevision) || value.baseRevision < 0) corrupt('baseRevision 非法');
  if (!DSH_BRANCH_STATUSES.includes(value.status)) corrupt('status 非法');
  nullableText(value.transactionId, 'transactionId', 200);
  nullableText(value.childSessionId, 'childSessionId', 300);
  nullableText(value.errorCode, 'errorCode', 100);
  if (value.childInheritedEventCount !== null &&
      (!Number.isSafeInteger(value.childInheritedEventCount) || value.childInheritedEventCount < 0)) {
    corrupt('childInheritedEventCount 非法');
  }
  if (!validTime(value.createdAt) || !validTime(value.updatedAt)) corrupt('时间戳非法');
  if (ledger.schemaVersion !== undefined && value.decisionId === value.forkDecisionId) corrupt('分支决定不能等于原决定');
  if (value.status === 'forked' ? !value.childSessionId :
    value.childSessionId !== null || value.childInheritedEventCount !== null) corrupt('子会话与分支状态不匹配');
  if (value.childInheritedEventCount !== null && value.childInheritedEventCount !== value.parentEventSeq + 1) {
    corrupt('继承边界不符');
  }
  if (value.childSessionId === value.parentSessionId) corrupt('源会话不能作为子会话');
  return { ...value };
}

function validateFile(data, ledger) {
  if (!isPlainObject(data)) corrupt('根必须是对象');
  if (Object.keys(data).some(key => !FILE_KEYS.includes(key)) ||
      FILE_KEYS.some(key => !Object.hasOwn(data, key))) corrupt('根字段集合非法');
  if (data.schemaVersion !== DSH_BRANCH_SCHEMA_VERSION) corrupt('schemaVersion 不受支持');
  text(data.projectId, 'projectId', 200);
  if (data.projectId !== ledger.project.id) corrupt('projectId 与当前账本不一致');
  if (!validTime(data.updatedAt)) corrupt('updatedAt 非法');
  if (!Array.isArray(data.branches) || data.branches.length > 10000) corrupt('branches 必须是有限数组');
  const ids = new Set(), children = new Set();
  data.branches = data.branches.map(branch => {
    validateBranch(branch, ledger);
    if (ids.has(branch.id)) corrupt('分支 id 重复');
    if (branch.childSessionId) {
      if (children.has(branch.childSessionId)) corrupt('子会话已被另一分支绑定');
      children.add(branch.childSessionId);
    }
    ids.add(branch.id);
    return { ...branch };
  });
  return data;
}

function emptyFile(ledger) {
  return {
    schemaVersion: DSH_BRANCH_SCHEMA_VERSION,
    projectId: ledger.project.id,
    updatedAt: null,
    branches: [],
  };
}

async function loadFile(root, ledger) {
  const result = await readPrivateJson(root, {
    segments: BRANCH_SEGMENTS,
    filename: BRANCH_FILE,
    label: 'DSH 分支日志',
    code: 'DSH_BRANCH_CORRUPT',
  });
  return result.found ? validateFile(result.data, ledger) : emptyFile(ledger);
}

export async function readDshBranches(root, { ledger } = {}) {
  const current = ledger ?? await readLedger(root);
  const data = await loadFile(resolve(root), current);
  // updatedAt is null only for the implicit empty mapping; keep that shape
  // distinct from a written journal whose updatedAt is always a timestamp.
  return data;
}

async function writeFileAtomic(root, data, lock) {
  await writePrivateJsonAtomic(root, {
    segments: BRANCH_SEGMENTS,
    filename: BRANCH_FILE,
    data,
    lock,
    label: 'DSH 分支日志',
  });
}

function validateBeginInput(input) {
  if (!isPlainObject(input)) fail('INVALID_INPUT', 'DSH 分支输入必须是对象');
  const allowed = new Set(BRANCH_KEYS.filter(key => ![
    'id', 'status', 'transactionId', 'childSessionId', 'childInheritedEventCount', 'errorCode',
    'createdAt', 'updatedAt',
  ].includes(key)));
  if (Object.keys(input).some(key => !allowed.has(key) && key !== 'promptHash')) fail('INVALID_INPUT', 'DSH 分支输入字段非法');
  for (const key of allowed) {
    if (!Object.hasOwn(input, key)) fail('INVALID_INPUT', `DSH 分支缺少 ${key}`);
  }
  return input;
}

/**
 * Return the latest unfinished/completed branch for a decision, or create a
 * fresh prepared journal entry. This is the compare-and-set gate for a branch
 * command: only one active operation per decision is returned.
 */
export async function beginDshBranch(root, fields) {
  const absolute = resolve(root);
  const input = validateBeginInput(fields);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const data = await loadFile(absolute, ledger);
    for (let index = data.branches.length - 1; index >= 0; index -= 1) {
      const existing = data.branches[index];
      if (existing.decisionId !== input.decisionId) continue;
      if (existing.status === 'forked') fail('DSH_BRANCH_EXISTS', '该决定已经完成 DSH 分支');
      if (ACTIVE_STATUSES.has(existing.status)) return existing;
      // A failed pre-revert attempt can be replaced by a fresh operation.
      if (existing.status === 'failed') break;
    }
    const now = nowIso();
    const branch = validateBranch({
      ...input,
      id: `dshbr-${randomBytes(8).toString('hex')}`,
      status: 'prepared',
      transactionId: null,
      childSessionId: null,
      childInheritedEventCount: null,
      errorCode: null,
      createdAt: now,
      updatedAt: now,
    }, ledger);
    const decision = ledger.decisions.find(item => item.id === branch.decisionId);
    const fork = ledger.decisions.find(item => item.id === branch.forkDecisionId);
    if (!decision) fail('DECISION_NOT_FOUND', 'DSH 分支引用了不存在的决定');
    if (fork) fail('INVALID_INPUT', '新的 fork 决定已经存在，不能作为尚未执行的分支输入');
    data.branches.push(branch);
    data.updatedAt = now;
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return branch;
  } finally {
    await lock.release();
  }
}

/**
 * Compare-and-set one journal transition. Returns { updated: false, branch }
 * when another operation already moved the entry; callers must re-read it.
 */
export async function transitionDshBranch(root, id, { from, to, patch = {}, expectedUpdatedAt } = {}) {
  if (typeof id !== 'string' || !id) fail('INVALID_INPUT', 'DSH 分支 id 必填');
  if (!DSH_BRANCH_STATUSES.includes(to)) fail('INVALID_INPUT', 'DSH 分支目标状态非法');
  const allowedPatch = new Set([
    'transactionId', 'childSessionId', 'childInheritedEventCount', 'errorCode',
  ]);
  if (!isPlainObject(patch) || Object.keys(patch).some(key => !allowedPatch.has(key))) {
    fail('INVALID_INPUT', 'DSH 分支状态补丁字段非法');
  }
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const data = await loadFile(absolute, ledger);
    const index = data.branches.findIndex(item => item.id === id);
    if (index < 0) fail('DSH_BRANCH_NOT_FOUND', '没有找到 DSH 分支操作');
    const current = data.branches[index];
    if ((expectedUpdatedAt !== undefined && expectedUpdatedAt !== current.updatedAt) ||
        (Array.isArray(from) ? !from.includes(current.status) : current.status !== from)) {
      return { updated: false, branch: { ...current } };
    }
    const now = nowIso();
    const next = validateBranch({ ...current, ...patch, status: to, updatedAt: now }, ledger);
    if (['rolled-back', 'forking', 'forked'].includes(to) &&
        (!next.transactionId || !activeRevert(ledger, next))) {
      fail('DSH_BRANCH_STATE_CONFLICT', '分叉与当前改选事务不匹配');
    }
    if (next.childSessionId && data.branches.some(b => b.id !== id && b.childSessionId === next.childSessionId)) {
      fail('DSH_BRANCH_EXISTS', '子会话已被另一分支绑定');
    }
    data.branches[index] = next;
    data.updatedAt = now;
    validateFile(data, ledger);
    await writeFileAtomic(absolute, data, lock);
    return { updated: true, branch: next };
  } finally {
    await lock.release();
  }
}

export async function readDshBranchOperations(root, options = {}) {
  return (await readDshBranches(root, options)).branches;
}
