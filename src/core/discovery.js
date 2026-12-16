// Inspect observable choices. This module never queries a model or stores a transcript.
// Signals suggest a question. Only a validated proposal can create facts.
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

export function assessProposal(d) {
  const options = d.options ?? [];
  const text = [d.title, d.question, ...options.flatMap(o => [o.label, o.action, o.recommendationReason,
    ...(o.outcomes ?? []), ...(o.risks ?? []), ...(o.costs ?? []),
    ...(o.changes ?? []).map(c => c.key + ' = ' + c.to)])].join('\n');
  const reasons = choiceSignals(text, d.paths).map(s => '涉及' + s.label);
  const changes = options.flatMap(o => o.changes ?? []);
  const fields = [...new Set(changes.map(c => c.entity + '.' + c.key))];
  if (fields.length > 1) reasons.push('同时影响 ' + fields.slice(0, 4).join('、'));
  if ((d.paths?.length ?? 0) > 1) reasons.push('关联 ' + d.paths.length + ' 个目标文件');
  for (const opt of options) {
    for (const [field, name] of [['costs', '代价'], ['risks', '风险'], ['obligations', '待办']]) {
      const item = opt[field]?.[0];
      if (item) reasons.push('「' + opt.label + '」的' + name + '为' + (item.text ?? item));
    }
  }
  return { reasons: [...new Set(reasons)], fields };
}
