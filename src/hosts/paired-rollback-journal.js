// Persistent journal for host-neutral paired (file + conversation) rollback.
// It records only state and ids, never raw conversation messages or file bytes.
// The journal is updated under the same core writer lock as the ledger; the
// file transaction itself remains the authoritative file/fact commit.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fail } from '../core/errors.js';
import { nowIso } from '../core/ids.js';
import { readLedger } from '../core/ledger.js';
import { acquireLock } from '../core/lock.js';
import { isPlainObject } from '../core/schema.js';
import { resumeContext } from '../core/graph.js';
import {
  CONVERSATION_ROLLBACK_MODES, simulateConversationRollback,
} from './conversation-rollback.js';
import { readPrivateJson, writePrivateJsonAtomic } from './private-json-store.js';
import { activeRevert, committedRevert } from './revert-link.js';
import { verifyCliChild } from './session-boundary.js';

export const PAIRED_ROLLBACK_STATUSES = Object.freeze([
  'prepared', 'files-reverted', 'conversation-pending', 'conversation-failed', 'completed', 'failed',
]);
const STATUSES = new Set(PAIRED_ROLLBACK_STATUSES);
const ROLLBACK_MODES = new Set(Object.values(CONVERSATION_ROLLBACK_MODES));
const STRATEGIES = new Set(['auto', ...ROLLBACK_MODES]);
const SCHEMA_VERSION = 1;
const JOURNAL_FILE = 'paired-rollback.json';
const JOURNAL_SEGMENTS = Object.freeze(['.agent-beat', 'host']);
const RECORD_KEYS = [
  'id', 'host', 'decisionId', 'sessionId', 'atMessageId', 'surface', 'hostVersion',
  'strategy', 'mode',
  'forkDecisionId', 'planHash', 'baseRevision', 'status', 'revision', 'transactionId',
  'errorCode', 'childSessionId', 'adopted', 'createdAt', 'updatedAt',
];
// Older schemaVersion 1 records were written before surface/hostVersion/adopted
// existed. They are still valid phase-4C/4D journals; normalize defaults on read
// instead of rejecting them as corrupt. Unknown or missing core keys still fail.
const LEGACY_RECORD_DEFAULTS = Object.freeze({
  surface: null,
  hostVersion: null,
  adopted: false,
});

function corrupt(reason) {
  fail('PAIRED_ROLLBACK_JOURNAL_CORRUPT', '配对回退日志无效或已损坏', { reason });
}

function text(value, field, max = 300) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value !== value.trim() ||
      /[\x00-\x1f\x7f]/.test(value)) corrupt(`${field} 非法`);
  return value;
}

function validTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function validateRecord(value) {
  if (!isPlainObject(value)) corrupt('record 必须是对象');
  const record = { ...value };
  for (const [key, fallback] of Object.entries(LEGACY_RECORD_DEFAULTS)) {
    if (!Object.hasOwn(record, key)) record[key] = fallback;
  }
  if (Object.keys(record).some(key => !RECORD_KEYS.includes(key) && key !== 'cliBoundary' && key !== 'simulation') ||
      RECORD_KEYS.some(key => !Object.hasOwn(record, key))) corrupt('record 字段集合非法');
  if (Object.hasOwn(record, 'cliBoundary') && (!/^[0-9a-f]{64}$/.test(record.cliBoundary) ||
      typeof record.cliBoundary !== 'string' || record.surface !== 'cli' || record.mode !== 'fork-latest' ||
      record.strategy !== 'fork-latest')) corrupt('CLI 边界非法');
  if (Object.hasOwn(record, 'simulation') && (record.simulation !== true || record.cliBoundary)) {
    corrupt('模拟会话标记非法');
  }
  text(record.id, 'id', 80);
  text(record.host, 'host', 80);
  text(record.decisionId, 'decisionId', 80);
  text(record.sessionId, 'sessionId', 300);
  text(record.atMessageId, 'atMessageId', 300);
  if (record.surface !== null) text(record.surface, 'surface', 80);
  if (record.hostVersion !== null) text(record.hostVersion, 'hostVersion', 100);
  if (!STRATEGIES.has(record.strategy)) corrupt('strategy 非法');
  if (!ROLLBACK_MODES.has(record.mode)) corrupt('mode 非法');
  text(record.forkDecisionId, 'forkDecisionId', 80);
  text(record.planHash, 'planHash', 200);
  if (!Number.isSafeInteger(record.baseRevision) || record.baseRevision < 0) corrupt('baseRevision 非法');
  if (!STATUSES.has(record.status)) corrupt('status 非法');
  if (record.revision !== null && (!Number.isSafeInteger(record.revision) || record.revision < 0)) {
    corrupt('revision 非法');
  }
  if (record.transactionId !== null) text(record.transactionId, 'transactionId', 120);
  if (record.errorCode !== null) text(record.errorCode, 'errorCode', 100);
  if (record.childSessionId !== null) text(record.childSessionId, 'childSessionId', 300);
  if (typeof record.adopted !== 'boolean') corrupt('adopted 必须是布尔值');
  if (!validTime(record.createdAt) || !validTime(record.updatedAt)) corrupt('record 时间非法');
  return { ...record };
}

function validateJournal(data, ledger) {
  if (!isPlainObject(data)) corrupt('根必须是对象');
  const allowed = ['schemaVersion', 'projectId', 'updatedAt', 'records'];
  if (Object.keys(data).some(key => !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(data, key))) corrupt('根字段集合非法');
  if (data.schemaVersion !== SCHEMA_VERSION) corrupt('schemaVersion 不受支持');
  text(data.projectId, 'projectId', 200);
  if (data.projectId !== ledger.project.id) corrupt('projectId 与当前账本不一致');
  if (data.updatedAt !== null && !validTime(data.updatedAt)) corrupt('updatedAt 非法');
  if (!Array.isArray(data.records) || data.records.length > 10000) corrupt('records 必须是有限数组');
  data.records = data.records.map(validateRecord);
  const ids = new Set(), children = new Set();
  for (const record of data.records) {
    if (ids.has(record.id)) corrupt('重复的配对回退编号');
    ids.add(record.id);
    if (!record.cliBoundary) continue;
    if (record.id !== pairedRollbackId(record)) corrupt('CLI 来源或消息编号已变化');
    if (record.status === 'completed') {
      const key = JSON.stringify([record.host, record.childSessionId]);
      if (!record.childSessionId || record.childSessionId === record.sessionId || children.has(key)) corrupt('子会话非法');
      children.add(key);
    }
  }
  return data;
}

function emptyJournal(ledger) {
  return { schemaVersion: SCHEMA_VERSION, projectId: ledger.project.id, updatedAt: null, records: [] };
}

async function loadJournal(root, ledger) {
  // Reads are side-effect free: readPrivateJson never creates .agent-beat/host.
  const result = await readPrivateJson(root, {
    segments: JOURNAL_SEGMENTS,
    filename: JOURNAL_FILE,
    label: '配对回退日志',
    code: 'UNSAFE_PATH',
    invalidCode: 'PAIRED_ROLLBACK_JOURNAL_CORRUPT',
  });
  if (!result.found) return emptyJournal(ledger);
  return validateJournal(result.data, ledger);
}

async function writeJournal(root, data, lock) {
  await writePrivateJsonAtomic(root, {
    segments: JOURNAL_SEGMENTS,
    filename: JOURNAL_FILE,
    data,
    lock,
    label: '配对回退日志',
  });
}

export function pairedRollbackId({
  host, decisionId, sessionId, atMessageId, strategy = 'auto', surface = null, hostVersion = null,
}) {
  const seed = JSON.stringify([
    host, decisionId, sessionId, atMessageId, strategy, surface ?? null, hostVersion ?? null,
  ]);
  return `pr-${createHash('sha256').update(seed).digest('hex').slice(0, 20)}`;
}

export async function readPairedRollbacks(root) {
  const ledger = await readLedger(root);
  return loadJournal(root, ledger);
}

export async function getPairedRollback(root, id) {
  if (typeof id !== 'string' || !id) fail('INVALID_INPUT', '需要 paired rollback id');
  const journal = await readPairedRollbacks(root);
  return journal.records.find(record => record.id === id) ?? null;
}

/** Create the pre-file journal record. The caller must already have a preview. */
export async function beginPairedRollback(root, {
  host, decisionId, sessionId, atMessageId, surface = null, hostVersion = null,
  strategy, mode, forkDecisionId, planHash, baseRevision, cliBoundary, simulation = false,
} = {}) {
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) fail('INVALID_INPUT', 'baseRevision 非法');
  text(host, 'host', 80); text(decisionId, 'decisionId', 80); text(sessionId, 'sessionId', 300);
  text(atMessageId, 'atMessageId', 300); text(forkDecisionId, 'forkDecisionId', 80);
  if (surface !== null) text(surface, 'surface', 80);
  if (hostVersion !== null) text(hostVersion, 'hostVersion', 100);
  text(planHash, 'planHash', 200);
  if (!STRATEGIES.has(strategy)) fail('INVALID_INPUT', 'strategy 非法');
  if (!ROLLBACK_MODES.has(mode)) fail('INVALID_INPUT', 'mode 非法');
  const id = pairedRollbackId({
    host, decisionId, sessionId, atMessageId, strategy, surface, hostVersion,
  });
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    if (journal.records.some(record => record.id === id)) {
      fail('PAIRED_ROLLBACK_EXISTS', '该配对回退已有日志，请使用 resume 或新操作');
    }
    const now = nowIso();
    const record = {
      id, host, decisionId, sessionId, atMessageId, surface, hostVersion, strategy, mode,
      forkDecisionId, planHash, baseRevision, status: 'prepared', revision: null,
      transactionId: null, errorCode: null, childSessionId: null, adopted: false,
      createdAt: now, updatedAt: now,
      ...(cliBoundary !== undefined && { cliBoundary }),
      ...(simulation && { simulation: true }),
    };
    validateRecord(record);
    journal.records.push(record);
    journal.updatedAt = now;
    await writeJournal(absolute, journal, lock);
    return record;
  } finally {
    await lock.release();
  }
}

export async function markPairedRollbackFiles(root, id, { revision, transactionId } = {}) {
  if (!Number.isSafeInteger(revision) || revision < 0) fail('INVALID_INPUT', 'revision 非法');
  text(transactionId, 'transactionId', 120);
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    const record = journal.records.find(item => item.id === id);
    if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
    if (!committedRevert(ledger, { ...record, revision, transactionId })) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '找不到匹配的已提交回退事务');
    }
    if (record.status === 'files-reverted' && record.revision === revision &&
        record.transactionId === transactionId) return record;
    if (record.status !== 'prepared') {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', `当前日志状态 ${record.status} 不能标记文件已回退`);
    }
    record.status = 'files-reverted';
    record.revision = revision;
    record.transactionId = transactionId;
    record.errorCode = null;
    record.updatedAt = nowIso();
    journal.updatedAt = record.updatedAt;
    await writeJournal(absolute, journal, lock);
    return record;
  } finally {
    await lock.release();
  }
}

/**
 * Mark that a host-side conversation step is about to run. Once this is
 * durable, a crash/unknown result must be reconciled by adopting the child
 * id; resume must not blindly execute the host operation a second time.
 */
export async function beginPairedRollbackConversation(root, id, { expected } = {}) {
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    const record = journal.records.find(item => item.id === id);
    if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
    if ((expected && (expected.cliBoundary !== record.cliBoundary || expected.sessionId !== record.sessionId ||
        expected.planHash !== record.planHash || expected.transactionId !== record.transactionId ||
        expected.status !== record.status || expected.updatedAt !== record.updatedAt)) ||
        !activeRevert(ledger, record) || !record.transactionId) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '改选已失效或文件事务不匹配');
    }
    if (!['files-reverted', 'conversation-failed'].includes(record.status)) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', `当前日志状态 ${record.status} 不能开始对话步骤`);
    }
    record.status = 'conversation-pending';
    record.errorCode = null;
    record.childSessionId = null;
    record.adopted = false;
    record.updatedAt = nowIso();
    journal.updatedAt = record.updatedAt;
    await writeJournal(absolute, journal, lock);
    return record;
  } finally {
    await lock.release();
  }
}

function requiresHostEvidence(record) {
  return record.mode === 'fork-latest' && record.surface === 'cli' && !record.simulation;
}

// Derive guidance from the same ledger snapshot used to read the journal.
// A crash can leave a prepared entry even after the file commit succeeded.
function recoveryFor(ledger, record) {
  const tx = committedRevert(ledger, record);
  const info = { id: record.id, action: 'inspect', brief: null };
  if (!tx) {
    const used = ledger.transactions.some(t => t.action === 'revert' &&
      t.status === 'committed' && t.forkId === record.forkDecisionId);
    if (!used && ['prepared', 'failed'].includes(record.status)) info.action = 'abandon-uncommitted';
    return info;
  }
  if (!activeRevert(ledger, record)) return { ...info, action: 'inactive' };
  info.brief = `agent-beat resume --id ${record.forkDecisionId}`;
  if (record.status === 'completed') return { ...info, action: 'completed' };
  if (record.simulation) return { ...info, action: 'simulation' };
  if (requiresHostEvidence(record) && !record.cliBoundary) return { ...info, action: 'brief' };
  if (record.status === 'conversation-pending') {
    return { ...info, action: record.cliBoundary ? 'verify-and-adopt' : 'manual-adopt' };
  }
  if (record.cliBoundary && (['prepared', 'files-reverted'].includes(record.status) ||
      (record.status === 'conversation-failed' && record.errorCode === 'CLI_FORK_NOT_STARTED'))) {
    return { ...info, action: 'confirm-conversation' };
  }
  return { ...info, action: 'brief' };
}

export async function readPairedRecovery(root, id) {
  const ledger = await readLedger(root);
  const journal = await loadJournal(root, ledger);
  const records = id ? journal.records.filter(record => record.id === id) : journal.records;
  return { ...journal, records, recovery: records.map(record => recoveryFor(ledger, record)) };
}

async function settleConversation(root, id, {
  ok, errorCode = null, childSessionId = null, env = process.env, executable,
}, adopted) {
  if (typeof ok !== 'boolean') fail('INVALID_INPUT', '需要 ok 布尔值');
  if (errorCode !== null) text(errorCode, 'errorCode', 100);
  if (childSessionId !== null) text(childSessionId, 'childSessionId', 300);
  const absolute = resolve(root);
  const prior = await getPairedRollback(absolute, id);
  if (!prior) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
  if (ok && childSessionId === prior.sessionId && (adopted || requiresHostEvidence(prior))) {
    fail('PAIRED_ROLLBACK_CHILD_NOT_NEW', '子会话不能是源会话');
  }
  // Host I/O must not hold the project writer lock. Revalidate the journal
  // and ledger under that lock before committing the observed result.
  if (ok && requiresHostEvidence(prior) && prior.status !== 'completed') {
    if (!prior.cliBoundary || prior.status !== 'conversation-pending') {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '缺少可核验的待认领会话边界');
    }
    await verifyCliChild(absolute, prior, { childSessionId, env, executable });
  }
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    const record = journal.records.find(item => item.id === id);
    if (!record || !record.transactionId || !activeRevert(ledger, record)) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '改选已失效或文件事务不匹配');
    }
    if (record.status === 'completed' && ok && record.childSessionId === childSessionId &&
        (!adopted || record.adopted)) return record;
    const allowed = adopted || requiresHostEvidence(record) ? ['conversation-pending'] :
      ['files-reverted', 'conversation-pending', 'conversation-failed'];
    if (JSON.stringify(record) !== JSON.stringify(prior) || !allowed.includes(record.status)) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '配对回退状态已变化');
    }
    if (ok && childSessionId && journal.records.some(r => r.id !== id && r.host === record.host &&
        r.childSessionId === childSessionId && r.status === 'completed')) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', '子会话已被另一分支使用');
    }
    record.status = ok ? 'completed' : 'conversation-failed';
    record.errorCode = ok ? null : (errorCode ?? 'CONVERSATION_ROLLBACK_FAILED');
    record.childSessionId = ok ? childSessionId : null;
    record.adopted = adopted;
    record.updatedAt = nowIso();
    journal.updatedAt = record.updatedAt;
    await writeJournal(absolute, journal, lock);
    return record;
  } finally {
    await lock.release();
  }
}

export function markPairedRollbackConversation(root, id, options = {}) {
  return settleConversation(root, id, options, false);
}

export async function adoptPairedRollbackConversation(root, id, options = {}) {
  text(options.childSessionId, 'childSessionId', 300);
  return settleConversation(root, id, { ...options, ok: true }, true);
}

// Reconcile a crash between the core commit and the host journal write.
// No file operation or conversation call is issued here.
export async function reconcilePairedFiles(root, record) {
  const ledger = await readLedger(root);
  const tx = activeRevert(ledger, record);
  if (!tx) fail('PAIRED_FILES_NOT_REVERTED', '未确认匹配的文件回退和改选节点');
  if (record.status === 'prepared') {
    return markPairedRollbackFiles(root, record.id, { revision: tx.revision, transactionId: tx.id });
  }
  if (!record.transactionId || record.revision !== tx.revision) fail('PAIRED_ROLLBACK_STATE_CONFLICT', '文件事务不匹配');
  return record;
}

export async function markPairedRollbackFailed(root, id, { errorCode = 'FILE_REVERT_FAILED' } = {}) {
  text(errorCode, 'errorCode', 100);
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    const record = journal.records.find(item => item.id === id);
    if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
    if (record.status !== 'prepared') {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', `当前日志状态 ${record.status} 不能标记失败`);
    }
    if (committedRevert(ledger, record)) return record;
    record.status = 'failed';
    record.errorCode = errorCode;
    record.updatedAt = nowIso();
    journal.updatedAt = record.updatedAt;
    await writeJournal(absolute, journal, lock);
    return record;
  } finally {
    await lock.release();
  }
}

/**
 * Explicitly abandon a journal record only when it cannot have committed the
 * file revert (prepared/failed, and no matching committed revert transaction).
 * Removing that record frees the deterministic id for a fresh, confirmed run.
 */
export async function abandonPairedRollback(root, id) {
  if (typeof id !== 'string' || !id.trim()) fail('INVALID_INPUT', 'abandon 需要 rollback id');
  const absolute = resolve(root);
  const lock = await acquireLock(absolute);
  try {
    const ledger = await readLedger(absolute);
    const journal = await loadJournal(absolute, ledger);
    const record = journal.records.find(item => item.id === id);
    if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
    if (!['prepared', 'failed'].includes(record.status)) {
      fail('PAIRED_ROLLBACK_STATE_CONFLICT', `当前日志状态 ${record.status} 不能放弃`);
    }
    const committed = ledger.transactions.find(item =>
      item.action === 'revert' && item.status === 'committed' &&
      item.forkId === record.forkDecisionId && item.decisionIds?.includes(record.decisionId));
    if (committed) {
      fail('PAIRED_ROLLBACK_FILES_ALREADY_COMMITTED',
        '文件回退已提交，不能放弃日志；请使用 resume 或 adopt');
    }
    journal.records = journal.records.filter(item => item.id !== id);
    journal.updatedAt = nowIso();
    await writeJournal(absolute, journal, lock);
    return { abandoned: true, record };
  } finally {
    await lock.release();
  }
}

/**
 * Resume after a crash or after a failed simulated conversation step.
 * It never calls reviewRevert again. If the journal is still `prepared`, it
 * first proves the file transaction exists in the ledger and advances to
 * `files-reverted`; then it retries only the simulated conversation step.
 */
export async function resumePairedRollbackSimulation(root, {
  rollbackId, session = null, brief = undefined,
} = {}) {
  let record = await getPairedRollback(root, rollbackId);
  if (!record) fail('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
  if (record.status === 'completed') return { ok: true, already: true, status: 'completed', record };
  if (record.status === 'failed') return { ok: false, status: 'failed', code: record.errorCode, record };
  if (record.status === 'conversation-pending') {
    return {
      ok: false, status: 'conversation-pending',
      code: 'PAIRED_ROLLBACK_CONVERSATION_NEEDS_ADOPT', record,
    };
  }

  if (requiresHostEvidence(record)) return { ok: false, status: record.status, code: 'PAIRED_CLI_REQUIRED', record };
  if (session && session.id !== record.sessionId) {
    return { ok: false, status: record.status, code: 'PAIRED_SESSION_MISMATCH', record };
  }
  try { record = await reconcilePairedFiles(root, record); }
  catch (error) {
    if (error.code !== 'PAIRED_FILES_NOT_REVERTED') throw error;
    return { ok: false, status: record.status, code: error.code, record };
  }

  if (!session) {
    return { ok: false, status: record.status, code: 'PAIRED_SESSION_REQUIRED', record };
  }
  try {
    let effectiveBrief = brief;
    if (record.mode === 'continue-brief' && effectiveBrief == null) {
      effectiveBrief = await resumeContext(root, { id: record.forkDecisionId });
    }
    const conversation = simulateConversationRollback(record.host, {
      session, atMessageId: record.atMessageId, strategy: record.mode, brief: effectiveBrief,
      surface: record.surface, hostVersion: record.hostVersion,
    });
    if (!conversation.ok) {
      await markPairedRollbackConversation(root, record.id, {
        ok: false, errorCode: conversation.code,
      });
      return { ok: false, status: 'conversation-failed', code: conversation.code, conversation, record: await getPairedRollback(root, rollbackId) };
    }
    const updated = await markPairedRollbackConversation(root, record.id, {
      ok: true, childSessionId: conversation.childSessionId ?? conversation.resultSession?.id ?? null,
    });
    return { ok: true, status: 'completed', record: updated, conversation };
  } catch (error) {
    await markPairedRollbackConversation(root, record.id, {
      ok: false, errorCode: typeof error?.code === 'string' ? error.code : 'CONVERSATION_ROLLBACK_FAILED',
    }).catch(() => {});
    return {
      ok: false, status: 'conversation-failed',
      code: typeof error?.code === 'string' ? error.code : 'CONVERSATION_ROLLBACK_FAILED',
      record: await getPairedRollback(root, rollbackId).catch(() => null),
    };
  }
}
