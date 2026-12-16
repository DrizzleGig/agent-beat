// Evidence is captured locally. Descriptors never supply an executable,
// return code, saved digest or assertion result.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readStable } from './snapshots.js';
import { resolve } from 'node:path';
import { AgentBeatError, fail } from './errors.js';
import { nowIso } from './ids.js';
import { projectPath } from './paths.js';
import { assertScalar, assertText, stableStringify } from './schema.js';

const MAX_BYTES = 10 * 1024 * 1024;
const digest = input => createHash('sha256').update(input).digest('hex');

async function fileBytes(root, path) {
  const { absolute, info } = await projectPath(root, path, { evidence: true });
  if (!info?.isFile()) fail('EVIDENCE_STALE', '证据文件不存在或不是普通文件');
  if (info.size > MAX_BYTES) fail('EVIDENCE_TOO_LARGE', '证据文件上限为 10 MiB');
  return readStable(absolute, info, 'EVIDENCE_STALE');
}

function excerpt(spec, bytes) {
  if (spec.quote == null) {
    if (spec.offset != null) fail('INVALID_INPUT', 'offset 需要配合 quote 使用');
    return {};
  }
  if (typeof spec.quote !== 'string' || !spec.quote.length || spec.quote.length > 500) {
    fail('INVALID_INPUT', 'quote 应为 1–500 个字符');
  }
  const needle = Buffer.from(spec.quote, 'utf8');
  const offset = spec.offset ?? bytes.indexOf(needle);
  if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.subarray(offset, offset + needle.length).equals(needle)) {
    fail('EVIDENCE_STALE', '逐字引文与指定字节位置不匹配', { id: spec.id });
  }
  return { quote: spec.quote, offset };
}

function syntaxCheck(root, bytes, spec) {
  if (spec.command !== 'node-check') fail('INVALID_INPUT', '仅支持 node-check 固定语法检查');
  const args = ['--input-type=module', '--check'];
  let stdout;
  try {
    stdout = execFileSync(process.execPath, args, {
      cwd: resolve(root), input: bytes, windowsHide: true, stdio: 'pipe', timeout: 3000, maxBuffer: 65536,
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
    });
  } catch {
    fail('EVIDENCE_STALE', 'Node 模块语法检查未通过或超时', { id: spec.id });
  }
  return { command: 'node-check', args, cwd: '.', runtime: process.version, exitCode: 0, outputHash: digest(stdout) };
}

function jsonCheck(bytes, spec) {
  if (spec.test !== 'json-equals' || !Array.isArray(spec.keys) || spec.keys.length > 32) {
    fail('INVALID_INPUT', '仅支持 json-equals 和最多 32 层的 keys 数组');
  }
  const expected = assertScalar(spec.expected, 'expected');
  let actual;
  try {
    actual = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('EVIDENCE_STALE', '测试文件不是合法 JSON', { id: spec.id });
  }
  for (const key of spec.keys) {
    if (typeof key !== 'string' || key.length > 100) fail('INVALID_INPUT', 'keys 中的每一项必须是短字符串');
    if (actual == null || typeof actual !== 'object' || !Object.hasOwn(actual, key)) fail('EVIDENCE_STALE', '找不到断言字段');
    actual = actual[key];
  }
  if (actual !== expected) fail('EVIDENCE_STALE', 'JSON 值与预期不符', { id: spec.id });
  return { test: 'json-equals', keys: spec.keys, expected, passed: true, outputHash: digest(JSON.stringify(actual)) };
}

const fields = { file: [], command: ['command'], test: ['test', 'keys', 'expected'] };

export function checkDescriptor(descriptor, replay = false) {
  const { kind } = descriptor;
  if (!Object.hasOwn(fields, kind)) fail('INVALID_INPUT', '证据类型必须是 file、command 或 test');
  const allowed = ['id', 'kind', 'path', 'uri', 'quote', 'offset', ...fields[kind]];
  if (!replay && (Object.keys(descriptor).some(k => !allowed.includes(k)) ||
      (descriptor.path != null && descriptor.uri != null))) {
    fail('INVALID_INPUT', '仅提交证据位置和检查条件，哈希与回执由核心计算');
  }
  if (descriptor.quote != null && (typeof descriptor.quote !== 'string' || !descriptor.quote.length ||
      descriptor.quote.length > 500)) fail('INVALID_INPUT', 'quote 应为 1–500 个字符');
  if (descriptor.offset != null && (descriptor.quote == null || !Number.isSafeInteger(descriptor.offset) ||
      descriptor.offset < 0)) fail('INVALID_INPUT', 'offset 需要逐字引文和非负整数');
  if (kind === 'command' && descriptor.command !== 'node-check') fail('INVALID_INPUT', '仅支持 node-check');
  if (kind === 'test') {
    if (descriptor.test !== 'json-equals' || !Array.isArray(descriptor.keys) || descriptor.keys.length > 32 ||
        descriptor.keys.some(k => typeof k !== 'string' || k.length > 100)) fail('INVALID_INPUT', '需要有效的 JSON 断言');
    assertScalar(descriptor.expected, 'expected');
  }
  return assertText(descriptor.path ?? descriptor.uri, 'evidence.path', { max: 1000 });
}

async function capture(root, descriptor, replay = false, source) {
  const { id, kind } = descriptor;
  if (kind === 'statement') {
    if (!replay && Object.keys(descriptor).some(k => !['id', 'kind', 'quote'].includes(k))) {
      fail('INVALID_INPUT', '对话摘录只接受原文');
    }
    const quote = assertText(descriptor.quote, 'quote', { max: 500 });
    return { id, kind, quote, uri: null, hash: digest(quote), size: Buffer.byteLength(quote) };
  }
  const uri = checkDescriptor(descriptor, replay);
  const bytes = await source?.(uri) ?? await fileBytes(root, uri);
  const item = { id, kind, uri, hash: digest(bytes), size: bytes.length, ...excerpt(descriptor, bytes) };
  if (kind === 'command') Object.assign(item, syntaxCheck(root, bytes, descriptor));
  if (kind === 'test') Object.assign(item, jsonCheck(bytes, descriptor));
  return item;
}

export function requireReferences(evidence, changes) {
  if (!evidence.length) fail('EVIDENCE_REQUIRED', '至少需要一条可核验的本地依据');
  const ids = new Set(evidence.map(item => item.id));
  if (ids.size !== evidence.length) fail('INVALID_INPUT', '证据编号不能重复');
  for (const change of changes) {
    if (change.evidenceId != null && !ids.has(change.evidenceId)) {
      fail('EVIDENCE_REQUIRED', `无法解析当前决策的依据 ${change.evidenceId}`);
    }
  }
}

export async function captureEvidence(root, specs, options) {
  requireReferences(specs, options.flatMap(o => o.changes));
  const result = [];
  for (const spec of specs) {
    result.push({ ...await capture(root, spec), capturedAt: nowIso() });
  }
  return result;
}

export async function verifyEvidence(root, decision, source) {
  const { evidence, options, draft } = decision;
  requireReferences(evidence, [...options.flatMap(o => o.changes), ...(draft?.changes ?? [])]);
  for (const record of evidence) {
    const { capturedAt, ...expected } = record;
    try {
      const actual = await capture(root, record, true, source);
      if (!Number.isFinite(Date.parse(capturedAt)) || stableStringify(actual) !== stableStringify(expected)) {
        fail('EVIDENCE_STALE', '证据内容或检查结果已经改变');
      }
    } catch (error) {
      if (!(error instanceof AgentBeatError) && !error.code) throw error;
      fail('EVIDENCE_STALE', `证据 ${record.id} 需要重新采集`, { id: record.id, cause: error.code });
    }
  }
  return evidence.map(({ id, kind, hash }) => ({ id, kind, hash, verified: true }));
}
