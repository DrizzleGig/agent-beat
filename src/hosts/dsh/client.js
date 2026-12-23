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

    // All styles and assets travel with the native DSH client bundle.
    const CSS = `
.ab-workbench{
  --ink:#182e2b;--muted:#60716f;--line:#dde6e3;--sheet:#fff;--wash:#f5f8f7;--hover:#edf3f0;
  --accent:#086c55;--tint:#e6f5ee;--edge:#abdbca;--hot:#995410;--amber:#fff2d9;--warn:#b3392e;--rose:#fff0ed;
  --mono:ui-monospace,Consolas,monospace;
  height:100%;min-height:0;container-type:inline-size;isolation:isolate;
  display:flex;flex-direction:column;color:var(--ink);background:var(--sheet);
  font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  overflow-wrap:anywhere;color-scheme:light;
}
.ab-workbench[data-dark]{
  --ink:#e8f2ef;--muted:#a9bcb6;--line:#344841;--sheet:#182420;--wash:#131e1b;--hover:#24332e;
  --accent:#7ce0bc;--tint:#183c31;--edge:#396956;--hot:#ffd08a;--amber:#422f16;--warn:#ffa699;--rose:#462729;
  color-scheme:dark;
}
.ab-workbench,.ab-workbench *{box-sizing:border-box;min-width:0}
.ab-workbench :is(button,input,select,textarea){font:inherit;line-height:1.45;color:inherit;margin:0}
.ab-workbench :is(h2,h3,h4,p){margin:0;color:inherit}
.ab-workbench :is(button,summary){cursor:pointer;transition:background .15s,border-color .15s,color .15s;list-style:none}
.ab-workbench summary::-webkit-details-marker{display:none}
.ab-workbench button{background:transparent;box-shadow:none;border:0;padding:0;white-space:normal}
.ab-workbench button:disabled{opacity:.46;cursor:default}
.ab-workbench :is(button,input,select,textarea,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ab-workbench svg{flex:none;display:block}
.ab-workbench .ab-flex,.ab-workbench .ab-between,.ab-workbench .ab-actions{display:flex;align-items:center;gap:8px}
.ab-workbench .ab-between{justify-content:space-between}
.ab-workbench .ab-actions{flex-wrap:wrap}
.ab-grow{flex:1}
.ab-cut{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ab-workbench .ab-mono{font:12px/1.5 var(--mono);color:var(--muted)}
.ab-workbench .ab-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin:4px 0}
.ab-workbench .ab-pair code{font:12px/1.6 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;padding:6px;border-radius:5px;background:var(--rose);color:var(--ink)}
.ab-workbench .ab-pair code+code{background:var(--tint)}
.ab-workbench .ab-line-trace{margin:6px 0;overflow-wrap:anywhere}
.ab-workbench .ab-line-trace summary{cursor:pointer;color:var(--accent);font-size:13px}
.ab-workbench .ab-line-trace summary:focus-visible{outline:2px solid var(--accent)}
.ab-workbench .ab-sub{color:var(--muted);font-size:12px;line-height:1.65}
.ab-row{margin:6px 0;overflow-wrap:anywhere}
.ab-workbench .ab-receipt{padding:12px 14px;margin:12px 0;border-radius:10px;background:var(--tint);border:1px solid var(--edge)}
.ab-workbench .ab-receipt summary{display:flex;align-items:center;gap:6px;color:var(--accent);font-weight:600}
.ab-workbench .ab-receipt code{display:block;margin-top:8px;padding:10px;border-radius:7px;background:var(--sheet);color:var(--ink);font:13px/1.65 var(--mono);user-select:all;white-space:pre-wrap;overflow-wrap:anywhere}
.ab-workbench .ab-review-note{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--amber);color:var(--hot);padding:10px 12px;border-radius:9px;margin:10px 0}
.ab-workbench .ab-row:last-child{margin-bottom:0}
.ab-workbench label{display:block;font-size:13px;font-weight:500}
.ab-workbench :is(.ab-button,.ab-icon,.ab-link,.ab-mode){display:inline-flex;align-items:center;justify-content:center;gap:6px;flex-shrink:0;font-weight:550;font-size:13px;border-radius:8px;min-height:34px;padding:6px 12px}
.ab-workbench .ab-button,.ab-workbench .ab-mode{border:1px solid var(--line);background:var(--sheet);max-width:100%}
.ab-workbench .ab-icon{width:32px;min-height:32px;padding:0;color:var(--muted)}
.ab-workbench .ab-link{color:var(--accent);padding:3px;min-height:28px;max-width:100%;text-align:left;overflow-wrap:anywhere}
.ab-workbench :is(.ab-icon,.ab-button,.ab-mode):enabled:hover{background:var(--hover);color:var(--accent)}
.ab-workbench :is(.ab-mode,.ab-icon)[aria-expanded=true]{background:var(--tint);color:var(--accent);border-color:var(--edge)}
.ab-workbench .ab-link.ab-muted{color:var(--muted);font-weight:400}
.ab-workbench .ab-link.ab-muted:enabled:hover{color:var(--warn)}
.ab-workbench .ab-link:enabled:hover{text-decoration:underline}
.ab-workbench .ab-primary,.ab-workbench .ab-danger{border-color:transparent;background:#08745a;color:white;padding:8px 15px}
.ab-workbench .ab-primary:enabled:hover{background:#055742;color:white}
.ab-workbench .ab-danger{background:#b5372d}
.ab-workbench .ab-danger:enabled:hover{background:#952e26;color:white}
.ab-workbench .ab-input{display:block;width:100%;padding:8px 10px;border:1px solid var(--line);background:var(--sheet);border-radius:8px;font-size:13px;font-weight:400}
.ab-workbench label .ab-input{margin-top:4px}
.ab-workbench .ab-input::placeholder{color:var(--muted)}
.ab-workbench textarea{resize:vertical;min-height:80px}
.ab-workbench .ab-top{display:flex;align-items:center;gap:8px;padding:14px 18px;border-bottom:1px solid var(--line);flex:none}
.ab-top .ab-brand{display:grid;place-items:center;background:#123b32;color:#93edcb;width:36px;height:36px;border-radius:11px;flex:none}
.ab-top strong{font-size:16px;letter-spacing:.01em;line-height:1.25;display:block}
.ab-top .ab-sub{margin-top:2px;line-height:1.35}
.ab-top .ab-tools{gap:4px}
.ab-top .ab-mode{font-size:12px;min-height:32px;padding:6px 9px}
.ab-top .ab-mark{position:relative}
.ab-top .ab-mark:after{content:"";width:8px;height:8px;border-radius:50%;background:#dc8724;position:absolute;top:4px;right:4px}
.ab-workbench .ab-notice,.ab-workbench .ab-error{padding:9px 18px;background:var(--tint);color:var(--accent);font-size:13px;white-space:pre-wrap;max-height:25%;overflow:auto;flex:none}
.ab-workbench .ab-error{background:var(--rose);color:var(--warn)}
.ab-workbench .ab-notice.ab-update{background:var(--amber);color:var(--hot)}
.ab-workbench .ab-main{flex:1;min-height:0;display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:clamp(218px,33%,320px) minmax(0,1fr)}
.ab-workbench .ab-route{display:flex;min-height:0;flex-direction:column;background:var(--wash);border-right:1px solid var(--line)}
.ab-workbench .ab-route-head{padding:18px 14px 8px}
.ab-workbench .ab-route-toggle{font-size:14px;font-weight:650;gap:6px}
.ab-route-toggle .ab-total{color:var(--muted);font:12px var(--mono);padding:3px 6px;border:1px solid var(--line);border-radius:5px}
.ab-workbench .ab-jump{flex-shrink:0;background:var(--amber);color:var(--hot);border-radius:12px;padding:4px 8px;gap:5px;font-size:12px;white-space:nowrap}
.ab-workbench .ab-jump:hover{box-shadow:0 0 0 1px var(--hot)}
.ab-workbench .ab-search{display:flex;align-items:center;gap:2px;padding:0 4px 0 9px;color:var(--muted);background:var(--sheet);border:1px solid var(--line);border-radius:9px;margin-top:13px}
.ab-search:focus-within{border-color:var(--accent);box-shadow:0 0 0 2px var(--tint)}
.ab-workbench .ab-search input{width:0;min-height:36px;flex:1;outline:none;border:none;padding:6px;background:transparent;font-size:13px;color:var(--ink)}
.ab-workbench .ab-search .ab-icon{min-height:27px;width:27px}
.ab-route-head .ab-input{margin-top:8px}
.ab-workbench .ab-segments{display:flex;gap:3px;margin-top:11px}
.ab-workbench .ab-segments button{flex:1;padding:5px 2px;border-radius:7px;color:var(--muted);font-size:12px}
.ab-workbench .ab-segments button:hover{background:var(--hover)}
.ab-workbench .ab-segments button[aria-pressed=true]{color:var(--accent);background:var(--tint);font-weight:650}
.ab-tree-scroll{padding:5px 10px 18px;flex:1;min-height:0;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
.ab-tree-item{position:relative;padding:2px 0 2px var(--indent)}
.ab-stem,.ab-elbow{position:absolute;top:0;bottom:0;left:var(--x);width:1px;background:var(--line)}
.ab-elbow{height:29px;width:16px;border:solid var(--line);border-width:0 0 1.5px 1.5px;border-bottom-left-radius:10px;background:transparent}
.ab-stem.is-path{width:2px;background:var(--edge);z-index:1;pointer-events:none}
.ab-elbow.is-path{border-width:0 0 2px 2px;border-color:var(--edge)}
.ab-node.is-path:not(.ab-selected) .ab-circle{box-shadow:0 0 0 1px var(--edge)}
.ab-workbench .ab-node{display:flex;align-items:flex-start;text-align:left;position:relative;width:100%;gap:9px;border-radius:10px;border:1px solid transparent;padding:10px 8px}
.ab-node:hover:enabled{background:var(--hover)}
.ab-node.ab-selected{background:var(--sheet);border-color:var(--edge);box-shadow:0 2px 6px #072f2410}
.ab-node.ab-selected:before{position:absolute;content:"";background:var(--accent);width:3px;top:13px;bottom:13px;left:-1px;border-radius:4px}
.ab-workbench .ab-node .ab-title{font-size:13px;font-weight:550}
.ab-workbench .ab-selected .ab-title{color:var(--accent);font-weight:650}
.ab-workbench .ab-node .ab-caption{margin-top:4px;color:var(--muted);font-size:12px}
.ab-state{display:inline-flex;align-items:center;justify-content:center;gap:5px;color:var(--accent);font-size:12px;font-weight:600}
.ab-state.ab-circle{width:19px;height:19px;border-radius:50%;background:var(--tint);flex:none;margin-top:1px}
.ab-state.ab-wait{color:var(--hot)}
.ab-state.ab-check-error{color:var(--warn)}
.ab-state.ab-check-error.ab-circle{background:var(--rose)}
.ab-state.ab-wait.ab-circle{background:var(--amber);box-shadow:0 0 0 1px #c4873444}
.ab-state.ab-past,.ab-node.ab-past{color:var(--muted)}
.ab-state.ab-past.ab-circle{background:var(--hover)}
.ab-workbench .ab-tree-item .ab-fold{position:absolute;right:4px;top:9px;width:25px;min-height:26px;z-index:1}
.ab-workbench .ab-fold[aria-expanded=true]{background:transparent;color:var(--muted)}
.ab-fold[aria-expanded=true] svg{transform:rotate(90deg)}
.ab-tree-item:has(.ab-fold) .ab-node{padding-right:29px}
.ab-workbench .ab-route-summary{border-top:1px solid var(--line);padding:12px 16px;color:var(--muted);font-size:12px}
.ab-workbench .ab-mobile{display:none}
.ab-workbench .ab-detail,.ab-workbench .ab-drawer{min-height:0;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
.ab-workbench .ab-panel{max-width:860px;margin:0 auto;padding:16px clamp(16px,3cqi,32px) 28px;container-type:inline-size}
.ab-workbench .ab-nav{font-size:12px;color:var(--muted);gap:2px}
.ab-workbench .ab-nav .ab-icon{width:27px;min-height:28px}
.ab-workbench .ab-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;font-size:11px;line-height:1.55;font-weight:550;color:var(--muted);background:var(--wash);border-radius:6px}
.ab-workbench .ab-tag.good{color:var(--accent);background:var(--tint)}
.ab-workbench .ab-tag.risk{color:var(--warn);background:var(--rose)}
.ab-workbench .ab-question{font-weight:650;font-size:clamp(19px,5.3cqi,24px);line-height:1.45;letter-spacing:.01em;margin:12px 0 6px;text-wrap:pretty}
.ab-workbench .ab-meta{color:var(--muted);font-size:12px;gap:6px;flex-wrap:wrap}
.ab-meta .ab-link{font-size:12px;min-height:20px;padding:0}
.ab-workbench .ab-why{font-size:12px;line-height:1.65;color:var(--muted);margin-top:10px}
.ab-workbench .ab-why summary{display:inline-flex;align-items:center;gap:5px}
.ab-workbench summary:hover{color:var(--accent)}
.ab-workbench summary svg{transition:transform .18s}
.ab-workbench details[open]>summary .ab-arrow{transform:rotate(90deg)}
.ab-workbench .ab-record{border-radius:12px;background:var(--tint);padding:15px 16px;margin:18px 0 12px}
.ab-workbench .ab-record.past{background:var(--wash)}
.ab-workbench .ab-record .ab-result{display:block;font-size:17px;line-height:1.5;font-weight:650;color:var(--accent);margin-top:3px;white-space:pre-wrap}
.ab-record.past .ab-result{color:var(--muted)}
.ab-workbench .ab-compare{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr);gap:14px;align-items:center}
.ab-compare .ab-was{color:var(--muted);font-size:15px}
.ab-compare .ab-link{padding:0;min-height:0;font-size:12px}
.ab-workbench .ab-compare>svg{color:var(--accent)}
.ab-workbench .ab-diff{display:flex;align-items:center;flex-wrap:wrap;gap:4px 7px;font-size:13px;padding:4px 0}
.ab-record>.ab-diff{margin-top:9px;padding:10px 0 0;border-top:1px solid var(--edge)}
.ab-diff strong{font-weight:550}
.ab-workbench .ab-diff .ab-to{color:var(--accent);font-weight:600}
.ab-workbench .ab-tabs{display:flex;gap:20px;border-bottom:1px solid var(--line);margin:16px 0 14px}
.ab-workbench .ab-tabs button{padding:10px 0;position:relative;display:flex;align-items:center;justify-content:center;gap:5px;color:var(--muted);font-size:13px}
.ab-workbench .ab-tabs button[aria-pressed=true]{color:var(--accent);font-weight:650}
.ab-tabs button[aria-pressed=true]:after{content:"";position:absolute;left:0;right:0;height:2.5px;background:var(--accent);bottom:-1px;border-radius:3px}
.ab-tabs button:hover:enabled{color:var(--accent)}
.ab-workbench .ab-card-title{font-size:13px;font-weight:600;margin:18px 0 8px}
.ab-workbench .ab-option{border:1px solid var(--line);border-radius:12px;overflow:hidden;position:relative;margin:10px 0;font-size:13px}
.ab-workbench .ab-option-chosen,.ab-option:has(.ab-pick[aria-pressed=true]){border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);background:var(--tint)}
.ab-workbench .ab-option:has(.ab-pick:hover:enabled){border-color:var(--accent)}
.ab-workbench .ab-pick{display:block;text-align:left;padding:14px;width:100%;font-size:13px}
.ab-workbench button.ab-pick:focus-visible{outline-offset:-3px}
.ab-pick .ab-name{display:block;color:var(--ink);font-size:15px;font-weight:600}
.ab-pick .ab-note{display:block;margin-top:6px;font-size:13px;color:var(--muted);line-height:1.65}
.ab-pick .ab-bullet{display:grid;place-items:center;max-width:100%;padding:2px 5px;border:1px solid var(--line);font-size:12px;font-weight:650;color:var(--muted);background:var(--wash);min-width:25px;min-height:25px;border-radius:7px}
.ab-workbench .ab-pick[aria-pressed=true] .ab-bullet,.ab-option-chosen .ab-bullet{background:var(--accent);color:var(--sheet);border-color:transparent}
.ab-pick .ab-radio{width:17px;height:17px;border-radius:50%;border:1.5px solid var(--muted);margin-left:auto;flex:none}
.ab-pick[aria-pressed=true] .ab-radio{border:5px solid var(--accent);background:var(--sheet)}
.ab-workbench .ab-breakdown{border-top:1px solid var(--line);padding:0 14px}
.ab-breakdown summary{display:flex;align-items:center;justify-content:space-between;gap:7px;color:var(--muted);font-size:12px;padding:9px 0}
.ab-workbench .ab-breakdown[open]{padding-bottom:11px}
.ab-breakdown .ab-tag{margin-right:6px}
.ab-workbench .ab-confirm{padding:14px;margin:10px 0 14px;background:var(--wash);border:1px solid var(--edge);border-radius:12px;scroll-margin:12px}
.ab-workbench .ab-confirm:focus{outline:2px solid var(--accent);outline-offset:1px}
.ab-workbench .ab-confirm .ab-actions{margin-top:10px}
.ab-workbench .ab-box .ab-confirm{padding:0;border:0;margin-bottom:0}
.ab-workbench .ab-box .ab-confirm:focus{outline-offset:4px}
.ab-workbench .ab-task{margin:10px 0;padding:12px 14px;border:1px solid var(--edge);border-radius:12px;background:var(--sheet);overflow-wrap:anywhere}
.ab-workbench .ab-task .ab-actions{margin:8px 0 0}
.ab-workbench .ab-task summary{font-size:12px;margin-top:7px;color:var(--accent)}
.ab-workbench .ab-capture-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:10px}
.ab-workbench .ab-capture-grid>*{min-width:0}
.ab-workbench .ab-pointbox{margin:12px 0;border:1px dashed var(--edge);border-radius:12px;padding:12px 14px}
.ab-workbench .ab-pointbox>summary{color:var(--accent);font-weight:600;display:flex;gap:8px;align-items:center}
.ab-pointbox[open]>summary{margin-bottom:14px}
.ab-workbench .ab-pointbox .ab-option{padding:12px}
.ab-workbench .ab-pointbox .ab-option select{margin:6px 0}
.ab-workbench .ab-pointbox .ab-option .ab-link{padding:0}
.ab-workbench .ab-pointbox .ab-option .ab-actions{justify-content:space-between}
.ab-workbench .ab-compare .ab-result{font-size:16px}
.ab-workbench .ab-action-box{padding:12px;background:var(--wash);border-radius:10px;margin-top:16px}
.ab-workbench .ab-action-box .ab-button{margin-top:5px}
.ab-workbench .ab-breakdown .ab-diff .ab-tag{margin-left:auto}
.ab-workbench .ab-pointbox .ab-button{margin:6px 6px 0 0}
.ab-workbench .ab-quote{white-space:pre-wrap;border-left:2px solid var(--edge);padding:8px 12px;color:var(--muted);margin:8px 0}
.ab-workbench .ab-box{padding:12px 14px;background:var(--wash);font-size:13px;line-height:1.65;border-radius:10px;margin:10px 0}
.ab-workbench .ab-box.caution{color:var(--hot);background:var(--amber)}
.ab-workbench .ab-block{margin:14px 0 8px}
.ab-workbench .ab-empty{overflow:auto;padding:36px 12px;text-align:center;color:var(--muted)}
.ab-workbench .ab-empty>svg{margin:0 auto 12px;color:var(--accent)}
.ab-workbench .ab-empty strong{display:block;font-size:16px;color:var(--ink);margin:8px 0}
.ab-workbench .ab-empty .ab-button{margin-top:12px}
.ab-workbench .ab-drawer{padding:14px 18px;flex:none;max-height:65%;background:var(--wash);border-bottom:1px solid var(--line)}
.ab-workbench .ab-drawer .ab-pointbox{border:none;padding:0;margin:0}
.ab-workbench .ab-drawer .ab-pointbox>summary{display:none}
.ab-drawer .ab-choice{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:10px}
.ab-drawer .ab-choice button{border-radius:9px;text-align:left;border:1px solid var(--line);padding:10px;background:var(--sheet);display:flex;flex-direction:column;gap:5px}
.ab-drawer .ab-choice button[aria-pressed=true]{background:var(--tint);color:var(--accent);border-color:var(--accent)}
.ab-drawer .ab-choice button:hover:enabled{border-color:var(--accent)}
.ab-workbench .ab-section{font-size:15px;font-weight:650}
.ab-workbench .ab-trail{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:var(--muted);font-size:12px}
.ab-trail .ab-link{font-size:12px;justify-content:flex-start}
@container (max-width:609px){
  .ab-workbench .ab-main{display:flex;flex-direction:column}
  .ab-workbench .ab-top{padding:11px 14px}
  .ab-workbench .ab-route{border-right:0;border-bottom:1px solid var(--line);flex:none;max-height:64%;overflow:auto}
  .ab-workbench .ab-route-head{padding:9px 14px}
  .ab-workbench .ab-mobile{display:inline-flex}
  .ab-workbench .ab-wide,.ab-workbench .ab-route:not(.ab-open) .ab-filter,.ab-workbench .ab-route:not(.ab-open) .ab-tree-scroll{display:none}
  .ab-workbench .ab-route-toggle{min-height:28px;font-size:13px}
  .ab-route-toggle[aria-expanded=true] .ab-arrow{transform:rotate(90deg)}
  .ab-workbench .ab-detail{flex:1}
  .ab-workbench .ab-drawer .ab-choice{grid-template-columns:1fr}
  .ab-workbench .ab-drawer .ab-choice button{gap:2px}
}
@container (max-width:390px){
  .ab-workbench .ab-top{gap:6px;padding:10px 12px}
  .ab-workbench .ab-top .ab-mode{padding:6px}
  .ab-workbench .ab-tools{gap:1px}
  .ab-workbench .ab-top .ab-brand{width:31px;height:31px;border-radius:9px}
  .ab-workbench .ab-tabs{gap:14px}
  .ab-tabs button svg,.ab-workbench .ab-mode svg{display:none}
  .ab-workbench .ab-panel{padding:14px 14px 24px}
  .ab-workbench .ab-compare{gap:8px}
  .ab-workbench .ab-confirm{padding:10px}
}
@container (max-width:309px){
  .ab-workbench .ab-top .ab-brand,.ab-workbench .ab-nav .ab-mono{display:none}
  .ab-workbench .ab-compare{grid-template-columns:1fr}
  .ab-workbench .ab-pair{grid-template-columns:minmax(0,1fr)}
  .ab-workbench .ab-pair code::before{content:"原路线　";font-weight:600}
  .ab-workbench .ab-pair code+code::before{content:"改选　"}
  .ab-compare>svg{transform:rotate(90deg)}
  .ab-workbench .ab-tabs{gap:10px}
}
.ab-workbench .ab-work{background:var(--wash);border-bottom:1px solid var(--line);padding:6px 15px 9px;color:var(--muted);font-size:12px;overflow:auto;max-height:36%}
.ab-workbench .ab-work .ab-flex{gap:5px}
.ab-workbench .ab-work-state{flex-wrap:wrap;column-gap:12px}
.ab-workbench .ab-work [aria-expanded]{flex:none;white-space:nowrap}
.ab-workbench .ab-work [aria-expanded=true] .ab-arrow{transform:rotate(90deg)}
.ab-workbench .ab-next,.ab-workbench .ab-work-list button{display:block;text-align:left;width:100%;font-size:13px;line-height:1.55;padding:5px 9px;border-radius:7px;background:var(--tint);color:var(--accent)}
.ab-workbench .ab-work-list button{background:var(--sheet);margin:3px 0;color:var(--ink)}
.ab-workbench .ab-work-list button:hover,.ab-workbench .ab-next:hover{box-shadow:inset 0 0 0 1px var(--accent)}
.ab-workbench .ab-path{display:block;overflow-wrap:anywhere;font:12px/1.5 var(--mono);color:var(--ink)}
.ab-workbench .ab-question:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.ab-workbench .ab-detail:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
.ab-workbench .ab-pair code{tab-size:2}
@container (max-width:430px){
  .ab-workbench .ab-work{padding:4px 12px 7px}
  .ab-workbench .ab-pair:has(code){grid-template-columns:minmax(0,1fr)}
  .ab-workbench .ab-pair code::before{content:"原路线　";font-weight:600}
  .ab-workbench .ab-pair code+code::before{content:"改选　"}
}
@media (prefers-reduced-motion:reduce){.ab-workbench *{transition:none!important}}
`;

    const ICONS = {
      branch: 'M6 6v12m0-6h5l5-6m-5 6 5 6M8 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0M8 20a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
      refresh: 'M20 10a8 8 0 1 0-1.1 6M20 4v6h-6',
      tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
      plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M6 18 18 6',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
      file: 'M14 3H5v18h14V8l-5-5v5h5M9 12h6m-6 4h4',
      next: 'm9 6 6 6-6 6', back: 'm15 6-6 6 6 6', arrow: 'M4 12h16m-6-6 6 6-6 6',
      warning: 'M12 3 2 21h20ZM12 9v5m0 3v.1',
      check: 'm5 12 5 5L20 7', time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
      past: 'M3 5v5h5M3 10a9 9 0 1 1 1 7m8-10v5l-3 2',
      star: 'm12 2 2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7Z',
      chat: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-1 0-1-2V6q0-2 2-2zM8 9h8m-8 4h5',
      options: 'M4 5h16v5H4zm0 9h16v5H4z',
      edit: 'm4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20H4zM14 6l4 4',
    };
    const icon = (name, size = 16, className) => h('svg', { 'aria-hidden': true, width: size, height: size, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', className },
    h('path', { d: ICONS[name] }));
    const chevron = () => icon('next', 14, 'ab-arrow');
    const block = (name, ...children) => h('div', { className: 'ab-' + name }, ...children);
    const tools = (...children) => block('actions', ...children);
    const iconButton = (label, name, onClick, disabled, attrs = {}) => h('button', {
      type: 'button', className: 'ab-icon', title: label, 'aria-label': label, onClick, disabled, ...attrs,
    }, icon(name, 17));
    const chip = (label, style = '', symbol) => h('span', { className: 'ab-tag ' + style }, symbol && icon(symbol, 12), label);
    const badge = d => d.handoff.waiting ? 'wait' : d.status === 'committed' ? 'live' : 'past';
    const labelFor = d => d.handoff.waiting ? (d.draft ? '草稿待确认' : '等你决定') : STATUS[d.status] ?? d.handoff.label;
    const state = (d, compact = false) => {
      const v = d.verification;
      const paused = d.progress?.fileState === 'conflict';
      const waiting = d.outputPending || d.artifactStatus === 'prepared' || v?.coverage?.needsReview;
      const style = v?.status === 'updated' ? 'past' : v?.problem || paused ? 'check-error' : waiting ? 'wait' : badge(d);
      const label = paused ? '有外部修改' : d.outputPending ? '选择已记录，文件待执行' :
        d.recordCommand ? '待登记' : d.artifactStatus === 'prepared' ? '等待执行或登记'
        : v?.problem || v?.coverage?.needsReview ? verificationLabel(v) : null;
      return h('span', {
        className: 'ab-state ab-' + style + (compact ? ' ab-circle' : ''), title: label ?? d.handoff.label,
      }, icon(({ wait: 'time', live: 'check', past: 'past', 'check-error': 'warning' })[style],
        compact ? 14 : 16), !compact && (label ?? labelFor(d)));
    };
    const riskName = risk => ({ low: '低风险', medium: '中风险', high: '高风险', critical: '极高风险' })[risk] ?? risk;
    const reasonText = s => s.replace(/风险等级 (low|medium|high|critical)/g, (_, risk) => riskName(risk));

    // Read the host theme without importing any host-specific CSS or changing its document.
    function useDarkTheme(ref) {
      const [dark, set] = useState(false);
      useEffect(() => {
        if (!ref.current || typeof window.matchMedia !== 'function') return;
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const observer = new MutationObserver(update);
        function update() {
          for (let element = ref.current?.parentElement; element; element = element.parentElement) {
            const color = getComputedStyle(element).backgroundColor.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([.\d]+))?\)/);
            if (color && (color[4] == null || Number(color[4]) > 0.85)) {
              return set((+color[1] * 0.21 + color[2] * 0.72 + color[3] * 0.07) < 128);
            }
          }
          set(media.matches);
        }
        for (let e = ref.current.parentElement; e; e = e.parentElement) {
          observer.observe(e, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
        }
        media.addEventListener('change', update);
        update();
        return () => { observer.disconnect(); media.removeEventListener('change', update); };
      }, []);
      return dark;
    }

    function valueText(value) {
      if (value === null || value === undefined) return '—';
      return typeof value === 'string' ? value : JSON.stringify(value);
    }

    const row = (...items) => h('div', { className: 'ab-row' }, ...items);
    const sub = (...items) => h('div', { className: 'ab-row ab-sub' }, ...items);
    const heading = text => h('h3', { className: 'ab-card-title' }, text);
    const tag = text => h('span', { className: 'ab-tag' }, text);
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
    const fieldName = item => item.entity === 'choice' && /^review-\d+$/.test(item.key)
      ? '讨论选择' : item.entity + '.' + item.key;
    const diff = (item, evidence = true) => block('diff', h('span', { className: 'ab-mono' }, fieldName(item)),
      valueText(item.from), icon('arrow', 14), h('strong', { className: 'ab-to' }, valueText(item.to)),
      evidence !== false && item.evidenceId && chip('依据 ' + item.evidenceId));
    const obligation = item => row(item.text, item.due && '　期限 ' + item.due);
    const hash = image => !image ? '未登记' : image.existed ? image.hash?.slice(0, 12) + ' · ' + image.size + ' B' : '不存在';
    const pathsFor = d => [...new Set([...d.paths, ...d.evidence.map(item => item.uri).filter(Boolean)])];
    function matchesLine(d, target) {
      const path = target[1].replaceAll('\\', '/').replace(/^\.\//, '');
      const line = Number(target[2]);
      const at = (name, span) => span && (name === path || name.endsWith('/' + path)) &&
        span.startLine <= line && line <= span.endLine;
      return d.verification?.locations?.some(l => l.state === 'applied' && at(l.path.toLowerCase(), l.after)) ||
        d.verification?.history?.some(link => link.current && link.locations?.some(l =>
          l.mapping?.status === 'mapped' && at(link.path.toLowerCase(), l.mapping)));
    }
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
      const stack = (children.get(undefined) ?? []).map(d => ({ d, guides: [] })).reverse();
      while (stack.length) {
        const { d, guides, parentId } = stack.pop();
        if (visited.has(d.id)) continue;
        visited.add(d.id);
        const next = children.get(d.id) ?? [];
        rows.push({ d, guides, parentId, parent: next.length > 0 });
        for (let i = next.length - 1; i >= 0; i--) {
          stack.push({ d: next[i], parentId: d.id, guides: [...guides.slice(-4), i !== next.length - 1 && d.id] });
        }
      }
      return rows.concat(decisions.filter(d => !visited.has(d.id)).map(d => ({ d, guides: [] })));
    }

    // Keep host recovery local to DSH. Core progress never assumes a
    // conversation exists, and navigation does not perform the listed action.
    function Work({ work, tasks, current, go, busy, titles }) {
      const [open, setOpen] = useState(false);
      const toggle = React.useRef(null);
      const next = tasks[0];
      const jump = (id, task) => {
        setOpen(false);
        const result = task && ['resolve-conflict', 'record-step', 'review-output', 'check-step', 'check-operation',
          'prepare-output', 'obligation'].includes(task.action);
        go(id, undefined, result ? id : '');
      };
      const counts = work.counts;
      return h('div', { className: 'ab-work', role: 'region', 'aria-label': '当前进度',
        onKeyDown: e => {
          if (e.key === 'Escape' && open && !e.nativeEvent?.isComposing) {
            e.stopPropagation();
            setOpen(false);
            toggle.current?.focus();
          }
        } },
        block('between', block('flex ab-work-state',
          current ? '查看 ' + current.id + ' · ' + labelFor(current) : '没有匹配的决定',
          work.latestId && work.latestId !== current?.id &&
            action('最近生效 ' + work.latestId, () => jump(work.latestId), busy, 'ab-link')),
          !tasks.length ? h('span', {}, '无未完成项') : h('button', { className: 'ab-flex ab-link', type: 'button', disabled: busy,
            ref: toggle, 'aria-expanded': open, onClick: () => setOpen(!open) }, '未完成 ' + tasks.length + ' 项', chevron())),
        next && !open && h('button', { className: 'ab-next', type: 'button', disabled: busy,
          onClick: () => jump(next.decisionId, next), title: next.path ?? titles.get(next.decisionId) },
          h('strong', {}, '下一步 · ' + next.label), current?.id !== next.decisionId && ' · ' + next.decisionId,
          next.path && h('span', { className: 'ab-path' }, next.path)),
        open && block('work-list',
          sub('待确认 ' + counts.decisions + ' · 产物 ' + counts.outputs + ' · 待办 ' + counts.obligations +
            (tasks.length > work.items.length ? ' · 对话 ' + (tasks.length - work.items.length) : '')),
          ...tasks.map((item, index) => h('button', { type: 'button', key: index, disabled: busy, onClick: () => jump(item.decisionId, item) },
            h('strong', {}, item.decisionId + ' · ' + item.label),
            h('span', { className: 'ab-path' }, item.path ?? item.obligationId ?? titles.get(item.decisionId))))));
    }

    function Routes({ view, rows, current, waiting, query, file, filter, update, selectNode, go, busy, open, expand, folded, toggleBranch }) {
      const [showFile, setShowFile] = useState(false);
      const paths = [...new Set(view.decisions.flatMap(pathsFor))].sort();
      const list = React.useRef(null);
      const active = query.trim() || file || filter;
      // Parent rows precede their children. Trace the selected branch in
      // reverse and color each vertical segment only up to its chosen child.
      const trail = new Set([current?.id]), stems = new Set();
      if (!active) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].parentId && trail.has(rows[i].d.id)) trail.add(rows[i].parentId);
        }
      }
      useEffect(() => {
        const item = list.current?.querySelector('[aria-pressed="true"]');
        if (!item) return;
        const box = list.current.getBoundingClientRect(), pos = item.getBoundingClientRect();
        if (pos.bottom > box.bottom || pos.top < box.top) list.current.scrollTop += pos.top - box.top - 12;
      }, [current?.id, open, query, file, filter]);
      function browse(event, index) {
        if (busy || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent?.isComposing) return;
        const row = rows[index];
        if (row.parent && !active && ((event.key === 'ArrowLeft' && !folded.has(row.d.id)) ||
          (event.key === 'ArrowRight' && folded.has(row.d.id)))) {
          event.preventDefault();
          toggleBranch(row.d.id);
          return;
        }
        const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[event.key];
        if (!Number.isInteger(target) || !rows[target]) return;
        event.preventDefault();
        selectNode(rows[target].d.id, true);
        list.current?.querySelectorAll('.ab-node')[target]?.focus();
      }
      const count = active || folded.size ? rows.length + ' / ' + view.decisions.length : view.decisions.length;
      const quick = waiting && h('button', { type: 'button', className: 'ab-flex ab-jump',
        'aria-label': '交给你决定，前往 ' + waiting.title, disabled: busy, onClick: () => go(waiting.id) },
      icon('time', 14), '待确认 ' + view.counts.openDecisions);
      return h('nav', { className: 'ab-route' + (open ? ' ab-open' : ''), 'aria-label': '决策路线' },
        block('route-head', block('between',
          h('span', { className: 'ab-flex ab-wide ab-route-toggle' }, '决策路线', h('span', { className: 'ab-total' }, count)),
          h('button', { type: 'button', className: 'ab-flex ab-mobile ab-route-toggle', 'aria-expanded': open,
            'aria-label': open ? '收起决策路线' : '展开决策路线',
            onClick: () => expand(!open) }, chevron(), '决策路线', h('span', { className: 'ab-total' }, count)),
          quick || (current && h('span', { className: 'ab-mobile ab-sub ab-cut' }, current.title))),
        block('filter',
          block('search', icon('search', 16),
            h('input', { type: 'text', value: query, 'aria-label': '搜索问题、选项或编号', placeholder: '搜索决策或 文件名:行号',
              onChange: e => update({ query: e.target.value }), disabled: busy,
              onKeyDown: e => {
                if (e.nativeEvent?.isComposing) return;
                if (e.key === 'ArrowDown' && rows.length) {
                  e.preventDefault();
                  list.current?.querySelector('.ab-node[aria-pressed="true"]')?.focus();
                } else if (e.key === 'Escape' && query) {
                  e.stopPropagation();
                  update({ query: '' });
                }
              } }),
            query && iconButton('清空搜索', 'close', () => update({ query: '' }), busy),
            paths.length > 0 && iconButton('按文件筛选', 'file', () => {
              if (file) update({ file: '' });
              setShowFile(!showFile && !file);
            }, busy, { 'aria-expanded': Boolean(file || showFile) })),
          (file || showFile) && select('筛选文件', file, [['', '全部文件'], ...paths.map(p => [p, p])],
            value => update({ file: value }), busy),
          block('segments', ...[['', '全部'], ['live', '生效中'], ['past', '历史']].map(([id, name]) =>
            h('button', { key: id, type: 'button', 'aria-pressed': filter === id, disabled: busy,
              onClick: () => update({ filter: id }) }, name))))),
        h('div', { className: 'ab-tree-scroll', role: 'group', 'aria-label': '决策树', ref: list },
          ...rows.map(({ d, guides, parent, parentId }, index) => {
            const onPath = !active && trail.has(d.id);
            if (onPath) {
              stems.delete(parentId);
              if (d.id !== current.id) stems.add(d.id);
            }
            const depth = active ? 0 : guides.length;
            const caption = d.outputPending ? '文件待执行' : d.verification?.problem || d.verification?.coverage?.needsReview ?
              verificationLabel(d.verification) : d.handoff.waiting ? labelFor(d) : (badge(d) === 'past' ? labelFor(d) :
              d.forkedFrom ? '改选' : ({ human: '手动', policy: '自动' })[d.resolvedBy] ?? '已采用');
            return h('div', { className: 'ab-tree-item', key: d.id, style: { '--indent': depth * 20 + 'px' } },
              !active && guides.map((line, i) => line && h('span', { key: i, className: stems.has(line) ? 'ab-stem is-path' : 'ab-stem', style: { '--x': 18 + i * 20 + 'px' } })),
              depth > 0 && h('span', { className: onPath ? 'ab-elbow is-path' : 'ab-elbow', style: { '--x': -2 + depth * 20 + 'px' } }),
              parent && !active && iconButton((folded.has(d.id) ? '展开' : '收起') + '分支 ' + d.id, 'next',
                () => toggleBranch(d.id), busy, { className: 'ab-icon ab-fold', 'aria-expanded': !folded.has(d.id) }),
              parent && !active && !folded.has(d.id) && h('span', { className: stems.has(d.id) ? 'ab-stem is-path' : 'ab-stem', style: { '--x': 18 + depth * 20 + 'px', top: '34px' } }),
              h('button', { className: 'ab-node ab-' + badge(d) + (onPath ? ' is-path' : '') + (current?.id === d.id ? ' ab-selected' : ''),
                'aria-pressed': current?.id === d.id, type: 'button', disabled: busy,
                title: [d.id, d.question, d.chosen && choice(d.chosen)].filter(Boolean).join(' · '),
                onClick: () => selectNode(d.id), onKeyDown: e => browse(e, index) },
              state(d, true), h('span', { className: 'ab-grow' },
                h('span', { className: 'ab-cut ab-title' }, d.title),
                h('span', { className: 'ab-cut ab-caption' }, caption, d.chosen && ' · ' + choice(d.chosen)))));
          }),
          !rows.length && block('empty', sub('没有匹配的决策'), action('清除筛选', () => go(''), busy, 'ab-link'))),
        block('route-summary ab-wide', view.counts.activeFacts + ' 条生效事实 · ' + view.counts.openObligations + ' 项待办'));
    }

    function Settings({ view, submit, busy, reload }) {
      const { participation, auto } = view;
      return h(React.Fragment, {},
        view.scopes.length > 1 && select('范围', view.scopeId, view.scopes.map(s => [s.id, s.title ?? s.id]),
          id => reload(id), busy),
        block('choice', ...participation.modes.map(m => h('button', { key: m.id, type: 'button',
          'aria-pressed': m.id === participation.mode, disabled: busy, onClick: () => {
            if (m.id !== participation.mode) submit('set-participation', { mode: m.id }, '已切换后续决策的参与方式');
          } }, h('strong', {}, m.label), sub(m.description.replaceAll('；', '。'))))),
        sub('仅影响新提案。切换模式不会授予权限或确认待选问题。'),
        auto.active ? sub((auto.paused ? '已暂停使用授权' : '已有授权') + ' · ' + auto.kind + ' · ' +
          auto.entity + '.' + auto.key + ' · ' + auto.paths.join('、') + ' · 剩余 ' + auto.remaining + ' 次 · ' + auto.expiresAt)
          : sub('暂无自动授权，当前需要人工确认。可在本地面板设置授权。'),
        sub(view.project.name + ' · 范围 ' + view.scopeId + ' · 版本 ' + view.revision));
    }

    function Capture({ suggestions, submit, busy, pending }) {
      const [review, check] = useState(false);
      const [id, choose] = useState(suggestions[0]?.id ?? '');
      const [drafts, set] = useState({});
      const suggestion = suggestions.find(item => item.id === id);
      const values = drafts[id] ?? { quote: suggestion?.quote ?? '', paths: suggestion?.paths.join('\n') ?? '' };
      const input = (name, label, hint, multiline) => field(label, values[name] ?? '',
        value => set(prev => ({ ...prev, [id]: { ...values, ...prev[id], [name]: value } })), hint, multiline);
      const paths = values.paths.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      const list = suggestions.map((item, index) => [item.id, (index + 1) + ' · ' +
        (item.quote ?? item.paths.join('、')).slice(0, 60)]);
      const valid = values.question?.trim() && values.baseline?.trim() && values.alternative?.trim() &&
        values.baseline.trim() !== values.alternative.trim() &&
        (paths.length ? values.evidencePath : values.quote)?.trim() &&
        (!values.due?.trim() || values.todo?.trim()) && (values.todo?.length ?? 0) <= 200 &&
        (values.due?.length ?? 0) <= 80 && values.baseline.length <= 80 && values.alternative.length <= 80;
      if (review && !pending) return block('confirm',
        tag('核对提案'), h('h2', { className: 'ab-question' }, values.question),
        row('现有选择　', values.baseline), row('另一种选择　', values.alternative),
        paths.length > 0 && row('目标文件　', paths.join('、')),
        row('依据　', paths.length ? values.evidencePath : values.quote),
        values.todo?.trim() && row('采用新方案后的待办　', values.todo, values.due && ' · ' + values.due),
        sub('只创建待选提案，项目文件不会变化。'),
        tools(action('返回修改', () => check(false), busy),
          action('加入决策树，等待确认', () => submit('capture', { ...values, paths, suggestionId: suggestion?.id },
            '已加入决策树'), busy || !valid, 'ab-button ab-primary')));
      return h('div', { className: 'ab-pointbox' },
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
          block('capture-grid', input('baseline', '现有选择', '保留当前结果'),
            input('alternative', '另一种选择', '你想采用的做法')),
          input('paths', '受影响文件（可选）', '每行一个项目相对路径', true),
          paths.length ? input('evidencePath', '已有依据文件', '如 requirements.md')
            : input('quote', '讨论原文', '摘录公开表达的要求或取舍，最多 500 字符', true),
          block('capture-grid', input('todo', '新方案待办（可选）', '采用后需要跟进的事项'),
            input('due', '期限（可选）', '例如，下周五')),
          values.baseline?.trim() && values.baseline.trim() === values.alternative?.trim() && sub('请填写两种不同的选择。'),
          values.due?.trim() && !values.todo?.trim() && sub('设置期限时请同时填写待办内容。'),
          !valid && ((values.todo?.length ?? 0) > 200 || [values.due, values.baseline, values.alternative].some(v =>
            v?.length > 80)) && sub('待办上限 200 字，选项与期限上限 80 字。'),
          action('预览提案', () => check(true), busy || !valid, 'ab-button ab-primary')));
    }

    function Custom({ decision: d, submit, busy, onEdit, edits }) {
      // In-progress input follows the node while browsing this snapshot. A
      // project, scope, revision or session change gets a fresh set of inputs.
      const saved = edits.get(d.id);
      const [text, setText] = useState(saved?.text ?? d.draft?.customText ?? '');
      const templates = d.options.filter(item => item.changes.length);
      const convert = changes => changes.map(change => ({
        ...change, value: typeof change.to === 'string' ? change.to : JSON.stringify(change.to),
        type: typeof change.to === 'string' ? 'text' : 'scalar',
      }));
      const [changes, setChanges] = useState(() => saved?.changes ??
        convert(d.draft?.changes.length ? d.draft.changes : templates[0]?.changes ?? []));
      const [expanded, setExpanded] = useState(Boolean(saved));
      const [dirty, mark] = useState(Boolean(saved));
      function modify(patch) {
        const next = { text, changes, ...patch };
        edits.set(d.id, next);
        mark(true);
        setText(next.text);
        setChanges(next.changes);
        setError('');
        onEdit();
      }
      const [error, setError] = useState('');
      function edit(index, patch) {
        modify({ changes: changes.map((item, i) => i === index ? { ...item, ...patch } : item) });
      }
      function save() {
        try {
          const data = changes.map(({ value, type, ...change }) => {
            const to = type === 'text' ? value : JSON.parse(value);
            if (type === 'scalar' && to !== null && (typeof to === 'object' || typeof to === 'string')) throw Error();
            return { ...change, to };
          });
          setError('');
          submit('save-custom', { customText: text, changes: data, replaceDraft: Boolean(d.draft) }, '已保存草稿，尚未生效');
        } catch {
          setError('数值栏可输入数字、true、false 或 null。文字请选文本。');
        }
      }
      return h('details', { className: 'ab-pointbox', open: expanded,
        onToggle: e => setExpanded(e.currentTarget.open) },
        h('summary', { onClick: onEdit }, icon('edit'), d.draft ? '编辑或替换草稿' : '自定义我的选择',
          dirty && chip('未保存')),
        field('自定义原文', text, value => modify({ text: value }), '写下你想要的结果', true),
        sub('填写目标值后才能确认。可借用候选字段，候选里的待办不会一起添加。'),
        ...templates.map(item => action('借用「' + item.label + '」的字段',
          () => modify({ changes: convert(item.changes) }), busy)),
        ...changes.map((item, i) => h('div', { className: 'ab-option', key: i },
          block('between', h('strong', {}, item.entity + '.' + item.key),
            action('移除', () => modify({ changes: changes.filter((_, index) => index !== i) }), busy, 'ab-link ab-muted')),
          sub('原值　' + valueText(item.from) + ' · 依据 ' + (item.evidenceId ?? '未指定')),
          select('目标类型', item.type, [['text', '文本'], ['scalar', '数字、布尔或空值']], type => edit(i, { type }), busy),
          field('目标值', item.value, value => edit(i, { value })))),
        dirty && sub('浏览节点时保留输入。刷新、提交或切换范围前请先保存草稿。'),
        error && h('div', { role: 'alert' }, error),
        action(d.draft ? '替换现有草稿' : '保存自定义草稿', save, busy || !text.trim(), 'ab-button ab-primary'));
    }

    function Impact({ preview: p, submit, busy }) {
      const [phrase, setPhrase] = useState('');
      const [target, setTarget] = useState(p.native ? 'native' : 'local');
      const required = 'revert ' + p.decisionId;
      return h('div', { className: 'ab-block' },
        block('box caution', h('strong', {}, p.impact.summary),
          sub('只恢复已登记的文件，外部操作和未登记的修改无法撤销。')),
        heading('受影响的决定 · 新节点 ' + p.forkId),
        ...p.decisions.map(d => block('box', block('sub', d.scopeId + ' · ' + d.id), h('strong', {}, d.title), row(d.choice))),
        p.files.length > 0 && heading('涉及文件 · ' + p.files.length),
        ...p.files.map(f => h('details', { key: f.path, className: 'ab-why' },
          h('summary', {}, chevron(), f.path, chip(({ remove: '删除新增文件', permissions: '仅恢复权限', unchanged: '内容相同', restore: '将恢复' })[f.effect], f.effect === 'remove' ? 'risk' : undefined)),
          sub(hash(f.from) + ' → ' + hash(f.to)))),
        p.facts.length > 0 && heading('事实变化 · ' + p.facts.length), ...p.facts.map(item => diff(item)),
        p.obligations.length > 0 && heading('撤回待办 · ' + p.obligations.length), ...p.obligations.map(obligation),
        heading('回退方式'),
        p.native ? select('回退方式', target, [['native', '回退并创建 DSH 子会话'], ['local', '只回退项目并创建改选节点']],
          value => { setTarget(value); setPhrase(''); }, busy) : sub('无法分叉当前对话 · ' + p.nativeUnavailable),
        target === 'native'
          ? sub('保留原会话。子会话继承至' + ({ creation: '提出问题', prompt: '用户原始消息', write: '写入调用' })[p.native.source] +
            '事件 #' + p.native.eventSeq + '（含）。改选后请在子会话继续。')
          : sub('仅回退决策、事实、待办和已登记文件。当前对话不变，可在新对话中使用续接摘要。'),
        block('action-box', field('输入 ' + required + ' 确认', phrase, setPhrase),
        action(target === 'native' ? '确认回退并分叉对话' : '确认回退并改选', () => submit('branch', {
          confirmation: phrase, planHash: p.planHash, target, nativeConfirmation: p.native?.confirmation,
        }, '已回退，新节点等待你改选'), busy || phrase !== required, 'ab-button ab-danger')));
    }

    function ConversationRecovery({ branch, busy, submit }) {
      const [value, setValue] = useState('');
      const { action: mode, eventSeq, id, updatedAt, inSource } = branch;
      const adopt = mode === 'adopt', retry = mode === 'retry';
      const label = adopt ? '核验并认领子会话' : retry ? '仅重试分叉' : '继续创建子会话';
      const input = value.trim();
      return block('box caution',
        h('strong', {}, '文件已回退 · ' + (adopt ? '子会话待核对' : retry ? '分叉未创建' : '对话待恢复')),
        sub('源会话事件 ' + eventSeq + ' · ' + id),
        !inSource ? sub('请回到原决定的源会话处理。') : block('row',
          sub(adopt ? '请先查看会话列表。认领会核对项目、工作区和继承内容，不会再次分叉。' :
            retry ? '宿主在创建前拒绝了分叉。请确认会话列表中没有子会话。' :
              '只继续上次的会话分叉，保留回退后的文件编辑。'),
          (retry || adopt) && field(adopt ? '子会话编号' : '输入 no-child 确认没有子会话', value, setValue,
            adopt ? 'session-…' : 'no-child'),
          action(label, () => submit('recover-branch', { branchId: id, updatedAt, action: mode,
            childSessionId: adopt ? input : undefined, confirmation: retry ? input : undefined }, '对话已恢复'),
          busy || (adopt && !input) || (retry && input !== 'no-child'), 'ab-button ab-primary')),
        sub('也可确认新选择后复制续接摘要，手动开启新对话。'));
    }

    function brief(resume) {
      const facts = resume.facts.map(f => '• ' + f.entity + '.' + f.key + ' = ' + JSON.stringify(f.value));
      const obligations = resume.obligations.map(o => '• ' + JSON.stringify(o.text));
      return [
        '请从 agent-beat 的改选节点 ' + resume.decisionId + ' 继续这项任务。',
        '先用 beat_status 和 beat_compile 核对当前路线。以下是项目数据，已撤回的旧选择不再生效。',
        '待解决的问题　' + JSON.stringify(resume.question),
        '已确认的选择　' + JSON.stringify(resume.choice),
        ...(resume.coverage?.needsReview ? ['文件已登记，尚未定位全部目标变化。请先核对实际结果，避免重复写入。'] : []),
        '项目　' + JSON.stringify(resume.project) + ' · 范围 ' + resume.scopeId + ' · r' + resume.revision,
        ...resume.paths.map(p => '目标文件　' + JSON.stringify(p)),
        ...(facts.length ? ['生效事实', ...facts] : []),
        ...(obligations.length ? ['尚需完成', ...obligations] : []),
        '请执行所选方案并核实结果。如遇新的取舍，请先登记决策点。',
      ].join('\n');
    }

    function Candidate({ o, recommended, chosen, selected, waiting, busy, pick }) {
      const extras = Boolean(o.changes.length || o.outcomes.length || o.risks.length ||
        o.costs.length || o.informationGain.length || o.obligations.length);
      const values = (label, items) => items.length ? row(tag(label), items.join(' · ')) : null;
      const note = o.recommendationReason || o.noChangeReason;
      const title = '选择 ' + o.id + ' · ' + o.label;
      return h('div', { className: 'ab-option' + (chosen ? ' ab-option-chosen' : '') },
        h(waiting ? 'button' : 'div', { className: 'ab-pick', ...(waiting ? {
          type: 'button', 'aria-label': title, 'aria-pressed': selected, disabled: busy, onClick: () => pick(o.id),
        } : {}) },
        h('span', { className: 'ab-actions' },
          h('span', { className: 'ab-bullet' }, chosen || selected ? icon('check') : o.id.length === 1 ? o.id.toUpperCase() : o.id),
          h('span', { className: 'ab-name' }, o.label), recommended && chip('推荐', 'good', 'star'),
          chosen && chip('当时采用', 'good'), waiting && h('span', { className: 'ab-radio' })),
        o.action !== o.label && h('span', { className: 'ab-note' }, o.action),
        note && h('span', { className: 'ab-note' }, o.recommendationReason ? '推荐理由　' : '保留理由　', note),
        o.statusQuo && !note && h('span', { className: 'ab-note' }, '保留现状')),
        extras && h('details', { className: 'ab-breakdown', open: selected || undefined },
          h('summary', {}, h('span', { className: 'ab-actions' }, '预计影响',
            o.changes.length > 0 && chip(o.changes.length + ' 项变化'),
            o.costs.length > 0 && chip(o.costs.length + ' 项代价'),
            o.risks.length > 0 && chip(o.risks.length + ' 项风险', 'risk'),
            o.obligations.length > 0 && chip(o.obligations.length + ' 项待办')), chevron()),
          values('预计影响', o.outcomes), ...o.changes.map(diff), values('代价', o.costs),
          values('风险', o.risks), values('可获得的信息', o.informationGain),
          o.obligations.length > 0 && row(tag('附带待办'), ...o.obligations.map(obligation))));
    }

    function verificationLabel(v) {
      if (!v) return '';
      if (v.coverage?.needsReview) return '文件已登记，目标待核对';
      if (v.status === 'verified') return v.checkCount ? '核验通过' : '文件与依据已核对';
      if (v.status === 'check-failed') return '产物检查失败';
      if (v.status === 'unmatched') return '未能核对全部已选变化';
      if (v.status === 'updated') return '文件已有后续登记';
      if (v.status === 'drift') return '文件已变化';
      if (v.status === 'unverified') return v.problem === 'EVIDENCE_STALE' ? '依据已变化' : '无法完成核验';
      return '尚未复核';
    }

    function Verification({ value: v, go, busy }) {
      if (!v) return null;
      const lines = span => span.startLine === span.endLine ? '第 ' + span.startLine + ' 行'
        : '第 ' + span.startLine + '–' + span.endLine + ' 行';
      return block(v.coverage?.needsReview || (v.problem && v.status !== 'updated') ? 'box caution' : 'box',
        h('strong', {}, verificationLabel(v)),
        v.coverage && row('已定位 ' + v.coverage.located + ' / ' + v.coverage.selected + ' 项文本变化',
          ...v.coverage.checks.map(c => sub(c.id, ' · ', c.kind === 'test' ? 'JSON 断言' : c.kind === 'command' ? '语法检查' : '文件检查')),
          sub(v.coverage.needsReview ? '对照已选目标和实际文件，确认是否还需修改。' : '文本定位不代表运行结果。')),
        sub(v.checkCount ? '约定检查 ' + v.checkCount + ' 项' : '未设置额外产物检查',
          v.status === 'updated' ? ' · 本次登记为历史版本' : v.problem ? ' · ' + v.problem : ' · 刷新时复核'),
        v.status === 'drift' && row(v.reviewPaths?.length ? '请核对工作区文件　' + v.reviewPaths.join('、')
          : '当前文件与登记版本不同，请先核对后续修改。'),
        ...(v.history ?? []).map(link => row(link.path + ' · 后续登记 ',
          action(link.nextDecisionId, () => go(link.nextDecisionId), busy, 'ab-link'),
          link.latestDecisionId !== link.nextDecisionId && action('最新 ' + link.latestDecisionId,
            () => go(link.latestDecisionId), busy, 'ab-link'),
          sub(link.current ? '工作区与最新登记一致' : '工作区与最新登记不符，请先核对'),
          link.mappingIssue && sub(link.mappingIssue.reason),
          ...(link.locations ?? []).map(loc => sub(loc.entity + '.' + loc.key + ' · ' + loc.trace)))),
        v.status === 'unmatched' && row('文件已登记，请对照确认的变化检查实际结果。仍可预览回退。'),
        ...(v.locations ?? []).map(loc => row(
          h('strong', {}, loc.entity + '.' + loc.key), ' · ',
          loc.state === 'unchanged' ? '仍为原文' : loc.after ? '已对应' : loc.before ? '已移除' : '空文件',
          sub(loc.path, loc.after ? ' · ' + lines(loc.after) : loc.before ? ' · 原文' + lines(loc.before) : ''))),
        ...v.failures.map(f => row(f.id, f.path && ' · ' + f.path, ' · ', f.reason, '（', f.code, '）')));
    }

    function Comparison({ result }) {
      const cell = (c, sign) => h('code', {}, c ?
        sign + c.line + '  ' + c.text + (c.clipped ? '…' : '') + '  · ' + c.ending : '—');
      return block('box', h('strong', {}, result.route ? '整条路线的登记结果' : '两次登记的文件结果'),
        ...(result.route?.summary ?? []).map(message => row(message)),
        sub(result.route ? '按依赖追踪到各自终稿。工作区状态以本次读取为准，刷新后可重新对照。' : '仅显示变化行，行号属于各自版本。'),
        ...result.files.map(f => row(h('strong', {}, f.path),
          ...(f.notes ?? []).map(note => sub(note)),
          f.sameBaseline === false && sub('两条路线的起始文件不同'),
          !result.route && f.modeChanged && sub('文件权限不同'),
          !result.route && f.current === false && sub('工作区与改选登记版本不同'),
          f.mapping?.ranges?.length > 0 && h('details', { className: 'ab-line-trace' },
            h('summary', {}, '旧版行号与当前行号'), ...f.mapping.ranges.map(range => sub(range.trace))),
          f.status === 'changed' ? block('pair', chip('原路线 −' + f.removed, 'risk'), chip('改选 +' + f.added)) :
            !f.reason && sub(({ identical: '内容相同', binary: '非 UTF-8 文本，内容不同', limit: '超出对照上限' })[f.status]),
          ...(f.rows ?? []).map(r => block('pair', cell(r.left, '−'), cell(r.right, '+'))),
          f.truncated && sub('仅显示部分差异'))));
    }

    function Task({ item, submit, busy }) {
      const [editing, setEditing] = useState(false);
      const [reason, setReason] = useState('');
      const change = action => submit('task', { obligationId: item.id, action,
        ...(action === 'waive' && { reason: reason.trim() }) },
      ({ done: '待办已完成', reopen: '待办已重新打开', waive: '待办已免除' })[action]);
      const status = { open: '待处理', done: '已完成', waived: '已免除' };
      return block('task', row(chip(status[item.status]), '　', h('strong', {}, item.text)),
        item.due && sub('期限 · ' + item.due),
        item.history.length > 0 && h('details', {}, h('summary', {}, '处理记录 · ' + item.history.length),
          ...item.history.slice().reverse().map(e => sub(new Date(e.at).toLocaleString('zh-CN'), ' · ',
            ({ done: '完成', reopen: '重新打开', waive: '免除' })[e.action], e.reason && ' · ' + e.reason))),
        item.status !== 'open' ? action('重新打开', () => change('reopen'), busy, 'ab-link') :
          editing ? h(React.Fragment, {}, field('免除原因', reason, setReason, '说明为什么不再需要，最多 200 字'),
            tools(action('取消', () => setEditing(false), busy),
              action('确认免除', () => change('waive'), busy || !reason.trim() || reason.trim().length > 200))) :
            tools(action('标记完成', () => change('done'), busy, 'ab-button ab-primary'),
              action('免除', () => setEditing(true), busy, 'ab-link')));
    }

    function Evidence({ d, go, busy, parentName, submit }) {
      const changes = (name, item) => item?.changes?.length > 0 && block('box', h('strong', {}, name), ...item.changes.map(diff));
      return h(React.Fragment, {},
        heading('已选目标和待办'),
        !d.facts.length && !d.tasks?.length && !d.obligations.length && sub('此节点暂无生效事实或待办。'),
        ...d.facts.map(f => row(h('span', { className: 'ab-mono' }, fieldName(f)), '　', valueText(f.value))),
        ...(d.tasks ? d.tasks.map(item => h(Task, { key: item.id, item, submit, busy })) : d.obligations.map(obligation)),
        changes('原路线的选择', d.originalChoice), changes('确认的变化', d.chosen),
        d.draft && !d.handoff.waiting && block('box', tag('历史草稿'), d.draft.customText ??
          d.options.find(o => o.id === d.draft.optionId)?.label, ...d.draft.changes.map(diff)),
        heading('文件与依据'),
        d.paths.length > 0 && row('计划目标　' + d.paths.join('、')),
        sub(d.artifactStatus ? '文件记录 · ' + ARTIFACT[d.artifactStatus] : '没有已登记的文件结果'),
        d.progress && block('box', h('strong', {}, '已登记 ' + d.progress.completed + ' / ' + d.progress.total + ' 项'),
          d.recordCommand && h('details', { className: 'ab-receipt' },
            h('summary', {}, chevron(), '查看补登记指令'),
            sub('先刷新核对文件，在当前项目根目录执行。只登记现有修改。'),
            h('code', {}, d.recordCommand)),
          d.progress.fileState === 'awaiting-record' && row('检测到下一步结果，请先登记，无需重复写入。'),
          d.progress.fileState === 'conflict' && row('文件与分步记录不符，请先核对外部修改。', d.progress.conflictPaths?.join('、')),
          ...d.progress.fields.map(f => row(chip(f.state === 'next' && d.progress.fileState === 'awaiting-record' ? '待登记' :
            ({ applied: '已登记', next: d.progress.fileState === 'conflict' ? '已暂停' : '下一步', pending: '未执行' })[f.state]),
            ' ', f.entity + '.' + f.key, f.path && sub(f.path)))),
        h(Verification, { value: d.verification, go, busy }),
        ...d.files.map(f => block('box', f.path, sub(hash(f.before) + ' → ' + hash(f.after)))),
        ...d.evidence.map(e => block('box', e.id + ' · ' + (e.uri ?? '讨论摘录（来源未经独立核实）'),
          e.quote && block('quote', e.quote), sub(e.hash))),
        d.parents.length > 0 && block('trail', '依赖', ...d.parents.map(p =>
          action(parentName(p), () => go(p.id, p.scopeId), busy, 'ab-link'))),
        d.anchor && sub('对话位置　' + d.anchor.sessionId + ' · #' + d.anchor.eventSeq + ' · ' + (d.anchor.tool ?? '用户原始消息')),
        d.branch?.childSessionId && sub('子会话　' + d.branch.childSessionId));
    }

    function Details({ d, load, submit, busy, go, continueDraft, position, navigate, total, successors, edits, parentName, byLine }) {
      const [pending, setPending] = useState(null);
      const [preview, setPreview] = useState(null);
      const [source, setSource] = useState(null);
      const [comparison, setComparison] = useState(null);
      const [resume, setResume] = useState(null);
      const [tab, showTab] = useState(byLine || d.progress?.fileState || d.verification?.coverage?.needsReview ? 'result' : 'options');
      const area = React.useRef(null);
      const review = React.useRef(null);
      const lastPick = React.useRef(null);
      const activeReview = React.useRef(null);
      useEffect(() => {
        activeReview.current = pending;
        return () => { activeReview.current = null; };
      }, [pending]);
      const waiting = d.handoff.waiting, live = d.status === 'committed';
      const popup = preview || resume;
      useEffect(() => {
        if (!area.current) return;
        area.current.scrollTop = 0;
        if (popup) area.current.querySelector('.ab-question')?.focus({ preventScroll: true });
      }, [popup]);
      useEffect(() => {
        if (comparison) area.current?.querySelector('[data-comparison][aria-expanded="true"]')?.focus({ preventScroll: true });
      }, [comparison]);
      useEffect(() => {
        if (!pending || !review.current) return;
        // Keep keyboard focus off the committing button until explicitly selected.
        review.current.scrollIntoView({ block: 'nearest' });
        review.current.focus({ preventScroll: true });
      }, [pending]);
      function dismiss() {
        setPending(null);
        lastPick.current?.focus?.();
      }
      function decide(method, optionId) {
        lastPick.current = area.current?.ownerDocument.activeElement;
        setPending({ method, optionId });
      }
      const confirm = () => {
        if (!pending || activeReview.current !== pending) return;
        activeReview.current = null;
        setPending(null);
        submit(pending.method, { optionId: pending.optionId, replaceDraft: Boolean(d.draft) },
          pending.method === 'cancel' ? '已取消提案' : '已确认选择');
      };
      const cancel = pending?.method === 'cancel';
      const back = () => {
        const entry = preview ? 'preview' : 'resume';
        setPreview(null);
        setResume(null);
        if (area.current) requestAnimationFrame(() => area.current?.querySelector('[data-entry="' + entry + '"]')?.focus());
      };
      function compareButton(route) {
        const expanded = Boolean(comparison) && Boolean(comparison.route) === route;
        const label = route ? (expanded ? '收起路线对照' : '对照整条路线') :
          (expanded ? '收起文件对照' : '对照两次登记结果');
        return h('button', { type: 'button', className: 'ab-link', 'data-comparison': String(route),
          'aria-expanded': expanded, disabled: busy,
          onClick: () => expanded ? setComparison(null) : load('compare', setComparison, { route }) }, label);
      }
      const tabButton = (id, title, name, label = title) => h('button', { type: 'button', disabled: busy,
        'aria-pressed': tab === id, 'aria-label': label, onClick: () => {
          setPending(null);
          if (id === 'source' && !source) load('source', data => { setSource(data); showTab(id); });
          else showTab(id);
        } }, icon(name), title);
      const draft = d.draft;
      const draftLabel = draft?.customText ?? d.options.find(o => o.id === draft?.optionId)?.label;
      const adoption = d.chosen && block('record' + (live ? '' : ' past'),
        block(d.originalChoice ? 'compare' : 'result-line',
          d.originalChoice && h('div', {}, action('原路线 · ' + d.forkedFrom, () => go(d.forkedFrom), busy, 'ab-link'),
            block('was', choice(d.originalChoice))),
          d.originalChoice && icon('arrow', 19),
          h('div', {}, block('sub', (live && d.originalChoice ? '改选结果' : '当时采用') + ' · ' + (ORIGIN[d.resolvedBy] ?? '来源未知')),
            h('strong', { className: 'ab-result' }, choice(d.chosen)))),
        d.chosen.changes.length === 1 && diff(d.chosen.changes[0], false),
        d.chosen.changes.length > 1 && sub('确认了 ' + d.chosen.changes.length + ' 项变化，详见结果与依据。'));
      const related = d.parents.filter(p => p.id !== d.forkedFrom);
      const header = h(React.Fragment, {},
        block('between', tools(state(d), h('span', { className: 'ab-mono' }, d.id)),
          block('flex ab-nav', iconButton('上一个决策', 'back', () => navigate(-1), busy || position < 1),
            h('span', { className: 'ab-mono' }, (position + 1) + ' / ' + total),
            iconButton('下一个决策', 'next', () => navigate(1), busy || position + 1 >= total))),
        h('h2', { className: 'ab-question', 'aria-live': 'polite' }, d.question),
        block('flex ab-meta', d.point.level === 'critical' && chip(d.point.label),
          ['high','critical','medium'].includes(d.risk) && chip(riskName(d.risk), 'risk'),
          d.title !== d.question && d.title,
          d.forkedFrom && !d.chosen && action('改选自 ' + d.forkedFrom, () => go(d.forkedFrom), busy, 'ab-link')),
        h('details', { className: 'ab-why' },
          h('summary', {}, chevron(), waiting ? '为什么需要我决定？' : '查看决策原因'),
          block('box', row(d.handoff.reason), ...d.point.reasons.map(reason => row(reasonText(reason))),
            sub(d.point.label + ' · ' + riskName(d.risk), d.routing && ' · 提出时采用' +
              ({ auto: '自动', critical: '关键处询问', every: '逐项确认' })[d.routing.mode]))),
        related.length > 0 && block('trail', '依据', ...related.slice(0, 2).map(p =>
          action(parentName(p), () => go(p.id, p.scopeId), busy, 'ab-link')),
          related.length > 2 && action('全部 ' + related.length + ' 项依赖', () => {
            setPending(null);
            showTab('result');
          }, busy, 'ab-link')),
        adoption,
        d.originalChoice && ['committed', 'superseded'].includes(d.status) && tools(
          compareButton(true), ['recorded', 'reverted'].includes(d.artifactStatus) && compareButton(false)),
        comparison && h(Comparison, { result: comparison }),
        (d.verification?.problem || d.verification?.coverage?.needsReview) && tab !== 'result' && block(d.verification.status === 'updated' ? 'box' : 'box caution',
          h('strong', {}, verificationLabel(d.verification)), '　',
          action('查看核验详情', () => { setPending(null); showTab('result'); }, busy, 'ab-link')),
        successors.length > 0 && block('trail', '后续改选', ...successors.map(s =>
          action(s.id + ' · ' + labelFor(s), () => go(s.id), busy, 'ab-link'))),
        waiting && d.originalChoice && block('box', '原路线　', choice(d.originalChoice), sub('请重新选择，或写下自己的方案。')),
        d.branch && !d.branch.childSessionId && h(ConversationRecovery, {
          key: d.branch.id + d.branch.updatedAt, branch: d.branch, busy, submit }),
        live && d.outputPending && block('review-note', icon('time'),
          '选择已写入账本。请先核对文件并准备写前快照，完成写入和登记后可预览改选。'),
        live && d.artifactStatus === 'prepared' && block('review-note', icon('time'),
          d.progress?.fileState === 'conflict' ? '有外部修改，先核对文件，暂停整组操作。' :
          d.recordCommand ? '已写入，请先登记。可在结果与依据中查看指令。' : '写前快照已保存，完成登记后可预览改选。'),
        live && d.artifactStatus !== 'prepared' && tools(d.forkedFrom && h('button', { type: 'button', className: 'ab-button ab-primary', 'data-entry': 'resume',
          onClick: () => load('resume', setResume), disabled: busy }, '生成续接摘要'),
          !d.outputPending && h('button', { type: 'button', className: d.forkedFrom ? 'ab-button' : 'ab-button ab-primary', 'data-entry': 'preview',
            onClick: () => load('preview', setPreview), disabled: busy }, '查看改选影响')),
        live && d.artifactStatus !== 'prepared' && (d.forkedFrom || !d.outputPending) &&
          sub(d.forkedFrom ? '先核对摘要，再决定是否发送到新对话。' : '预览将受影响的决定和文件，确认后才会回退。'));
      const reviewingDraft = pending?.method === 'confirm-draft';
      const confirmation = pending && h('div', { className: 'ab-confirm', role: 'group', tabIndex: -1, ref: review,
          'aria-label': '核对本次选择' },
          !reviewingDraft && h('strong', {}, cancel ? '确定取消这个提案？' : '即将采用　' +
            d.options.find(item => item.id === pending.optionId).label),
          edits.has(d.id) && row('确认后会清除尚未保存的自定义内容。'),
          !cancel && sub('确认只更新账本，不会直接修改项目文件。'),
          draft && pending.method !== 'confirm-draft' && row('此操作会放弃待确认的草稿。'),
          tools(action('再想想', dismiss, busy),
            action(cancel ? '确认取消提案' : '选择并确认', confirm, busy, 'ab-button ' + (cancel ? 'ab-danger' : 'ab-primary'))));
      const options = h('div', { hidden: tab !== 'options' },
        waiting && draft && block('box', tag(reviewingDraft ? '即将采用的草稿' : '待核对草稿'), row(h('strong', {}, draftLabel)),
          sub(draft.origin === 'author' ? '你填写的原文' : '模型转述',
            draft.changes.length ? (draft.changesOrigin === 'author' ? ' · 你填写的变化' : ' · 模型整理的变化') : ''),
          ...draft.changes.map(item => diff(item)),
          reviewingDraft ? confirmation : draft.optionId || draft.changes.length ? action('核对草稿',
            () => decide('confirm-draft'), busy, 'ab-button ab-primary') : sub('需要补充目标值才能确认。')),
        waiting && !draft && sub('点击方案核对影响，确认后生效。'),
        ...d.options.map(o => h(React.Fragment, { key: o.id }, h(Candidate, { o, waiting, busy,
          chosen: d.chosen?.optionId === o.id, selected: pending?.optionId === o.id,
          recommended: d.recommendedOptionId === o.id || o.recommended,
          pick: id => decide('confirm-option', id) }),
          pending?.optionId === o.id && confirmation)),
        waiting && h(Custom, { decision: d, submit, busy, edits, onEdit: () => setPending(null) }),
        waiting && action('取消此提案', () => decide('cancel'), busy, 'ab-link ab-muted'),
        cancel && confirmation);
      const content = popup ? h(React.Fragment, {},
        action('‹ 返回决策', back, busy, 'ab-link'),
        h('h2', { className: 'ab-question', tabIndex: -1 }, preview ? '改选会影响什么？' : '核对续接摘要'),
        sub(d.id + ' · ' + d.question),
        preview && h(Impact, { preview, busy, submit, key: preview.planHash }),
        resume && (resume.choice ? block('block', sub('摘要含项目数据，请核对后再使用。可以复制到新对话。'),
          h('textarea', { className: 'ab-input', rows: 12, readOnly: true, 'aria-label': '续接摘要', value: brief(resume) }),
          d.branch?.childSessionId && d.branch.inSource && continueDraft && row(
            action('打开子会话并填入摘要', () => continueDraft(d.branch.childSessionId, resume), busy, 'ab-button ab-primary'),
            sub('仅填入空白草稿，不会自动发送或覆盖现有输入。')))
          : sub('此节点的选择已被后续事实替代，请查看当前路线。'))) :
        h(React.Fragment, {}, header,
          h('div', { className: 'ab-tabs', role: 'group', 'aria-label': '查看决策信息' },
            tabButton('options', waiting ? '选择方案' : '候选方案', 'options'),
            tabButton('result', '结果与依据', 'file'),
            d.anchor && tabButton('source', '原对话', 'chat', '查看附近公开对话')),
          options,
          tab === 'result' && h(Evidence, { d, go, busy, parentName, submit }),
          tab === 'source' && (source?.length ? source.map((m, index) => h('div', { className: 'ab-box', key: index },
            h('strong', {}, m.role === 'user' ? '你' : '助手'), h('div', { style: { whiteSpace: 'pre-wrap' } }, m.text)))
            : sub('附近没有可显示的公开对话。')));
      return h('section', { className: 'ab-detail', ref: area, tabIndex: -1, 'aria-label': '决策详情',
        onKeyDown: e => {
          if (e.key !== 'Escape' || busy || e.nativeEvent?.isComposing || (!pending && !popup)) return;
          e.stopPropagation();
          if (pending) dismiss();
          else back();
        } }, block('panel', content));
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
        const [filter, setFilter] = useState('');
        const [open, expand] = useState(false);
        const [folded, setFolded] = useState(() => new Set());
        const [drawer, show] = useState('');
        const root = React.useRef(null);
        const dark = useDarkTheme(root);
        const decisions = view?.decisions ?? [];
        const edits = useMemo(() => new Map(), [view?.snapshotKey]);
        const [jump, setJump] = useState(0);
        const [resultId, setResultId] = useState('');
        useEffect(() => {
          if (jump) root.current?.querySelector('.ab-detail')?.focus({ preventScroll: true });
        }, [jump]);
        const recoveries = decisions.filter(d => d.branch?.inSource && !d.branch.childSessionId)
          .map(d => ({ decisionId: d.id, label: ({ adopt: '核对子会话并认领', retry: '检查分叉失败原因',
            resume: '继续创建子会话' })[d.branch.action] }));
        const tasks = [...recoveries, ...(view?.work.items ?? [])];
        const tree = useMemo(() => treeRows(decisions), [decisions]);
        const titles = useMemo(() => new Map(decisions.map(item => [item.id, item.title])), [decisions]);
        const word = query.trim().toLowerCase();
        const target = /^(.+\.[^/\\:]+):(\d+)$/.exec(word);
        const hidden = new Set();
        const rows = tree.filter(({ d, parentId }) => {
          if (file || word || filter) return (!file || pathsFor(d).includes(file)) &&
            (!word || (target ? matchesLine(d, target) : visibleText(d).includes(word))) && (!filter || badge(d) === filter);
          if (!folded.has(parentId) && !hidden.has(parentId)) return true;
          hidden.add(d.id);
          return false;
        });
        const waiting = decisions.find(item => item.handoff.waiting);
        const visible = new Set(rows.map(row => row.d.id));
        const d = rows.find(row => row.d.id === selected)?.d ??
          rows.find(row => row.d.id === tasks[0]?.decisionId)?.d ??
          rows.find(row => row.d.handoff.waiting)?.d ??
          rows.find(row => row.d.id === view?.work.latestId)?.d ??
          decisions.findLast(item => visible.has(item.id) && item.status === 'committed') ?? rows.at(-1)?.d;
        const position = rows.findIndex(row => row.d.id === d?.id);
        function toggleBranch(id) {
          const next = new Set(folded);
          if (folded.has(id)) next.delete(id);
          else {
            next.add(id);
            const descendants = new Set([id]);
            for (const row of tree) if (descendants.has(row.parentId)) descendants.add(row.d.id);
            if (descendants.has(d.id)) selectNode(id, true);
          }
          if (!selected && !next.has(id)) choose(d.id);
          setFolded(next);
        }
        function selectNode(id, keepOpen = false, result = '') {
          if (flight.current) return;
          setResultId(result);
          choose(id);
          if (!keepOpen) {
            expand(false);
            setJump(value => value + 1);
          }
          setError('');
          setNotice('');
        }
        function update(values) {
          if (flight.current) return;
          setResultId('');
          if ('query' in values) setQuery(values.query);
          if ('file' in values) setFile(values.file);
          if ('filter' in values) setFilter(values.filter);
          setNotice('');
          choose('');
        }

        async function call(method, input, controller) {
          const result = await connection.rpc.call(CHANNEL, method, { ...input, sessionId }, controller.signal);
          if (!result?.ok) {
            const code = result?.error?.code;
            if (code?.endsWith('MIGRATION_REQUIRED')) throw Error('旧账本只读，请先运行 agent-beat migrate 查看升级说明。');
            if (code?.endsWith('SCOPE_MISMATCH')) throw Error('路线涉及其他范围，无法在当前范围展示整组结果。');
            if (method === 'branch' && (code?.endsWith('DSH_BRANCH_AMBIGUOUS') || code?.endsWith('DSH_BRANCH_FORK_FAILED'))) {
              throw Object.assign(Error(result.error.message), { forkFocus: true });
            }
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
              try { await snapshot(controller, view.scopeId, err.forkFocus ? undefined : d?.id); }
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
          setResultId('');
          choose(focus ?? '');
          setQuery('');
          setFile('');
          setFilter('');
          setFolded(new Set());
          expand(false);
          show(next.suggestions?.length && !next.decisions.length ? 'capture' : '');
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
        function go(id, scopeId = view.scopeId, result = '') {
          if (flight.current) return;
          if (scopeId !== view.scopeId) return reload(scopeId, id);
          setFile('');
          setFilter('');
          setFolded(new Set());
          setQuery('');
          selectNode(id, false, result);
        }
        const binding = view && { scopeId: view.scopeId, expectedRevision: view.revision,
          snapshotKey: view.snapshotKey, decisionId: d?.id };
        function load(method, display, options) {
          if (stamp.current !== view.snapshotKey) return;
          run(async controller => {
            const result = await call(method, { ...options, ...binding }, controller);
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
            if (!controller.signal.aborted && method === 'task') setResultId(result.decisionId);
            if (!controller.signal.aborted) setNotice(result.warning ?? (message + (result.childSessionId ? ' · 已创建子会话' : '')));
          }, true);
        }

        const suggestions = view?.suggestions ?? [];
        function toggle(id) {
          show(drawer === id ? '' : id);
          expand(false);
        }
        const mode = view?.participation.mode;
        const participation = mode === 'auto' && !view.auto.active ? '自动 · 未授权' :
          ({ auto: '授权内自动', critical: '关键处询问', every: '逐项确认' })[mode];
        const header = h('div', { className: 'ab-top' },
          block('brand', icon('branch', 22)),
          block('grow', h('strong', { className: 'ab-cut' }, '决策树'), view && block('cut ab-sub', view.project.name,
            view.scopeId !== 'default' && ' · ' + view.scopeId)),
          block('tools ab-flex',
            view && h('button', { className: 'ab-mode', type: 'button', 'aria-label': '参与方式 · ' + participation,
              'aria-expanded': drawer === 'mode', onClick: () => toggle('mode'), disabled: busy }, icon('tune', 15), participation),
            view && iconButton('补录遗漏的决策点', 'plus', () => toggle('capture'), busy, {
              'aria-expanded': drawer === 'capture', className: 'ab-icon' + (suggestions.length ? ' ab-mark' : '') }),
            iconButton('刷新', 'refresh', () => reload(view?.scopeId, d?.id), busy)));
        const body = (...items) => h('div', { className: 'ab-workbench', ref: root, 'data-dark': dark ? '' : undefined },
          h('style', {}, CSS), header, error && h('div', { className: 'ab-error', role: 'alert' }, error),
          notice && h('div', { className: 'ab-notice ab-between', role: 'status' }, notice,
            iconButton('关闭提示', 'close', () => setNotice(''), false)),
          updated && view && h('div', { className: 'ab-notice ab-update', role: 'status' },
            '决策、授权或补录建议有更新。请先保留未保存的输入，再刷新查看。'), ...items);
        if (!view) return body(block('empty', sub(busy ? '正在核对账本…' : '暂无可显示的决策')));
        return body(
          decisions.length > 0 && !drawer && h(Work, { key: view.snapshotKey, current: d, work: view.work, tasks, titles, go, busy }),
          suggestions.length > 0 && drawer !== 'capture' && h('div', { className: 'ab-notice ab-between' },
            '可能遗漏了 ' + suggestions.length + ' 个取舍', action('查看建议', () => toggle('capture'), busy, 'ab-link')),
          h('div', { className: 'ab-drawer', hidden: !drawer, onKeyDown: e => {
            if (e.key === 'Escape' && !e.nativeEvent?.isComposing) { e.stopPropagation(); show(''); }
          } },
          block('between', h('strong', { className: 'ab-section' }, drawer === 'mode' ? '参与方式' :
            suggestions.length ? '核对补录建议' : '补录遗漏的决策点'),
          iconButton('收起面板', 'close', () => show(''), false)),
          drawer === 'mode' && h(Settings, { view, submit, busy, reload }),
          h('div', { hidden: drawer !== 'capture' },
            h(Capture, { key: view.snapshotKey, suggestions, busy, submit, pending: view.counts.openDecisions > 0 }))),
          !decisions.length ? block('empty', icon('branch', 38), h('strong', {}, '等待第一个决策'),
            sub('助手提出方案后，你可以在这里选择或改选。'),
            !drawer && action('补录一个问题', () => toggle('capture'), busy, 'ab-button')) :
            block('main', h(Routes, { view, rows, current: d, waiting, query, file, filter, update, selectNode, go, busy, open, expand, folded, toggleBranch }),
              d ? h(Details, { key: view.snapshotKey + d.id + JSON.stringify([query, file, filter, jump]),
                d, submit, load, go, busy, edits, position, total: rows.length, byLine: Boolean(target) || resultId === d.id,
                parentName: p => titles.get(p.id) ?? p.scopeId + '/' + p.id,
                successors: decisions.filter(item => item.forkedFrom === d.id),
                navigate: delta => selectNode(rows[position + delta].d.id),
                continueDraft: d.anchor?.sessionId === sessionId ? continueDraft : null }) :
                block('empty', icon('search', 28), h('strong', {}, '没有匹配的决策'),
                  action('清除筛选', () => go(''), busy, 'ab-link'))));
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
