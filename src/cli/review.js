import { createInterface } from 'node:readline/promises';
import { authorizeAuto } from '../core/delegations.js';
import { fail } from '../core/errors.js';
import { reviewDecision } from '../core/requests.js';
import { changeObligation } from '../core/obligations.js';

export async function reviewTask(root, task, input) {
  const name = { done: '完成', reopen: '重新打开', waive: '免除' };
  if (!Object.hasOwn(name, input.action) || (input.action === 'waive') !== Boolean(input.reason)) {
    fail('INVALID_INPUT', '请选择 done、reopen 或 waive。仅 waive 需要 --reason');
  }
  if (!process.stdin.isTTY || !process.stderr.isTTY) fail('INTERACTIVE_REQUIRED', '修改待办需要在独立终端确认');
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  try {
    const message = name[input.action] + ' ' + quote(task.id) + ' · ' + quote(task.text) +
      (input.reason ? ' · ' + quote(input.reason) : '') + '，输入 yes 确认 > ';
    if (await rl.question(message) !== 'yes') return { applied: false };
    return changeObligation(root, { ...input, id: task.id, decisionId: task.sourceDecision }, 'local-terminal');
  } finally { rl.close(); }
}

// Quote free text and scalar values. Keep terminal control codes and bidi
// overrides from changing how a proposed change is displayed.
export function quote(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function diffLines(changes) {
  return changes.map(c => `    ${quote(c.entity)} / ${quote(c.key)}   ${quote(c.from)} → ${quote(c.to)}` +
    (c.evidenceId ? `  依据 ${quote(c.evidenceId)}` : ''));
}

export function renderCard(d) {
  const lines = [
    `${quote(d.id)} · ${quote(d.title)} · 范围 ${quote(d.scopeId)}`,
    `${quote(d.question)}  [${d.kind} / ${d.risk} / ${d.action} / ${d.status}]`,
  ];
  for (const [i, option] of d.options.entries()) {
    const tags = [option.recommended && '推荐', option.statusQuo && '维持现状'].filter(Boolean);
    lines.push(`  ${i + 1}. [${quote(option.id)}] ${quote(option.label)}  ${tags.join(' · ')}`, `    ${quote(option.action)}`);
    if (option.recommendationReason) lines.push(`    推荐依据 ${quote(option.recommendationReason)}`);
    if (option.noChangeReason) lines.push(`    保持原因 ${quote(option.noChangeReason)}`);
    for (const [field, label] of [
      ['costs', '代价'], ['outcomes', '结果'], ['informationGain', '能验证'], ['risks', '风险'], ['obligations', '待办'],
    ]) {
      if (option[field]?.length) lines.push(`    ${label} ${quote(option[field])}`);
    }
    lines.push(...diffLines(option.changes));
  }
  if (d.paths?.length) lines.push(`  目标文件 ${quote(d.paths)}`);
  if (d.dependsOn?.length) lines.push(`  依赖的决定 ${quote(d.dependsOn)}`);
  if (d.forkedFrom) lines.push(`  从 ${quote(d.forkedFrom)} 重新选择，原路线保留`);
  if (d.evidence.length) lines.push(`  提案依据 ${quote(d.evidence)}`);
  if (d.draft) {
    const draft = d.draft;
    const heading = d.status === 'answered' ? '待确认草稿' : '当时的草稿';
    lines.push(`  ${heading}（${draft.origin}） ${draft.optionId ? '选项 ' + quote(draft.optionId) : quote(draft.customText)}`);
    if (draft.changes?.length) lines.push(`    差分来源 ${draft.changesOrigin}`, ...diffLines(draft.changes));
    else if (!draft.optionId && d.status === 'answered') lines.push(`    缺少结构化差分。用 decide --id ${d.id} --changes <file> 补充后再确认。`);
  }
  return lines.join('\n');
}

async function promptChoice({ decision, revision }) {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const controller = new AbortController();
  rl.once('SIGINT', () => controller.abort());
  rl.once('close', () => controller.abort());
  const ask = question => rl.question(question, { signal: controller.signal });
  const defer = { type: 'defer' };
  try {
    const hasDraft = decision.draft?.optionId || decision.draft?.changes.length;
    const menu = `版本 ${revision} · 输入序号 1–${decision.options.length}${hasDraft ? '，D 采用草稿' : ''}，C 自定，X 取消提案，回车稍后处理 > `;
    const key = (await ask(menu)).trim().toLowerCase();
    if (!key) return defer;
    let answer;
    let summary;
    if (key === 'c') {
      const customText = await ask('输入自定原文（仅保存，补齐差分后另行确认） > ');
      if (!customText.trim()) return defer;
      answer = { type: 'custom', customText };
      summary = `保存原文 ${quote(customText)}`;
    } else if (key === 'x') {
      answer = { type: 'cancel' };
      summary = '取消提案并解除此问题的等待状态，不采用任何选项';
    } else if (key === 'd' && hasDraft) {
      answer = { type: 'draft' };
      summary = `采用上方草稿及其差分 ${quote(decision.draft.optionId ?? decision.draft.customText)}`;
    } else {
      const option = /^[1-4]$/.test(key) && decision.options[Number(key) - 1];
      if (!option) fail('INVALID_INPUT', '未识别选择，问题仍待处理');
      answer = { type: 'option', optionId: option.id };
      summary = `采用 ${quote(option.id)} ${quote(option.label)}`;
    }
    const confirmed = (await ask(`${summary}。输入 yes 确认，其他输入暂缓 > `)).trim();
    return confirmed === 'yes' ? answer : defer;
  } catch (error) {
    if (error.name === 'AbortError' || error.code === 'ERR_USE_AFTER_CLOSE') return defer;
    throw error;
  } finally {
    rl.close();
  }
}

export async function reviewInTerminal(root, input) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    fail('INTERACTIVE_REQUIRED', '人工确认需要独立交互终端。传参或管道不能拍板');
  }
  return reviewDecision(root, input, {
    async present({ decision, request }) {
      const card = [
        `项目 ${quote(request.context.projectName)} · ${quote(request.projectId)} · ${quote(root)}`,
        `请求 ${request.id} · 到期 ${request.expiresAt}（UTC）`,
        renderCard(decision),
        '仅记录决定，不执行外部操作。请自行核对依据。',
      ].join('\n');
      await new Promise((resolve, reject) => {
        process.stderr.write(card + '\n', error => error ? reject(error) : resolve());
      });
    },
    choose: promptChoice,
  });
}

export async function authorizeInTerminal(root, input) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    fail('INTERACTIVE_REQUIRED', '启用自动选择需要在本地交互终端确认');
  }
  return authorizeAuto(root, input, async scope => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const controller = new AbortController();
    rl.once('SIGINT', () => controller.abort());
    rl.once('close', () => controller.abort());
    try {
      const prompt = [
        '自动选择授权（将替换本任务上一次授权）',
        `项目 ${quote(root)} · ${quote(scope.projectId)} · 任务范围 ${quote(scope.scopeId)}`,
        `仅限 ${scope.kind}，文件 ${quote(scope.paths)}`,
        `只允许改变 ${quote(scope.entity)} / ${quote(scope.key)}，或维持现状。`,
        `仅处理今后 ${scope.durationMinutes} 分钟内最多 ${scope.maxChoices} 个有明确推荐依据的普通决定。`,
        '只记录选择，不授权修改文件。输入 auto 确认，其他输入返回 > ',
      ].join('\n');
      return (await rl.question(prompt, { signal: controller.signal })).trim() === 'auto';
    } catch (error) {
      if (error.name === 'AbortError') return false;
      throw error;
    } finally {
      rl.close();
    }
  });
}
