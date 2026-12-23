'use strict';

// The ordinary editor and advanced input are separate drafts. Preview is a
// server snapshot, not a second editable representation of either draft.
function mountComposer() {
  const box = $('create-box'), cards = $('plan-cards'), review = $('plan-review');
  const next = $('plan-next'), submit = $('create-btn'), back = $('plan-prev');
  const advanced = $('advanced-mode'), alert = $('plan-error');
  const views = ['plan-start', 'plan-variants', 'plan-review', 'plan-advanced'];
  const files = () => box.querySelector('[name=plan-mode]:checked').value === 'file';
  const riskName = { low: '低风险', medium: '中风险', high: '高风险', critical: '极高风险' };
  let step = 0, draftStep = 0, returnStep = 1, version = 0, accepted = null;
  let formDirty = false, jsonDirty = false, sending = false, requesting = false;
  function error(message, target) {
    alert.hidden = false;
    alert.textContent = message;
    if (target) {
      target.setAttribute('aria-invalid', 'true');
      target.closest('details')?.setAttribute('open', '');
      target.focus();
    }
    (target || alert).scrollIntoView({ block: 'nearest' });
  }
  function invalid(target, message) {
    error(message, target);
    throw new Error('FORM_ERROR');
  }
  function button(parent, label, fn, type = 'quiet') {
    const element = add(parent, 'button', type, label);
    element.type = 'button';
    element.onclick = fn;
    return element;
  }
  function control(parent, name, title, hint, max = 80) {
    const label = add(parent, 'label', 'control', title);
    const input = add(label, 'input');
    input.type = 'text';
    input.dataset.name = name;
    input.placeholder = hint;
    input.maxLength = max;
    return input;
  }
  function flag(parent, name, title) {
    const label = add(parent, 'label', 'flag');
    const field = add(label, 'input');
    field.type = 'checkbox';
    field.dataset.name = name;
    label.append(document.createTextNode(title));
    return field;
  }
  const field = (parent, name) => parent.querySelector('[data-name="' + name + '"]');
  function value(input, message) {
    const text = input.value.trim();
    if (message && !text) invalid(input, message);
    return text;
  }
  function changed() {
    version++;
    requesting = next.disabled = false;
    if (step === 3) jsonDirty = true;
    else formDirty = true;
    alert.hidden = true;
    box.querySelectorAll('[aria-invalid]').forEach(n => n.removeAttribute('aria-invalid'));
  }
  function mode() {
    $('quote-box').hidden = files();
    $('path-box').hidden = !files();
    const kind = $('plan-kind');
    for (const opt of kind.options) opt.disabled = !files() && !['other', 'architecture', 'scope', 'content'].includes(opt.value);
    if (kind.selectedOptions[0].disabled) kind.value = 'other';
    box.classList.toggle('file-plan', files());
  }
  function removeRow(row, owner) {
    row.remove();
    changed();
    owner.disabled = false;
    owner.focus();
  }
  function addTodo(rows, owner) {
    const line = add(rows, 'div', 'todo-input');
    const input = control(line, 'todo', '待办内容', '例如，补充接入说明', 200);
    control(line, 'due', '期限（可选）', '例如，下周五');
    button(line, '移除', () => removeRow(line, owner));
    owner.disabled = rows.children.length >= 6;
    input.focus();
    changed();
  }
  function addEdit(rows, owner, first = false) {
    const row = add(rows, 'div', 'edit-input');
    const header = add(row, 'div', 'variant-head');
    add(header, 'strong', 'small', '目标变化');
    const type = add(header, 'select');
    type.setAttribute('aria-label', '数值类型');
    for (const [id, label] of [['text','文本'], ['number','数字'], ['boolean','布尔值']]) {
      add(type, 'option', null, label).value = id;
    }
    if (!first) button(header, '移除', () => removeRow(row, owner));
    const grid = add(row, 'div', 'fields');
    const entity = control(grid, 'entity', '对象', '例如，订单');
    control(grid, 'key', '字段', '例如，统计口径');
    const from = control(grid, 'from', '原值', '按明细行数', 500);
    const to = control(grid, 'to', '目标值', '按订单号去重', 500);
    type.onchange = () => {
      for (const input of [from, to]) input.placeholder = ({ boolean:'true 或 false', number:'请输入数字', text:'请输入原文' })[type.value];
    };
    owner.disabled = rows.children.length >= 8;
    if (!first) { entity.focus(); changed(); }
  }
  function variant(id, keep = false) {
    const card = add(cards, 'div', 'variant');
    card.dataset.id = id;
    const head = add(card, 'div', 'variant-head');
    add(head, 'span', 'chip', id.toUpperCase());
    add(head, 'strong', null, '方案 ' + id.toUpperCase());
    const stay = flag(head, 'keep', '维持现状');
    stay.checked = keep;
    if (!['a', 'b'].includes(id)) button(head, '移除方案', () => removeRow(card, $('add-option')));
    const name = control(card, 'name', '方案名称', keep ? '例如，保留现有统计口径' : '例如，改按独立订单数统计');
    const reason = control(card, 'reason', '选择理由', '为什么考虑这个方案？', 200);
    const structured = add(card, 'div', 'structured');
    const edits = add(structured, 'div');
    const more = button(structured, '添加字段变化', () => addEdit(edits, more));
    addEdit(edits, more, true);
    const details = add(card, 'details', 'extras');
    add(details, 'summary', null, '执行说明、风险与推荐');
    control(details, 'action', '执行说明', '留空时使用方案名称', 500);
    control(details, 'risk', '风险', '例如，需要迁移历史数据', 200);
    const recommend = flag(details, 'recommend', '标记为推荐方案');
    const todoList = add(card, 'div', 'todo-list');
    const addTask = button(card, '添加待办', () => addTodo(todoList, addTask), 'ghost add-todo');
    function update() {
      structured.hidden = stay.checked;
      reason.closest('label').firstChild.textContent = stay.checked ? '维持理由' : recommend.checked ? '推荐理由' : '方案说明（可选）';
      card.classList.toggle('is-keep', stay.checked);
    }
    stay.onchange = () => {
      if (stay.checked && cards.querySelectorAll('[data-name=keep]:checked').length > 1) {
        stay.checked = false;
        error('只能有一个维持现状的方案。请先取消另一项的勾选。', stay);
      }
      update();
    };
    recommend.onchange = () => {
      if (recommend.checked && cards.querySelectorAll('[data-name=recommend]:checked').length > 1) {
        recommend.checked = false;
        error('请先取消其他方案的推荐标记。', recommend);
      }
      update();
    };
    update();
    return name;
  }
  function scalar(input, type) {
    if (type === 'text') return input.value;
    const text = value(input, '请填写变化前后的值');
    if (type === 'boolean') {
      if (text !== 'false' && text !== 'true') invalid(input, '布尔值请填写 true 或 false');
      return text === 'true';
    }
    const n = Number(text);
    if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) invalid(input, '请输入有效数字。长编号请使用文本。');
    return n;
  }
  function readStart() {
    const question = value($('plan-question'), '请填写需要决定的问题');
    const paths = files() ? value($('plan-paths'), '请输入目标文件路径').split(/\r?\n/).map(v => v.trim()).filter(Boolean) : [];
    const basis = files() ? { kind: 'file', path: value($('plan-source'), '请指定已存在的依据文件') } :
      { kind: 'statement', quote: value($('plan-quote'), '请摘录一条可供核对的讨论依据') };
    return { title: value($('plan-title')) || question.slice(0, 60), question,
      paths, kind: $('plan-kind').value, evidence: [{ id: 'basis', ...basis }] };
  }
  function readVariants(revision) {
    const base = readStart();
    const kept = cards.querySelector('[data-name=keep]:checked')?.closest('.variant');
    const from = kept ? value(field(kept, 'name'), '请为保留的方案命名') : null;
    const labels = new Set();
    base.options = [...cards.children].map(card => {
      const id = card.dataset.id, get = name => field(card, name);
      const label = value(get('name'), '请填写方案名称');
      if (labels.has(label)) invalid(get('name'), '请用不同名称区分各个方案');
      labels.add(label);
      const recommended = get('recommend').checked, statusQuo = get('keep').checked;
      const reason = value(get('reason'), (recommended || statusQuo) ? '请说明推荐或维持该方案的原因' : '');
      const changes = statusQuo ? [] : files() ? [...card.querySelectorAll('.edit-input')].map(row => {
        const type = row.querySelector('select').value;
        const before = scalar(field(row, 'from'), type), after = scalar(field(row, 'to'), type);
        if (before === after) invalid(field(row, 'to'), '目标值不能与原值相同');
        return { entity: value(field(row, 'entity'), '请填写变更对象'), key: value(field(row, 'key'), '请填写字段'),
          from: before, to: after, evidenceId: 'basis' };
      }) : [{ entity: 'choice', key: 'review-' + revision, from, to: label, evidenceId: 'basis' }];
      const obligations = [...card.querySelectorAll('.todo-input')].map(row => ({
        text: value(field(row, 'todo'), '请填写待办内容或移除本行'), due: value(field(row, 'due')) || null,
      }));
      return { id, label, action: value(get('action')) || label, recommended, changes, obligations,
        risks: value(get('risk')) ? [value(get('risk'))] : [], statusQuo,
        ...(statusQuo ? { noChangeReason: reason } : {}),
        ...(recommended ? { recommendationReason: reason } : {}),
        ...(!statusQuo && !recommended && reason ? { outcomes: [reason] } : {}) };
    });
    return base;
  }
  function showPending() {
    const pending = snapshot?.context.pending[0];
    const notice = $('plan-blocker');
    notice.hidden = !pending;
    clear(notice);
    if (!pending) return;
    add(notice, 'div', null, '当前还有待确认的提案。可以先写草稿，处理后再回来预览。');
    button(notice, '去处理 · ' + pending.title, () => {
      open(false);
      selectNode(pending.id, true);
    }, 'link');
  }
  function switchStep(index, focus = true) {
    step = index;
    version++;
    requesting = false;
    if (index !== 2) { accepted = null; clear(review); }
    for (const [n, id] of views.entries()) $(id).hidden = index !== n;
    alert.hidden = true;
    next.hidden = index === 2;
    next.disabled = false;
    submit.hidden = index !== 2;
    back.textContent = index === 0 || index === 3 ? '稍后继续' : index === 2 ? '返回修改' : '上一步';
    next.textContent = index === 0 ? '下一步，填写方案' : '预览提案';
    advanced.hidden = index === 2;
    advanced.textContent = index === 3 ? '返回表单' : '使用 JSON 创建';
    advanced.setAttribute('aria-pressed', String(index === 3));
    const n = index === 3 ? 0 : index;
    [...$('plan-steps').children].forEach((row, i) => {
      row.classList.toggle('passed', i < n);
      if (n === i) row.setAttribute('aria-current', 'step'); else row.removeAttribute('aria-current');
    });
    if (focus) {
      $(views[index]).querySelector('h2').focus({ preventScroll: true });
      box.scrollIntoView({ block: 'start' });
    }
  }
  function display(data, revision) {
    const { view, ticket, phrase } = data;
    accepted = { ticket, phrase, revision };
    clear(review);
    add(review, 'h2', null, '提交前核对').tabIndex = -1;
    const line = add(review, 'div', 'inline');
    add(line, 'span', 'badge ' + (phrase ? 'amber' : 'green'), riskName[view.risk]);
    add(line, 'span', 'small muted', view.paths.length ? view.paths.length + ' 个目标文件' : '仅讨论');
    add(line, 'span', 'small muted', 'r' + revision);
    add(review, 'h3', 'question', view.question);
    if (view.question !== view.title) add(review, 'p', 'mutedline', view.title);
    for (const e of view.evidence) add(review, 'div', 'quote', '依据 · ' + [e.uri, e.quote].filter(Boolean).join(' · '));
    if (view.paths.length) add(review, 'p', 'small', '目标 · ' + view.paths.join('、'));
    if (view.dependsOn.length) add(review, 'p', 'small', '依赖 · ' + view.dependsOn.join('、'));
    const grid = add(review, 'div', 'grid');
    for (const option of view.options) grid.append(optionCard({ ...option, reason: option.recommendationReason }, false));
    add(review, 'div', 'guidance' + (view.automatic ? ' warn' : ''), view.automatic ?
      '当前自动授权将直接采用推荐方案 ' + view.recommendedOptionId + '。只更新账本，项目文件不会改变。' :
      '只创建待选择的提案。提交后仍需确认方案，项目文件不会改变。');
    submit.textContent = view.automatic ? '创建并采用推荐方案' : '创建提案';
    submit.disabled = Boolean(phrase);
    if (phrase) {
      const label = add(review, 'label', 'control', '输入 ');
      add(label, 'code', 'mono', phrase);
      label.append(' 确认');
      const input = add(label, 'input');
      input.type = 'text';
      input.id = 'plan-phrase';
      input.autocomplete = 'off';
      input.oninput = () => { submit.disabled = input.value.trim() !== phrase; };
    }
    switchStep(2);
  }
  async function preview() {
    if (!snapshot || requesting || sending) return;
    const revision = snapshot.revision;
    let plan;
    alert.hidden = true;
    try {
      if (step === 3) {
        plan = JSON.parse($('create-json').value);
        if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('JSON');
      } else plan = readVariants(revision);
    } catch (e) {
      if (e.message !== 'FORM_ERROR') error('请检查 JSON 格式与字段', $('create-json'));
      return;
    }
    returnStep = step;
    const current = ++version;
    requesting = true;
    next.disabled = true;
    const result = await api('/api/review', { type: 'plan', plan, expectedRevision: revision });
    if (version !== current) return;
    requesting = next.disabled = false;
    if (result.status !== 200 || !result.data?.ok) {
      error(errorMessage(result.status, result.data));
      return;
    }
    if (revision !== snapshot?.revision) { error('项目已更新，请重新预览'); return; }
    display(result.data, revision);
  }
  async function send() {
    if (sending || applying || !accepted || accepted.revision !== snapshot?.revision) return;
    const { ticket, revision, phrase } = accepted;
    if (phrase && $('plan-phrase').value.trim() !== phrase) return;
    sending = applying = true;
    submit.disabled = back.disabled = $('plan-back').disabled = true;
    const result = await api('/api/confirm', { ticket, expectedRevision: revision,
      confirmation: phrase ? $('plan-phrase').value.trim() : true });
    sending = applying = false;
    back.disabled = $('plan-back').disabled = false;
    if (result.status !== 200 || !result.data?.applied) {
      switchStep(returnStep);
      error('请核对当前账本后重新预览。' + errorMessage(result.status, result.data));
      await loadState(true);
      return;
    }
    reset(returnStep);
    open(false);
    await loadState(true);
    selectNode(result.data.decisionId, true);
    $('note').textContent = result.data.automation.applied ? '提案已创建，并按授权采用推荐方案。' : '提案已创建，请核对后选择方案。';
  }
  function open(show) {
    if (sending) return;
    box.hidden = !show;
    $('app').classList.toggle('composing', show);
    $('new-plan').setAttribute('aria-expanded', String(show));
    if (show) {
      showPending();
      $('tools').hidden = true;
      $('manage').setAttribute('aria-expanded', 'false');
      switchStep(step);
    } else {
      if (step === 2) switchStep(returnStep, false);
      version++;
      $('new-plan').lastChild.textContent = formDirty || jsonDirty ? '继续提案' : '新建提案';
      ($('app').classList.contains('onboarding') ? $('detail').querySelector('button') : $('new-plan'))?.focus();
    }
  }
  function reset(submitted) {
    // Submitting one editor must never erase unsent input from the other.
    if (submitted !== 3) {
      clear(cards);
      for (const name of ['plan-title','plan-question','plan-paths','plan-source','plan-quote']) $(name).value = '';
      $('plan-kind').value = 'other';
      box.querySelector('[value=discussion]').checked = true;
      $('add-option').disabled = false;
      variant('a'); variant('b', true);
      mode();
      formDirty = false;
      draftStep = 0;
    }
    if (submitted === undefined || submitted === 3) {
      $('create-json').value = planTemplate();
      jsonDirty = false;
    }
    switchStep(formDirty ? draftStep : 0, false);
  }
  box.addEventListener('input', event => {
    if (event.target.id !== 'plan-phrase') {
      changed();
    }
  });
  box.addEventListener('change', event => { if (event.target.name === 'plan-mode') mode(); });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && !sending) {
      event.preventDefault();
      if (step === 2) switchStep(returnStep); else open(false);
    }
  });
  $('add-option').onclick = () => {
    const id = ['c','d'].find(key => !cards.querySelector('[data-id="' + key + '"]'));
    if (!id) return;
    variant(id).focus();
    $('add-option').disabled = cards.children.length >= 4;
    changed();
  };
  $('plan-back').onclick = () => open(false);
  back.onclick = () => {
    if (step === 0 || step === 3) open(false);
    else switchStep(step === 2 ? returnStep : 0);
  };
  next.onclick = () => {
    if (step !== 0) return void preview();
    try {
      $('plan-caption').textContent = readStart().question;
      switchStep(1);
    } catch (e) { if (e.message !== 'FORM_ERROR') throw e; }
  };
  submit.onclick = () => void send();
  advanced.onclick = () => {
    if (step === 3) switchStep(draftStep);
    else { draftStep = step; switchStep(3); }
  };
  reset();
  return { open, onRevision() {
    if (!box.hidden) showPending();
    if (step === 2 && !sending) {
      switchStep(returnStep, false);
      error('项目已更新，原预览已失效。填写内容已保留，请重新预览。');
    }
  } };
}
