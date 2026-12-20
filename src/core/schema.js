// Ordinary projects stay on v4. Only explicit migration enables step writes.
// Pure Node, no host imports, no I/O.
import { createHash } from 'node:crypto';
import { AgentBeatError, fail } from './errors.js';
import { nowIso } from './ids.js';
import { DECISION_CONFIRMERS, LOCAL_CONFIRMERS, MULTI_STEPS_SCHEMA_VERSION, validateTimeline } from './timeline.js';

export const SCHEMA_VERSION = 4;
export const STEPS_SCHEMA_VERSION = 5;
export { MULTI_STEPS_SCHEMA_VERSION };

// Early development builds stored steps in v4. They must be readable for
// inspection and migration, but an old writer can still finalize them as a group.
export function migrationTarget(ledger, steps = false, multiSteps = false) {
  if (multiSteps || ledger.schemaVersion === MULTI_STEPS_SCHEMA_VERSION) return MULTI_STEPS_SCHEMA_VERSION;
  if (steps || ledger.schemaVersion === STEPS_SCHEMA_VERSION ||
      (Array.isArray(ledger.artifacts) && ledger.artifacts.some(a => a?.steps !== undefined))) return STEPS_SCHEMA_VERSION;
  return SCHEMA_VERSION;
}

export function assertCurrentLedger(ledger, { steps = false, multiSteps = false } = {}) {
  const target = migrationTarget(ledger, steps, multiSteps);
  if (ledger.schemaVersion === target) return;
  if (target === MULTI_STEPS_SCHEMA_VERSION) {
    fail('MIGRATION_REQUIRED', '跨文件分步需要 v6 账本。请停用旧写入器，运行 agent-beat migrate --multi-steps 查看升级预览');
  }
  fail('MIGRATION_REQUIRED', target === STEPS_SCHEMA_VERSION
    ? '分步执行需要 v5 账本。请停用旧写入器，运行 agent-beat migrate --steps 查看升级预览'
    : '旧格式的 agent-beat 账本只读，请先运行 agent-beat migrate 查看升级预览');
}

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

// How much of the decision-point handoff is automatic. This is a per-scope
// user setting; the core never lets a model set or widen it.
export const PARTICIPATION_MODES = Object.freeze(['auto', 'critical', 'every']);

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

export const REQUEST_ORIGINS = Object.freeze(['author', 'model-relayed', 'imported', 'policy']);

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
  if (value === null || typeof value === 'string' || Number.isFinite(value) || typeof value === 'boolean') {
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
    const key = JSON.stringify([change.entity, change.key]);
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
    .sort((a, b) => {
      const left = JSON.stringify([a.entity, a.key]);
      const right = JSON.stringify([b.entity, b.key]);
      return left < right ? -1 : left > right ? 1 : 0;
    });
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
    recommendationReason: option.recommendationReason == null
      ? null : assertText(option.recommendationReason, `options[${index}].recommendationReason`),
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
    paths: cloneJson(input.paths ?? []),
    dependsOn: cloneJson(input.dependsOn ?? []),
  };
}

export function normalizeEvidenceList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.evidence) {
    fail('INVALID_INPUT', `evidence 必须是数组，最多 ${LIMITS.evidence} 条`);
  }
  const ids = new Set();
  return value.map((item, index) => {
    if (!isPlainObject(item)) fail('INVALID_INPUT', `evidence[${index}] 必须是对象`);
    const id = assertText(item.id, `evidence[${index}].id`, { max: 80 });
    if (ids.has(id)) fail('INVALID_INPUT', '证据编号不能重复');
    ids.add(id);
    return { ...cloneJson(item), id };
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
    participation: { modeByScope: { default: 'auto' } },
    scopes: [{ id: 'default', title: 'Default', status: 'active', createdAt: now }],
    decisions: [],
    facts: [],
    obligations: [],
    artifacts: [],
    requests: [],
    delegations: [],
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
  try {
    return checkLedger(data, verifyHash);
  } catch (error) {
    if (!(error instanceof AgentBeatError) || error.code === 'LEDGER_CORRUPT') throw error;
    fail('LEDGER_CORRUPT', error.message, { cause: error.code });
  }
}

function checkLedger(data, verifyHash) {
  if (!isPlainObject(data)) fail('LEDGER_CORRUPT', 'ledger 必须是对象');
  if (![1, 2, 3, SCHEMA_VERSION, STEPS_SCHEMA_VERSION, MULTI_STEPS_SCHEMA_VERSION].includes(data.schemaVersion)) {
    fail('LEDGER_CORRUPT', `不支持的 schemaVersion：${data.schemaVersion}（最高支持 ${MULTI_STEPS_SCHEMA_VERSION}）`);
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
  if (data.schemaVersion >= 4 || data.participation !== undefined) {
    if (!isPlainObject(data.participation) || !isPlainObject(data.participation.modeByScope)) {
      fail('LEDGER_CORRUPT', 'participation.modeByScope 必须是对象');
    }
    if (data.schemaVersion >= 4) {
      requireRecord(data.scopes.every(s => Object.hasOwn(data.participation.modeByScope, s.id)), '缺少范围参与方式');
      const { updatedAt } = data.participation;
      requireRecord(updatedAt === undefined || (typeof updatedAt === 'string' && Number.isFinite(Date.parse(updatedAt))),
        '参与方式更新时间非法');
    }
    for (const [scopeId, mode] of Object.entries(data.participation.modeByScope)) {
      requireRecord(scopes.has(scopeId) && PARTICIPATION_MODES.includes(mode), '参与模式配置非法');
    }
  }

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
    if ((data.schemaVersion === 1 || fact.status === 'active') &&
        decisionById.get(fact.sourceDecision).status !== DECISION_STATUS.COMMITTED) {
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
    if ((data.schemaVersion === 1 && request.origin === 'policy') ||
        ((data.schemaVersion === 1 || request.origin !== null) && !REQUEST_ORIGINS.includes(request.origin))) {
      fail('LEDGER_CORRUPT', `request ${request.id} 的 origin 非法`);
    }
  }
  if (data.schemaVersion >= 2) validateHistory(data, decisionById);
  if (data.schemaVersion >= 3) {
    assertUniqueIds(data.transactions, 'transactions');
    validateTimeline(data, decisionById);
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

export function recommendedOptionId(options) {
  const recommended = options.filter(item => item.recommended);
  return recommended.length === 1 ? recommended[0].id : null;
}

// Excludes mutable lifecycle fields (status, display time, choice). A change
// to any input shown to a reviewer requires a fresh request.
export function cardHash(projectId, context, decision) {
  const { id, scopeId, title, question, kind, risk, action, options, evidence, draft } = decision;
  const payload = { projectId, context, id, scopeId, title, question, kind, risk, action, options, evidence, draft,
    paths: decision.paths, dependsOn: decision.dependsOn, forkedFrom: decision.forkedFrom, routing: decision.routing };
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function requireRecord(condition, message) {
  if (!condition) fail('LEDGER_CORRUPT', message);
}

function validateHistory(ledger, decisions) {
  const open = new Set();
  const grants = ledger.delegations ?? [];
  assertArray(grants, 'delegations');
  assertUniqueIds(grants, 'delegations');
  const grantById = new Map();
  const activeScopes = new Set();
  for (const grant of grants) {
    requireRecord(LOCAL_CONFIRMERS.includes(grant.confirmedBy) && grant.projectId === ledger.project.id &&
      ledger.scopes.some(s => s.id === grant.scopeId) && Array.isArray(grant.paths) && grant.paths.length &&
      grant.paths.every(p => typeof p === 'string' && p.length) &&
      ['architecture', 'dependency', 'scope', 'content', 'other'].includes(grant.kind) &&
      typeof grant.entity === 'string' && typeof grant.key === 'string' &&
      Number.isSafeInteger(grant.issuedRevision) && grant.issuedRevision > 0 && grant.issuedRevision <= ledger.revision &&
      grant.maxChoices === 5 && grant.durationMinutes === 30 &&
      Date.parse(grant.expiresAt) - Date.parse(grant.issuedAt) === grant.durationMinutes * 60_000,
      '自动授权范围或期限非法');
    if (grant.revokedAt == null) {
      requireRecord(!activeScopes.has(grant.scopeId) && grant.revokedRevision == null, '同一范围重复授权');
      activeScopes.add(grant.scopeId);
    } else {
      requireRecord(Number.isSafeInteger(grant.revokedRevision) && grant.revokedRevision > grant.issuedRevision &&
        grant.revokedRevision <= ledger.revision, '撤销版本不正确');
    }
    grantById.set(grant.id, { grant, used: 0 });
  }
  const requests = new Map(ledger.requests.map(r => [r.id, r]));
  for (const decision of decisions.values()) {
    if (OPEN_DECISION_STATUSES.includes(decision.status)) {
      requireRecord(!open.has(decision.scopeId), `范围 ${decision.scopeId} 有多个未决问题`);
      open.add(decision.scopeId);
    }
    const route = decision.routing;
    if (route !== undefined) {
      requireRecord(isPlainObject(route) && PARTICIPATION_MODES.includes(route.mode) &&
        typeof route.reason === 'string' && /^[A-Z_]{1,80}$/.test(route.reason) &&
        (['critical', 'material', 'routine'].includes(route.level) || route.reason === 'FORK'),
      '决策交接记录非法');
      if (decision.resolvedBy === 'policy') requireRecord(route.reason === 'DELEGATED' &&
        route.mode !== 'every' && (route.mode !== 'critical' || route.level === 'routine'),
      '参与方式不允许自动选择');
    }
    const request = requests.get(decision.requestId);
    if (decision.requestId != null) {
      requireRecord(request?.decisionId === decision.id, `决策 ${decision.id} 与请求不匹配`);
    }
    requireRecord(decision.recommendedOptionId === recommendedOptionId(decision.options),
      `决策 ${decision.id} 的推荐项不一致`);
    if (decision.draft != null) {
      const { origin, optionId, customText, changes, changesOrigin } = decision.draft;
      requireRecord(['author', 'model-relayed'].includes(origin) && Array.isArray(changes), '草稿格式错误');
      requireRecord(changes.length ? (changesOrigin === 'model-relayed' || (changesOrigin === 'author' && origin === 'author')) : changesOrigin === null,
        '草稿差分来源错误');
      if (optionId !== null) {
        requireRecord(decision.options.some(o => o.id === optionId) && customText === null && !changes.length,
          '选项草稿不能覆盖原差分');
      } else {
        assertText(customText, 'draft.customText', { max: 2000 });
        normalizeChanges(changes);
      }
    }
    if (decision.status === 'answered') requireRecord(decision.draft != null, '缺少待确认的原文');
    if (decision.status === 'committed' || (decision.status === 'superseded' && !decision.importedVersion)) {
      if (request?.status === 'legacy') {
        requireRecord(decision.resolvedBy === 'legacy', '历史记录不能作为人工回执');
      } else {
        const resolver = request?.origin === 'policy' ? 'policy' : 'human';
        requireRecord(request?.status === 'consumed' && decision.resolvedBy === resolver, '缺少对应的已消费回执');
      }
    } else if (decision.status !== 'superseded') {
      requireRecord(decision.chosen === null && decision.resolvedBy === null, '未提交的决策不能有最终选择');
    }
  }
  for (const request of ledger.requests) {
    if (request.status === 'legacy') {
      requireRecord(!request.confirmedBy, '历史回执不可声明人工核验');
      continue;
    }
    const d = decisions.get(request.decisionId);
    requireRecord(request.projectId === ledger.project.id && request.scopeId === d.scopeId, '请求不属于这个项目或范围');
    requireRecord(['pending', 'displayed', 'expired', 'superseded', 'answered', 'cancelled', 'consumed'].includes(request.status),
      '请求状态错误');
    requireRecord(Number.isSafeInteger(request.expectedRevision) && request.expectedRevision <= ledger.revision &&
      request.expectedRevision > 0 && Number.isFinite(Date.parse(request.expiresAt)) &&
      /^[0-9a-f]{64}$/.test(request.contentHash), '请求绑定字段错误');
    if (['pending', 'displayed'].includes(request.status)) {
      requireRecord(d.requestId === request.id && OPEN_DECISION_STATUSES.includes(d.status) &&
        request.origin === null && !request.confirmedBy &&
        (request.status === 'pending' ? request.displayedAt === null : Number.isFinite(Date.parse(request.displayedAt))),
      '待处理请求没有指向当前问题');
    }
    if (request.status === 'consumed') {
      requireRecord(d.requestId === request.id && ['committed', 'superseded'].includes(d.status) &&
        Date.parse(request.consumedAt) < Date.parse(request.expiresAt) &&
        request.consumedAt === d.committedAt && d.chosen && typeof request.usedDraft === 'boolean' &&
        stableStringify(request.draft) === stableStringify(d.draft) &&
        request.contentHash === cardHash(ledger.project.id, request.context, d), '已提交的卡片或回执不一致');
      const option = d.options.find(o => o.id === d.chosen?.optionId);
      if (request.origin === 'policy') {
        const usage = grantById.get(request.delegationId);
        const grant = usage?.grant;
        const fileKey = path => process.platform === 'win32' ? path.toLowerCase() : path;
        requireRecord(grant && grant.scopeId === d.scopeId && grant.kind === d.kind && grant.id === d.delegationId &&
          request.context?.delegationId === grant.id && grant.expiresAt === request.expiresAt &&
          grant.issuedRevision < request.expectedRevision && (!grant.revokedRevision || grant.revokedRevision > request.expectedRevision) &&
          Date.parse(request.consumedAt) >= Date.parse(grant.issuedAt) && ++usage.used <= grant.maxChoices &&
          ['medium', 'low'].includes(d.risk) && d.action !== 'gate' && !d.askedAt && !d.draft &&
          !request.displayedAt && !request.confirmedBy && !request.usedDraft && option?.recommendationReason &&
          d.recommendedOptionId === option.id && !option.obligations?.length &&
          Array.isArray(d.paths) && d.paths.length === grant.paths.length &&
          d.paths.map(fileKey).sort().join('\0') === grant.paths.map(fileKey).sort().join('\0') &&
          option.changes.every(c => c.entity === grant.entity && c.key === grant.key), '自动选择与授权范围不一致');
      } else {
        requireRecord(Number.isFinite(Date.parse(request.displayedAt)) && DECISION_CONFIRMERS.includes(request.confirmedBy) &&
          request.origin === (request.usedDraft ? d.draft?.origin : 'author'), '人工回执来源不一致');
      }
      const answer = option?.id ?? d.draft?.customText;
      const changes = option?.changes ?? d.draft?.changes;
      requireRecord(request.usedDraft ? d.draft && d.draft.optionId === d.chosen.optionId : Boolean(option),
        '选择与回复来源不一致');
      requireRecord(answer != null && answer === request.answer && answer === (d.chosen.optionId ?? d.chosen.customText)
        && stableStringify(changes) === stableStringify(d.chosen.changes), '实际选择与确认内容不一致');
    }
  }

  const latest = new Map();
  const activeKeys = new Set();
  for (const fact of ledger.facts) {
    const key = JSON.stringify([fact.entity, fact.key]);
    const source = decisions.get(fact.sourceDecision);
    requireRecord(['committed', 'superseded'].includes(source.status), '事实缺少有效来源');
    requireRecord(Array.isArray(source.chosen?.changes), '事实的来源缺少差分');
    const change = source.chosen.changes.find(c => c?.entity === fact.entity && c.key === fact.key);
    requireRecord(change && change.to === fact.value, `事实 ${fact.id} 与选择不一致`);
    const prior = latest.get(key);
    if (ledger.schemaVersion === 2 && source.resolvedBy !== 'legacy') {
      requireRecord((prior?.id ?? null) === fact.previousFactId, `事实 ${fact.id} 的历史断开`);
    }
    if (fact.previousFactId !== null && ledger.schemaVersion === 2) {
      requireRecord(prior && prior.id === fact.previousFactId && prior.value === change.from &&
        prior.status === 'superseded', `事实 ${fact.id} 的前一版本非法`);
    }
    if (fact.status === 'active') {
      requireRecord(!activeKeys.has(key), '同一实体和键只能有一条生效事实');
      activeKeys.add(key);
    }
    latest.set(key, fact);
  }
}
