// Ledger v1: shape, limits, validation, stable hash.
// Pure Node, no host imports, no I/O.
import { createHash } from 'node:crypto';
import { fail } from './errors.js';
import { nowIso } from './ids.js';

export const SCHEMA_VERSION = 1;

export const DECISION_STATUS = Object.freeze({
  PROPOSED: 'proposed',
  ASKED: 'asked',
  ANSWERED: 'answered',
  COMMITTED: 'committed',
  SUPERSEDED: 'superseded',
  CANCELLED: 'cancelled',
});

export const OPEN_DECISION_STATUSES = Object.freeze([
  DECISION_STATUS.PROPOSED,
  DECISION_STATUS.ASKED,
  DECISION_STATUS.ANSWERED,
]);

export const DECISION_STATUSES = Object.freeze(Object.values(DECISION_STATUS));

export const RISKS = Object.freeze(['low', 'medium', 'high', 'critical']);

export const ACTIONS = Object.freeze(['auto', 'log', 'ask', 'gate']);

export const KINDS = Object.freeze([
  'destructive',
  'data',
  'api',
  'ops',
  'architecture',
  'dependency',
  'scope',
  'content',
  'other',
]);

export const DOMAINS = Object.freeze(['code', 'novel', 'writing', 'research', 'other']);

export const REQUEST_ORIGINS = Object.freeze(['author', 'model-relayed', 'imported']);

export const OBLIGATION_STATUSES = Object.freeze(['open', 'done', 'waived']);

export const LIMITS = Object.freeze({
  projectName: 80,
  title: 120,
  question: 500,
  label: 80,
  action: 500,
  listItem: 200,
  listMax: 12,
  changesPerOption: 8,
  minOptions: 2,
  maxOptions: 4,
  evidence: 32,
  obligationText: 200,
  maxOpenDecisions: 5,
});

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function cloneJson(value) {
  return structuredClone(value);
}

export function toPosix(path) {
  return String(path).replace(/\\/g, '/');
}

export function assertText(value, field, { min = 1, max = 500, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (!required) return '';
    fail('INVALID_INPUT', `${field} 不能为空`);
  }
  if (typeof value !== 'string') fail('INVALID_INPUT', `${field} 必须是字符串`);
  const text = value.trim();
  if (text.length < min) fail('INVALID_INPUT', `${field} 至少 ${min} 个字符`);
  if (text.length > max) fail('INVALID_INPUT', `${field} 最多 ${max} 个字符`);
  return text;
}

export function assertScalar(value, field) {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  fail('INVALID_INPUT', `${field} 必须是字符串、数字、布尔或 null`);
}

function normalizeStringList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', `${field} 必须是字符串数组`);
  if (value.length > LIMITS.listMax) fail('INVALID_INPUT', `${field} 最多 ${LIMITS.listMax} 项`);
  return value.map((item, index) => assertText(item, `${field}[${index}]`, { max: LIMITS.listItem }));
}

function normalizeChange(change, index) {
  if (!isPlainObject(change)) fail('INVALID_INPUT', `changes[${index}] 必须是对象`);
  const entity = assertText(change.entity, `changes[${index}].entity`, { max: 80 });
  const key = assertText(change.key, `changes[${index}].key`, { max: 80 });
  if (!Object.prototype.hasOwnProperty.call(change, 'from')) {
    fail('INVALID_INPUT', `changes[${index}] 缺少 from`);
  }
  if (!Object.prototype.hasOwnProperty.call(change, 'to')) {
    fail('INVALID_INPUT', `changes[${index}] 缺少 to`);
  }
  const from = assertScalar(change.from, `changes[${index}].from`);
  const to = assertScalar(change.to, `changes[${index}].to`);
  if (stableStringify(from) === stableStringify(to)) {
    fail('NO_OP_CHANGE', `changes[${index}] 的 from 与 to 相同（${entity}/${key}）`);
  }
  return {
    entity,
    key,
    from,
    to,
    evidenceId: change.evidenceId === undefined || change.evidenceId === null
      ? null
      : assertText(change.evidenceId, `changes[${index}].evidenceId`, { max: 80 }),
  };
}

export function normalizeChanges(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'changes 必须是数组');
  if (value.length > LIMITS.changesPerOption) {
    fail('INVALID_INPUT', `changes 最多 ${LIMITS.changesPerOption} 项`);
  }
  const changes = value.map((change, index) => normalizeChange(change, index));
  const seen = new Set();
  for (const change of changes) {
    const key = `${change.entity}\u0000${change.key}`;
    if (seen.has(key)) fail('INVALID_INPUT', `changes 有重复的 entity/key：${change.entity}/${change.key}`);
    seen.add(key);
  }
  return changes;
}

function normalizeObligations(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'obligations 必须是数组');
  if (value.length > 6) fail('INVALID_INPUT', 'obligations 最多 6 项');
  return value.map((item, index) => {
    if (typeof item === 'string') {
      return { text: assertText(item, `obligations[${index}]`, { max: LIMITS.obligationText }), due: null };
    }
    if (!isPlainObject(item)) fail('INVALID_INPUT', `obligations[${index}] 必须是字符串或对象`);
    return {
      text: assertText(item.text, `obligations[${index}].text`, { max: LIMITS.obligationText }),
      due: item.due === undefined || item.due === null ? null : assertText(item.due, `obligations[${index}].due`, { max: 80 }),
    };
  });
}

function changesSignature(changes) {
  const ordered = [...changes]
    .map((change) => ({ entity: change.entity, key: change.key, from: change.from, to: change.to }))
    .sort((a, b) => `${a.entity}\u0000${a.key}`.localeCompare(`${b.entity}\u0000${b.key}`));
  return JSON.stringify(ordered);
}

function normalizeOption(option, index) {
  if (!isPlainObject(option)) fail('INVALID_INPUT', `options[${index}] 必须是对象`);
  const fallbackId = String.fromCharCode(97 + index);
  const id = option.id === undefined || option.id === null || option.id === ''
    ? fallbackId
    : assertText(option.id, `options[${index}].id`, { max: 40 });
  const statusQuo = option.statusQuo === true;
  const changes = normalizeChanges(option.changes);
  if (statusQuo && changes.length > 0) {
    fail('INVALID_INPUT', `options[${index}] 是 statusQuo，不能同时有 changes`);
  }
  if (!statusQuo && changes.length === 0) {
    fail('OPTION_REQUIRES_CHANGES', `options[${index}] 必须至少有一个 change，或显式 statusQuo:true`);
  }
  const noChangeReason = statusQuo
    ? assertText(option.noChangeReason, `options[${index}].noChangeReason`, { max: LIMITS.listItem })
    : null;
  return {
    id,
    label: assertText(option.label, `options[${index}].label`, { max: LIMITS.label }),
    action: assertText(option.action, `options[${index}].action`, { max: LIMITS.action }),
    costs: normalizeStringList(option.costs, `options[${index}].costs`),
    outcomes: normalizeStringList(option.outcomes, `options[${index}].outcomes`),
    informationGain: normalizeStringList(option.informationGain, `options[${index}].informationGain`),
    risks: normalizeStringList(option.risks, `options[${index}].risks`),
    changes,
    obligations: normalizeObligations(option.obligations),
    statusQuo,
    noChangeReason,
    recommended: option.recommended === true,
  };
}

export function normalizeOptions(options) {
  if (!Array.isArray(options)) fail('INVALID_INPUT', 'options 必须是数组');
  if (options.length < LIMITS.minOptions || options.length > LIMITS.maxOptions) {
    fail('INVALID_INPUT', `options 必须是 ${LIMITS.minOptions}–${LIMITS.maxOptions} 个`);
  }
  const normalized = options.map((option, index) => normalizeOption(option, index));
  const ids = new Set();
  let statusQuoCount = 0;
  const signatures = new Map();
  for (const option of normalized) {
    if (ids.has(option.id)) fail('INVALID_INPUT', `options id 重复：${option.id}`);
    ids.add(option.id);
    if (option.statusQuo) statusQuoCount += 1;
    if (!option.statusQuo) {
      const signature = changesSignature(option.changes);
      if (signatures.has(signature)) {
        fail('DUPLICATE_CHANGES', `options ${signatures.get(signature)} 与 ${option.id} 的 changes 相同`);
      }
      signatures.set(signature, option.id);
    }
  }
  if (statusQuoCount > 1) fail('INVALID_INPUT', '最多只能有一个 statusQuo 选项');
  return normalized;
}

export function normalizeDecisionInput(input) {
  if (!isPlainObject(input)) fail('INVALID_INPUT', 'decision 输入必须是对象');
  const kind = input.kind === undefined ? 'other' : String(input.kind);
  if (!KINDS.includes(kind)) fail('INVALID_INPUT', `kind 必须是 ${KINDS.join('/')}`);
  const risk = input.risk === undefined || input.risk === null ? null : String(input.risk);
  if (risk !== null && !RISKS.includes(risk)) fail('INVALID_INPUT', `risk 必须是 ${RISKS.join('/')}`);
  return {
    scopeId: input.scopeId === undefined || input.scopeId === null || input.scopeId === ''
      ? 'default'
      : assertText(input.scopeId, 'scopeId', { max: 80 }),
    title: assertText(input.title, 'title', { max: LIMITS.title }),
    question: assertText(input.question, 'question', { max: LIMITS.question }),
    kind,
    risk,
    options: normalizeOptions(input.options),
    evidence: normalizeEvidenceList(input.evidence),
  };
}

export function normalizeEvidenceList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'evidence 必须是数组');
  if (value.length > LIMITS.evidence) fail('INVALID_INPUT', `evidence 最多 ${LIMITS.evidence} 条`);
  return value.map((item, index) => {
    if (!isPlainObject(item)) fail('INVALID_INPUT', `evidence[${index}] 必须是对象`);
    return {
      id: assertText(item.id, `evidence[${index}].id`, { max: 80 }),
      kind: assertText(item.kind, `evidence[${index}].kind`, { max: 40 }),
      uri: assertText(item.uri, `evidence[${index}].uri`, { max: 500 }),
      hash: assertText(item.hash, `evidence[${index}].hash`, { max: 128 }),
      quote: item.quote === undefined || item.quote === null
        ? null
        : assertText(item.quote, `evidence[${index}].quote`, { max: 500 }),
      capturedAt: item.capturedAt === undefined || item.capturedAt === null
        ? null
        : assertText(item.capturedAt, `evidence[${index}].capturedAt`, { max: 40 }),
    };
  });
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  if (value === undefined) return 'null';
  return JSON.stringify(value);
}

export function computeLedgerHash(data) {
  const copy = cloneJson(data);
  if (!isPlainObject(copy.integrity)) copy.integrity = { algorithm: 'sha256', ledgerHash: null };
  copy.integrity.ledgerHash = null;
  return createHash('sha256').update(stableStringify(copy), 'utf8').digest('hex');
}

export function emptyLedger({ name, root, domain = 'code', now = nowIso() } = {}) {
  const projectName = assertText(name, 'project.name', { max: LIMITS.projectName });
  const projectRoot = assertText(root, 'project.root', { max: 1000 });
  const normalizedDomain = String(domain);
  if (!DOMAINS.includes(normalizedDomain)) fail('INVALID_INPUT', `domain 必须是 ${DOMAINS.join('/')}`);
  const data = {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    project: {
      id: `proj_${createHash('sha256').update(`${projectName}\u0000${projectRoot}\u0000${now}`).digest('hex').slice(0, 16)}`,
      name: projectName,
      root: toPosix(projectRoot),
      domain: normalizedDomain,
      createdAt: now,
      updatedAt: now,
    },
    settings: {
      policy: 'balanced',
      protectedGlobs: ['**/*'],
      maxQuestionsPerTask: LIMITS.maxOpenDecisions,
      allowFreeText: true,
      failOpen: true,
    },
    scopes: [{ id: 'default', title: 'Default', status: 'active', createdAt: now }],
    decisions: [],
    facts: [],
    obligations: [],
    artifacts: [],
    requests: [],
    transactions: [],
    audit: [],
    integrity: { algorithm: 'sha256', ledgerHash: null },
  };
  data.integrity.ledgerHash = computeLedgerHash(data);
  return data;
}

function assertArray(value, field) {
  if (!Array.isArray(value)) fail('LEDGER_CORRUPT', `${field} 必须是数组`);
}

function assertUniqueIds(list, field) {
  const seen = new Set();
  for (const item of list) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || item.id === '') {
      fail('LEDGER_CORRUPT', `${field} 有条目缺少 id`);
    }
    if (seen.has(item.id)) fail('LEDGER_CORRUPT', `${field} id 重复：${item.id}`);
    seen.add(item.id);
  }
  return seen;
}

function validateOptionRecord(option, index) {
  if (!isPlainObject(option)) fail('LEDGER_CORRUPT', `options[${index}] 必须是对象`);
  assertText(option.id, `options[${index}].id`, { max: 40 });
  assertText(option.label, `options[${index}].label`, { max: LIMITS.label });
  assertText(option.action, `options[${index}].action`, { max: LIMITS.action });
  if (!Array.isArray(option.changes)) fail('LEDGER_CORRUPT', `options[${index}].changes 必须是数组`);
  if (option.changes.length > LIMITS.changesPerOption) {
    fail('LEDGER_CORRUPT', `options[${index}].changes 超过上限`);
  }
  for (const change of option.changes) {
    assertText(change.entity, `options[${index}].changes.entity`, { max: 80 });
    assertText(change.key, `options[${index}].changes.key`, { max: 80 });
    assertScalar(change.from, `options[${index}].changes.from`);
    assertScalar(change.to, `options[${index}].changes.to`);
  }
  if (option.obligations !== undefined) {
    if (!Array.isArray(option.obligations)) fail('LEDGER_CORRUPT', `options[${index}].obligations 必须是数组`);
    for (const obligation of option.obligations) {
      assertText(obligation.text, `options[${index}].obligations.text`, { max: LIMITS.obligationText });
    }
  }
}

function validateDecisionRecord(decision, scopes, requests) {
  if (!isPlainObject(decision)) fail('LEDGER_CORRUPT', 'decision 必须是对象');
  assertText(decision.id, 'decision.id', { max: 80 });
  assertText(decision.scopeId, 'decision.scopeId', { max: 80 });
  if (!scopes.has(decision.scopeId)) fail('LEDGER_CORRUPT', `decision ${decision.id} 指向不存在的 scope`);
  assertText(decision.title, 'decision.title', { max: LIMITS.title });
  assertText(decision.question, 'decision.question', { max: LIMITS.question });
  if (!KINDS.includes(decision.kind)) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 kind 非法`);
  if (!RISKS.includes(decision.risk)) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 risk 非法`);
  if (!ACTIONS.includes(decision.action)) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 action 非法`);
  if (!DECISION_STATUSES.includes(decision.status)) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 status 非法`);
  if (!Array.isArray(decision.options) || decision.options.length < LIMITS.minOptions || decision.options.length > LIMITS.maxOptions) {
    fail('LEDGER_CORRUPT', `decision ${decision.id} 的 options 数量非法`);
  }
  decision.options.forEach(validateOptionRecord);
  const optionIds = new Set(decision.options.map((option) => option.id));
  if (optionIds.size !== decision.options.length) {
    fail('LEDGER_CORRUPT', `decision ${decision.id} 有重复的 option id`);
  }
  if (decision.status === DECISION_STATUS.COMMITTED) {
    if (!isPlainObject(decision.chosen)) fail('LEDGER_CORRUPT', `decision ${decision.id} committed 但缺少 chosen`);
    if (decision.chosen.source === 'author-custom') {
      assertText(decision.chosen.customText, `decision ${decision.id}.chosen.customText`, { max: 2000 });
      if (!Array.isArray(decision.chosen.changes)) {
        fail('LEDGER_CORRUPT', `decision ${decision.id} 的 author-custom chosen 缺少 changes`);
      }
    } else if (!optionIds.has(decision.chosen.optionId)) {
      fail('LEDGER_CORRUPT', `decision ${decision.id} 的 chosen.optionId 不存在`);
    }
    if (typeof decision.requestId !== 'string' || decision.requestId === '') {
      fail('LEDGER_CORRUPT', `decision ${decision.id} committed 但缺少 requestId`);
    }
    const request = requests.find((item) => item.id === decision.requestId);
    if (!request) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 requestId 不存在`);
    if (request.decisionId !== decision.id) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 request 指向别的 decision`);
  }
  if (!Array.isArray(decision.evidence)) fail('LEDGER_CORRUPT', `decision ${decision.id} 的 evidence 必须是数组`);
}

export function validateLedger(data, { verifyHash = true } = {}) {
  if (!isPlainObject(data)) fail('LEDGER_CORRUPT', 'ledger 必须是对象');
  if (data.schemaVersion !== SCHEMA_VERSION) {
    fail('LEDGER_CORRUPT', `不支持的 schemaVersion：${data.schemaVersion}（当前 ${SCHEMA_VERSION}）`);
  }
  if (!Number.isSafeInteger(data.revision) || data.revision < 0) fail('LEDGER_CORRUPT', 'revision 必须是非负整数');
  if (!isPlainObject(data.project)) fail('LEDGER_CORRUPT', 'project 必须是对象');
  assertText(data.project.id, 'project.id', { max: 80 });
  assertText(data.project.name, 'project.name', { max: LIMITS.projectName });
  assertText(data.project.root, 'project.root', { max: 1000 });
  if (!DOMAINS.includes(data.project.domain)) fail('LEDGER_CORRUPT', 'project.domain 非法');
  if (!isPlainObject(data.settings)) fail('LEDGER_CORRUPT', 'settings 必须是对象');
  if (!Number.isSafeInteger(data.settings.maxQuestionsPerTask) || data.settings.maxQuestionsPerTask < 1) {
    fail('LEDGER_CORRUPT', 'settings.maxQuestionsPerTask 必须是正整数');
  }
  assertArray(data.scopes, 'scopes');
  if (data.scopes.length === 0) fail('LEDGER_CORRUPT', 'scopes 不能为空');
  const scopes = assertUniqueIds(data.scopes, 'scopes');

  for (const field of ['decisions', 'facts', 'obligations', 'artifacts', 'requests', 'transactions', 'audit']) {
    assertArray(data[field], field);
  }
  assertUniqueIds(data.decisions, 'decisions');
  assertUniqueIds(data.facts, 'facts');
  assertUniqueIds(data.obligations, 'obligations');
  assertUniqueIds(data.artifacts, 'artifacts');
  assertUniqueIds(data.requests, 'requests');
  assertUniqueIds(data.audit, 'audit');

  for (const decision of data.decisions) validateDecisionRecord(decision, scopes, data.requests);
  const decisionById = new Map(data.decisions.map((decision) => [decision.id, decision]));
  for (const fact of data.facts) {
    assertText(fact.entity, 'fact.entity', { max: 80 });
    assertText(fact.key, 'fact.key', { max: 80 });
    assertScalar(fact.value, 'fact.value');
    if (!decisionById.has(fact.sourceDecision)) fail('LEDGER_CORRUPT', `fact ${fact.id} 的 sourceDecision 不存在`);
    if (decisionById.get(fact.sourceDecision).status !== DECISION_STATUS.COMMITTED) {
      fail('LEDGER_CORRUPT', `fact ${fact.id} 来自未 committed 的 decision`);
    }
    if (!['active', 'superseded'].includes(fact.status)) fail('LEDGER_CORRUPT', `fact ${fact.id} 的 status 非法`);
  }
  for (const obligation of data.obligations) {
    assertText(obligation.text, 'obligation.text', { max: LIMITS.obligationText });
    if (!OBLIGATION_STATUSES.includes(obligation.status)) fail('LEDGER_CORRUPT', `obligation ${obligation.id} 的 status 非法`);
    if (!decisionById.has(obligation.sourceDecision)) fail('LEDGER_CORRUPT', `obligation ${obligation.id} 的 sourceDecision 不存在`);
  }
  for (const request of data.requests) {
    assertText(request.id, 'request.id', { max: 80 });
    assertText(request.decisionId, 'request.decisionId', { max: 80 });
    if (!decisionById.has(request.decisionId)) fail('LEDGER_CORRUPT', `request ${request.id} 指向不存在的 decision`);
    if (!REQUEST_ORIGINS.includes(request.origin)) fail('LEDGER_CORRUPT', `request ${request.id} 的 origin 非法`);
  }
  if (!isPlainObject(data.integrity) || typeof data.integrity.ledgerHash !== 'string') {
    fail('LEDGER_CORRUPT', 'integrity.ledgerHash 缺失');
  }
  if (verifyHash) {
    const actual = computeLedgerHash(data);
    if (actual !== data.integrity.ledgerHash) {
      fail('LEDGER_CORRUPT', 'ledgerHash 不匹配，账本可能被篡改或写坏', {
        expected: data.integrity.ledgerHash,
        actual,
      });
    }
  }
  return data;
}
