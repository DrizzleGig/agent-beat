import { createInterface } from 'node:readline/promises';
import { fail } from '../core/errors.js';
import { reviewRevert } from '../core/rollback.js';
import { fileEffect } from '../core/work.js';
import { quote } from './review.js';

const origins = { policy: '自动采用', human: '人工决定', legacy: '历史记录' };

export function renderTree({ revision, path, nodes }) {
  const lines = [`决策树 · 版本 ${revision}` + (path ? ` · 文件 ${quote(path)}` : '')];
  const children = new Map();
  const ids = new Set(nodes.map(n => n.id));
  for (const n of nodes) {
    const parent = n.forkedFrom ?? n.dependsOn.at(-1);
    const key = ids.has(parent) ? parent : null;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(n);
  }
  const visited = new Set();
  function visit(parent, prefix) {
    const group = children.get(parent) ?? [];
    for (const [i, node] of group.entries()) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const last = i === group.length - 1;
      const indent = prefix + (last ? '   ' : '│  ');
      const route = node.forkedFrom ? `改选自 ${node.forkedFrom} · ` : '';
      const status = node.status === 'superseded' ? '已撤回，保留原路线' : node.status;
      lines.push(prefix + (last ? '└─ ' : '├─ ') + (node.match ? '● ' : '') +
        `${node.id}  ${route}${quote(node.title)}  [${status}]`);
      if (node.dependsOn.length) lines.push(indent + `依赖 ${node.dependsOn.join('、')}`);
      for (const o of node.options) {
        const used = node.selected === o.id;
        lines.push(indent + `${used ? '✓' : '·'} ${quote(o.id)} ${quote(o.label)}` +
          (o.recommended ? '  推荐' : '') + (used ? '  ' + origins[node.resolvedBy] : ''));
      }
      if (!node.selected && node.answer) lines.push(indent + `✓ 用户自定 ${quote(node.answer)}`);
      if (node.paths.length) lines.push(indent + `${node.artifactStatus ?? '目标'}  ${quote(node.paths)}`);
      visit(node.id, indent);
    }
  }
  visit(null, '');
  if (!nodes.length) lines.push('没有匹配的决策。');
  return lines.join('\n');
}

export function effectText(file) {
  const labels = { remove: '删除本次新建文件', unchanged: '保留', permissions: '仅恢复文件权限', restore: '恢复原始字节' };
  return labels[fileEffect(file)];
}

function describe(image) {
  return image.existed ? `${image.size} 字节 ${image.hash.slice(0, 12)}` : '不存在';
}

export function renderPlan(root, plan) {
  const lines = [
    `回退预览 · ${quote(root)} · ${plan.projectId} · 版本 ${plan.revision}`,
    plan.impact.summary,
    '按以下顺序撤回，原选择和回执保留在历史中。',
  ];
  for (const d of plan.decisions) {
    lines.push(`  ${d.id} ${quote(d.title)} · ${origins[d.resolvedBy]} ${quote(d.choice)}`);
  }
  for (const f of plan.files) {
    const action = effectText(f);
    lines.push(`  ${action} ${quote(f.path)}  ${describe(f.from)} → ${describe(f.to)}`);
  }
  for (const f of plan.facts) {
    lines.push(`  事实 ${quote(f.entity)}/${quote(f.key)}  ${quote(f.from)} → ${f.toId ? quote(f.to) : '撤销'}`);
  }
  for (const o of plan.obligations) lines.push(`  撤回待办 ${o.id} ${quote(o.text)}`);
  if (plan.git) lines.push(`  Git 暂存区摘要 ${plan.git.indexHash.slice(0, 12)}，不改暂存区`);
  if (plan.fork) lines.push(`  从 ${plan.id} 建立新提案 ${plan.forkId}，等待人工改选`);
  lines.push(`计划摘要 ${plan.planHash}`, '本次只处理上述本地文件和账本。原对话与外部操作保持不变。');
  return lines.join('\n');
}

export async function revertInTerminal(root, input) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    fail('INTERACTIVE_REQUIRED', '执行回退需要在独立终端确认。去掉 --apply 可只读预览');
  }
  return reviewRevert(root, input, async plan => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const controller = new AbortController();
    rl.once('SIGINT', () => controller.abort());
    rl.once('close', () => controller.abort());
    try {
      const phrase = `revert ${plan.id}`;
      const prompt = renderPlan(root, plan) + `\n将按预览更改工作区。输入 ${phrase} 确认，其他输入取消 > `;
      return (await rl.question(prompt, { signal: controller.signal })).trim() === phrase;
    } catch (error) {
      if (error.name === 'AbortError' || error.code === 'ERR_USE_AFTER_CLOSE') return false;
      throw error;
    } finally {
      rl.close();
    }
  });
}
