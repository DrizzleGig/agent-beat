// Reproduce the two product codes from docs/decision-tree.md in isolation.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/main.js';
import { getDecision, initLedger, planDecision } from '../src/core/index.js';

// Content decisions describe the exact edit. Keep the expected reports
// independent of the grouping code so verify can catch a wrong result.
const before = '{"title":"用户原有的标题"}\r\n';
const options = [
  ['a', '按整数合并', [{ sku: '127', amount: 100 }], '相同数字值只保留一行', '前导零可能有业务意义'],
  ['b', '保留原始文本', [{ sku: '00127', amount: 40 }, { sku: '127', amount: 60 }], '不同原始编号分别统计', '需要确认上游编号格式一致'],
].map(([id, label, rows, outcome, risk]) => ({
  id, label, action: label, recommended: id === 'a',
  recommendationReason: id === 'a' ? '样例中所有编号都由数字组成' : null,
  outcomes: [outcome], risks: [risk], costs: ['重算汇总表'], informationGain: ['核对总量与行数'],
  changes: [{
    entity: 'sales', key: 'productId', from: before,
    to: JSON.stringify({ ...JSON.parse(before), rows, total: 100 }), evidenceId: 'orders',
  }],
}));

async function demo(root) {
  const run = async (...args) => {
    const code = await main([...args, '--root', root]);
    if (code) throw new Error(`${args[0]} 没有完成，演示已停止`);
  };
  const path = 'report.json';
  const paths = [path];
  const file = join(root, path);
  await initLedger({ root, name: '商品编号 · 临时项目' });
  await writeFile(file, before);
  const orders = [['00127', 40], ['127', 60]];
  await writeFile(join(root, 'orders.json'), JSON.stringify(orders));
  console.log('临时示例 · 编号 00127 售出 40 件，127 售出 60 件。它们是两种商品。');
  await run('auto', '--kind', 'content', '--paths', JSON.stringify(paths), '--entity', 'sales', '--key', 'productId');
  const { decision, automation } = await planDecision(root, {
    title: '商品编号的处理方式', question: '按数字合并还是保留原始编号？', kind: 'content', paths, options,
    evidence: [{ id: 'orders', kind: 'file', path: 'orders.json', quote: '00127' }],
  });
  if (!automation.applied) return;

  async function generate(id) {
    const { decision: d } = await getDecision(root, id);
    if (!d.chosen?.optionId) return;
    const numeric = d.chosen.optionId === 'a';
    const args = ['--id', id, '--operation', 'report-' + id];
    const checks = [{ id: 'total', kind: 'test', path, test: 'json-equals', keys: ['total'], expected: 100 }];
    await run('artifact', ...args, '--phase', 'prepare', '--checks', JSON.stringify(checks));
    await run('gate', '--operation', 'report-' + id, '--tool', 'write', '--path', path);
    const counts = new Map();
    for (const [sku, amount] of orders) {
      const key = numeric ? String(Number(sku)) : sku;
      counts.set(key, (counts.get(key) ?? 0) + amount);
    }
    const rows = [...counts].map(([sku, amount]) => ({ sku, amount }));
    const total = rows.reduce((sum, row) => sum + row.amount, 0);
    // This demo acts as the external writer between prepare and record.
    await writeFile(file, JSON.stringify({ ...JSON.parse(before), rows, total }));
    await run('artifact', ...args, '--phase', 'record');
    await run('verify', '--id', id);
    console.log(`本次结果 · ${rows.map(r => r.sku + ' 售出 ' + r.amount + ' 件').join('，')} · 总计 ${total} 件`);
    await run('tree', '--path', path);
  }

  await generate(decision.id);
  console.log('总量正确，但两个编号被合并。可以从这一步改选，或回车保留原路线。');
  await run('revert', '--id', decision.id, '--fork', '--apply');
  const forkId = (await getDecision(root, decision.id)).transactions[0]?.forkId;
  if (!forkId) return;
  if (await readFile(file, 'utf8') !== before) throw new Error('原始字节核对失败');
  console.log('已经恢复原始标题。选 2 并输入 yes 即可按原编号重算，选 C 可保存自定草稿。');
  await run('decide', '--id', forkId);
  await generate(forkId);
}

const root = await mkdtemp(join(tmpdir(), 'agent-beat-fork-'));
try {
  await demo(root);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
