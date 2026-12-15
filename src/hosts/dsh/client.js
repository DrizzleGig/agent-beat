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

    const CSS = [
      '.ab-workbench{height:100%;overflow:auto;box-sizing:border-box;padding:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}',
      '.ab-titlebar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
      '.ab-title{font-size:15px;font-weight:600;min-width:0}',
      '.ab-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.ab-button{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:3px 8px;font:inherit;cursor:pointer}',
      '.ab-button:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.ab-banner{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:7px 9px;margin-bottom:8px}',
      '.ab-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;flex:none;background:var(--dsw-alias-state-idle-primary)}',
      '.ab-dot.committed{background:var(--dsw-alias-state-success-primary)}',
      '.ab-dot.proposed,.ab-dot.asked,.ab-dot.answered{background:var(--dsw-alias-state-warn-primary)}',
      '.ab-dot.cancelled,.ab-dot.superseded{background:var(--dsw-alias-state-idle-primary)}',
      '.ab-grid{display:grid;grid-template-columns:minmax(130px,.9fr) minmax(190px,1.55fr) minmax(160px,1fr);gap:8px;align-items:start}',
      '@media(max-width:1100px){.ab-grid{grid-template-columns:1fr}}',
      '.ab-card{min-width:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px}',
      '.ab-card-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:0 0 6px}',
      '.ab-node{display:flex;align-items:flex-start;width:100%;text-align:left;gap:0;border:0;border-radius:6px;background:transparent;color:inherit;padding:4px 5px;font:inherit;cursor:pointer}',
      '.ab-node:hover,.ab-node.ab-selected{background:var(--dsw-alias-bg-layer-2)}',
      '.ab-node.ab-selected{outline:1px solid var(--dsw-alias-brand-primary)}',
      '.ab-node-title{min-width:0;overflow-wrap:anywhere}',
      '.ab-tree-scroll{max-height:56vh;overflow:auto}',
      '.ab-row{margin:3px 0;overflow-wrap:anywhere}',
      '.ab-option{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px;margin:5px 0;background:var(--dsw-alias-bg-base)}',
      '.ab-option.ab-option-chosen{border-color:var(--dsw-alias-brand-primary)}',
      '.ab-tag{display:inline-block;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 6px;margin-right:4px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.ab-quote{border-left:2px solid var(--dsw-alias-border-l2);padding-left:6px;color:var(--dsw-alias-label-secondary)}',
      '.ab-notice{padding:8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);white-space:pre-wrap}',
      '.ab-open{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:3px 8px;font:inherit;cursor:pointer}',
    ].join('\n');

    function valueText(value) {
      if (value === null || value === undefined) return '—';
      return typeof value === 'string' ? value : JSON.stringify(value);
    }

    function optionLabel(decision, id) {
      if (!id) return null;
      return decision.options.find(option => option.id === id)?.label ?? id;
    }

    function chosenLabel(decision) {
      const chosen = decision.chosen;
      if (!chosen) return '未选择';
      if (chosen.label) return chosen.label;
      if (chosen.optionId) return optionLabel(decision, chosen.optionId) ?? chosen.optionId;
      if (chosen.customText) return `自定义：${chosen.customText}`;
      return '保持现状';
    }

    function createWorkbench(connection) {
      return function Workbench({ sessionId }) {
        const [snapshot, setSnapshot] = useState(null);
        const [scope, setScope] = useState('');
        const [loading, setLoading] = useState(true);
        const [notice, setNotice] = useState('');
        const [refresh, setRefresh] = useState(0);
        const [selected, setSelected] = useState('');
        const [preview, setPreview] = useState(null);
        const [previewError, setPreviewError] = useState('');

        useEffect(() => {
          const controller = new AbortController();
          let alive = true;
          setLoading(true);
          setNotice('');
          connection.rpc.call(CHANNEL, 'snapshot', {
            sessionId, ...(scope ? { scopeId: scope } : {}),
          }, controller.signal).then(result => {
            if (!alive) return;
            if (!result.ok) throw new Error(result.error?.message || '加载 agent-beat 工作台失败');
            const value = result.value;
            if (!value?.initialized) {
              setSnapshot(null);
              setNotice(value?.reason === 'not-initialized'
                ? '当前项目还没有初始化 .agent-beat/ledger.json。\n请在项目根运行 agent-beat init，然后刷新。'
                : '当前 DSH 会话尚未加载或不可用；请等待会话就绪后刷新。');
              return;
            }
            setSnapshot(value);
            if (!scope) setScope(value.scopeId);
          }).catch(error => {
            if (!alive || error?.name === 'AbortError') return;
            setSnapshot(null);
            setNotice(error?.message || '加载 agent-beat 工作台失败');
          }).finally(() => { if (alive) setLoading(false); });
          return () => { alive = false; controller.abort(); };
        }, [sessionId, scope, refresh]);

        useEffect(() => {
          if (!snapshot) return;
          if (!snapshot.decisions.some(decision => decision.id === selected)) {
            setSelected(snapshot.decisions[0]?.id ?? '');
          }
        }, [snapshot, selected]);

        useEffect(() => {
          if (!snapshot || !selected) {
            setPreview(null);
            setPreviewError('');
            return undefined;
          }
          const controller = new AbortController();
          let alive = true;
          setPreview(null);
          setPreviewError('');
          connection.rpc.call(CHANNEL, 'preview', { sessionId, decisionId: selected }, controller.signal)
            .then(result => {
              if (!alive) return;
              if (!result.ok) throw new Error(result.error?.message || '无法生成影响预览');
              setPreview(result.value);
            }).catch(error => {
              if (!alive || error?.name === 'AbortError') return;
              setPreviewError(error?.message || '无法生成影响预览');
            });
          return () => { alive = false; controller.abort(); };
        }, [snapshot, selected, sessionId]);

        const tree = useMemo(() => {
          const children = new Map();
          if (snapshot) {
            const ids = new Set(snapshot.decisions.map(decision => decision.id));
            for (const decision of snapshot.decisions) {
              const parent = decision.forkedFrom && ids.has(decision.forkedFrom) ? decision.forkedFrom : null;
              if (!children.has(parent)) children.set(parent, []);
              children.get(parent).push(decision);
            }
          }
          return children;
        }, [snapshot]);

        const selectedDecision = snapshot?.decisions.find(decision => decision.id === selected) ?? null;

        function renderTree(decision, depth, visited) {
          if (visited.has(decision.id)) return null;
          visited.add(decision.id);
          const childNodes = (tree.get(decision.id) ?? []).map(child => renderTree(child, depth + 1, visited));
          return h(React.Fragment, { key: decision.id },
            h('button', {
              type: 'button', className: `ab-node${selected === decision.id ? ' ab-selected' : ''}`,
              style: { marginLeft: depth * 10 + 'px' }, 'aria-pressed': selected === decision.id,
              title: decision.title, 'data-decision-id': decision.id,
              onClick: () => setSelected(decision.id),
            }, [
              h('span', { key: 'dot', className: `ab-dot ${decision.status}` }),
              h('span', { key: 'title', className: 'ab-node-title' },
                `${decision.id} · ${decision.title}`),
            ]),
            childNodes);
        }

        const header = h('div', { className: 'ab-titlebar', key: 'header' }, [
          h('div', { key: 'title' }, [
            h('div', { className: 'ab-title', key: 'name' }, 'Agent Beat 决策工作台'),
            h('div', { className: 'ab-sub', key: 'sub' },
              snapshot ? `${snapshot.project.name} · revision ${snapshot.revision}` : '只读决策树与影响预览'),
          ]),
          h('button', {
            type: 'button', className: 'ab-button', key: 'refresh',
            onClick: () => setRefresh(value => value + 1),
          }, loading ? '加载中…' : '刷新'),
        ]);

        if (!snapshot) {
          return h('div', { className: 'ab-workbench' }, [
            h('style', { key: 'style' }, CSS), header,
            h('div', { className: 'ab-notice' }, loading ? '正在读取 agent-beat 账本…' : (notice || '没有可显示的数据')),
          ]);
        }

        const auto = snapshot.auto;
        const autoText = auto.active
          ? `自动模式：开启 · ${auto.kind} · 剩余 ${auto.remaining} 次 · 到期 ${auto.expiresAt} · ${auto.entity}.${auto.key}`
          : '自动模式：未开启（授权只能从独立本地终端或已认证面板授予）';
        const banner = h('div', { className: 'ab-banner', key: 'banner' }, [
          h('span', { key: 'auto', style: { color: auto.active ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)' } }, autoText),
          h('span', { key: 'counts', className: 'ab-sub' },
            `${snapshot.counts.decisions} 个决定 · ${snapshot.counts.activeFacts} 条生效事实 · ${snapshot.counts.openObligations} 项开放待办`),
          snapshot.scopes.length > 1
            ? h('label', { key: 'scope', className: 'ab-sub' }, [
              '范围 ', h('select', {
                key: 'select', value: snapshot.scopeId, className: 'ab-button',
                onChange: event => { setScope(event.target.value); },
              }, snapshot.scopes.map(item => h('option', { key: item.id, value: item.id }, item.title ?? item.id))),
            ]) : h('span', { key: 'scope', className: 'ab-sub' }, `范围 ${snapshot.scopeId}`),
        ]);

        const treeBody = snapshot.decisions.length
          ? h('div', { className: 'ab-tree-scroll' },
            (tree.get(null) ?? []).map(decision => renderTree(decision, 0, new Set())))
          : h('div', { className: 'ab-sub' }, '当前项目还没有决定。');

        const detail = selectedDecision ? h('div', { key: 'detail' }, [
          h('div', { key: 'title', style: { fontWeight: 600, overflowWrap: 'anywhere' } }, selectedDecision.title),
          h('div', { key: 'meta', className: 'ab-sub' },
            `${selectedDecision.id} · ${selectedDecision.status} · ${selectedDecision.kind} · ${selectedDecision.scopeId}`),
          h('div', { key: 'question', className: 'ab-row' }, selectedDecision.question),
          h('div', { key: 'chosen', className: 'ab-row' },
            `实际选择：${chosenLabel(selectedDecision)}${selectedDecision.resolvedBy ? `（${selectedDecision.resolvedBy}）` : ''}`),
          h('div', { key: 'recommended', className: 'ab-row' },
            `AI 推荐：${optionLabel(selectedDecision, selectedDecision.recommendedOptionId) ?? '无'}`),
          ...selectedDecision.options.map(option => h('div', {
            key: `option-${option.id}`,
            className: `ab-option${selectedDecision.chosen?.optionId === option.id ? ' ab-option-chosen' : ''}`,
          }, [
            h('div', { key: 'head' }, [
              option.recommended ? h('span', { key: 'rec', className: 'ab-tag' }, '推荐') : null,
              option.statusQuo ? h('span', { key: 'sq', className: 'ab-tag' }, '保持现状') : null,
              selectedDecision.recommendedOptionId === option.id ? h('span', { key: 'rec2', className: 'ab-tag' }, 'AI 推荐') : null,
              h('strong', { key: 'label' }, `${option.id}. ${option.label}`),
            ]),
            h('div', { key: 'action', className: 'ab-row' }, option.action),
            option.recommendationReason ? h('div', { key: 'reason', className: 'ab-row' }, `推荐理由：${option.recommendationReason}`) : null,
            option.costs?.length ? h('div', { key: 'costs', className: 'ab-row ab-sub' }, `代价：${option.costs.join('；')}`) : null,
            option.outcomes?.length ? h('div', { key: 'outcomes', className: 'ab-row ab-sub' }, `结果：${option.outcomes.join('；')}`) : null,
            option.risks?.length ? h('div', { key: 'risks', className: 'ab-row ab-sub' }, `风险：${option.risks.join('；')}`) : null,
            option.changes?.length ? h('div', { key: 'changes', className: 'ab-row ab-sub' },
              `变更：${option.changes.map(change => `${change.entity}.${change.key}: ${valueText(change.from)} → ${valueText(change.to)}`).join('；')}`) : null,
          ])),
          selectedDecision.evidence.length ? h('div', { key: 'evidence' }, [
            h('div', { key: 'title', className: 'ab-card-title' }, '依据'),
            ...selectedDecision.evidence.map(item => h('div', { key: `evidence-${item.id}`, className: 'ab-row' }, [
              h('span', { key: 'id', className: 'ab-tag' }, item.kind ?? item.id),
              item.quote ? h('span', { key: 'quote', className: 'ab-quote' }, item.quote) :
                h('span', { key: 'uri', className: 'ab-sub' }, item.uri ?? item.id),
            ])),
          ]) : null,
        ]) : h('div', { className: 'ab-sub' }, '选择左侧节点查看决策详情。');

        let impactBody;
        if (previewError) impactBody = h('div', { className: 'ab-notice' }, previewError);
        else if (!preview) impactBody = h('div', { className: 'ab-sub' }, '生成影响预览…');
        else {
          impactBody = h('div', {}, [
            h('div', { key: 'summary', className: 'ab-row ab-sub' },
              `撤回 ${preview.decisions.length} 个决定 · ${preview.files.length} 个文件 · ${preview.facts.length} 条事实 · ${preview.obligations.length} 项待办`),
            preview.decisions.length ? h('div', { key: 'decisions' }, [
              h('div', { key: 'title', className: 'ab-card-title' }, '将撤回的决定'),
              ...preview.decisions.map(item => h('div', { key: item.id, className: 'ab-row' }, `${item.id} · ${item.title}`)),
            ]) : null,
            preview.files.length ? h('div', { key: 'files' }, [
              h('div', { key: 'title', className: 'ab-card-title' }, '受影响文件'),
              ...preview.files.map(file => h('div', { key: file.path, className: 'ab-row' }, `${file.path}${file.changed ? ' · 将恢复' : ''}`)),
            ]) : null,
            preview.facts.length ? h('div', { key: 'facts' }, [
              h('div', { key: 'title', className: 'ab-card-title' }, '受影响事实'),
              ...preview.facts.map((fact, index) => h('div', { key: `${fact.entity}.${fact.key}.${index}`, className: 'ab-row' },
                `${fact.entity}.${fact.key}: ${valueText(fact.from)} → ${valueText(fact.to)}`)),
            ]) : null,
            preview.obligations.length ? h('div', { key: 'obligations' }, [
              h('div', { key: 'title', className: 'ab-card-title' }, '受影响待办'),
              ...preview.obligations.map(item => h('div', { key: item.id, className: 'ab-row' }, item.text)),
            ]) : null,
          ]);
        }

        return h('div', { className: 'ab-workbench' }, [
          h('style', { key: 'style' }, CSS),
          header, banner,
          h('div', { className: 'ab-grid', key: 'grid' }, [
            h('section', { className: 'ab-card', key: 'tree' }, [
              h('h3', { className: 'ab-card-title', key: 'title' }, '决策树'), treeBody,
            ]),
            h('section', { className: 'ab-card', key: 'detail' }, [
              h('h3', { className: 'ab-card-title', key: 'title' }, '决策详情'), detail,
            ]),
            h('section', { className: 'ab-card', key: 'impact' }, [
              h('h3', { className: 'ab-card-title', key: 'title' }, '影响预览 · fork'),
              impactBody,
              h('div', { key: 'hint', className: 'ab-sub', style: { marginTop: '8px' } },
                '只读工作台：点击节点只切换视图；修改选择、确认、回退和自动授权仍通过受信任入口执行。'),
            ]),
          ]),
        ]);
      };
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight', 'connection'],
      apply(ctx) {
        const connection = ctx.get('connection') ?? ctx.connection;
        const Workbench = createWorkbench(connection);
        const OpenButton = () => h('button', {
          type: 'button', className: 'ab-open', title: '打开 Agent Beat 决策工作台',
          onClick: () => ctx.sidebarRight.openTab(TAB_KIND),
        }, '决策树');

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TYPE_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: () => 'Agent Beat 决策树',
          guide: [{
            id: 'tree', order: 80,
            title: () => 'Agent Beat 决策树',
            description: () => '自动模式状态、决策树、决定详情与影响预览',
          }],
        }), 'agent-beat: workbench tab');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, Workbench)),
        'agent-beat: workbench body');
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: 'agent-beat-workbench-open', order: 90, label: 'Agent Beat 决策树',
          }, OpenButton)),
        'agent-beat: workbench header button');
      },
    };
  },
});
