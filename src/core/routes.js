// Reconstruct branch membership from the same dependency closure used for
// rollback. Later unrelated decisions and already retired side branches drop out.
import { fileKey, hasOutputs } from './artifacts.js';
import { fail } from './errors.js';
import { affectedDecisions } from './graph.js';
import { currentImage, readBlob } from './snapshots.js';
import { sameImage } from './timeline.js';
import { describeLines, lineContent, lineTrace, mapLines, textLines, unmapped } from './line-map.js';

function rightRoute(ledger, child) {
  if (child.status === 'committed') {
    return { active: true, revision: ledger.revision, ids: affectedDecisions(ledger, child.id).reverse() };
  }
  if (child.status !== 'superseded') fail('DECISION_CLOSED', '请先完成改选，再对照整条路线');
  const retired = new Map(ledger.transactions.map(tx => [tx.id, tx.revision]));
  const revision = retired.get(child.revertedBy) - 1;
  // A later rollback can start *above* this fork. Restrict its membership
  // to the selected fork and its descendants at the last live revision.
  // Preserve every node so fact predecessors still have an owner. Only
  // membership in the live graph changes for this read-only projection.
  const decisions = ledger.decisions.map(d => {
    const live = d.commitRevision && d.commitRevision <= revision &&
      (!d.revertedBy || retired.get(d.revertedBy) > revision);
    return { ...d, status: live ? 'committed' : 'superseded' };
  });
  return { active: false, revision, ids: affectedDecisions({ ...ledger, decisions }, child.id).reverse() };
}

function collect(ids, decisions, artifacts, scopeId) {
  const files = new Map(), warnings = [];
  for (const id of ids) {
    const decision = decisions.get(id);
    if (decision?.scopeId !== scopeId) fail('SCOPE_MISMATCH', '路线涉及其他范围，无法在当前范围展示整组结果');
    if (!hasOutputs(decision)) continue;
    const a = artifacts.get(id);
    const recorded = a && ['recorded', 'reverted'].includes(a.status);
    if (!recorded) warnings.push({ id, status: 'incomplete', message: '尚未登记完整文件' });
    if (a?.steps?.sealed) warnings.push({ id, status: 'sealed', message: '只封存了部分步骤' });
    if (a?.results.some(check => check.failed)) warnings.push({ id, status: 'failed', message: '登记时有检查未通过' });
    for (const [index, path] of decision.paths.entries()) {
      const key = fileKey(path);
      const chain = files.get(key) ?? { path, ids: [], images: [] };
      files.set(key, chain);
      chain.ids.push(id);
      if (!recorded) { chain.problem = 'incomplete'; continue; }
      // The ledger validator binds files to decision.paths in order.
      const file = a.files[index];
      if (!chain.images.length) chain.images.push(file.before);
      else if (!sameImage(chain.images.at(-1), file.before)) chain.problem ??= 'discontinuous';
      chain.images.push(file.after);
    }
  }
  return { files, warnings };
}

export function branchRoutes(ledger, child, fork, scopeId) {
  const leftIds = fork.decisionIds.toReversed();
  const right = rightRoute(ledger, child);
  const decisions = new Map(ledger.decisions.map(d => [d.id, d]));
  const artifacts = new Map(ledger.artifacts.filter(a => a.status !== 'aborted').map(a => [a.decisionId, a]));
  const left = collect(leftIds, decisions, artifacts, scopeId);
  const next = collect(right.ids, decisions, artifacts, scopeId);
  const keys = new Set([...left.files.keys(), ...next.files.keys()]);
  const route = {
    forkRevision: fork.revision, leftIds, rightIds: right.ids, rightRevision: right.revision,
    rightActive: right.active, warnings: [...left.warnings, ...next.warnings],
    totalFiles: keys.size, omittedFiles: Math.max(0, keys.size - 128),
  };
  const pairs = [...keys].slice(0, 128).map(key => ({ left: left.files.get(key), right: next.files.get(key) }));
  return { route, pairs };
}

function unavailable(file, status) {
  const mapping = unmapped(status);
  const reason = status === 'limit' ? '超出对照读取上限' : mapping.reason;
  return { ...file, status, reason, mapping };
}

// A path on one side only is compared against its own saved input. This is
// a reference, not a claim that the other route independently recorded it.
export async function routeFile(root, { left, right }, active, budget, difference) {
  const file = { path: right?.path ?? left.path, leftIds: left?.ids ?? [], rightIds: right?.ids ?? [] };
  if (left?.problem || right?.problem) return unavailable(file, left?.problem ?? right.problem);
  const a = left?.images ?? [right.images[0]];
  const b = right?.images ?? [left.images[0]];
  const prior = a.at(-1), current = b.at(-1);
  const shared = sameImage(a[0], b[0]);
  file.baseline = !left ? 'right-only' : !right ? 'left-only' : shared ? 'shared' : 'different';
  file.sameBaseline = left && right ? shared : null;
  file.presence = !prior.existed ? (current.existed ? 'added' : 'absent') : !current.existed ? 'removed' : 'both';
  file.leftMode = prior.mode;
  file.rightMode = current.mode;
  file.modeChanged = file.presence === 'both' && prior.mode !== current.mode;
  // Bound I/O before loading a chain. Check every original, intermediate
  // and final blob, including ones whose text would not appear in the diff.
  const images = [...a, ...b];
  const unique = new Map();
  for (const image of images) {
    const other = unique.get(image.hash);
    if (other && image.size !== other.size) return unavailable(file, 'corrupt');
    unique.set(image.hash, image);
  }
  let cost = 0;
  for (const image of unique.values()) cost += image.size;
  if (cost > budget.bytes) return unavailable(file, 'limit');
  budget.bytes -= cost;
  const content = new Map();
  try {
    for (const image of unique.values()) content.set(image.hash, await readBlob(root, image) ?? Buffer.alloc(0));
  } catch (error) {
    if (!error.code) throw error;
    return unavailable(file, error.code !== 'SNAPSHOT_CORRUPT' ? 'unavailable' : error.details?.missing ? 'missing' : 'corrupt');
  }
  if (active) {
    try {
      // Reject size changes before reading. Each live read is bounded by
      // a final snapshot already counted against the comparison budget.
      const actual = await currentImage(root, file.path, { expectedSize: current.size });
      file.current = sameImage(current, actual);
    } catch (error) {
      if (!error.code) throw error;
      file.current = false;
    }
  }
  const before = content.get(prior.hash), after = content.get(current.hash);
  const lines = new Map();
  const get = image => {
    if (!lines.has(image.hash)) lines.set(image.hash, textLines(content.get(image.hash)));
    return lines.get(image.hash);
  };
  if (file.presence === 'both' && before.equals(after)) file.status = 'identical';
  else if (!get(prior) || !get(current)) file.status = 'binary';
  else Object.assign(file, difference(get(prior), get(current), budget));
  // Trace the old endpoint back to the fork, then forward to the current
  // endpoint. Equal-looking lines reintroduced after a deletion have no link.
  let problem = !active ? 'historical' : !file.current ? 'drift' : !shared ? 'baseline' :
    !current.existed ? 'removed' : !left || !right ? 'untracked' : null;
  let mapping;
  if (!problem) {
    const path = [...a.toReversed(), ...b.slice(1)];
    for (let i = path.length - 2; i >= 0; i--) {
      const from = get(path[i]), to = get(path[i + 1]);
      if (!from || !to) { problem = 'binary'; break; }
      if (from.length > 2000 || to.length > 2000 || from.length + to.length > budget.lines) {
        problem = 'limit'; break;
      }
      budget.lines -= from.length + to.length;
      mapping = mapLines(from, to, mapping);
    }
    if (!problem) {
      const finalText = new Set(get(current).map(lineContent));
      // Identical endpoint text can have been introduced independently.
      mapping = mapping.map((value, i) => value === 'changed' && finalText.has(lineContent(get(prior)[i]))
        ? 'interrupted' : value);
    }
  }
  file.mapping = describeLines(problem ?? mapping, budget);
  if (problem === 'drift' && !right) file.mapping.reason = '工作区与回退恢复的参照不符';
  for (const range of file.mapping.ranges ?? []) range.trace = lineTrace(range, range);
  return file;
}

// All three local viewers use the same provenance and conflict wording.
export function describeRoute(route, files) {
  const totals = { added: 0, removed: 0, changed: 0, modeOnly: 0, identical: 0, unavailable: 0 };
  for (const f of files) {
    if (!['changed', 'identical', 'binary'].includes(f.status)) totals.unavailable++;
    else if (f.presence === 'added') totals.added++;
    else if (f.presence === 'removed') totals.removed++;
    else if (f.status !== 'identical') totals.changed++;
    else if (f.modeChanged) totals.modeOnly++;
    else totals.identical++;
  }
  route.totals = totals;
  route.summary = [
    '分叉修订 ' + route.forkRevision + ' · ' + (route.rightActive ? '改选路线仍生效' : '改选路线已撤回') +
      ' · 对照至修订 ' + route.rightRevision + ' · ' + route.totalFiles + ' 个文件',
    '新增 ' + totals.added + ' · 移除 ' + totals.removed + ' · 内容改变 ' + totals.changed +
      ' · 仅权限改变 ' + totals.modeOnly + ' · 相同 ' + totals.identical + ' · 无法对照 ' + totals.unavailable,
    '原路线　' + route.leftIds.join(' → '),
    '改选路线　' + route.rightIds.join(' → '),
    ...route.warnings.map(w => w.id + ' · ' + w.message),
  ];
  if (route.omittedFiles) route.summary.push('超过展示上限，另有 ' + route.omittedFiles + ' 个文件未展示');
  for (const f of files) {
    const notes = ['原路线 ' + (f.leftIds.at(-1) ?? '未登记') + ' · 改选 ' + (f.rightIds.at(-1) ?? '未登记')];
    if (f.baseline === 'shared') notes.push('两侧起始快照一致');
    if (f.baseline === 'left-only') notes.push('仅原路线登记，改选侧以回退恢复的原始快照作参照');
    if (f.baseline === 'right-only') notes.push('仅改选路线登记，原路线侧以改选首次写前快照作参照');
    if (f.presence === 'added') notes.push('相对参照新增文件');
    if (f.presence === 'removed') notes.push('相对参照移除文件');
    if (f.modeChanged) notes.push('文件权限不同 · ' + f.leftMode.toString(8) + ' → ' + f.rightMode.toString(8));
    if (f.reason) notes.push(f.reason);
    if (f.mapping.reason && !f.reason) notes.push('无法映射到当前行 · ' + f.mapping.reason);
    if (f.mapping.truncated) notes.push('仅显示部分行号映射');
    f.notes = notes;
  }
}
