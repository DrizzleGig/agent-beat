// Compare observations from the same edit. Only fixed, public reasons leave
// this module. A changed value is a prompt to plan, never a permission.
const prose = [
  ['outlook', '预测方向或结论发生变化', /乐观|悲观|中性情景|扩张|收缩|增长|衰退|\b(?:optimistic|pessimistic|growth|contraction|decline|expansion)\b/gi],
  ['stance', '建议或立场发生变化', /(?:不予|不再|不)?(?:批准|拒绝|推荐|支持|反对)|\b(?:(?:do not|not) )?(?:approve|reject|recommend|oppose)\b/gi],
  ['audience', '读者或服务对象发生变化', /(?:个人|机构|普通|专业)投资者|(?:青少年|成年|儿童)读者|\b(?:retail|institutional) investors?\b/gi],
  ['retention', '保存期限发生变化', /(?:保存|保留|留存)\s*(?:永久|[一二三四五六七八九十百两\d]+\s*(?:天|日|周|个月|年))|永久(?:保存|保留|留存)|\b(?:retain|keep|store)\b.{0,32}?\b(?:forever|\d+ (?:days?|weeks?|months?|years?))\b/gi],
  ['population', '样本纳入范围发生变化', /(?:所有|全部|全部有效|仅(?:纳入|保留|统计|包含))[^。！？\r\n]{0,32}?(?:记录|样本|订单|用户)|\b(?:all|only|exclude|include) (?:[a-z]+ ){0,4}(?:records|samples|orders|users)\b/gi],
  ['invoicing', '开票规则发生变化', /(?:逐笔|每笔|逐单|单独|合并|汇总|按[日周月季年])[^。！？\r\n]{0,16}?(?:开票|发票)|\b(?:monthly|weekly|daily|consolidated|individual) invoices?\b/gi],
];

const settings = /(?:^|[,{;\n])[ \t]*(?:export[ \t]+)?(?:(?:const|let|var)[ \t]+)?["']?([a-z_][\w-]{0,63})["']?[ \t]*[:=][ \t]*("[^"\r\n]{1,80}"|'[^'\r\n]{1,80}'|true\b|false\b|null\b|[+-]?\d+(?:\.\d+)?\b)/gi;
const sensitivity = /^(?:visibility|access|permissions?|sharing|public|allow\w+|enable\w+|require\w+|ispublic|isprivate|anonymous|optin)$/;
const limits = /^(?:(?:max|min)?(?:retries|attempts|limit|timeout|retention|quota|threshold|samplesize)(?:ms|seconds|days)?|max(?:users|requests|items|size))$/;

function assignments(text) {
  const values = new Map();
  for (const [, key, literal] of text.matchAll(settings)) {
    const name = key.toLowerCase().replace(/[_-]/g, '');
    if (!sensitivity.test(name) && !limits.test(name)) continue;
    if (!values.has(name)) values.set(name, []);
    values.get(name).push(literal);
  }
  return values;
}

function different(left, right) {
  return left.length !== right.length || left.some((value, i) => value !== right[i]);
}

export function choiceDeltas(before, after, path) {
  if (typeof before !== 'string' || typeof after !== 'string' || !before || !after || before === after) return [];
  const a = before.slice(0, 128 * 1024), b = after.slice(0, 128 * 1024);
  const signals = new Map();
  const add = (id, label) => signals.set(id, { id, label });
  function compare(id, label, re, project = m => m[0].toLowerCase()) {
    const extract = text => Array.from(text.matchAll(re), project);
    const left = extract(a), right = extract(b);
    if (left.length && right.length && different(left, right)) add(id, label);
  }

  if (/\.(?:md|txt|mdx|rst)$/i.test(path)) {
    for (const rule of prose) compare(...rule);
    compare('audience', '读者或服务对象发生变化',
      /(?:^|\n)[ \t]*(?:受众|读者|面向人群|audience|readers?)[ \t]*[:：]([^\r\n]{1,160})/gi,
      m => m[1].trim().toLowerCase());
  }
  if (/\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|toml|py)$/i.test(path)) {
    const next = assignments(b);
    for (const [key, old] of assignments(a)) {
      if (!next.has(key) || !different(old, next.get(key))) continue;
      if (sensitivity.test(key)) add('access', '访问范围或功能开关发生变化');
      else add('limit', '容量、次数或时间限制发生变化');
    }
  }
  if (/\.sql$/i.test(path)) {
    compare('aggregation', '汇总函数发生变化', /\b(avg|sum|count|min|max|median)\s*\(/gi,
      m => m[1].toLowerCase());
    compare('filter', '筛选条件或边界发生变化',
      /\b(\w+)\s*(>=|<=|<>|!=|=|>|<)\s*(-?\d+(?:\.\d+)?|'[^'\r\n]{0,80}')/g,
      m => m[1].toLowerCase() + m[2] + m[3]);
  }
  if (/\.py$/i.test(path)) {
    compare('missing-data', '缺失数据的处理方式发生变化', /\.(dropna|fillna|interpolate)\s*\(/g, m => m[1]);
  }
  return [...signals.values()];
}
