// Synchronous, read-only gate for host guards. A DSH tool guard must decide
// inside a synchronous callback, so this path reads and validates the current
// ledger itself instead of using a cached authorization. It deliberately does
// not claim prepared artifacts: the async gateProject with an operationId is
// still required for a write that needs a snapshot baseline.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectOperationSync } from '../domains/code/operations.js';
import { fail } from './errors.js';
import { pathKey } from './paths.js';
import { evaluateGate } from './policy.js';
import { SCHEMA_VERSION, toPosix, validateLedger } from './schema.js';

export function readLedgerSync(root = process.cwd()) {
  const absolute = resolve(root);
  const metadata = join(absolute, '.agent-beat');
  const journal = join(metadata, 'rollback.json');
  if (existsSync(journal)) {
    let quarantined = true;
    try {
      const row = JSON.parse(readFileSync(journal, 'utf8'));
      if (row && row.quarantined === false) quarantined = false;
    } catch {
      quarantined = true;
    }
    fail(quarantined ? 'PROJECT_QUARANTINED' : 'RECOVERY_REQUIRED',
      quarantined ? '项目已隔离，需要人工检查' : '项目有未完成的恢复操作');
  }
  let raw;
  try {
    raw = readFileSync(join(metadata, 'ledger.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') fail('NOT_INITIALIZED', '没有找到 agent-beat 账本');
    throw error;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    fail('LEDGER_CORRUPT', '账本不是合法 JSON', { cause: error.message });
  }
  validateLedger(data);
  let realRoot;
  let recordedRoot;
  try {
    realRoot = realpathSync(absolute);
  } catch {
    fail('PROJECT_UNAVAILABLE', '项目根目录不能访问');
  }
  try {
    recordedRoot = realpathSync(data.project.root);
  } catch {
    fail('PROJECT_CHANGED', '账本记录的项目根目录不可访问');
  }
  if (pathKey(toPosix(realRoot)) !== pathKey(toPosix(recordedRoot))) {
    fail('PROJECT_CHANGED', '账本不属于这个项目根目录');
  }
  return data;
}

export function gateProjectSync(root, input = {}) {
  return evaluateSync(root, input, readLedgerSync(root));
}

export function evaluateSync(root, { scopeId = 'default', tool = null, path = null, paths }, ledger, observe) {
  if (ledger.schemaVersion !== SCHEMA_VERSION) {
    fail('MIGRATION_REQUIRED', '旧格式的 agent-beat 账本只读，请先运行 agent-beat migrate 查看升级预览');
  }
  let operation;
  try {
    operation = inspectOperationSync(root, { tool, path, paths });
  } catch (error) {
    if (error.code !== 'UNSAFE_PATH') throw error;
    return {
      allowed: false, code: 'UNSAFE_PATH', risk: 'critical', action: 'gate', message: error.message,
      revision: ledger.revision, decisionIds: [], advisoryDecisionIds: [], coverage: 'local-check',
    };
  }
  return evaluateGate({ ledger, scopeId, tool, path, operation, observe });
}
