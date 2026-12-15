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
      '.ab-workbench{height:100%;overflow:auto;box-sizing:border-box;padding:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}',
      '.ab-titlebar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
      '.ab-title{font-size:15px;font-weight:600;min-width:0}',
      '.ab-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.ab-button{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:3px 8px;font:inherit;cursor:pointer}',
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
      '.ab-grid{display:grid;grid-template-columns:minmax(130px,.9fr) minmax(190px,1.55fr) minmax(160px,1fr);gap:8px;align-items:start}',
      '@media(max-width:1100px){.ab-grid{grid-template-columns:1fr}}',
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

    function optionLabel(decision, id) {
      if (!id) return null;
      return decision.options.find(option => option.id === id)?.label ?? id;
    }

    function chosenLabel(decision) {
      const chosen = decision.chosen;
      if (!chosen) return '';
      if (chosen.label) return chosen.label;
      if (chosen.optionId) return optionLabel(decision, chosen.optionId) ?? chosen.optionId;
      if (chosen.customText) return chosen.customText;
      return '保持现状';
    }

    function defaultSelected(decisions) {
      return [...decisions].reverse().find(item => item.forkedFrom && item.status !== 'superseded')?.id ??
        [...decisions].reverse().find(item => item.match === true)?.id ?? decisions.at(-1)?.id;
    }

    function originText(decision) {
      return ORIGIN[decision.resolvedBy] ?? '尚未选择';
    }

    function displayTitle(decision) {
      return decision.forkedFrom ? `${decision.title} · 改选` : decision.title;
    }

    function matches(decision, keyword, file) {
      if (file && !decision.paths.includes(file)) return false;
      if (!keyword) return true;
      const text = [
        decision.id, decision.title, decision.question, chosenLabel(decision), originText(decision),
        ...decision.options.map(option => option.label),
      ].join(' ').toLowerCase();
      return text.includes(keyword);
    }

    function createWorkbench(connection) {
      return function Workbench({ sessionId }) {
        const [snapshot, setSnapshot] = useState(null);
        const [scope, setScope] = useState('');
        const [loading, setLoading] = useState(true);
        const [notice, setNotice] = useState('');
        const [refresh, setRefresh] = useState(0);
        const [selected, setSelected] = useState('');
        const [query, setQuery] = useState('');
        const [fileFilter, setFileFilter] = useState('');
        const [showImpact, setShowImpact] = useState(false);
        const [preview, setPreview] = useState(null);
        const [previewError, setPreviewError] = useState('');
        const [confirmChoice, setConfirmChoice] = useState(null);
        const [mutationNotice, setMutationNotice] = useState('');
        const [mutationError, setMutationError] = useState('');
        const [busy, setBusy] = useState(false);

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

        const keyword = query.trim().toLowerCase();
        const filtered = useMemo(() => {
          if (!snapshot) return [];
          return snapshot.decisions.filter(decision => matches(decision, keyword, fileFilter));
        }, [snapshot, keyword, fileFilter]);

        useEffect(() => {
          if (!snapshot) return;
          if (!filtered.some(decision => decision.id === selected)) {
            const initial = !selected && !keyword && !fileFilter;
            setSelected((initial ? defaultSelected(filtered) : filtered[0]?.id) ?? '');
          }
        }, [snapshot, filtered, selected, keyword, fileFilter]);

        useEffect(() => {
          setShowImpact(false);
          setConfirmChoice(null);
          setMutationError('');
        }, [selected]);

        useEffect(() => {
          if (!selected) return;
          document.querySelector(`.ab-workbench [data-decision-id="${selected}"]`)
            ?.scrollIntoView?.({ block: 'nearest' });
        }, [selected, filtered]);

        useEffect(() => {
          if (!snapshot || !selected || !snapshot.decisions.some(decision => decision.id === selected)) {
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

        const byId = useMemo(() => new Map((snapshot?.decisions ?? []).map(decision => [decision.id, decision])), [snapshot]);
        const allFiles = useMemo(() => [...new Set((snapshot?.decisions ?? []).flatMap(decision => decision.paths))], [snapshot]);
        const levels = useMemo(() => {
          const result = new Map();
          for (const decision of filtered) {
            const parent = decision.forkedFrom || decision.dependsOn.at(-1);
            result.set(decision.id, result.has(parent) ? result.get(parent) + 1 : 0);
          }
          return result;
        }, [filtered]);

        function chooseNode(id) {
          if (!id) return;
          setFileFilter('');
          setQuery('');
          setSelected(id);
        }

        async function changeMode(nextMode) {
          if (!snapshot || busy || nextMode === snapshot.participation?.mode) return;
          setBusy(true);
          setMutationError('');
          setMutationNotice('');
          try {
            const result = await connection.rpc.call(CHANNEL, 'set-participation', {
              sessionId, scopeId: snapshot.scopeId, mode: nextMode, expectedRevision: snapshot.revision,
            });
            if (!result.ok) throw new Error(result.error?.message || '无法切换参与方式');
            const nextLabel = (snapshot.participation?.modes ?? [])
              .find(item => item.id === nextMode)?.label ?? nextMode;
            setMutationNotice(`参与方式已切换为「${nextLabel}」；只影响之后的决策点。`);
            setRefresh(value => value + 1);
          } catch (error) {
            setMutationError(error?.message || '无法切换参与方式');
          } finally {
            setBusy(false);
          }
        }

        async function confirmOption() {
          if (!confirmChoice || busy) return;
          setBusy(true);
          setMutationError('');
          setMutationNotice('');
          try {
            const result = await connection.rpc.call(CHANNEL, 'confirm-option', {
              sessionId, decisionId: confirmChoice.decisionId, optionId: confirmChoice.optionId,
              expectedRevision: confirmChoice.revision,
            });
            if (!result.ok) throw new Error(result.error?.message || '确认失败');
            setMutationNotice(`已记录人工选择：${result.value.chosen?.label ?? confirmChoice.label}。`);
            setConfirmChoice(null);
            setRefresh(value => value + 1);
          } catch (error) {
            setMutationError(error?.message || '确认失败');
          } finally {
            setBusy(false);
          }
        }

        const selectedDecision = byId.get(selected) ?? null;
        const header = h('div', { className: 'ab-titlebar', key: 'header' }, [
          h('div', { key: 'title' }, [
            h('div', { className: 'ab-title', key: 'name' }, 'Agent Beat 决策工作台'),
            h('div', { className: 'ab-sub', key: 'sub' },
              snapshot
                ? `${snapshot.project.name} · 决策点工作台 · r${snapshot.revision}`
                : '决策树与决策点交接'),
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
        const participation = snapshot.participation ?? {
          mode: 'auto', label: '全自动（授权内）', description: '', modes: [],
        };
        const waitingCount = snapshot.decisions.filter(item => item.handoff?.waiting).length;
        const autoText = auto.active
          ? `自动模式：开启 · ${auto.kind} · 剩余 ${auto.remaining} 次 · 到期 ${auto.expiresAt} · ${auto.entity}.${auto.key}`
          : '自动模式：未开启（授权只能从独立本地终端或已认证面板授予）';
        const summary = `${snapshot.decisions.filter(item => item.resolvedBy === 'policy').length} 次自动 / ` +
          `${snapshot.decisions.filter(item => item.resolvedBy === 'human').length} 次人工 / ` +
          `${snapshot.decisions.filter(item => item.forkedFrom).length} 次改选`;
        const banner = h('div', { className: 'ab-banner', key: 'banner' }, [
          h('span', { key: 'auto', style: { color: auto.active ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)' } }, autoText),
          h('span', { key: 'summary', className: 'ab-sub' }, `${summary} · ${snapshot.decisions.length} 个决定`),
          snapshot.scopes.length > 1
            ? h('label', { key: 'scope', className: 'ab-sub' }, [
              '范围 ', h('select', {
                key: 'select', value: snapshot.scopeId, className: 'ab-button',
                onChange: event => { setScope(event.target.value); },
              }, snapshot.scopes.map(item => h('option', { key: item.id, value: item.id }, item.title ?? item.id))),
            ]) : h('span', { key: 'scope', className: 'ab-sub' }, `范围 ${snapshot.scopeId}`),
          h('div', { key: 'modebar', className: 'ab-modebar' }, [
            h('span', { key: 'mode-label', className: 'ab-card-title', style: { margin: 0 } }, '参与方式'),
            h('select', {
              key: 'mode', className: 'ab-button', value: participation.mode, disabled: busy,
              'aria-label': '选择哪些决策点交给你', onChange: event => changeMode(event.target.value),
            }, participation.modes.map(item => h('option', {
              key: item.id, value: item.id, title: item.description,
            }, item.label))),
            h('span', { key: 'mode-description', className: 'ab-sub' }, participation.description),
            h('span', { key: 'waiting', className: 'ab-tag ab-tag-chosen' }, `等待你决定 ${waitingCount} 个`),
          ]),
          mutationNotice ? h('div', { key: 'mutation-notice', className: 'ab-sub', role: 'status' }, mutationNotice) : null,
          mutationError ? h('div', { key: 'mutation-error', className: 'ab-error', role: 'alert' }, mutationError) : null,
        ]);

        const treeRows = filtered.map(decision => {
          const level = levels.get(decision.id) ?? 0;
          return h('button', {
            key: decision.id, type: 'button',
            className: `ab-node${selected === decision.id ? ' ab-selected' : ''}${decision.status === 'superseded' ? ' past' : ''}`,
            style: { paddingLeft: 4 + Math.min(level, 4) * 12 + 'px' },
            'aria-pressed': selected === decision.id, title: displayTitle(decision),
            'data-decision-id': decision.id,
            onClick: () => setSelected(decision.id),
          }, [
            h('div', { key: 'body', className: 'ab-node-body' }, [
              h('div', { key: 'line', className: 'ab-node-line' }, [
                h('span', { key: 'id' }, decision.id),
                h('span', { key: 'origin' }, decision.status === 'superseded' ? '原路线' : originText(decision)),
                decision.point ? h('span', {
                  key: 'point', className: `ab-point ab-point-${decision.point.level}`,
                  title: decision.point.reasons.join('；'),
                }, decision.point.label) : null,
              ]),
              h('span', { key: 'title', className: 'ab-node-title' }, displayTitle(decision)),
              h('span', { key: 'answer', className: 'ab-sub' },
                decision.handoff?.waiting ? '交给你决定' : (chosenLabel(decision) || STATUS[decision.status])),
            ]),
          ]);
        });

        const controls = h('div', { className: 'ab-controls', key: 'controls' }, [
          h('input', {
            key: 'search', type: 'search', className: 'ab-input', value: query,
            placeholder: '搜索问题、选项或编号', 'aria-label': '搜索决定',
            onChange: event => setQuery(event.target.value),
          }),
          h('select', {
            key: 'file', className: 'ab-input', value: fileFilter, 'aria-label': '按文件筛选',
            onChange: event => setFileFilter(event.target.value),
          }, [
            h('option', { key: '', value: '' }, '全部文件'),
            ...allFiles.map(file => h('option', { key: file, value: file }, file)),
          ]),
          h('div', { key: 'count', className: 'ab-sub' }, `${filtered.length} / ${snapshot.decisions.length} 个节点`),
        ]);

        const treeBody = treeRows.length
          ? h('div', { className: 'ab-tree-scroll' }, treeRows)
          : h('div', { className: 'ab-sub' }, snapshot.decisions.length ? '没有匹配的节点，请调整筛选条件。' : '当前项目还没有决定。');

        let detail = h('div', { className: 'ab-sub' }, '没有匹配的节点，请调整筛选条件。');
        if (selectedDecision) {
          const n = selectedDecision;
          const chosen = n.chosen;
          const isOpen = ['proposed', 'asked', 'answered'].includes(n.status);
          const point = n.point;
          const options = [...n.options];
          if (!chosen?.optionId && (chosen?.customText || chosen?.label)) {
            options.push({
              id: '自定', label: chosen.label ?? chosen.customText, action: '', custom: true, changes: [],
            });
          }
          const parent = byId.get(n.forkedFrom);
          const child = n.forkedFrom ? n : snapshot.decisions.find(item => item.forkedFrom === n.id);
          const left = parent ?? n;
          const affected = new Set([n.id]);
          for (const id of affected) {
            for (const other of snapshot.decisions) {
              if (other.status === 'committed' && other.dependsOn.includes(id)) affected.add(other.id);
            }
          }
          detail = h('div', {}, [
            h('div', { key: 'info', className: 'ab-node-line' }, [
              h('span', { key: 'id' }, n.id),
              h('span', { key: 'status', className: 'ab-tag' }, STATUS[n.status] ?? n.status),
              h('span', { key: 'origin' }, originText(n)),
              h('span', { key: 'scope', style: { marginLeft: 'auto' } }, n.scopeId),
            ]),
            h('h2', { key: 'question', style: { fontSize: '18px', margin: '8px 0', overflowWrap: 'anywhere' } }, n.question),
            point ? h('div', { key: 'point', className: `ab-pointbox ab-pointbox-${point.level}` }, [
              h('div', { key: 'head', className: 'ab-node-line' }, [
                h('strong', { key: 'label' }, point.label),
                h('span', { key: 'handoff', className: 'ab-tag' }, n.handoff?.label ?? '交给你决定'),
              ]),
              h('div', { key: 'why', className: 'ab-row ab-sub' }, `为什么是决策点：${point.reasons.join('；')}`),
              n.handoff?.reason ? h('div', { key: 'handoff-reason', className: 'ab-row ab-sub' }, n.handoff.reason) : null,
            ]) : null,
            n.dependsOn.length ? h('div', { key: 'deps', className: 'ab-node-line' }, [
              h('span', { key: 'label' }, '依赖'),
              ...n.dependsOn.map(id => byId.has(id)
                ? h('button', { key: id, type: 'button', className: 'ab-link', onClick: () => chooseNode(id) },
                  `${id} ${byId.get(id).title}`)
                : h('span', { key: id }, id)),
            ]) : null,
            child ? h('div', { key: 'cross', className: 'ab-cross' }, [
              left.id === n.id ? h('div', {
                key: 'left', className: 'ab-cross-cell',
              }, [
                h('span', { key: 'label', className: 'ab-sub' }, `原路线 · ${left.id}`),
                h('strong', { key: 'answer', style: { display: 'block' } }, chosenLabel(left) || STATUS[left.status]),
              ]) : h('button', {
                key: 'left', type: 'button', className: 'ab-cross-cell',
                onClick: () => chooseNode(left.id),
              }, [
                h('span', { key: 'label', className: 'ab-sub' }, `原路线 · ${left.id}`),
                h('strong', { key: 'answer', style: { display: 'block' } }, chosenLabel(left) || STATUS[left.status]),
              ]),
              h('span', { key: 'arrow', style: { alignSelf: 'center' } }, '→'),
              child.id === n.id ? h('div', {
                key: 'right', className: 'ab-cross-cell',
              }, [
                h('span', { key: 'label', className: 'ab-sub' }, `改选路线 · ${child.id}`),
                h('strong', { key: 'answer', style: { display: 'block' } }, chosenLabel(child) || STATUS[child.status]),
              ]) : h('button', {
                key: 'right', type: 'button', className: 'ab-cross-cell',
                onClick: () => chooseNode(child.id),
              }, [
                h('span', { key: 'label', className: 'ab-sub' }, `改选路线 · ${child.id}`),
                h('strong', { key: 'answer', style: { display: 'block' } }, chosenLabel(child) || STATUS[child.status]),
              ]),
            ]) : null,
            h('h3', { key: 'choice-title', className: 'ab-card-title', style: { marginTop: '10px' } }, '当时的选择'),
            isOpen ? h('div', { key: 'takeover', className: 'ab-takeover' }, [
              h('strong', { key: 'title' }, `这个${point?.label ?? '决策点'}交给你来决定`),
              h('span', { key: 'hint', className: 'ab-sub' }, '选择一个候选并确认；确认后记录为人工选择。'),
              confirmChoice?.decisionId === n.id ? h('div', { key: 'confirm', className: 'ab-confirm' }, [
                h('strong', { key: 'question' }, `确认选择「${confirmChoice.label}」？`),
                h('span', { key: 'warning' }, '提交后会把该决策点记为人工选择。'),
                h('button', {
                  key: 'ok', type: 'button', className: 'ab-button', disabled: busy,
                  onClick: confirmOption,
                }, busy ? '提交中…' : '确认提交'),
                h('button', {
                  key: 'no', type: 'button', className: 'ab-button', disabled: busy,
                  onClick: () => setConfirmChoice(null),
                }, '取消'),
              ]) : null,
            ]) : null,
            ...options.map(option => {
              const used = option.id === chosen?.optionId || option.custom === true || option.id === chosen?.label;
              return h('div', {
                key: `option-${option.id}`,
                className: `ab-option${used ? ' ab-option-chosen' : ''}`,
              }, [
                h('div', { key: 'head', className: 'ab-node-line' }, [
                  h('span', { key: 'chip', className: 'ab-tag' }, option.id),
                  option.recommended ? h('span', { key: 'rec', className: 'ab-tag' }, '推荐') : null,
                  used ? h('span', { key: 'used', className: 'ab-tag ab-tag-chosen' }, '✓ 当时采用') : null,
                  h('strong', { key: 'label' }, option.label),
                ]),
                option.action && option.action !== option.label ? h('div', { key: 'action', className: 'ab-row' }, option.action) : null,
                option.recommendationReason ? h('div', { key: 'reason', className: 'ab-row ab-sub' }, `依据 · ${option.recommendationReason}`) : null,
                option.risks?.length ? h('div', { key: 'risks', className: 'ab-row ab-sub' }, `风险 · ${option.risks.join('，')}`) : null,
                option.costs?.length ? h('div', { key: 'costs', className: 'ab-row ab-sub' }, `代价 · ${option.costs.join('，')}`) : null,
                option.outcomes?.length ? h('div', { key: 'outcomes', className: 'ab-row ab-sub' }, `结果 · ${option.outcomes.join('，')}`) : null,
                ...(option.changes ?? []).map((change, index) => h('code', {
                  key: `change-${index}`, className: 'ab-code',
                }, `${change.entity ? `${change.entity}.` : ''}${change.key}   ${JSON.stringify(change.from)} → ${JSON.stringify(change.to)}`)),
                isOpen ? h('div', { key: 'pick', style: { marginTop: '5px' } },
                  h('button', {
                    type: 'button', className: 'ab-button', disabled: busy,
                    onClick: () => {
                      setConfirmChoice({
                        decisionId: n.id, optionId: option.id, label: option.label,
                        revision: snapshot.revision,
                      });
                      setMutationError('');
                      setMutationNotice('');
                    },
                  }, '选择并确认')) : null,
              ]);
            }),
            h('h3', { key: 'out-title', className: 'ab-card-title', style: { marginTop: '10px' } }, '文件与依据'),
            ...n.paths.map(path => {
              const file = n.files?.find(item => item.path === path);
              const before = file?.before?.existed ? (file.before.hash?.slice(0, 10) || '已存在') : '新建';
              const after = file?.after?.existed ? (file.after.hash?.slice(0, 10) || '已存在') : (file ? '待登记' : '未登记');
              return h('div', { key: `path-${path}`, className: 'ab-node-line', style: { margin: '3px 0' } }, [
                h('span', { key: 'path' }, path),
                h('span', { key: 'hash' }, file ? `${before} → ${after}` : '尚无产物'),
                h('span', { key: 'badge', className: 'ab-tag' }, ARTIFACT[n.artifactStatus] ?? '声明目标'),
              ]);
            }),
            ...n.evidence.map(item => h('div', { key: `evidence-${item.id}`, className: 'ab-node-line', style: { margin: '3px 0' } }, [
              h('span', { key: 'uri' }, item.uri ?? item.id),
              item.hash ? h('span', { key: 'hash' }, item.hash.slice(0, 12)) : null,
              h('span', { key: 'badge', className: 'ab-tag' }, '提案依据'),
            ])),
            !n.paths.length && !n.evidence.length
              ? h('div', { key: 'no-outputs', className: 'ab-sub' }, '没有登记文件。')
              : null,
            h('hr', { key: 'rule', className: 'ab-rule' }),
            h('div', { key: 'footer', className: 'ab-node-line' }, [
              h('p', { key: 'readonly', className: 'ab-sub', style: { margin: 0 } }, '浏览和搜索不会改动账本；只有明确确认一个候选才会写入决定。'),
              n.status === 'committed' && /^d-\d+$/.test(n.id) ? h('button', {
                key: 'impact', type: 'button', className: 'ab-button',
                'aria-expanded': showImpact,
                onClick: () => setShowImpact(value => !value),
              }, showImpact ? '收起影响' : '查看改选影响') : null,
            ]),
            showImpact ? h('div', { key: 'impact-note', className: 'ab-notice' }, [
              h('strong', { key: 'affected' }, `可能需要重算 · ${[...affected].join('、')}`),
              h('p', { key: 'explain', className: 'ab-sub' }, '这里只显示导出范围内的依赖。完整影响和文件变动须在项目终端重新核对。以下命令只做预览。'),
              h('code', { key: 'command', className: 'ab-code' }, `agent-beat revert --id ${n.id} --fork`),
            ]) : null,
          ]);
        }

        let impactBody;
        if (previewError) impactBody = h('div', { className: 'ab-notice' }, previewError);
        else if (!preview) impactBody = h('div', { className: 'ab-sub' }, '生成影响预览…');
        else {
          impactBody = h('div', {}, [
            h('div', { key: 'summary', className: 'ab-row ab-sub' },
              `将撤回 ${preview.decisions.length} 个决定 · 处理 ${preview.files.length} 个文件 · ${preview.facts.length} 条事实 · ${preview.obligations.length} 项待办`),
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
              h('h3', { className: 'ab-card-title', key: 'title' }, '决策树'),
              controls, treeBody,
              h('p', { key: 'foot', className: 'ab-sub', style: { marginTop: '6px' } }, '选中节点可对照推荐与实际选择。旧路线保留在树中，可随时回看。'),
            ]),
            h('section', { className: 'ab-card', key: 'detail' }, [
              h('h3', { className: 'ab-card-title', key: 'title' }, '决策详情'), detail,
            ]),
            h('section', { className: 'ab-card', key: 'impact' }, [
              h('h3', { className: 'ab-card-title', key: 'title' }, '影响预览 · fork'),
              impactBody,
              h('div', { key: 'hint', className: 'ab-sub', style: { marginTop: '8px' } },
                '工作台可切换参与方式并确认当前决策点的候选方案；自定义回答、回退和自动授权仍在独立本地入口执行。'),
            ]),
          ]),
        ]);
      };
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'connection'],
      apply(ctx) {
        const connection = ctx.get('connection') ?? ctx.connection;
        const Workbench = createWorkbench(connection);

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
