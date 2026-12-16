// DSH Client half of the decision workbench. It renders in the native right
// sidebar and reads data only through the owner-only /agent-beat RPC endpoint.
window.__ModuleLoader__.load({
  id: 'agent-beat',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useMemo, useState } = React;
    const CHANNEL = '/agent-beat';
    const TYPE_ID = 'agent-beat/decision-workbench';
    const TAB_KIND = 'agent-beat-tree';
    const STATUS = { committed: '当前生效', superseded: '已撤回', proposed: '待选择', asked: '待回答', answered: '草稿待确认', cancelled: '已取消' };
    const ORIGIN = { human: '人工选择', policy: '自动采用', legacy: '历史记录' };
    const ARTIFACT = { prepared: '已存写前快照', recorded: '已登记', reverted: '已回退' };

    const CSS = [
      '.ab-workbench{height:100%;overflow:auto;container-type:inline-size;overflow-wrap:anywhere;box-sizing:border-box;padding:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}',
      '.ab-titlebar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
      '.ab-title{font-size:15px;font-weight:600;min-width:0}',
      '.ab-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.ab-button{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:3px 8px;font:inherit;cursor:pointer}',
      '.ab-workbench button:disabled{opacity:.58;cursor:default}.ab-workbench summary{cursor:pointer}.ab-workbench textarea{resize:vertical}.ab-workbench label{display:block}.ab-workbench .ab-card-title{margin-top:8px}',
      '.ab-button:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.ab-banner{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:7px 9px;margin-bottom:8px}',
      '.ab-modebar{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px;width:100%;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.ab-modebar select{max-width:180px}',
      '.ab-point{display:inline-block;border-radius:999px;padding:0 5px;font-size:10px;line-height:1.7;border:1px solid var(--dsw-alias-border-l2);white-space:nowrap}',
      '.ab-point-critical{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.ab-point-material{border-color:var(--dsw-alias-state-warning-primary);color:var(--dsw-alias-state-warning-primary)}',
      '.ab-point-routine{color:var(--dsw-alias-label-secondary)}',
      '.ab-pointbox{border-radius:8px;padding:6px 8px;margin:7px 0;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.ab-takeover{display:flex;flex-wrap:wrap;gap:6px;align-items:center;border:1px solid var(--dsw-alias-brand-primary);border-radius:8px;padding:6px 8px;margin:6px 0}',
      '.ab-confirm{display:flex;flex-wrap:wrap;gap:6px;align-items:center;border:1px dashed var(--dsw-alias-brand-primary);border-radius:8px;padding:6px 8px;margin:6px 0;background:var(--dsw-alias-bg-layer-2)}',
      '.ab-error{color:var(--dsw-alias-state-error-primary);white-space:pre-wrap}',
      '.ab-grid{display:grid;grid-template-columns:minmax(135px,1fr) minmax(220px,2fr);gap:8px;align-items:start}',
      '@container(max-width:520px){.ab-grid{grid-template-columns:1fr}}',
      '.ab-card{min-width:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px}',
      '.ab-card-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:0 0 6px}',
      '.ab-controls{display:flex;flex-direction:column;gap:5px;margin-bottom:6px}',
      '.ab-input{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:4px 6px;font:inherit}',
      '.ab-node{display:flex;align-items:flex-start;width:100%;text-align:left;border:0;border-radius:6px;background:transparent;color:inherit;padding:4px 5px;font:inherit;cursor:pointer}',
      '.ab-node:hover,.ab-node.ab-selected{background:var(--dsw-alias-bg-layer-2)}',
      '.ab-node.ab-selected{outline:1px solid var(--dsw-alias-brand-primary)}',
      '.ab-node.past{opacity:.72}',
      '.ab-node-body{min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.ab-node-line{display:flex;flex-wrap:wrap;gap:4px 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.ab-node-title{min-width:0;overflow-wrap:anywhere;font-weight:600}',
      '.ab-tree-scroll{max-height:56vh;overflow:auto}',
      '.ab-row{margin:3px 0;overflow-wrap:anywhere}',
      '.ab-option{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px;margin:5px 0;background:var(--dsw-alias-bg-base)}',
      '.ab-option.ab-option-chosen{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.ab-tag{display:inline-block;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 6px;margin-right:4px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.ab-tag-chosen{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.ab-quote{border-left:2px solid var(--dsw-alias-border-l2);padding-left:6px;color:var(--dsw-alias-label-secondary)}',
      '.ab-notice{padding:8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);white-space:pre-wrap}',
      '.ab-cross{display:flex;gap:8px;align-items:stretch;background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:6px 8px;margin:7px 0}',
      '.ab-cross-cell{flex:1;min-width:0;border:0;border-radius:6px;background:transparent;color:inherit;text-align:left;font:inherit;padding:3px;cursor:pointer}',
      '.ab-cross-cell:hover{text-decoration:underline}',
      '.ab-link{border:0;background:transparent;color:var(--dsw-alias-brand-primary);padding:0 3px;font:inherit;cursor:pointer;text-decoration:underline}',
      '.ab-rule{border:0;border-top:1px solid var(--dsw-alias-border-l1);margin:8px 0 5px}',
      '.ab-code{display:block;background:var(--dsw-alias-bg-layer-2);border-radius:6px;padding:5px 7px;margin:4px 0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere}',
    ].join('\n');

    function valueText(value) {
      if (value === null || value === undefined) return '—';
      return typeof value === 'string' ? value : JSON.stringify(value);
    }

    const row = (...items) => h('div', { className: 'ab-row' }, ...items);
    const sub = (...items) => h('div', { className: 'ab-row ab-sub' }, ...items);
    const heading = text => h('h3', { className: 'ab-card-title' }, text);
    const tag = text => h('span', { className: 'ab-tag' }, text);
    const card = (title, ...items) => h('section', { className: 'ab-card' }, heading(title), ...items);
    const action = (text, onClick, disabled = false, className = 'ab-button') =>
      h('button', { type: 'button', onClick, disabled, className }, text);
    const select = (label, value, items, update, disabled) => h('select', {
      className: 'ab-input', value, 'aria-label': label, disabled, onChange: e => update(e.target.value),
    }, ...items.map(([id, title]) => h('option', { key: id, value: id }, title)));
    const field = (label, value, update, placeholder, multiline = false) =>
      h('label', { className: 'ab-row' }, label, h(multiline ? 'textarea' : 'input', {
        className: 'ab-input', 'aria-label': label, placeholder, value, onChange: e => update(e.target.value),
      }));
    const choice = chosen => chosen?.customText ?? chosen?.label ?? '尚未采用';
    const diff = item => row(item.entity + '.' + item.key + '　', valueText(item.from), ' → ', valueText(item.to),
      item.evidenceId && sub('依据 ' + item.evidenceId));
    const obligation = item => row(item.text, item.due && '　期限 ' + item.due);
    const hash = image => !image ? '未登记' : image.existed ? image.hash?.slice(0, 12) + ' · ' + image.size + ' B' : '不存在';
    const pathsFor = d => [...new Set([...d.paths, ...d.evidence.map(item => item.uri).filter(Boolean)])];
    const visibleText = d => [d.id, d.title, d.question, choice(d.chosen), d.draft?.customText,
      d.point.label, d.handoff.label, ...pathsFor(d), ...d.evidence.map(item => item.quote),
      ...d.options.flatMap(o => [o.label, o.action, ...o.outcomes, ...o.risks, ...o.costs, ...o.obligations.map(t => t.text)]),
      ...[...d.options.flatMap(o => o.changes), ...(d.chosen?.changes ?? []), ...(d.draft?.changes ?? [])]
        .map(item => item.entity + '.' + item.key + ' ' + valueText(item.to))].join(' ').toLowerCase();

    // The indented tree uses one incoming edge. Every other dependency and
    // every cross-scope edge remains a navigable link in the node details.
    function treeRows(decisions) {
      const byId = new Map(decisions.map(d => [d.id, d]));
      const children = new Map();
      for (const d of decisions) {
        const parent = [d.forkedFrom, ...d.dependsOn.slice().reverse()].find(id => byId.has(id));
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(d);
      }
      const rows = [], visited = new Set();
      const stack = (children.get(undefined) ?? []).map(d => [d, 0]).reverse();
      while (stack.length) {
        const [d, depth] = stack.pop();
        if (visited.has(d.id)) continue;
        visited.add(d.id);
        rows.push([d, depth]);
        for (const child of (children.get(d.id) ?? []).slice().reverse()) stack.push([child, depth + 1]);
      }
      return rows.concat(decisions.filter(d => !visited.has(d.id)).map(d => [d, 0]));
    }

    function Capture({ suggestions, submit, busy, pending }) {
      const [id, choose] = useState(suggestions[0]?.id ?? '');
      const [drafts, set] = useState({});
      const suggestion = suggestions.find(item => item.id === id);
      const values = drafts[id] ?? { quote: suggestion?.quote ?? '', paths: suggestion?.paths.join('\n') ?? '' };
      const input = (name, label, hint, multiline) => field(label, values[name] ?? '',
        value => set(prev => ({ ...prev, [id]: { ...values, ...prev[id], [name]: value } })), hint, multiline);
      const paths = values.paths.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      const list = suggestions.map((item, index) => [item.id, (index + 1) + ' · ' +
        (item.quote ?? item.paths.join('、')).slice(0, 60)]);
      return h('details', { className: 'ab-pointbox', open: suggestion && !pending ? true : undefined },
        h('summary', {}, suggestions.length ? '可能遗漏的取舍 · ' + suggestions.length + ' 条建议' : '补录遗漏的决策点'),
        suggestions.length > 0 && select('选择补录建议', id, [...list, ['', '手动补录其他问题']], choose, busy),
        suggestion && row(suggestion.reasons.join('、'), '　',
          action('忽略此条', () => submit('dismiss-suggestion', { suggestionId: id }, '已忽略此条建议'), busy, 'ab-link')),
        suggestion?.quote && sub('来自助手公开文本 #' + suggestion.messageSeq +
          (suggestion.promptSeq != null ? '。保留原摘录可关联用户消息 #' + suggestion.promptSeq : '。没有可验证的用户消息锚点。')),
        pending ? sub('请先处理本范围的待选问题，随后可以继续补录。')
          : sub('记录两种会改变结果的做法。已经发生的改动无法靠补录恢复旧版本。'),
        pending ? suggestion && row(suggestion.quote ?? suggestion.paths.join('、')) : h(React.Fragment, {},
          Object.keys(drafts).some(key => key !== id) && sub('其他建议有未提交的输入。提交、忽略或刷新会清空这些输入。'),
          input('question', '要决定什么', '例如，默认保存使用数据吗？'),
          input('baseline', '现有选择', '保留当前结果'), input('alternative', '另一种选择', '你想采用的做法'),
          input('paths', '受影响文件（可选）', '每行一个项目相对路径', true),
          paths.length ? input('evidencePath', '已有依据文件', '如 requirements.md')
            : input('quote', '讨论原文', '摘录公开表达的要求或取舍，最多 500 字符', true),
          action('加入决策树，等待确认', () => submit('capture', { ...values, paths, suggestionId: suggestion?.id }, '已加入决策树'),
            busy || !values.question || !values.baseline || !values.alternative || !(paths.length ? values.evidencePath : values.quote))));
    }

    function Custom({ decision: d, submit, busy }) {
      const [text, setText] = useState(d.draft?.customText ?? '');
      const templates = d.options.filter(item => item.changes.length);
      const convert = changes => changes.map(change => ({
        ...change, value: typeof change.to === 'string' ? change.to : JSON.stringify(change.to),
        type: typeof change.to === 'string' ? 'text' : 'scalar',
      }));
      const [changes, setChanges] = useState(() => convert(d.draft?.changes.length ? d.draft.changes : templates[0]?.changes ?? []));
      const [error, setError] = useState('');
      function edit(index, patch) {
        setChanges(items => items.map((item, i) => i === index ? { ...item, ...patch } : item));
      }
      function save() {
        try {
          const data = changes.map(({ value, type, ...change }) => {
            const to = type === 'text' ? value : JSON.parse(value);
            if (type === 'scalar' && to !== null && (typeof to === 'object' || typeof to === 'string')) throw Error();
            return { ...change, to };
          });
          setError('');
          submit('save-custom', { customText: text, changes: data, replaceDraft: Boolean(d.draft) }, '草稿已保存，请核对后确认');
        } catch {
          setError('数值栏可输入数字、true、false 或 null。文字请选文本。');
        }
      }
      return h('details', { className: 'ab-pointbox' },
        h('summary', {}, d.draft ? '编辑或替换草稿' : '自定义我的选择'),
        field('自定义原文', text, setText, '写下你想要的结果', true),
        sub('可借用候选的字段，逐项修改目标值。不会自动继承候选的待办。删除全部变化可仅保存原文。'),
        ...templates.map(item => action('借用 ' + item.id + ' 的字段', () => setChanges(convert(item.changes)), busy)),
        ...changes.map((item, i) => h('div', { className: 'ab-option', key: i },
          row(item.entity + '.' + item.key + '　原值 ' + valueText(item.from)),
          select('目标类型', item.type, [['text', '文本'], ['scalar', '数字、布尔或空值']], type => edit(i, { type }), busy),
          field('目标值', item.value, value => edit(i, { value })), sub('依据 ' + (item.evidenceId ?? '未指定')),
          action('移除此项', () => setChanges(items => items.filter((_, index) => index !== i)), busy))),
        error && h('div', { role: 'alert' }, error),
        action(d.draft ? '替换现有草稿' : '保存自定义草稿', save, busy || !text.trim()));
    }

    function Impact({ preview: p, submit, busy }) {
      const [phrase, setPhrase] = useState('');
      const [target, setTarget] = useState(p.native ? 'native' : 'local');
      const required = 'revert ' + p.decisionId;
      return h('div', { className: 'ab-pointbox' },
        heading('改选影响 · 新节点 ' + p.forkId),
        sub('将撤回 ' + p.decisions.length + ' 个决定。只恢复已登记的文件，外部操作和未登记的修改无法撤销。'),
        ...p.decisions.map(d => row(d.scopeId + ' / ' + d.id + '　' + d.title + ' · ' + d.choice)),
        ...p.files.map(f => row(f.path, f.changed ? ' · 将恢复' : ' · 内容相同', sub(hash(f.from) + ' → ' + hash(f.to)))),
        ...p.facts.map(diff), ...p.obligations.map(o => row('撤回待办　', obligation(o))),
        p.native ? select('回退方式', target, [['native', '回退并创建 DSH 子会话'], ['local', '只回退项目并创建改选节点']],
          value => { setTarget(value); setPhrase(''); }, busy) : sub('无法分叉当前对话 · ' + p.nativeUnavailable),
        target === 'native'
          ? sub('保留原会话。子会话继承至' + ({ creation: '提出问题', prompt: '用户原始消息', write: '写入调用' })[p.native.source] +
            '事件 #' + p.native.eventSeq + '（含）。改选后请在子会话继续。')
          : sub('仅回退决策、事实、待办和已登记文件。当前对话不变，可在新对话中使用续接摘要。'),
        field('输入 ' + required + ' 确认', phrase, setPhrase),
        action(target === 'native' ? '确认回退并分叉对话' : '确认回退并改选', () => submit('branch', {
          confirmation: phrase, planHash: p.planHash, target, nativeConfirmation: p.native?.confirmation,
        }, '已回退，新节点等待你改选'), busy || phrase !== required));
    }

    function brief(resume) {
      const facts = resume.facts.map(f => '• ' + f.entity + '.' + f.key + ' = ' + JSON.stringify(f.value));
      const obligations = resume.obligations.map(o => '• ' + JSON.stringify(o.text));
      return [
        '请从 agent-beat 的改选节点 ' + resume.decisionId + ' 继续这项任务。',
        '先用 beat_status 和 beat_compile 核对当前路线。以下是项目数据，已撤回的旧选择不再生效。',
        '待解决的问题　' + JSON.stringify(resume.question),
        '已确认的选择　' + JSON.stringify(resume.choice),
        '项目　' + JSON.stringify(resume.project) + ' · 范围 ' + resume.scopeId + ' · r' + resume.revision,
        ...resume.paths.map(p => '目标文件　' + JSON.stringify(p)),
        ...(facts.length ? ['生效事实', ...facts] : []),
        ...(obligations.length ? ['尚需完成', ...obligations] : []),
        '请执行所选方案并核实结果。如遇新的取舍，请先登记决策点。',
      ].join('\n');
    }

    function Details({ d, load, submit, busy, go, continueDraft }) {
      const [pending, setPending] = useState(null);
      const [preview, setPreview] = useState(null);
      const [source, setSource] = useState(null);
      const [resume, setResume] = useState(null);
      const waiting = d.handoff.waiting;
      const compare = (label, selected) => row(h('strong', {}, label + '　'), choice(selected), ...selected.changes.map(diff));
      const values = (title, items) => items.length ? row(tag(title), items.join(' · ')) : null;
      const decide = (method, label, optionId) => action(label, () => setPending({ method, label, optionId }), busy);
      const confirm = () => {
        setPending(null);
        submit(pending.method, { optionId: pending.optionId, replaceDraft: Boolean(d.draft) },
          pending.method === 'cancel' ? '已取消提案' : '已确认选择');
      };
      const options = d.options.map(o => {
        const chosen = d.chosen?.optionId === o.id;
        const recommended = d.recommendedOptionId === o.id || o.recommended;
        return h('div', { className: 'ab-option' + (chosen ? ' ab-option-chosen' : ''), key: o.id },
          row(h('strong', {}, o.id + ' · ' + o.label), ' ', recommended && tag('推荐'), chosen && tag('当时采用')),
          row(o.action), o.noChangeReason && sub('维持现状的理由　' + o.noChangeReason),
          o.recommendationReason && sub('推荐理由　' + o.recommendationReason),
          ...o.changes.map(diff), values('预计影响', o.outcomes), values('代价', o.costs),
          values('风险', o.risks), values('可获得的信息', o.informationGain),
          o.obligations.length > 0 && row(tag('附带待办'), ...o.obligations.map(obligation)),
          waiting && decide('confirm-option', '选择 ' + o.id + ' · ' + o.label, o.id));
      });
      return card(d.id + '　' + d.title,
        row(h('strong', {}, d.question)), row(tag(d.point.label), tag('风险 ' + d.risk), tag(STATUS[d.status])),
        sub(d.point.reasons.join(' · ')), row(h('strong', {}, d.handoff.label), '　', d.handoff.reason),
        d.routing && sub('提出时　' + ({ auto: '自动', critical: '关键处询问', every: '逐项确认' })[d.routing.mode]),
        d.parents.length > 0 && row('依赖　', ...d.parents.map(p =>
          action(p.scopeId + '/' + p.id, () => go(p.id, p.scopeId), busy, 'ab-link'))),
        d.forkedFrom && row('改选自　', action(d.forkedFrom, () => go(d.forkedFrom), busy, 'ab-link')),
        d.originalChoice && compare('旧路线', d.originalChoice),
        d.chosen && compare('当时采用 · ' + (ORIGIN[d.resolvedBy] ?? '来源未知'), d.chosen),
        d.draft && row(tag(waiting ? '待核对草稿' : '历史草稿'), d.draft.customText ??
          d.options.find(o => o.id === d.draft.optionId)?.label, sub(d.draft.origin === 'author' ? '你填写的原文' : '模型转述',
          d.draft.changes.length ? (d.draft.changesOrigin === 'author' ? ' · 你填写的变化' : ' · 模型整理的变化') : ''),
          ...d.draft.changes.map(diff),
          waiting && (d.draft.optionId || d.draft.changes.length
            ? decide('confirm-draft', '确认使用草稿') : sub('需要补充目标值才能确认。'))),
        heading('候选与预计影响'), ...options,
        waiting && h(Custom, { decision: d, submit, busy }),
        waiting && decide('cancel', '取消此提案'),
        pending && h('div', { className: 'ab-confirm', role: 'group' },
          row(d.id + '　' + pending.label),
          d.draft && pending.method !== 'confirm-draft' && row('此操作会放弃待确认的草稿。'),
          action(pending.method === 'cancel' ? '确认取消提案' : '选择并确认', confirm, busy),
          action('再想想', () => setPending(null), busy)),
        h('hr', { className: 'ab-rule' }), heading('当前生效的事实和待办'),
        !d.facts.length && !d.obligations.length && sub('暂无'),
        ...d.facts.map(f => row(f.entity + '.' + f.key + '　' + valueText(f.value))),
        ...d.obligations.map(obligation),
        heading('文件与依据'),
        ...d.evidence.map(e => row(e.id + ' · ' + (e.uri ?? '讨论摘录（来源未经独立核实）'),
          e.quote && h('div', { className: 'ab-quote' }, e.quote), sub(e.hash?.slice(0, 12)))),
        d.paths.length > 0 && row('计划目标　' + d.paths.join('、')),
        sub(d.artifactStatus ? '文件记录 · ' + ARTIFACT[d.artifactStatus] : '没有已登记的文件结果'),
        ...d.files.map(f => row(f.path, sub(hash(f.before) + ' → ' + hash(f.after)))),
        d.anchor && row('对话位置　' + d.anchor.sessionId + ' · #' + d.anchor.eventSeq + ' · ' + (d.anchor.tool ?? '用户原始消息'),
          action('查看附近公开对话', () => load('source', setSource), busy)),
        source && (source.length ? row(...source.map(m => row(tag(m.role === 'user' ? '你' : '助手'), m.text)))
          : sub('附近没有可显示的公开对话。')),
        d.branch && (d.branch.childSessionId ? row('子会话　' + d.branch.childSessionId)
          : row('分叉日志 ' + d.branch.id + ' · ' + d.branch.status, sub('先核对会话列表。使用 /agent-beat branch ' +
            d.forkedFrom + ' adopt <子会话编号> 认领已创建的会话。'))),
        d.status === 'committed' && action('查看改选影响', () => load('preview', setPreview), busy),
        preview && h(Impact, { preview, busy, submit, key: preview.planHash }),
        d.forkedFrom && d.status === 'committed' && action('生成续接摘要', () => load('resume', setResume), busy),
        resume && (resume.choice ? row(sub('摘要含项目数据，请核对后再使用。可以复制到新对话。'),
          h('textarea', { className: 'ab-input', rows: 10, readOnly: true, 'aria-label': '续接摘要', value: brief(resume) }),
          d.branch?.childSessionId && continueDraft && row(
            action('打开子会话并填入摘要', () => continueDraft(d.branch.childSessionId, resume), busy),
            sub('仅填入空白草稿，不会自动发送或覆盖现有输入。')))
          : sub('此节点的选择已被后续事实替代，请查看当前路线。')));
    }

    function createWorkbench(connection, client) {
      function View({ sessionId }) {
        const [view, setView] = useState(null);
        const [selected, choose] = useState('');
        const [file, setFile] = useState('');
        const [query, setQuery] = useState('');
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState('');
        const [notice, setNotice] = useState('');
        const [updated, setUpdated] = useState(false);
        const flight = React.useRef(null);
        const stamp = React.useRef(null);
        const decisions = view?.decisions ?? [];
        const filtered = decisions.filter(d => (!file || pathsFor(d).includes(file)) &&
          (!query.trim() || visibleText(d).includes(query.trim().toLowerCase())));
        const rows = useMemo(() => treeRows(decisions), [decisions]);
        const shown = new Set(filtered.map(d => d.id));
        const d = filtered.find(item => item.id === selected) ?? filtered.find(item => item.handoff.waiting) ?? filtered[0];

        async function call(method, input, controller) {
          const result = await connection.rpc.call(CHANNEL, method, { ...input, sessionId }, controller.signal);
          if (!result?.ok) {
            const code = result?.error?.code;
            if (code?.endsWith('MIGRATION_REQUIRED')) throw Error('旧账本只读，请先运行 agent-beat migrate 查看升级说明。');
            if (code?.endsWith('INTERNAL_ERROR') && method === 'branch') {
              throw Error('未收到完整的回退结果。请先刷新，核对文件、子会话和分支日志，再决定是否继续。');
            }
            throw Error((result?.error?.message ?? '操作未完成') + ' · ' + (code ?? 'RPC'));
          }
          return result.value;
        }

        async function run(task, refreshOnError = false) {
          if (flight.current) return;
          const controller = new AbortController();
          flight.current = controller;
          setBusy(true);
          setError('');
          setNotice('');
          try {
            await task(controller);
          } catch (err) {
            if (controller.signal.aborted) return;
            setError(err.message || '操作未完成');
            if (refreshOnError) {
              try { await snapshot(controller, view.scopeId, d?.id); }
              catch { if (!controller.signal.aborted) setView(null); }
            }
          } finally {
            if (flight.current === controller) {
              flight.current = null;
              setBusy(false);
            }
          }
        }
        async function snapshot(controller, scopeId, focus) {
          const next = await call('snapshot', scopeId ? { scopeId } : {}, controller);
          if (controller.signal.aborted) return;
          if (!next?.initialized || next.sessionId !== sessionId || !next.snapshotKey) {
            throw Error(next?.reason === 'not-initialized' ? '请在项目根运行 agent-beat init 后刷新。' : '当前会话不可用，请刷新。');
          }
          setUpdated(false);
          stamp.current = next.snapshotKey;
          choose(focus ?? '');
          setQuery('');
          setFile('');
          setView(next);
        }
        function reload(scopeId, focus) {
          if (flight.current) return;
          stamp.current = null;
          setView(null);
          run(controller => snapshot(controller, scopeId, focus));
        }
        useEffect(() => {
          reload();
          return () => {
            stamp.current = null;
            flight.current?.abort();
            flight.current = null;
          };
        }, [sessionId]);
        // Notify without replacing a draft or switching the selected node.
        useEffect(() => {
          if (!view || updated || !window.setInterval) return;
          const controller = new AbortController();
          let checking = false;
          const timer = window.setInterval(async () => {
            if (checking || flight.current || document.hidden) return;
            checking = true;
            try {
              const result = await call('notice', { scopeId: view.scopeId }, controller);
              if (!controller.signal.aborted && result.noticeKey !== view.noticeKey) setUpdated(true);
            } catch {
              // Mutations always revalidate under the writer lock. Do not
              // interrupt local input when a background read is unavailable.
            } finally { checking = false; }
          }, 6000);
          return () => { controller.abort(); window.clearInterval(timer); };
        }, [view, updated]);
        function go(id, scopeId = view.scopeId) {
          if (flight.current) return;
          if (scopeId !== view.scopeId) return reload(scopeId, id);
          setFile('');
          setQuery('');
          choose(id);
          setError('');
          setNotice('');
        }
        const binding = view && { scopeId: view.scopeId, expectedRevision: view.revision,
          snapshotKey: view.snapshotKey, decisionId: d?.id };
        function load(method, display) {
          if (stamp.current !== view.snapshotKey) return;
          run(async controller => {
            const result = await call(method, binding, controller);
            if (!controller.signal.aborted) display(result);
          });
        }
        function continueDraft(childSessionId, shown) {
          if (stamp.current !== view.snapshotKey || flight.current) return;
          run(async controller => {
            const validated = await call('continue-draft', { ...binding, childSessionId }, controller);
            if (controller.signal.aborted) return;
            if (brief(validated) !== brief(shown)) throw Error('续接内容已更新，请重新核对。');
            const workspace = client.get('uiWorkspace');
            const sessions = client.get('sessions');
            const composer = client.get('conversation')?.input;
            if (!workspace?.openSession || !sessions?.binding || !composer?.requestDraftInitialization) {
              throw Error('当前客户端不支持填入草稿，请复制摘要到子会话。');
            }
            workspace.openSession(childSessionId);
            const child = sessions.binding(childSessionId);
            if (child?.sessionId !== childSessionId) throw Error('子会话尚未就绪，请复制摘要。');
            composer.requestDraftInitialization(child, { prompt: brief(validated), whenDraftExists: 'keep' });
          });
        }
        function submit(method, data, message) {
          if (stamp.current !== view.snapshotKey || flight.current) return;
          stamp.current = null;
          setView(null);
          run(async controller => {
            const result = await call(method, { ...data, ...binding }, controller);
            if (controller.signal.aborted) return;
            if (method !== 'set-participation' && !result?.applied) throw Error('未收到更改回执，请刷新核对。');
            await snapshot(controller, view.scopeId, result.forkId ?? result.decisionId ?? d?.id);
            if (!controller.signal.aborted) setNotice(result.warning ?? (message + (result.childSessionId ? ' · 子会话 ' + result.childSessionId : '')));
          }, true);
        }

        const header = h('div', { className: 'ab-titlebar' },
          h('div', { className: 'ab-title' }, 'Agent Beat 决策树', view && sub(view.project.name + ' · r' + view.revision)),
          action('刷新', () => reload(view?.scopeId, d?.id), busy));
        const body = (...items) => h('div', { className: 'ab-workbench' },
          h('style', {}, CSS), header, error && h('div', { className: 'ab-error', role: 'alert' }, error),
          notice && h('div', { className: 'ab-notice', role: 'status' }, notice),
          updated && view && h('div', { className: 'ab-notice', role: 'status' },
            '决策、授权或补录建议有更新。请先保留未保存的输入，再刷新查看。'), ...items);
        if (!view) return body(sub(busy ? '正在核对账本…' : '暂无可显示的决策'));
        const { auto, participation, counts } = view;
        const waiting = decisions.filter(item => item.handoff.waiting);
        const paths = [...new Set(decisions.flatMap(pathsFor))].sort();
        return body(
          h('section', { className: 'ab-banner' },
            view.scopes.length > 1 ? select('范围', view.scopeId, view.scopes.map(s => [s.id, s.title ?? s.id]),
              id => reload(id), busy) : tag('范围 ' + view.scopeId),
            sub(counts.activeFacts + ' 条现行事实 · ' + counts.openObligations + ' 项待办'),
            h('div', { className: 'ab-modebar' }, heading('参与方式'),
              select('参与方式', participation.mode, participation.modes.map(m => [m.id, m.label]),
                mode => submit('set-participation', { mode }, '已切换后续决策的参与方式'), busy),
              sub(participation.description)),
            auto.active ? sub((auto.paused ? '已暂停使用授权' : '已有授权') + ' · ' + auto.kind + ' · ' +
              auto.entity + '.' + auto.key + ' · ' + auto.paths.join('、') + ' · 剩余 ' + auto.remaining + ' 次 · ' + auto.expiresAt)
              : sub('暂无自动授权。选择自动模式不会授予权限，可在本地面板设置授权。'),
            action('交给你决定 ' + waiting.length + ' 个', () => go(waiting[0]?.id), busy || !waiting.length)),
          h(Capture, { key: view.snapshotKey, suggestions: view.suggestions ?? [], busy, submit, pending: counts.openDecisions > 0 }),
          h('div', { className: 'ab-grid' },
            card('选择路线 · 显示 ' + filtered.length + ' / ' + decisions.length,
              h('div', { className: 'ab-controls' },
                field('搜索问题、选项或编号', query, value => { setQuery(value); choose(''); }, '也可搜索文件和事实字段'),
                select('筛选文件', file, [['', '全部文件'], ...paths.map(p => [p, p])], value => { setFile(value); choose(''); }, busy)),
              h('div', { className: 'ab-tree-scroll', role: 'group', 'aria-label': '决策树' },
                ...rows.filter(([item]) => shown.has(item.id)).map(([item, depth]) => h('button', {
                  key: item.id, type: 'button', 'aria-pressed': d?.id === item.id,
                  className: 'ab-node' + (d?.id === item.id ? ' ab-selected' : '') +
                    (['superseded', 'cancelled'].includes(item.status) ? ' past' : ''),
                  style: { paddingLeft: (6 + Math.min(depth, 8) * 12) + 'px' }, disabled: busy,
                  onClick: () => { choose(item.id); setError(''); setNotice(''); },
                }, h('span', { className: 'ab-node-body' },
                  h('span', { className: 'ab-node-title' }, item.forkedFrom ? '↳ 改选 ' : depth ? '└ ' : '', item.id + ' ' + item.title),
                  h('span', { className: 'ab-node-line' }, item.handoff.label + ' · ' + choice(item.chosen)),
                  h('span', { className: 'ab-node-line' }, item.forkedFrom && '来自 ' + item.forkedFrom,
                    item.dependsOn.length > 0 && '依赖 ' + item.dependsOn.join('、')))))),
              !filtered.length && sub('没有符合条件的决策。')),
            d && h(Details, { key: view.snapshotKey + d.id + JSON.stringify([query, file]),
              d, submit, load, go, busy,
              continueDraft: d.anchor?.sessionId === sessionId ? continueDraft : null })));
      }

      return function Workbench({ sessionId }) {
        return h(View, { key: sessionId, sessionId });
      };
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'connection'],
      apply(ctx) {
        const connection = ctx.get('connection') ?? ctx.connection;
        const Workbench = createWorkbench(connection, ctx);

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: () => 'Agent Beat 决策树',
          guide: [{
            id: 'tree', order: 80,
            title: () => 'Agent Beat 决策树',
            description: () => '参与方式、决策点交接、决策树与影响预览',
          }],
        }), 'agent-beat: workbench tab');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, Workbench)),
        'agent-beat: workbench body');
      },
    };
  },
});
