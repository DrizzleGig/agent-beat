// Inspect observable choices. This module never queries a model or stores a transcript.
// Signals suggest a question. Only a validated proposal can create facts.
import { choiceDeltas } from './choice-deltas.js';

const RULES = [
  ['privacy', '数据去向或可见范围', /(?:公开(?:访问|发布)|共享用户|外发|上传至|隐私|个人信息|public[_ -]?access|telemetry|share user data)/i],
  ['scope', '交付范围或兼容性', /(?:取消支持|不再支持|删去|删除章节|缩减范围|放弃兼容|排除(?:部分|所有)|drop support|breaking change|out of scope)/i],
  ['metric', '统计口径或数据解释', /(?:统计口径|按.{1,40}?(?:去重|汇总|分组|聚合|统计)|去除前导零|合并商品|取整规则|缺失值|group(?:ed|ing)?\s+by|aggregate by|count\s*\(\s*distinct|rounding|deduplica)/i],
  ['direction', '立场、叙事或受众', /(?:改写结局|改为.{0,12}(?:视角|受众|人称|立场)|背书|叙述视角|第一人称|第三人称|target audience|point of view)/i],
  ['cost', '预算或外部承诺', /(?:追加预算|付费|不可逆|采购|计费|对外承诺|billing|payment|recurring cost|irreversible)/i],
  ['default', '默认行为或选择策略', /(?:默认(?:启用|关闭|开启|使用|采用|切换)|(?:default|fallback|strategy|retention)\w*["']?\s*[:=]|feature.flag)/i],
  ['alternative', '明确的取舍或假设', /(?:权衡|决定采用|改用|假设.{1,50}(?:成立|为)|与其.{1,80}不如|instead of|rather than|we (?:chose|assume|decided))/i],
];

// A bounded pass over visible prose or proposed edits. No matching across lines.
export function choiceSignals(value, paths = []) {
  const lines = String(value ?? '').slice(0, 128 * 1024).split(/\r?\n/).map(s => s.slice(0, 1000));
  const signals = RULES.filter(([, , re]) => lines.some(line => re.test(line)))
    .map(([id, label]) => ({ id, label }));
  if (paths.some(p => /(?:^|\/)(?:package\.json|requirements\.txt|Cargo\.toml|go\.mod|pyproject\.toml)$/i.test(p)) &&
      lines.some(s => /dependencies|requires|[~^>=]\s*\d+\.\d+/i.test(s))) {
    signals.push({ id: 'dependency', label: '依赖选择或版本约束' });
  }
  return signals;
}

// Whitelist a narrow set of presentation-only edits to plain prose. Never
// collapse whitespace inside words, code, data, lists or indented code blocks.
export function presentationOnly(before, after, path) {
  if (typeof before !== 'string' || typeof after !== 'string' || !/\.(?:txt|md)$/i.test(path)) return false;
  if (before === after) return true;
  const normalize = text => {
    const plain = text.replace(/\r\n/g, '\n').replace(/\n$/, '');
    if (!plain || /[\n\r\t`<>{}[\]\\|]|^ {4}/.test(plain)) return null;
    let value = plain.trim();
    if (/\.md$/i.test(path)) value = value.replace(/^\*\*([^*]+)\*\*$/, '$1');
    return /^[\p{L}\p{M}][\p{L}\p{M} ，、。]*$/u.test(value) ? value.replace(/。$/, '') : null;
  };
  const left = normalize(before);
  return left !== null && left === normalize(after);
}

// A value is routine only for the field it describes. Bare directions can
// change a position in prose even under a grant named "alignment".
const styles = [
  [/^(?:tone|语气)$/i, /^(?:plain|clear|casual|formal|neutral|清晰|平实|正式)$/i],
  [/^(?:font|字体)$/i, /^(?:serif|sans-serif)$/i],
  [/^(?:emphasis|typestyle)$/i, /^(?:bold|normal|italic|regular)$/i],
  [/^(?:alignment|对齐)$/i, /^(?:居中|左对齐|右对齐)$/],
];

export function styleChange(change) {
  return styles.some(([key, values]) => key.test(change.key) &&
    [change.from, change.to].every(value => typeof value === 'string' && values.test(value)));
}

const localOutcome = /^(?:只|仅)?(?:调整|统一|补齐|补|修改|给|移除|增加)?(?:正文|文末|段落|标题|行首|行末)?(?:的)?(?:排版|字号|字体|缩进|行距|标点|句号|换行|加粗|对齐)(?:统一|调整|不变)?[。.]?$|^formatting only[.]?$/i;

function localChange(c, paths) {
  if (paths?.length !== 1 || !/\.(?:md|txt)$/i.test(paths[0])) return false;
  if (presentationOnly(c.from, c.to, paths[0])) return true;
  return styleChange(c);
}

export function assessProposal(d) {
  const options = d.options ?? [];
  const changes = options.flatMap(o => o.changes ?? []);
  const fields = [...new Set(changes.map(c => c.entity + '.' + c.key))];
  const uncertain = changes.filter(c => !localChange(c, d.paths));
  const outcomes = options.flatMap(o => o.outcomes ?? []).filter(s => !localOutcome.test(s.trim()));
  const descriptions = [d.title, d.question, ...options.flatMap(o => [o.label, o.action, o.recommendationReason,
    ...(o.risks ?? []), ...(o.costs ?? [])]), ...outcomes,
    ...fields, ...uncertain.flatMap(c => [String(c.from), String(c.to)])];
  const text = descriptions.filter(Boolean).join('\n');
  const reasons = choiceSignals(text, d.paths).map(s => '涉及' + s.label);
  if (d.paths?.length === 1) {
    for (const { from, to } of uncertain) {
      for (const signal of choiceDeltas(from, to, d.paths[0])) reasons.push(signal.label);
    }
  }
  if (fields.length > 1) reasons.push('同时影响 ' + fields.slice(0, 4).join('、'));
  if ((d.paths?.length ?? 0) > 1) reasons.push('关联 ' + d.paths.length + ' 个目标文件');
  if (/(?:全文|全部记录|全局|结论|展望|情景|scenario|conclusion|project.wide|all records)/i.test(text)) {
    reasons.push('影响范围可能涉及整体结果或结论');
  }
  if (/(?:受众|读者|投资者|客户|用户群|面向|audience|readers?|customers?|investors?)/i.test(text)) {
    reasons.push('可能改变结果面向或影响的人群');
  }
  if (/(?:永久|不可逆|无法撤回|对外发布|不可恢复|irreversible|permanent|cannot be undone)/i.test(text)) {
    reasons.push('文件回退可能无法消除这项影响');
  }
  if (outcomes.length) reasons.push('尚未确认预计影响仅限于局部排版或表达');
  if (uncertain.length && !reasons.length) reasons.push('无法确认变更范围和可逆性，需由你判断');
  for (const opt of options) {
    for (const [field, name] of [['costs', '代价'], ['risks', '风险'], ['obligations', '待办']]) {
      const item = opt[field]?.[0];
      if (item) reasons.push('「' + opt.label + '」的' + name + '为' + (item.text ?? item));
    }
  }
  return { reasons: [...new Set(reasons)], fields };
}
