// Human-issued DSH slash command for the anchor preview and the paired
// file-revert + session-fork operation. Commands are invoked by DSH UI/CLI
// adapters for an exact live agent, not by the model as a tool call.
import { SAFE_MESSAGES } from '../../core/messages.js';
import { activeGrant } from '../../core/delegations.js';
import { readLedger } from '../../core/ledger.js';
import { previewDshBranch } from './anchors.js';
import { adoptDshBranch, executeDshBranch, validateDshAnchorInHost } from './branch-action.js';

export const DSH_COMMAND_NAME = 'agent-beat';

function usage() {
  return [
    'agent-beat DSH 分支命令（只影响当前项目/当前源会话）：',
    '/agent-beat preview <decisionId>',
    `/agent-beat branch <decisionId> confirm  # 回退文件并 fork 当前 DSH 会话`,
    '/agent-beat branch <decisionId> adopt <childSessionId>  # 认领结果不确定的子会话',
    '/agent-beat tree [scopeId]  # 只读查看决策树与当前自动模式状态',
    '/agent-beat help',
  ].join('\n');
}

function errorText(error, decisionId) {
  const code = typeof error?.code === 'string' && error.code ? error.code : 'UNEXPECTED';
  const message = SAFE_MESSAGES[code] ?? error?.message ?? '操作失败';
  let text = `agent-beat 未执行 [${code}]：${message}`;
  if (code === 'DSH_BRANCH_FORK_FAILED' && decisionId) {
    text += `\n文件回退已提交。请在源会话重新输入 /agent-beat branch ${decisionId} confirm 仅重试会话分叉；` +
      `若已看到新建的子会话，可用 /agent-beat branch ${decisionId} adopt <childSessionId> 绑定。`;
  } else if (code === 'DSH_BRANCH_AMBIGUOUS' && decisionId) {
    text += `\n请检查 DSH 会话列表，然后用 /agent-beat branch ${decisionId} adopt <childSessionId> 绑定已创建的子会话。`;
  }
  return text;
}

function lineForPreview(preview, validation) {
  const anchor = preview.anchor;
  const lines = [
    `agent-beat 只读预览 · 决定 ${preview.decisionId} · 账本版本 ${preview.revision}`,
    `锚点：会话 ${anchor.sessionId} · 事件序号 ${anchor.eventSeq}（${anchor.eventType}，包含边界）`,
    anchor.artifactId === null ? '锚点来源：创建锚点（尚无写入产物）' : `锚点来源：写入产物 ${anchor.artifactId}`,
    `将撤回 ${preview.branch.decisions.length} 条决定、处理 ${preview.branch.files.length} 个文件、` +
      `回退 ${preview.branch.facts.length} 条事实；新 fork 决定 ${preview.branch.forkDecisionId}`,
  ];
  if (validation?.ok) lines.push('宿主校验：会话仍存在，锚点事件仍匹配当前 tool/call。');
  else if (validation?.error) {
    lines.push(`宿主校验未通过 [${validation.error.code}]：${validation.error.message}`);
  } else lines.push('宿主校验未执行。');
  lines.push(`确认并执行：/agent-beat branch ${preview.decisionId} confirm`);
  return lines.join('\n');
}

function chosenText(decision) {
  const chosen = decision.chosen;
  if (!chosen) return '未选择';
  if (chosen.optionId) {
    const option = decision.options?.find(item => item.id === chosen.optionId);
    return option?.label ?? chosen.optionId;
  }
  if (chosen.customText) return `自定义：${String(chosen.customText).slice(0, 80)}`;
  return '保持现状';
}

function treeText(ledger, scopeId) {
  const decisions = ledger.decisions ?? [];
  const byParent = new Map();
  const ids = new Set(decisions.map(decision => decision.id));
  for (const decision of decisions) {
    const parent = decision.forkedFrom && ids.has(decision.forkedFrom) ? decision.forkedFrom : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(decision);
  }
  const lines = [`agent-beat 决策树 · 账本 revision ${ledger.revision} · scope ${scopeId}`];
  const visited = new Set();
  const walk = (decision, depth) => {
    if (visited.has(decision.id)) return;
    visited.add(decision.id);
    const indent = '  '.repeat(depth);
    const source = decision.resolvedBy ? ` · ${decision.resolvedBy}` : '';
    lines.push(`${indent}${depth ? '└─ ' : ''}${decision.id} [${decision.status}] ${decision.title} — ${chosenText(decision)}${source}`);
    for (const child of byParent.get(decision.id) ?? []) walk(child, depth + 1);
  };
  for (const root of byParent.get(null) ?? []) walk(root, 0);
  if (!decisions.length) lines.push('（当前项目还没有决定）');

  const grant = activeGrant(ledger, scopeId);
  const latest = (ledger.delegations ?? []).filter(item => item.scopeId === scopeId).at(-1);
  if (grant) {
    lines.push(
      `自动模式：开启 · ${grant.id} · ${grant.kind} · ${grant.paths.join(', ')} · ${grant.entity}.${grant.key}` +
      ` · 剩余 ${grant.remaining} 次 · 到期 ${grant.expiresAt}`,
    );
  } else if (latest) {
    lines.push(`自动模式：未开启（最近授权 ${latest.id} 已撤销、过期或用尽）。授权只能从独立本地终端或已认证面板授予。`);
  } else {
    lines.push('自动模式：未开启。授权只能从独立本地终端或已认证面板授予；DSH 内的模型工具不能自行授权。');
  }
  lines.push('查看实时面板或授予有限自动选择：使用本机 agent-beat CLI / panel；/agent-beat branch <id> 可预览分支。');
  return lines.join('\n');
}

async function previewWithHostCheck(ctx, root, agent, id) {
  const preview = await previewDshBranch(root, { id });
  let validation = null;
  try {
    validation = { ok: true, value: await validateDshAnchorInHost(ctx, preview.anchor, { root, agent }) };
  } catch (error) {
    validation = { ok: false, error: {
      code: typeof error?.code === 'string' ? error.code : 'UNEXPECTED',
      message: SAFE_MESSAGES[error?.code] ?? error?.message ?? '校验失败',
    } };
  }
  return { preview, validation };
}

export async function handleDshCommand(ctx, projectForAgent, invocation, options = {}) {
  const parts = String(invocation?.rawInput ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts[0] === 'help') return { kind: 'success', text: usage() };
  if (parts[0] === 'tree') {
    if (parts.length > 2) return { kind: 'error', text: usage() };
    const project = projectForAgent(invocation.agent);
    if (!project?.root) {
      return { kind: 'error', text: 'agent-beat: 当前 DSH 会话目录没有初始化项目账本。' };
    }
    try {
      const ledger = await readLedger(project.root);
      return { kind: 'success', text: treeText(ledger, parts[1] ?? options.scopeId ?? 'default') };
    } catch (error) {
      return { kind: 'error', text: errorText(error) };
    }
  }
  if (parts[0] !== 'preview' && parts[0] !== 'branch') {
    return { kind: 'error', text: usage() };
  }
  const id = parts[1];
  if (!id) return { kind: 'error', text: usage() };
  const project = projectForAgent(invocation.agent);
  if (!project?.root) {
    return { kind: 'error', text: 'agent-beat: 当前 DSH 会话目录没有初始化项目账本。' };
  }
  try {
    if (parts[0] === 'preview') {
      if (parts.length !== 2) return { kind: 'error', text: usage() };
      const { preview, validation } = await previewWithHostCheck(ctx, project.root, invocation.agent, id);
      return { kind: 'success', text: lineForPreview(preview, validation) };
    }
    const action = parts[2];
    if (!action) {
      const { preview, validation } = await previewWithHostCheck(ctx, project.root, invocation.agent, id);
      return { kind: 'success', text: lineForPreview(preview, validation) +
        '\n以上只是预览；未确认前不会改文件或创建 DSH 分支。' };
    }
    if (action === 'confirm') {
      if (parts.length !== 3) return { kind: 'error', text: usage() };
      const result = await executeDshBranch(ctx, {
        root: project.root, decisionId: id, agent: invocation.agent,
      });
      return {
        kind: 'success',
        text: `agent-beat 已回退并创建 DSH 分支。\n` +
          `原决定 ${result.decisionId} 已撤回；新决定 ${result.forkDecisionId} 等待人工选择。\n` +
          `子会话 ${result.childSessionId} 已加入源会话的 workspace（若可用）。\n` +
          `可以在新会话继续，或先运行 agent-beat show --id ${result.forkDecisionId} / dsh-branch。`,
      };
    }
    if (action === 'adopt') {
      const childId = parts[3];
      if (parts.length !== 4 || !childId) return { kind: 'error', text: usage() };
      const result = await adoptDshBranch(ctx, {
        root: project.root, decisionId: id, childSessionId: childId, agent: invocation.agent,
      });
      return {
        kind: 'success',
        text: `agent-beat 已认领 DSH 子会话 ${result.childSessionId}，并记录为决定 ${result.decisionId} 的分支结果。`,
      };
    }
    return { kind: 'error', text: usage() };
  } catch (error) {
    return { kind: 'error', text: errorText(error, id) };
  }
}

/**
 * Register the command on a DSH command service (a Cordis service object with
 * `register`). Returns the registration disposer when one is available.
 */
export function registerDshBranchCommand(commands, { ctx, projectForAgent, scopeId = 'default' }) {
  if (!commands || typeof commands.register !== 'function') return undefined;
  return commands.register({
    name: DSH_COMMAND_NAME,
    description: 'agent-beat：预览或执行当前源会话的决策分支（回退文件 + fork 会话）',
    input: { hint: 'preview <id> | branch <id> confirm | branch <id> adopt <childSessionId>', attachments: false },
    handler: invocation => handleDshCommand(ctx, projectForAgent, invocation, { scopeId }),
  });
}

export { errorText, lineForPreview, usage };
