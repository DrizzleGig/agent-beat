'use strict';

const $ = id => document.getElementById(id);
const STATUS = {
  committed: '当前生效', superseded: '已撤回', proposed: '待选择',
  asked: '待回答', answered: '草稿待确认', cancelled: '已取消',
};
const ORIGIN = { human: '人工选择', policy: '自动采用', legacy: '历史记录' };
const TIMELINE = {
  init: '初始化项目', plan: '提出决定', request: '请求确认', ask: '展示问题',
  redisplay: '重新展示', draft: '保存草稿', commit: '确认决定', cancel: '取消',
  'auto-choice': '自动采用', superseded: '请求已被替换', expired: '请求过期',
  'artifact-prepare': '准备写前快照', 'artifact-record': '登记实际文件',
  'artifact-prepare-steps': '准备分步执行', 'artifact-step': '登记步骤', 'artifact-seal': '封存部分结果',
  'artifact-abort': '放弃产物操作', revert: '执行回退', fork: '创建改选分支',
  migrate: '升级账本',
};
const HEALTH = {
  'project directory': '项目目录', '.agent-beat directory': '元数据目录',
  'ledger file': '账本文件', lock: '写锁', 'schema/ledgerHash': '账本完整性',
  scopes: '范围', 'pending decisions': '待确认决定', backup: '备份',
};
const ARTIFACT = { prepared: '写前快照', recorded: '已登记', reverted: '已回退' };
const OUTPUT = {
  missing: '缺失产物', prepared: '写前快照', recorded: '已登记未核验',
  verified: '当前核验通过', 'check-failed': '检查失败', unmatched: '未能核对全部已选变化', legacy: '历史记录',
};
const OPEN = new Set(['proposed', 'asked', 'answered']);
const POLL_MS = 2500;
let snapshot = null;
let selected = null;
let beforeSearch = null;
let pollTimer = null;
let rotateTimer = null;
let loading = false;
let lastRevision = null;
let preview = null;
let comparison = null;
let health = null;
let applying = false;

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function add(parent, tag, className, text) {
  const node = create(tag, className, text);
  parent.append(node);
  return node;
}

function clear(element) {
  element.replaceChildren();
}

function valueText(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  return String(value);
}

function statusClass(status) {
  if (status === 'committed') return 'badge green';
  if (status === 'superseded') return 'badge amber';
  return 'badge amber';
}

function outputClass(status) {
  if (status === 'verified') return 'badge green';
  if (status === 'check-failed' || status === 'unmatched') return 'badge red';
  if (status === 'recorded') return 'badge amber';
  if (status === 'missing') return 'badge red';
  return 'badge';
}

function outputBadge(line, output, path) {
  if (output.reviewPaths && output.status !== 'check-failed') {
    const review = path ? output.reviewPaths.includes(path) : output.reviewPaths.length > 0;
    if (review) return add(line, 'span', 'badge amber', '文件已变化');
    const updated = !path || output.history.some(link => link.path === path);
    return add(line, 'span', 'badge', updated ? '文件已有后续登记' : '文件与登记一致');
  }
  return add(line, 'span', outputClass(output.status), OUTPUT[output.status] || output.status);
}

function originText(resolvedBy) {
  return ORIGIN[resolvedBy] || '尚未选择';
}

function hashText(image, fallback) {
  if (!image) return fallback;
  if (!image.existed) return '原先不存在';
  return image.hash ? image.hash.slice(0, 10) : fallback;
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  if (rotateTimer) clearInterval(rotateTimer);
  pollTimer = null;
  rotateTimer = null;
}

function showBanner(message) {
  const banner = $('banner');
  banner.textContent = message;
  banner.hidden = false;
}

function hideBanner() {
  $('banner').hidden = true;
}

function showAuth() {
  stopPolling();
  localEdits.clear();
  $('app').hidden = true;
  $('auth').hidden = false;
}

function renderHeader() {
  $('project').textContent = snapshot.project.name + ' · ' + snapshot.project.domain;
  $('stamp').textContent = '范围 ' + snapshot.scope.id + ' · r' + snapshot.revision + ' · ' +
    new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const facts = snapshot.context.facts.length;
  const obligations = snapshot.context.obligations.length;
  const pending = snapshot.context.pending.length;
  const outputs = snapshot.context.outputs.length;
  $('summary').textContent = facts + ' 条生效事实 · ' + obligations + ' 项开放待办 · ' +
    pending + ' 个待确认问题 · ' + outputs + ' 个产物';
  const participation = snapshot.participation;
  if ($('mode-select').dataset.revision !== String(snapshot.revision)) {
    $('mode-select').value = participation.mode;
    $('mode-select').dataset.revision = String(snapshot.revision);
  }
  $('mode-summary').textContent = participation.label + ' · ' + participation.description;
  $('summary').textContent += ' · ' + participation.label;
  $('auto').textContent = snapshot.auto
    ? (participation.mode === 'every' ? '已暂停使用授权 ' : '自动授权 ') + snapshot.auto.id + ' · ' + snapshot.auto.kind + ' · ' +
      snapshot.auto.entity + ' / ' + snapshot.auto.key + ' · 剩余 ' + snapshot.auto.remaining +
      ' 次 · 到期 ' + snapshot.auto.expiresAt
    : '自动授权未启用';
  document.title = 'r' + snapshot.revision + ' · 实时面板 · agent-beat';
}

function renderFacts() {
  const box = $('facts');
  clear(box);
  if (!snapshot.context.facts.length) {
    add(box, 'p', 'empty', '没有生效事实。');
    return;
  }
  for (const fact of snapshot.context.facts) {
    const row = add(box, 'div', 'item');
    add(row, 'span', 'mono', fact.entity + ' / ' + fact.key + ' = ' + valueText(fact.value));
    add(row, 'span', 'small muted', fact.valueType + ' · 来源 ' + fact.sourceDecision +
      (fact.sourceScopeId && fact.sourceScopeId !== snapshot.scope.id ? ' · 范围 ' + fact.sourceScopeId : ''));
  }
}

function renderObligations() {
  const box = $('obligations');
  clear(box);
  if (!snapshot.context.obligations.length) {
    add(box, 'p', 'empty', '没有开放待办。');
    return;
  }
  for (const obligation of snapshot.context.obligations) {
    const row = add(box, 'div', 'item');
    add(row, 'span', null, obligation.text);
    add(row, 'span', 'small muted', '状态 ' + obligation.status + ' · 来源 ' + obligation.sourceDecision +
      (obligation.due ? ' · 到期 ' + obligation.due : ''));
  }
}

function renderPending() {
  const box = $('pending');
  clear(box);
  if (!snapshot.context.pending.length) {
    add(box, 'p', 'empty', '没有待确认问题。');
    return;
  }
  for (const entry of snapshot.context.pending) {
    const button = add(box, 'button', 'item item-button');
    button.type = 'button';
    const line = add(button, 'span', 'rowline');
    add(line, 'span', 'mono', entry.id);
    add(line, 'span', 'badge amber', STATUS[entry.status] || entry.status);
    add(button, 'span', null, entry.title);
    add(button, 'span', 'small muted', entry.question);
    button.addEventListener('click', () => selectNode(entry.id, true));
  }
}

function renderOutputs() {
  const box = $('outputs');
  clear(box);
  if (!snapshot.context.outputs.length) {
    add(box, 'p', 'empty', '没有登记产物。');
    return;
  }
  for (const output of snapshot.context.outputs) {
    const button = add(box, 'button', 'item item-button');
    button.type = 'button';
    const line = add(button, 'span', 'rowline');
    add(line, 'span', 'mono', output.decisionId);
    outputBadge(line, output);
    if (output.operationId) add(line, 'span', 'mono muted', output.operationId);
    const extra = output.reviewPaths?.length ? '请核对工作区文件　' + output.reviewPaths.join('、')
      : output.problem && !output.reviewPaths ? '问题 ' + output.problem
      : output.files?.length ? output.files.length + ' 份文件' : '';
    if (extra) add(button, 'span', 'small muted', extra);
    button.addEventListener('click', () => selectNode(output.decisionId, true));
  }
}

function renderTimeline() {
  const box = $('timeline');
  clear(box);
  if (!snapshot.timeline?.length) {
    add(box, 'p', 'empty', '没有时间线记录。');
    return;
  }
  for (const entry of snapshot.timeline) {
    const label = TIMELINE[entry.action] || entry.action;
    const time = entry.at ? new Date(entry.at).toLocaleString('zh-CN', { hour12: false }) : '';
    if (entry.decisionId) {
      const button = add(box, 'button', 'item item-button');
      button.type = 'button';
      const line = add(button, 'span', 'line');
      add(line, 'span', null, label);
      add(line, 'span', 'small muted', time);
      add(button, 'span', 'small muted', entry.title || entry.decisionId);
      button.addEventListener('click', () => selectNode(entry.decisionId, true));
    } else {
      const row = add(box, 'div', 'item');
      const line = add(row, 'span', 'line');
      add(line, 'span', null, label);
      add(line, 'span', 'small muted', time);
      if (entry.title) add(row, 'span', 'small muted', entry.title);
    }
  }
}

function nodeSearchText(node) {
  return [
    node.id, node.title, node.question, node.answer, node.scopeId,
    ...(node.paths || []),
    ...(node.options || []).flatMap(option => [
      option.label, option.action, option.reason, option.noChangeReason,
    ]),
  ].filter(Boolean).join(' ').toLowerCase();
}

// Keep edits in this page only. Opening another node or polling must never
// turn them into a saved draft or reuse them for a different decision.
const localEdits = new Map();
const folded = new Set();
function initialSelection(nodes) {
  const work = snapshot.context.work;
  return work.items[0]?.decisionId ?? work.latestId ?? nodes.at(-1)?.id ?? null;
}

function renderWork() {
  const { latestId, counts, items } = snapshot.context.work;
  const current = snapshot.tree.nodes.find(d => d.id === selected);
  const position = $('position'), next = $('next'), list = $('work-list');
  for (const el of [position, next, list]) clear(el);
  add(position, 'span', 'small muted', '当前查看 · ' + (current?.scopeId ?? snapshot.scope.id));
  add(position, 'strong', null, current ? current.id + ' · ' + STATUS[current.status] : '未选中决定');
  if (current?.forkedFrom) add(position, 'span', 'small', '改选自 ' + current.forkedFrom);
  if (latestId && latestId !== selected) nodeLink(position, latestId, '最近生效 ' + latestId);
  add(next, 'span', 'small muted', '下一步');
  const item = items[0];
  if (item) {
    const button = add(next, 'button', 'work-jump', item.label + ' · ' + item.decisionId);
    button.addEventListener('click', () => goToWork(item));
    const decision = snapshot.tree.nodes.find(n => n.id === item.decisionId);
    add(next, 'span', 'small', item.path ?? decision?.title);
  } else add(next, 'strong', null, '当前范围没有待处理项');
  const dropdown = $('unfinished');
  dropdown.querySelector('summary').textContent = '未完成 ' + items.length + ' 项';
  add(list, 'span', 'small muted', '待确认 ' + counts.decisions + ' · 产物 ' + counts.outputs + ' · 待办 ' + counts.obligations);
  const titles = new Map(snapshot.tree.nodes.map(d => [d.id, d.title]));
  const obligations = new Map(snapshot.context.obligations.map(o => [o.id, o.text]));
  for (const task of items) {
    const button = add(list, 'button', 'item item-button');
    add(button, 'strong', null, task.decisionId + ' · ' + task.label);
    add(button, 'span', 'small muted', task.path ?? obligations.get(task.obligationId) ?? titles.get(task.decisionId));
    button.addEventListener('click', () => goToWork(task));
  }
}

function goToWork(item) {
  $('unfinished').open = false;
  selectNode(item.decisionId, true);
  const section = item.obligationId ? 'obligations' : ['choose', 'review-draft', 'complete-draft'].includes(item.action)
    ? 'choice' : 'files';
  const target = $('detail').querySelector('[data-part="' + section + '"]') ?? $('detail');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

function matchesLine(output, target) {
  const path = target[1].replaceAll('\\', '/').replace(/^\.\//, '');
  const line = Number(target[2]);
  const at = (file, span) => span && (file === path || file.endsWith('/' + path)) &&
    span.startLine <= line && line <= span.endLine;
  return output?.locations?.some(loc => loc.state === 'applied' && at(loc.path.toLowerCase(), loc.after)) ||
    output?.history?.some(link => link.current && link.locations?.some(loc =>
      loc.mapping?.status === 'mapped' && at(link.path.toLowerCase(), loc.mapping)));
}

function nodeLink(parent, id, label) {
  const node = snapshot.tree.nodes.find(item => item.id === id);
  if (!node) {
    add(parent, 'span', 'small muted', id);
    return;
  }
  const button = add(parent, 'button', 'link', label || (id + ' ' + node.title));
  button.type = 'button';
  button.addEventListener('click', () => selectNode(id, true));
}

const parentOf = node => node.forkedFrom ?? node.dependsOn.at(-1);

function routeFocus(id, fold = false) {
  const selector = fold ? '[data-fold]' : '[data-node]';
  const target = [...$('routes').querySelectorAll(selector)].find(b =>
    (fold ? b.dataset.fold : b.dataset.node) === id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}

function renderRoutes() {
  const routes = $('routes');
  clear(routes);
  const nodes = snapshot.tree.nodes;
  const keyword = $('search').value.trim().toLowerCase();
  const lineQuery = /^(.+\.[^/\\:]+):(\d+)$/.exec(keyword);
  const outputs = new Map(snapshot.context.outputs.map(o => [o.decisionId, o]));
  const parents = new Set(nodes.map(parentOf).filter(Boolean));
  const levels = new Map(), hidden = new Set();
  for (const node of nodes) {
    const parent = parentOf(node);
    if (parent && (folded.has(parent) || hidden.has(parent))) hidden.add(node.id);
    levels.set(node.id, parent && levels.has(parent) ? levels.get(parent) + 1 : 0);
  }
  const filtered = nodes.filter(node => !keyword ? !hidden.has(node.id) :
    lineQuery ? matchesLine(outputs.get(node.id), lineQuery) : nodeSearchText(node).includes(keyword));
  if (!filtered.some(node => node.id === selected)) selected = filtered[0]?.id ?? null;
  if (preview?.id !== selected) preview = null;
  renderWork();
  $('count').textContent = filtered.length + ' / ' + nodes.length + ' 个节点';
  if (!filtered.length && keyword) {
    const reset = add(routes, 'button', 'link', '没有匹配，清空搜索');
    reset.onclick = () => { clearSearch(); $('search').focus(); };
  }
  for (const [index, node] of filtered.entries()) {
    const row = add(routes, 'div', 'node' + (node.id === selected ? ' active' : '') +
      (node.status === 'superseded' ? ' past' : ''));
    row.dataset.depth = String(keyword ? 0 : Math.min(levels.get(node.id), 4));
    const canFold = !keyword && parents.has(node.id);
    const collapsed = folded.has(node.id);
    const toggle = fromFold => {
      if (collapsed) folded.delete(node.id);
      else folded.add(node.id);
      const current = selected;
      renderRoutes();
      if (!selected || selected !== current) { selected = node.id; renderRoutes(); renderDetail(); }
      routeFocus(node.id, fromFold);
    };
    if (canFold) {
      const fold = add(row, 'button', 'fold');
      fold.dataset.fold = node.id;
      fold.setAttribute('aria-expanded', String(!collapsed));
      fold.setAttribute('aria-label', (collapsed ? '展开分支 ' : '收起分支 ') + node.id);
      fold.onclick = () => toggle(true);
    }
    const button = add(row, 'button', 'node-main');
    button.type = 'button';
    button.dataset.node = node.id;
    button.setAttribute('aria-pressed', String(node.id === selected));
    if (node.id === selected) button.setAttribute('aria-current', 'true');
    const line = add(button, 'span', 'rowline');
    add(line, 'span', 'mono', node.id);
    add(line, 'span', null, node.status === 'superseded' ? '原路线' : originText(node.resolvedBy));
    add(button, 'strong', null, node.title + (node.forkedFrom ? ' · 改选' : ''));
    add(button, 'span', 'small muted', node.answer || STATUS[node.status] || node.status);
    button.addEventListener('click', () => {
      selectNode(node.id);
      $('detail').focus({ preventScroll: true });
      if (matchMedia('(max-width: 800px)').matches) $('detail').scrollIntoView({ block: 'start' });
    });
    button.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      const key = event.key;
      if (canFold && (key === 'ArrowLeft' && !collapsed || key === 'ArrowRight' && collapsed)) {
        event.preventDefault();
        toggle(false);
        return;
      }
      const at = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: filtered.length - 1 }[key];
      const target = (key === 'ArrowLeft' && !keyword) ? parentOf(node) :
        (key === 'ArrowRight' && canFold) ? filtered.find(n => parentOf(n) === node.id)?.id : filtered[at]?.id;
      if (!target) return;
      event.preventDefault();
      selectNode(target);
      routeFocus(target);
    });
  }
  keepSelectedVisible();
}

// Scroll the list, never the page, when focus comes from outside the tree.
function keepSelectedVisible() {
  const routes = $('routes');
  const current = routes.querySelector('[aria-current="true"]');
  if (current) {
    const box = routes.getBoundingClientRect(), rect = current.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) {
      routes.scrollTop += rect.top - box.top - Math.max(6, (box.height - rect.height) / 2);
    }
  }
}

function optionCard(option, used) {
  const card = create('div', 'card' + (used ? ' chosen' : ''));
  const bar = add(card, 'div', 'line');
  add(bar, 'span', 'chip', option.id);
  const tags = add(bar, 'div');
  if (option.recommended) add(tags, 'span', 'badge blue', '推荐');
  if (used) add(tags, 'span', 'badge green', '✓ 当时采用');
  if (option.statusQuo) add(tags, 'span', 'badge', '维持现状');
  add(card, 'h3', null, option.label);
  if (option.action && option.action !== option.label) add(card, 'p', null, option.action);
  if (option.noChangeReason) add(card, 'p', null, '保持原因 · ' + option.noChangeReason);
  else if (option.reason) add(card, 'p', null, '推荐依据 · ' + option.reason);
  const lists = [
    ['costs', '代价'], ['outcomes', '结果'], ['informationGain', '能验证'], ['risks', '风险'],
  ];
  for (const [key, label] of lists) {
    if (option[key]?.length) add(card, 'p', null, label + ' · ' + option[key].join('，'));
  }
  if (option.obligations?.length) {
    add(card, 'p', null, '待办 · ' + option.obligations.map(item => item.text).join('，'));
  }
  for (const change of option.changes || []) {
    add(card, 'code', null, (change.entity ? change.entity + ' / ' : '') + change.key + '   ' +
      valueText(change.from) + ' → ' + valueText(change.to));
  }
  return card;
}

function evidenceRow(evidence) {
  const row = create('div', 'item');
  const line = add(row, 'div', 'line');
  add(line, 'span', 'mono', (evidence.kind ? evidence.kind + ' · ' : '') + (evidence.uri || evidence.id));
  if (evidence.hash) add(line, 'span', 'mono muted', evidence.hash.slice(0, 12));
  if (evidence.quote != null) add(row, 'div', 'quote', evidence.quote);
  return row;
}

function previewImageText(image) {
  if (!image || !image.existed) return '不存在';
  return image.hash ? image.hash.slice(0, 10) : '未知';
}

function previewFactText(fact, target) {
  if (target && fact.toId === null) return '无';
  return valueText(target ? fact.to : fact.from);
}

async function checkHealth() {
  if (!snapshot) return;
  const revision = snapshot.revision;
  health = { status: 'loading' };
  renderHealth();
  const { status, data } = await api('/api/health', {});
  if (!snapshot || snapshot.revision !== revision) return;
  if (status === 401) {
    showBanner(errorMessage(status, data));
    showAuth();
    return;
  }
  if (status === 403) {
    stopPolling();
    $('app').hidden = true;
    showBanner(errorMessage(status, data));
    return;
  }
  if (status === 200 && data?.ok && Array.isArray(data.checks)) {
    health = { status: 'done', healthy: data.healthy === true, checks: data.checks };
  } else {
    health = { status: 'error', error: errorMessage(status, data) };
  }
  renderHealth();
}

function renderHealth() {
  const box = $('healthbox');
  const target = $('healthchecks');
  if (!health) {
    box.hidden = true;
    clear(target);
    return;
  }
  box.hidden = false;
  clear(target);
  if (health.status === 'loading') {
    add(target, 'p', 'small muted', '正在检查…');
    return;
  }
  if (health.status === 'error') {
    add(target, 'p', 'small muted', '检查失败：' + health.error);
    return;
  }
  add(target, 'p', 'mutedline', health.healthy ? '整体健康检查通过。' : '健康检查发现异常项。');
  for (const check of health.checks) {
    const row = add(target, 'div', 'item');
    const line = add(row, 'span', 'line');
    add(line, 'span', null, HEALTH[check.name] || check.name);
    add(line, 'span', check.ok ? 'badge green' : 'badge red', check.ok ? '通过' : '异常');
  }
}

function planTemplate() {
  return JSON.stringify({
    title: '请填写决定标题',
    question: '请填写需要回答的问题？',
    kind: 'other',
    evidence: [{ id: 'ref', kind: 'file', path: 'README.md' }],
    paths: [],
    options: [
      {
        id: 'a', label: '采用方案 A', action: '实施 A', recommended: true,
        recommendationReason: '请填写推荐理由',
        changes: [{ entity: 'choice', key: 'value', from: 'v1', to: 'v2', evidenceId: 'ref' }],
      },
      { id: 'b', label: '保持现状', action: '暂不改变', statusQuo: true, noChangeReason: '暂不改变当前状态' },
    ],
  }, null, 2) + '\n';
}

function visualField(labelText, field, value = '') {
  const label = create('label', 'small');
  label.append(document.createTextNode(labelText));
  const input = create('input');
  input.type = 'text';
  input.dataset.field = field;
  input.value = value ?? '';
  label.append(input);
  return label;
}

function visualCheck(labelText, field, checked) {
  const label = create('label', 'small');
  const input = create('input');
  input.type = 'checkbox';
  input.dataset.field = field;
  input.checked = checked === true;
  label.append(input, document.createTextNode(' ' + labelText));
  return label;
}

function visualScalarText(value) {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return value === undefined ? '' : String(value);
}

function visualValue(text) {
  const trimmed = String(text).trim();
  if (!trimmed) return '';
  try { return JSON.parse(trimmed); } catch { return text; }
}

function visualChangeRow(change = {}) {
  const row = create('div', 'visual-change');
  row.dataset.role = 'change';
  const grid = add(row, 'div', 'form-grid');
  grid.append(
    visualField('实体', 'entity', change.entity ?? ''),
    visualField('键', 'key', change.key ?? ''),
    visualField('原值（JSON 或文本）', 'from', visualScalarText(change.from)),
    visualField('新值（JSON 或文本）', 'to', visualScalarText(change.to)),
    visualField('依据 id（可选）', 'evidenceId', change.evidenceId ?? ''),
  );
  const actions = add(row, 'div', 'preview-actions');
  const remove = add(actions, 'button', 'ghost', '移除差分');
  remove.type = 'button';
  remove.dataset.action = 'remove-change';
  return row;
}

function visualOptionRow(option = {}) {
  const row = create('div', 'visual-option');
  row.dataset.role = 'option';
  const grid = add(row, 'div', 'form-grid');
  grid.append(
    visualField('选项 id', 'id', option.id ?? ''),
    visualField('标签', 'label', option.label ?? ''),
    visualField('动作', 'action', option.action ?? ''),
    visualField('推荐理由（可选）', 'recommendationReason', option.recommendationReason ?? ''),
    visualField('维持现状理由（可选）', 'noChangeReason', option.noChangeReason ?? ''),
  );
  const flags = add(row, 'div', 'preview-actions');
  flags.append(
    visualCheck('推荐', 'recommended', option.recommended === true),
    visualCheck('保持现状', 'statusQuo', option.statusQuo === true),
  );
  const changes = add(row, 'div');
  changes.dataset.role = 'changes';
  for (const change of option.changes ?? []) changes.append(visualChangeRow(change));
  const actions = add(row, 'div', 'preview-actions');
  const addChange = add(actions, 'button', 'ghost', '添加差分');
  addChange.type = 'button';
  addChange.dataset.action = 'add-change';
  const remove = add(actions, 'button', 'ghost', '移除选项');
  remove.type = 'button';
  remove.dataset.action = 'remove-option';
  return row;
}

function renderVisualOptions(options) {
  const target = $('visual-options');
  clear(target);
  const list = Array.isArray(options) && options.length ? options : [{}];
  for (const option of list) target.append(visualOptionRow(option));
}

function loadVisualFromJson({ silent = false } = {}) {
  let data;
  try {
    data = JSON.parse($('create-json').value);
  } catch {
    if (!silent) window.alert('决定 JSON 不是合法 JSON，无法载入可视化编辑。');
    return false;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    if (!silent) window.alert('决定 JSON 必须是一个对象。');
    return false;
  }
  $('visual-title').value = data.title ?? '';
  $('visual-question').value = data.question ?? '';
  $('visual-kind').value = data.kind ?? 'other';
  renderVisualOptions(data.options);
  return true;
}

function readVisualOptions() {
  const options = [];
  for (const row of $('visual-options').querySelectorAll('[data-role="option"]')) {
    const field = name => row.querySelector(`:scope > .form-grid [data-field="${name}"]`);
    const option = {
      id: field('id')?.value.trim() ?? '',
      label: field('label')?.value.trim() ?? '',
      action: field('action')?.value.trim() ?? '',
    };
    if (!option.id || !option.label || !option.action) {
      window.alert('每个选项都需要填写 id、标签和动作。');
      return null;
    }
    if (row.querySelector(':scope > .preview-actions [data-field="recommended"]').checked) option.recommended = true;
    const recommendationReason = field('recommendationReason')?.value.trim() ?? '';
    if (recommendationReason) option.recommendationReason = recommendationReason;
    if (row.querySelector(':scope > .preview-actions [data-field="statusQuo"]').checked) {
      option.statusQuo = true;
      const noChangeReason = field('noChangeReason')?.value.trim() ?? '';
      if (noChangeReason) option.noChangeReason = noChangeReason;
      option.changes = [];
    } else {
      option.changes = [...row.querySelectorAll('[data-role="change"]')].map(change => {
        const get = name => change.querySelector(`[data-field="${name}"]`)?.value ?? '';
        const entry = {
          entity: get('entity').trim(), key: get('key').trim(),
          from: visualValue(get('from')), to: visualValue(get('to')),
        };
        const evidenceId = get('evidenceId').trim();
        if (evidenceId) entry.evidenceId = evidenceId;
        return entry;
      }).filter(entry => entry.entity || entry.key || entry.to !== '' || entry.from !== '');
      if (!option.changes.length) {
        window.alert('非“保持现状”的选项至少需要一条结构化差分。');
        return null;
      }
    }
    options.push(option);
  }
  if (!options.length) {
    window.alert('至少需要一个选项。');
    return null;
  }
  return options;
}

function applyVisualToJson() {
  let current;
  try {
    current = JSON.parse($('create-json').value);
  } catch {
    current = {};
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) current = {};
  const options = readVisualOptions();
  if (!options) return;
  const previous = new Map((Array.isArray(current.options) ? current.options : [])
    .map(option => [option.id, option]));
  const merged = options.map(option => {
    const old = previous.get(option.id);
    return old ? { ...old, ...option } : option;
  });
  current.title = $('visual-title').value.trim();
  current.question = $('visual-question').value.trim();
  current.kind = $('visual-kind').value.trim() || 'other';
  current.options = merged;
  $('create-json').value = JSON.stringify(current, null, 2) + '\n';
  $('note').textContent = '已从可视化表单更新决定 JSON；仍需点击“创建决定”并输入确认短语。';
}

async function submitMutation(path, body, label) {
  if (applying || !snapshot) return null;
  applying = true;
  $('note').textContent = '正在' + label + '…';
  let response;
  try {
    response = await api(path, body);
  } finally {
    applying = false;
  }
  if (!response) return null;
  if (response.status === 401) {
    showBanner(errorMessage(response.status, response.data));
    showAuth();
    return null;
  }
  if (response.status === 403) {
    stopPolling();
    $('app').hidden = true;
    showBanner(errorMessage(response.status, response.data));
    return null;
  }
  if (response.status === 200 && response.data?.ok) {
    preview = null;
    health = null;
    return response.data;
  }
  window.alert(label + '失败：' + errorMessage(response.status, response.data));
  await loadState();
  return null;
}

async function createDecisionFromPanel() {
  if (!snapshot || applying) return;
  let data;
  try {
    data = JSON.parse($('create-json').value);
  } catch {
    window.alert('决定 JSON 不是合法 JSON。');
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    window.alert('决定 JSON 必须是一个对象。');
    return;
  }
  const revision = snapshot.revision;
  const phrase = 'plan ' + revision;
  const typed = window.prompt('将创建新决定并写入账本；不会直接改工作区文件。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  const response = await submitMutation('/api/decision-create', {
    ...data, expectedRevision: revision, confirmation: phrase,
  }, '创建决定');
  if (!response) return;
  await loadState();
  if (response.decisionId) selectNode(response.decisionId, true);
  $('note').textContent = response.automation?.applied
    ? '决定 ' + response.decisionId + ' 已创建，并按当前自动授权直接采用'
    : '决定 ' + response.decisionId + ' 已创建，等待确认';
}

async function changeParticipation() {
  if (!snapshot || applying) return;
  const mode = $('mode-select').value;
  const choice = snapshot.participation.modes.find(item => item.id === mode);
  if (!choice || choice.active) return;
  const phrase = 'mode ' + mode;
  const revision = snapshot.revision;
  const typed = window.prompt(choice.label + ' · ' + choice.description + '\n输入 ' + phrase + ' 确认', '');
  if (typed?.trim() !== phrase) return;
  const response = await submitMutation('/api/participation', {
    mode, expectedRevision: revision, confirmation: phrase,
  }, '切换参与方式');
  if (response) await loadState();
}

async function grantAutoFromPanel() {
  if (!snapshot || applying) return;
  const kind = $('grant-kind').value;
  const entity = $('grant-entity').value.trim();
  const key = $('grant-key').value.trim();
  let paths;
  try {
    paths = JSON.parse($('grant-paths').value);
  } catch {
    window.alert('目标文件必须是合法 JSON 数组。');
    return;
  }
  if (!Array.isArray(paths) || !paths.length) {
    window.alert('目标文件必须是非空 JSON 数组。');
    return;
  }
  if (!entity || !key) {
    window.alert('需要填写事实实体和事实键。');
    return;
  }
  const revision = snapshot.revision;
  const phrase = 'grant ' + kind;
  const typed = window.prompt(
    '将为范围 ' + snapshot.scope.id + ' 授予自动选择：' + kind + ' · ' + entity + ' / ' + key +
    ' · 文件 ' + JSON.stringify(paths) + '。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  const response = await submitMutation('/api/auto-grant', {
    kind, paths, entity, key, expectedRevision: revision, confirmation: phrase,
  }, '授予自动选择');
  if (!response) return;
  await loadState();
  $('note').textContent = '已授予自动选择 ' + (response.grant?.id ?? '') +
    '，到期 ' + (response.grant?.expiresAt ?? '');
}

async function revokeAutoFromPanel() {
  if (!snapshot || applying) return;
  if (!snapshot.auto) {
    window.alert('当前没有自动选择授权。');
    return;
  }
  const phrase = 'revoke auto';
  const typed = window.prompt('将撤销当前范围的自动选择授权。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  const response = await submitMutation('/api/auto-revoke', {
    expectedRevision: snapshot.revision, confirmation: phrase,
  }, '撤销自动选择');
  if (!response) return;
  await loadState();
  $('note').textContent = response.revoked
    ? '已撤销自动选择 ' + response.revoked
    : '当前没有可撤销的自动选择';
}

async function saveCustomDecision(node) {
  if (!snapshot || applying) return;
  const customText = $('custom-text')?.value ?? '';
  if (!customText.trim()) {
    window.alert('请先填写自定义回答原文。');
    return;
  }
  let changes;
  const rawChanges = $('custom-changes')?.value.trim() ?? '';
  if (rawChanges) {
    try {
      changes = JSON.parse(rawChanges);
    } catch {
      window.alert('结构化差分不是合法 JSON。');
      return;
    }
    if (!Array.isArray(changes)) {
      window.alert('结构化差分必须是 JSON 数组。');
      return;
    }
  }
  const phrase = 'custom ' + node.id;
  const typed = window.prompt('将保存自定义回答草稿；尚不会提交决定。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  const response = await submitMutation('/api/decision-custom', {
    id: node.id, customText, ...(changes === undefined ? {} : { changes }),
    expectedRevision: snapshot.revision, confirmation: phrase,
  }, '保存自定回答');
  if (!response) return;
  localEdits.delete(node.id);
  await loadState();
  $('note').textContent = response.needsChanges
    ? '自定义原文已保存；还需结构化差分才能确认'
    : '自定义回答与差分已保存；请使用“确认当前草稿”提交';
}

async function cancelDecisionFromPanel(node) {
  if (!snapshot || applying) return;
  const phrase = 'cancel ' + node.id;
  const typed = window.prompt('将取消提案并解除这个问题；不会采用任何选项。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  const response = await submitMutation('/api/decision-cancel', {
    id: node.id, expectedRevision: snapshot.revision, confirmation: phrase,
  }, '取消提案');
  if (!response) return;
  await loadState();
  $('note').textContent = '提案 ' + node.id + ' 已取消';
}

async function confirmDecision(node, choice, button) {
  if (applying || !snapshot) return;
  const phrase = choice.useDraft
    ? 'decide ' + node.id + ' draft'
    : 'decide ' + node.id + ' ' + choice.optionId;
  const typed = window.prompt('将提交这个选择并更新账本。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  applying = true;
  if (button) button.disabled = true;
  $('note').textContent = '正在确认决定…';
  let response;
  try {
    response = await api('/api/decision-apply', {
      id: node.id,
      expectedRevision: snapshot.revision,
      confirmation: phrase,
      ...(choice.useDraft ? { useDraft: true } : { optionId: choice.optionId }),
    });
  } finally {
    applying = false;
  }
  if (!response) return;
  if (response.status === 401) {
    showBanner(errorMessage(response.status, response.data));
    showAuth();
    return;
  }
  if (response.status === 403) {
    stopPolling();
    $('app').hidden = true;
    showBanner(errorMessage(response.status, response.data));
    return;
  }
  if (response.status === 200 && response.data?.ok && response.data.applied) {
    preview = null;
    health = null;
    await loadState();
    $('note').textContent = '决定 ' + node.id + ' 已确认';
    return;
  }
  window.alert('确认失败：' + errorMessage(response.status, response.data));
  await loadState(true);
}

async function applyRevert(plan, button) {
  if (applying || !snapshot || !preview) return;
  const phrase = 'revert ' + plan.decisionId;
  const typed = window.prompt('将按预览修改工作区和账本。\n输入 ' + phrase + ' 确认，其他取消 >', '');
  if (typed === null || typed.trim() !== phrase) return;
  applying = true;
  if (button) button.disabled = true;
  $('note').textContent = '正在执行回退…';
  let response;
  try {
    response = await api('/api/revert-apply', {
      id: plan.decisionId,
      fork: plan.fork,
      expectedRevision: plan.revision,
      planHash: plan.planHash,
      confirmation: phrase,
    });
  } finally {
    applying = false;
  }
  if (!response) return;
  if (response.status === 401) {
    showBanner(errorMessage(response.status, response.data));
    showAuth();
    return;
  }
  if (response.status === 403) {
    stopPolling();
    $('app').hidden = true;
    showBanner(errorMessage(response.status, response.data));
    return;
  }
  if (response.status === 200 && response.data?.ok && response.data.applied) {
    const message = response.data.forkId
      ? '回退完成，已创建改选决定 ' + response.data.forkId
      : '回退完成';
    preview = null;
    health = null;
    await loadState();
    if (response.data.forkId) selectNode(response.data.forkId, true);
    $('note').textContent = message;
    return;
  }
  window.alert('回退失败：' + errorMessage(response.status, response.data));
  preview = null;
  await loadState(true);
}

async function requestPreview(id, fork) {
  if (!snapshot) return;
  const revision = snapshot.revision;
  const request = { id, fork, status: 'loading' };
  preview = request;
  renderDetail();
  const { status, data } = await api('/api/revert-preview', {
    id, fork, expectedRevision: revision,
  });
  if (!snapshot || snapshot.revision !== revision || selected !== id || preview !== request) return;
  if (status === 401) {
    showBanner(errorMessage(status, data));
    showAuth();
    return;
  }
  if (status === 403) {
    stopPolling();
    $('app').hidden = true;
    showBanner(errorMessage(status, data));
    return;
  }
  if (status === 200 && data?.ok && data.preview) {
    preview = { id, fork, status: 'done', preview: data.preview };
  } else {
    preview = { id, fork, status: 'error', error: errorMessage(status, data) };
  }
  renderDetail();
  const result = $('detail').querySelector('.impact');
  if (result) {
    result.focus({ preventScroll: true });
    result.scrollIntoView({ block: 'nearest' });
  }
}

function renderPreviewResult(section, state) {
  if (state.status === 'loading') {
    add(section, 'p', 'small muted', '正在生成预览…');
    return;
  }
  if (state.status === 'error') {
    add(section, 'p', 'small muted', '预览失败：' + state.error);
    return;
  }
  const plan = state.preview;
  const impact = add(section, 'div', 'impact', plan.impact.summary);
  impact.tabIndex = -1;
  impact.setAttribute('role', 'status');
  add(section, 'p', 'small muted', '基于 r' + plan.revision + ' 的只读预览，不会自动修改账本或文件。');
  if (plan.fork) {
    add(section, 'p', 'small muted', '改选分支预览：若执行，将创建新决定 ' + (plan.forkId ?? '—') + '，原路线保留。');
  }
  if (plan.decisions?.length) {
    add(section, 'h3', null, '受影响决定');
    const list = add(section, 'div', 'list');
    for (const decision of plan.decisions) {
      const row = add(list, 'div', 'item');
      const line = add(row, 'span', 'line');
      add(line, 'span', 'mono', decision.id);
      add(line, 'span', null, decision.title);
      add(row, 'span', 'small muted', (decision.choice || '—') + ' · ' + originText(decision.resolvedBy));
    }
  }
  if (plan.files?.length) {
    add(section, 'h3', null, '受影响文件');
    const list = add(section, 'div', 'list');
    for (const file of plan.files) {
      const row = add(list, 'div', 'item');
      const line = add(row, 'span', 'line');
      add(line, 'span', 'mono', file.path);
      add(line, 'span', 'mono muted', previewImageText(file.from) + ' → ' + previewImageText(file.to));
      add(row, 'span', file.effect === 'remove' ? 'badge red' : 'small muted',
        ({ remove: '删除新增文件', unchanged: '恢复后内容不变', permissions: '仅恢复权限', restore: '恢复原文件' })[file.effect]);
    }
  }
  if (plan.facts?.length) {
    add(section, 'h3', null, '受影响事实');
    const list = add(section, 'div', 'list');
    for (const fact of plan.facts) {
      const row = add(list, 'div', 'item');
      add(row, 'span', 'mono', fact.entity + ' / ' + fact.key);
      add(row, 'span', 'small muted', previewFactText(fact, false) + ' → ' + previewFactText(fact, true));
    }
  }
  if (plan.obligations?.length) {
    add(section, 'h3', null, '受影响开放待办');
    for (const obligation of plan.obligations) {
      add(section, 'div', 'row', obligation.text);
    }
  }
  const applyButton = add(section, 'button', 'ghost',
    plan.fork ? '确认执行改选分支' : '确认并执行回退');
  applyButton.type = 'button';
  applyButton.addEventListener('click', () => { void applyRevert(plan, applyButton); });
  add(section, 'p', 'small muted', '确认执行会修改工作区和账本；也可在独立终端运行：');
  add(section, 'code', 'cmd',
    'agent-beat revert --id ' + plan.decisionId + (plan.fork ? ' --fork' : '') + ' --apply');
}

function renderComparison(section, node) {
  const buttons = add(section, 'div', 'route-actions');
  for (const route of [true, false]) {
    if (!route && !['recorded', 'reverted'].includes(node.artifactStatus)) continue;
    const open = comparison?.route === route;
    const toggle = add(buttons, 'button', 'ghost', route ? (open ? '收起路线对照' : '对照整条路线') :
      (open ? '收起文件对照' : '对照两次登记结果'));
    toggle.dataset.compare = String(route);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.addEventListener('click', async () => {
      const revision = snapshot.revision;
      const request = { id: node.id, revision, route, expanded: new Set() };
      comparison = open ? null : request;
      renderDetail();
      $('detail').querySelector('[data-compare="' + route + '"]')?.focus({ preventScroll: true });
      if (open) return;
      const { status, data } = await api('/api/compare', { id: node.id, expectedRevision: revision, route });
      if (comparison !== request || selected !== node.id || snapshot?.revision !== revision) return;
      if (data?.ok) request.result = data.comparison;
      else request.error = errorMessage(status, data);
      renderDetail();
    });
  }
  if (!comparison) return;
  if (!comparison.result) return add(section, 'p', 'small', comparison.error ?? '正在读取登记结果…');
  const result = comparison.result;
  if (result.route) {
    const summary = add(section, 'div', 'route-summary');
    add(summary, 'strong', null, '整条路线的登记结果');
    for (const message of result.route.summary) add(summary, 'div', 'small', message);
    add(summary, 'p', 'small muted', '按依赖追踪到各自终稿。工作区状态以本次读取为准，刷新后可重新对照。');
  } else add(section, 'p', 'small muted', '仅显示变化行，行号属于各自版本。');
  for (const f of result.files) {
    const box = add(section, 'div', 'row');
    add(box, 'strong', null, f.path);
    for (const note of f.notes ?? []) add(box, 'p', 'small', note);
    if (f.sameBaseline === false) add(box, 'p', 'small', '两条路线的起始文件不同');
    if (!result.route && f.modeChanged) add(box, 'p', 'small', '文件权限不同');
    if (!result.route && f.current === false) add(box, 'p', 'small', '工作区与改选登记版本不同');
    if (f.mapping?.ranges?.length) {
      const details = add(box, 'details', 'route-lines');
      const request = comparison;
      details.open = request.expanded.has(f.path);
      const summary = add(details, 'summary', null, '旧版行号与当前行号');
      summary.dataset.trace = f.path;
      details.addEventListener('toggle', () => {
        if (details.open) request.expanded.add(f.path);
        else request.expanded.delete(f.path);
      });
      for (const range of f.mapping.ranges) add(details, 'div', 'small', range.trace);
    }
    if (f.status !== 'changed') {
      if (!f.reason) add(box, 'p', 'small', ({ identical: '内容相同', binary: '非 UTF-8 文本，内容不同', limit: '超出对照上限' })[f.status]);
      continue;
    }
    const titles = add(box, 'div', 'output-pair small');
    add(titles, 'strong', null, '原路线 ' + (f.leftIds?.at(-1) ?? (result.route ? '参照' : result.left)) + ' · −' + f.removed);
    add(titles, 'strong', null, '改选 ' + (f.rightIds?.at(-1) ?? (result.route ? '参照' : result.right)) + ' · +' + f.added);
    for (const r of f.rows) {
      const pair = add(box, 'div', 'output-pair');
      for (const c of [r.left, r.right]) add(pair, 'code', null,
        c ? c.line + '  ' + c.text + (c.clipped ? '…' : '') + '  · ' + c.ending : '—');
    }
    if (f.truncated) add(box, 'p', 'small muted', '仅显示部分差异');
  }
}

function renderDetail() {
  if (comparison && (comparison.id !== selected || comparison.revision !== snapshot?.revision)) comparison = null;
  const body = $('detail');
  const active = body.contains(document.activeElement) && body.dataset.id === selected ? document.activeElement : null;
  const focus = active?.dataset;
  body.dataset.id = selected ?? '';
  clear(body);
  const node = snapshot.tree.nodes.find(item => item.id === selected);
  if (!node) {
    add(body, 'p', 'empty', '没有匹配的节点，请调整搜索条件。');
    return;
  }
  const info = add(body, 'div', 'inline');
  add(info, 'span', 'mono muted', node.id);
  add(info, 'span', statusClass(node.status), STATUS[node.status] || node.status);
  add(info, 'span', 'small muted', originText(node.resolvedBy));
  add(info, 'span', 'right mono muted', node.scopeId);
  add(body, 'h2', 'question', node.title);
  add(body, 'p', 'mutedline', node.question);
  if (node.answer) add(body, 'p', 'small muted', '实际选择 · ' + node.answer);
  if (node.forkedFrom) {
    const parents = add(body, 'div', 'inline small muted');
    add(parents, 'span', null, '从以下决定改选，原路线保留');
    nodeLink(parents, node.forkedFrom);
  }
  if (node.dependsOn?.length) {
    const parents = add(body, 'div', 'inline small muted');
    add(parents, 'span', null, '依赖');
    for (const id of node.dependsOn) nodeLink(parents, id);
  }

  if (node.status === 'committed') {
    const shortcuts = add(body, 'div', 'route-actions');
    const show = add(shortcuts, 'button', 'ghost', '查看改选影响');
    show.onclick = () => requestPreview(node.id, true);
    if (node.forkedFrom) {
      const compare = add(shortcuts, 'button', 'ghost', '前往路线对照');
      compare.onclick = () => $('detail').querySelector('[data-compare="true"]')?.focus();
    }
  }
  const choice = add(body, 'section');
  choice.dataset.part = 'choice';
  choice.tabIndex = -1;
  add(choice, 'h3', null, '选项');
  const cards = add(choice, 'div', 'grid');
  for (const option of node.options || []) {
    cards.append(optionCard(option, option.id === node.selected));
  }
  if (!node.selected && node.answer) {
    cards.append(optionCard({
      id: '自定', label: node.answer, action: '用户自定义', changes: node.changes || [],
    }, true));
  }

  if (node.draft) {
    const draft = add(body, 'section');
    add(draft, 'h3', null, '待确认草稿');
    const origin = node.draft.origin === 'model-relayed' ? '模型转述' : '用户自定';
    const text = node.draft.optionId ? '选项 ' + node.draft.optionId : '原文 ' + valueText(node.draft.customText);
    add(draft, 'p', 'mutedline', origin + ' · ' + text + (node.draft.changes.length ? ' · 差分来源 ' + node.draft.changesOrigin : ''));
    for (const change of node.draft.changes) {
      add(draft, 'code', null, (change.entity ? change.entity + ' / ' : '') + change.key + '   ' +
        valueText(change.from) + ' → ' + valueText(change.to));
    }
  }

  const evidence = add(body, 'section');
  add(evidence, 'h3', null, '证据与依据');
  if (node.evidence?.length) {
    for (const item of node.evidence) evidence.append(evidenceRow(item));
  } else {
    add(evidence, 'p', 'empty', '没有登记依据。');
  }

  const files = add(body, 'section');
  files.dataset.part = 'files';
  files.tabIndex = -1;
  add(files, 'h3', null, '文件与写后结果');
  if (node.forkedFrom && ['committed', 'superseded'].includes(node.status)) {
    renderComparison(files, node);
    if (focus?.compare || focus?.trace) {
      const target = [...files.querySelectorAll('[data-compare], [data-trace]')].find(element =>
        element.dataset.compare === focus.compare && element.dataset.trace === focus.trace);
      target?.focus({ preventScroll: true });
    }
  }
  const output = snapshot.context.outputs.find(item => item.decisionId === node.id);
  if (output?.progress) {
    const p = output.progress;
    add(files, 'strong', null, '已登记 ' + p.completed + ' / ' + p.total + ' 项');
    if (p.fileState === 'awaiting-record') add(files, 'p', null, '下一步已写入，请先登记，无需重复执行。');
    if (p.fileState === 'conflict') add(files, 'p', null, '内容与分步记录不符，请先核对外部修改。' +
      (p.conflictPaths?.join('、') ?? ''));
    for (const f of p.fields) add(files, 'div', 'small',
      (f.state === 'next' && p.fileState === 'awaiting-record' ? '待登记' :
        ({ applied: '已登记', next: '下一步', pending: '未执行' })[f.state]) +
        ' · ' + f.entity + '.' + f.key + (f.path ? ' · ' + f.path : ''));
  }
  if (node.paths?.length) {
    for (const path of node.paths) {
      const file = node.files?.find(item => item.path === path);
      const row = add(files, 'div', 'row');
      const line = add(row, 'div', 'line');
      add(line, 'span', 'mono', path);
      if (file) {
        add(line, 'span', 'mono muted', hashText(file.before, '未知') + ' → ' + hashText(file.after, '待登记'));
      }
      if (output) outputBadge(line, output, path);
      else add(line, 'span', 'badge', ARTIFACT[node.artifactStatus] || '声明目标');
      if (output?.reviewPaths?.includes(path)) add(row, 'div', 'small muted', '请核对工作区文件 · ' + output.problem);
      else if (output?.problem && !output.reviewPaths) add(row, 'div', 'small muted', '当前问题 · ' + output.problem);
      for (const link of output?.history ?? []) {
        if (link.path !== path) continue;
        const chain = add(row, 'div', 'small');
        add(chain, 'span', null, '后续登记 ');
        nodeLink(chain, link.nextDecisionId);
        if (link.latestDecisionId !== link.nextDecisionId) nodeLink(chain, link.latestDecisionId);
        add(chain, 'span', null, link.current ? ' · 工作区与最新登记一致' : ' · 请核对工作区变化');
        if (link.mappingIssue) add(row, 'div', 'small muted', link.mappingIssue.reason);
        for (const l of link.locations ?? []) add(row, 'div', 'small muted', l.entity + '.' + l.key + ' · ' + l.trace);
      }
      for (const loc of output?.locations ?? []) {
        if (loc.path !== path) continue;
        const span = loc.after ?? loc.before;
        const range = !span ? '' : span.startLine === span.endLine ? span.startLine : span.startLine + '–' + span.endLine;
        const state = loc.state === 'unchanged' ? '仍为原文' : loc.after ? '已对应' : loc.before ? '已移除' : '空文件';
        add(row, 'div', 'small', loc.entity + '.' + loc.key + ' · ' + state +
          (range ? ' · ' + (loc.after ? '' : '原文') + '第 ' + range + ' 行' : ''));
      }
      if (output?.operationId) add(row, 'div', 'small muted', '操作编号 · ' + output.operationId);
    }
  } else {
    add(files, 'p', 'empty', '这个决定没有声明文件目标。');
  }

  const related = snapshot.context.obligations.filter(item => item.sourceDecision === node.id);
  if (related.length) {
    const section = add(body, 'section');
    section.dataset.part = 'obligations';
    section.tabIndex = -1;
    add(section, 'h3', null, '这个决定的开放待办');
    for (const obligation of related) add(section, 'div', 'row', obligation.text);
  }

  if (OPEN.has(node.status)) {
    const decide = add(body, 'section');
    add(decide, 'h3', null, '确认决定');
    add(decide, 'p', 'small muted',
      '可确认已有选项或已保存草稿，也可保存自定回答/差分或取消提案。每个写入动作都需要再次输入确认短语。');
    const actions = add(decide, 'div', 'preview-actions');
    for (const option of node.options || []) {
      const optionButton = add(actions, 'button', 'ghost',
        '确认 ' + option.id + ' · ' + option.label);
      optionButton.type = 'button';
      optionButton.addEventListener('click', () => {
        void confirmDecision(node, { optionId: option.id }, optionButton);
      });
    }
    if (node.draft) {
      const draftButton = add(actions, 'button', 'ghost', '确认当前草稿');
      draftButton.type = 'button';
      draftButton.addEventListener('click', () => {
        void confirmDecision(node, { useDraft: true }, draftButton);
      });
    }
    const cancelButton = add(actions, 'button', 'ghost', '取消提案');
    cancelButton.type = 'button';
    cancelButton.addEventListener('click', () => { void cancelDecisionFromPanel(node); });

    const custom = add(decide, 'details', 'custom-box');
    add(custom, 'summary', null, '自定回答与结构化差分');
    const evidenceIds = (node.evidence || []).map(item => item.id);
    add(custom, 'p', 'small muted',
      '保存自定回答只会形成待确认草稿，不会直接提交。差分可为空；确认草稿前必须补齐结构化差分。' +
      (evidenceIds.length ? '本决定的证据编号：' + evidenceIds.join('、') + '。' : '本决定暂无证据编号。'));
    const customText = add(custom, 'textarea');
    customText.id = 'custom-text';
    customText.rows = 3;
    customText.setAttribute('aria-label', '自定义回答原文');
    customText.value = node.draft && node.draft.optionId === null ? (node.draft.customText || '') : '';
    const customChanges = add(custom, 'textarea');
    customChanges.id = 'custom-changes';
    customChanges.rows = 5;
    customChanges.setAttribute('aria-label', '结构化差分 JSON 数组');
    customChanges.placeholder = '[{"entity":"api","key":"version","from":1,"to":2,"evidenceId":"doc"}]';
    customChanges.value = node.draft?.changes?.length ? JSON.stringify(node.draft.changes, null, 2) : '';
    const local = localEdits.get(node.id);
    const outdated = local && local.revision !== snapshot.revision;
    if (local) {
      custom.open = local.open;
      customText.value = local.text;
      customChanges.value = local.changes;
    }
    const localNote = add(custom, 'p', 'small muted', '内容仅保留在本页，尚未保存。');
    localNote.hidden = !local;
    function remember() {
      if (!custom.isConnected || selected !== node.id) return;
      localEdits.set(node.id, { text: customText.value, changes: customChanges.value, open: custom.open,
        revision: localEdits.get(node.id)?.revision ?? snapshot.revision });
      localNote.hidden = false;
    }
    customText.addEventListener('input', remember);
    customChanges.addEventListener('input', remember);
    custom.addEventListener('toggle', () => {
      if (custom.isConnected && localEdits.has(node.id)) localEdits.get(node.id).open = custom.open;
    });
    const customActions = add(custom, 'div', 'preview-actions');
    const saveDraftButton = add(customActions, 'button', 'ghost', '保存自定回答草稿');
    saveDraftButton.type = 'button';
    if (outdated) {
      localNote.textContent = '账本已更新。请与上方最新决定和已保存草稿核对，再继续编辑。';
      saveDraftButton.disabled = true;
      const review = add(customActions, 'button', 'ghost', '已核对，继续编辑');
      review.onclick = () => {
        if (!review.isConnected) return;
        localEdits.get(node.id).revision = snapshot.revision;
        renderDetail();
        $('custom-text').focus();
      };
    }
    {
      const reset = add(customActions, 'button', 'link', '放弃本页输入');
      reset.hidden = !local;
      for (const input of [customText, customChanges]) input.addEventListener('input', () => { reset.hidden = false; });
      reset.onclick = () => {
        if (!window.confirm('放弃本页尚未保存的输入？已保存的草稿不受影响。')) return;
        localEdits.delete(node.id);
        renderDetail();
        $('detail').querySelector('.custom-box summary')?.focus();
      };
    }
    if (active?.id === 'custom-text' || active?.id === 'custom-changes') {
      const field = $(active.id);
      field.focus({ preventScroll: true });
      field.setSelectionRange(active.selectionStart, active.selectionEnd);
    }
    saveDraftButton.addEventListener('click', () => { void saveCustomDecision(node); });
  }

  if (node.status === 'committed') {
    const revertPreview = add(body, 'section');
    add(revertPreview, 'h3', null, '回退与改选');
    add(revertPreview, 'p', 'small muted',
      '先生成只读影响预览；确认执行时会要求输入确认短语并修改工作区和账本。也能在独立终端执行同一操作。');
    const actions = add(revertPreview, 'div', 'preview-actions');
    const revertButton = add(actions, 'button', 'ghost', '预览回退');
    revertButton.type = 'button';
    revertButton.addEventListener('click', () => { void requestPreview(node.id, false); });
    const forkButton = add(actions, 'button', 'ghost', '预览改选分支');
    forkButton.type = 'button';
    forkButton.addEventListener('click', () => { void requestPreview(node.id, true); });
    if (preview?.id === node.id) renderPreviewResult(revertPreview, preview);
  }

  const footer = add(body, 'section');
  add(footer, 'p', 'small muted',
    '预览、读取和健康检查不会修改账本；输入确认短语后的决定确认和受控回退会修改工作区和账本。');
  if (OPEN.has(node.status)) {
    add(footer, 'p', 'small muted', '也可在独立本地终端完成：');
    add(footer, 'code', 'cmd', 'agent-beat decide --id ' + node.id);
  }
}

function renderAll() {
  $('app').hidden = false;
  $('auth').hidden = true;
  renderHeader();
  renderFacts();
  renderObligations();
  renderPending();
  renderOutputs();
  renderTimeline();
  renderHealth();
  renderRoutes();
  renderDetail();
}

function selectNode(id, reveal = false) {
  if (preview && preview.id !== id) preview = null;
  selected = id;
  if (reveal) {
    beforeSearch = null;
    $('search').value = '';
    const nodes = new Map(snapshot.tree.nodes.map(d => [d.id, d]));
    for (let parent = nodes.get(id); parent; parent = nodes.get(parentOf(parent))) folded.delete(parentOf(parent));
  }
  if (snapshot) {
    renderRoutes();
    renderDetail();
  }
  if (reveal) {
    $('detail').focus({ preventScroll: true });
    $('detail').scrollIntoView({ block: 'start' });
  }
}

async function api(path, body = {}) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { status: 0, data: null };
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

function errorMessage(status, data) {
  if (status === 0) return '面板进程不可用，正在重试。';
  const code = data?.error?.code ?? ('HTTP_' + status);
  if (code === 'SCOPE_MISMATCH') return '路线涉及其他范围，无法在当前范围展示整组结果。';
  const message = data?.error?.message ?? '无法读取面板状态。';
  return code + '：' + message;
}

async function loadState(force = false) {
  if (loading || applying) return true;
  loading = true;
  try {
    const { status, data: payload } = await api('/api/state');
    if (status === 401) {
      showBanner(errorMessage(status, payload));
      showAuth();
      return false;
    }
    if (status === 403) {
      stopPolling();
      $('app').hidden = true;
      showBanner(errorMessage(status, payload));
      return false;
    }
    if (status !== 200 || !payload?.ok) {
      snapshot = null;
      $('app').hidden = true;
      showBanner(errorMessage(status, payload));
      return true;
    }
    hideBanner();
    // A file can change without a new revision. Compare the verified view,
    // not just the revision, and leave a stable DOM alone during polling.
    if (snapshot && !force && !$('app').hidden && JSON.stringify(snapshot) === JSON.stringify(payload)) return true;
    const focus = document.activeElement?.dataset;
    const previous = snapshot;
    snapshot = payload;
    const changed = lastRevision !== null && snapshot.revision !== lastRevision;
    lastRevision = snapshot.revision;
    if (changed || (previous && JSON.stringify(previous.context.outputs) !== JSON.stringify(snapshot.context.outputs))) {
      comparison = null;
      preview = null;
      const open = new Set(snapshot.tree.nodes.filter(n => OPEN.has(n.status)).map(n => n.id));
      for (const id of localEdits.keys()) if (!open.has(id)) localEdits.delete(id);
      health = null;
    }
    if (!selected || !snapshot.tree.nodes.some(node => node.id === selected)) {
      selected = initialSelection(snapshot.tree.nodes);
      preview = null;
    }
    if (preview && preview.id !== selected) preview = null;
    renderAll();
    if (focus?.node || focus?.fold) routeFocus(focus.node ?? focus.fold, Boolean(focus.fold));
    if (changed) $('note').textContent = '账本已更新到 r' + snapshot.revision;
    return true;
  } finally {
    loading = false;
  }
}

async function rotateSession() {
  const { status, data } = await api('/api/session/rotate');
  if (status === 200) {
    $('note').textContent = '会话已轮换';
    return true;
  }
  if (status === 401) {
    showBanner(errorMessage(status, data));
    showAuth();
    return false;
  }
  showBanner(errorMessage(status, data));
  return true;
}

async function boot() {
  const hash = location.hash;
  if (hash.startsWith('#token=')) {
    const token = decodeURIComponent(hash.slice('#token='.length));
    history.replaceState(null, '', location.pathname);
    if (!token) {
      showAuth();
      return;
    }
    const exchanged = await api('/api/session', { token });
    if (exchanged.status !== 200) {
      showBanner(errorMessage(exchanged.status, exchanged.data));
      showAuth();
      return;
    }
  }
  const ok = await loadState();
  if (!ok) return;
  pollTimer = setInterval(loadState, POLL_MS);
  rotateTimer = setInterval(rotateSession, 20 * 60 * 1000);
}

$('refresh').addEventListener('click', async () => {
  comparison = null;
  preview = null;
  const ok = await loadState(true);
  if (ok && snapshot) $('note').textContent = '已刷新';
});
$('rotate').addEventListener('click', rotateSession);
$('health').addEventListener('click', checkHealth);
$('create-btn').addEventListener('click', () => { void createDecisionFromPanel(); });
$('create-template').addEventListener('click', () => {
  $('create-json').value = planTemplate();
  loadVisualFromJson({ silent: true });
});
$('visual-load').addEventListener('click', () => { loadVisualFromJson(); });
$('visual-apply').addEventListener('click', applyVisualToJson);
$('visual-add-option').addEventListener('click', () => {
  $('visual-options').append(visualOptionRow({ id: 'opt-' + ($('visual-options').children.length + 1) }));
});
$('visual-options').addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'add-change') {
    button.closest('[data-role="option"]').querySelector('[data-role="changes"]').append(visualChangeRow());
  } else if (button.dataset.action === 'remove-change') {
    button.closest('[data-role="change"]').remove();
  } else if (button.dataset.action === 'remove-option') {
    button.closest('[data-role="option"]').remove();
  }
});
$('mode-btn').addEventListener('click', () => { void changeParticipation(); });
$('grant-btn').addEventListener('click', () => { void grantAutoFromPanel(); });
$('revoke-auto-btn').addEventListener('click', () => { void revokeAutoFromPanel(); });
if (!$('create-json').value) $('create-json').value = planTemplate();
loadVisualFromJson({ silent: true });
window.addEventListener('resize', keepSelectedVisible);
$('unfinished').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || !$('unfinished').open) return;
  event.preventDefault();
  $('unfinished').open = false;
  $('unfinished').querySelector('summary').focus();
});
function clearSearch() {
  $('search').value = '';
  $('search').dispatchEvent(new Event('input'));
}
$('search').addEventListener('input', () => {
  if (!snapshot) return;
  if ($('search').value.trim()) beforeSearch ??= selected;
  else {
    if (beforeSearch && snapshot.tree.nodes.some(node => node.id === beforeSearch)) selected = beforeSearch;
    beforeSearch = null;
  }
  preview = null;
  comparison = null;
  renderRoutes();
  renderDetail();
});
$('search').addEventListener('keydown', event => {
  if (event.isComposing || !snapshot) return;
  if (event.key === 'ArrowDown' && selected) {
    event.preventDefault();
    routeFocus(selected);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    clearSearch();
  }
});

boot().catch(() => showBanner('面板启动失败，请重新打开本地链接。'));
