// Keep these mappings separate from the edit verifier. Text alignment is
// evidence about surviving lines, never permission to write or revert.
export const lineContent = line => line.replace(/\r?\n$/, '');

export function textLines(bytes) {
  const text = bytes.toString('utf8');
  if (!bytes.equals(Buffer.from(text)) || text.includes('\0')) return null;
  const lines = [];
  for (let pos = 0; pos < text.length && lines.length <= 2000;) {
    const end = text.indexOf('\n', pos);
    const next = end < 0 ? text.length : end + 1;
    lines.push(text.slice(pos, next));
    pos = next;
  }
  // The extra entry signals the limit. Never align a truncated prefix.
  return lines;
}

function positions(lines) {
  const unique = new Map();
  for (let i = 0; i < lines.length; i++) {
    const text = lineContent(lines[i]);
    unique.set(text, unique.has(text) ? 0 : i + 1);
  }
  return unique;
}

// Positive entries are one-based destination lines. Strings are reasons for
// uncertainty. An unchanged line must be unique on both sides and must not
// cross any other unique match. Compose only through verified intermediates.
export function mapLines(before, after, continuation) {
  const from = positions(before), to = positions(after);
  const matches = before.map(line => {
    const text = lineContent(line);
    if (!to.has(text)) return 'changed';
    return from.get(text) && to.get(text) ? to.get(text) : 'repeated';
  });
  let max = 0;
  const mapped = matches.map(target => {
    if (typeof target === 'string') return target;
    if (target < max) return 'reordered';
    max = target;
    return continuation ? continuation[target - 1] : target;
  });
  let min = Infinity;
  for (let i = matches.length - 1; i >= 0; i--) {
    const target = matches[i];
    if (typeof target === 'string') continue;
    if (target > min) mapped[i] = 'reordered';
    min = Math.min(min, target);
  }
  return mapped;
}

const reasons = {
  changed: '原行已修改或移除', repeated: '存在重复行，无法唯一对应', reordered: '行序改变，无法确认归属',
  split: '原行在当前版本中不连续', drift: '工作区与最新登记不符', baseline: '两侧起点不同',
  historical: '改选路线已撤回', binary: '无法按 UTF-8 文本定位', limit: '超出行号追溯上限',
  snapshot: '无法核验中间快照', incomplete: '路线尚未完整登记', discontinuous: '登记版本不连续',
  missing: '缺少登记快照', corrupt: '快照校验失败', unavailable: '无法读取快照',
  unlocated: '原始差分无法唯一定位', interrupted: '该行未在共同起点及中间版本中连续保留',
  removed: '改选路线没有该文件', untracked: '另一侧未登记这个路径，缺少独立的共同起点',
};

export function unmapped(status) {
  return { status, reason: reasons[status] };
}

function spanText({ startLine, endLine }) {
  return '第 ' + (startLine === endLine ? startLine : startLine + '–' + endLine) + ' 行';
}

export function lineTrace(source, target) {
  return '旧版' + spanText(source) + ' → ' +
    (target.status === 'mapped' ? '当前' + spanText(target.current ?? target) : target.reason);
}

export function mapSpan(mapping, { startLine, endLine }) {
  if (typeof mapping === 'string') return unmapped(mapping);
  const start = mapping[startLine - 1];
  for (let i = startLine; i <= endLine; i++) {
    const target = mapping[i - 1];
    if (typeof target !== 'number') return unmapped(target ?? 'snapshot');
    if (target !== start + i - startLine) return unmapped('split');
  }
  return { status: 'mapped', startLine: start, endLine: start + endLine - startLine };
}

// Consecutive historical lines with the same outcome share a display row.
export function describeLines(mapping, budget) {
  if (typeof mapping === 'string') return unmapped(mapping);
  const ranges = [];
  for (let i = 0; i < mapping.length; i++) {
    const target = mapping[i], last = ranges.at(-1);
    if (last && (typeof target === 'number' ? last.current?.endLine === target - 1 : last.status === target)) {
      last.endLine++;
      if (last.current) last.current.endLine++;
      continue;
    }
    if (!budget.ranges) return { status: 'partial', ranges, truncated: true };
    budget.ranges--;
    const detail = typeof target === 'number'
      ? { status: 'mapped', current: { startLine: target, endLine: target } } : unmapped(target);
    ranges.push({ startLine: i + 1, endLine: i + 1, ...detail });
  }
  return { status: 'available', ranges };
}
