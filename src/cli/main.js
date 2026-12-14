import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AgentBeatError,
  decideDecision,
  doctor,
  gateProject,
  getStatus,
  initLedger,
  listDecisions,
  nextDecision,
  planDecision,
  resolveProjectRoot,
} from '../core/index.js';
import { flagBool, flagString, parseArgv } from './args.js';

const EXIT = Object.freeze({ ok: 0, gate: 2, conflict: 3, unsupported: 4, usage: 5 });

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function emit(text) {
  process.stdout.write(`${text}\n`);
}

function projectRoot(flags) {
  const base = flagString(flags, 'root', null);
  return base ? resolveProjectRoot(resolve(base)) : resolveProjectRoot(process.cwd());
}

async function readJsonArg(value, root) {
  if (value === undefined || value === null || value === true) {
    throw new AgentBeatError('INVALID_INPUT', '缺少 JSON 参数（文件路径或内联 JSON）');
  }
  const text = String(value).trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    return JSON.parse(text);
  }
  const candidates = [resolve(process.cwd(), text), resolve(root, text)];
  for (const file of candidates) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  throw new AgentBeatError('FILE_NOT_FOUND', `找不到 JSON 文件：${text}`);
}

function printHelp() {
  emit(`agent-beat — human decision checkpoints for AI agents

Usage:
  agent-beat <command> [options]

Commands:
  init       Create .agent-beat/ledger.json
  status     Show revision, pending decisions, facts, obligations
  plan       Propose one decision (2–4 options)
  next       Mark the next proposed decision as asked and return its card
  decide     Commit a human choice (option or custom + changes)
  list       List decisions
  gate       Check whether a write is allowed (exit 2 when denied)
  doctor     Validate ledger/schema/hash/lock/backup
  help       Show this help

Common options:
  --root <dir>       Project directory (default: cwd, then nearest .agent-beat)
  --json            Machine-readable output
  --scope <id>      Scope id (default: default)

Examples:
  agent-beat init --domain code
  agent-beat plan --title "..." --question "..." --kind dependency --options options.json
  agent-beat next --json
  agent-beat decide --id d-0001 --option a
  agent-beat gate --tool write --path src/db.ts --json
`);
}

function printDecisionCard(decision) {
  emit(`${decision.id}  ${decision.title}`);
  emit(`  问题：${decision.question}`);
  emit(`  类型：${decision.kind}  风险：${decision.risk}  状态：${decision.status}`);
  for (const option of decision.options) {
    const flags = [option.recommended ? '推荐' : null, option.statusQuo ? '维持现状' : null]
      .filter(Boolean)
      .join(' · ');
    emit(`  [${option.id}] ${option.label}${flags ? `（${flags}）` : ''}`);
    emit(`      ${option.action}`);
    if (option.costs.length) emit(`      代价：${option.costs.join('；')}`);
    if (option.risks.length) emit(`      风险：${option.risks.join('；')}`);
  }
}

function printStatus(status) {
  emit(`项目：${status.project.name}（${status.root}）`);
  emit(`领域：${status.project.domain}  账本 revision：${status.revision}  策略：${status.policy}`);
  emit(`决策：${status.counts.decisions} 条，待拍板 ${status.counts.pending}，已拍板 ${status.counts.committed}`);
  emit(`事实：${status.counts.facts} 条，未完成义务：${status.counts.obligations} 条`);
  if (status.pending.length === 0) {
    emit('当前没有待拍板决策。');
    return;
  }
  emit('待拍板：');
  for (const item of status.pending) {
    emit(`  ${item.id}  ${item.title}  [${item.status}/${item.risk}]`);
  }
}

function printList(rows) {
  if (rows.length === 0) {
    emit('没有匹配的决策。');
    return;
  }
  for (const row of rows) {
    const chosen = row.chosen
      ? ` -> ${row.chosen.label ?? row.chosen.customText ?? row.chosen.optionId}`
      : '';
    emit(`${row.id}  [${row.status}]  ${row.title}${chosen}`);
  }
}

function printDoctor(result) {
  for (const check of result.checks) {
    emit(`${check.ok ? 'OK  ' : 'FAIL'}  ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
  }
  emit(result.ok ? 'doctor: OK' : 'doctor: FAILED');
}

function errorExitCode(code) {
  if (code === 'PENDING_DECISIONS') return EXIT.gate;
  if (code === 'LOCK_TIMEOUT' || code === 'REVISION_CONFLICT' || code === 'STALE_FACT') return EXIT.conflict;
  return EXIT.conflict;
}

async function runCommand(command, positional, flags) {
  const asJson = flagBool(flags, 'json', false);
  switch (command) {
    case 'init': {
      const root = flagString(flags, 'root', null)
        ? resolve(flagString(flags, 'root'))
        : process.cwd();
      const ledger = await initLedger({
        root,
        name: flagString(flags, 'name', null) ?? undefined,
        domain: flagString(flags, 'domain', 'code'),
      });
      if (asJson) emitJson({ ok: true, project: ledger.project, revision: ledger.revision });
      else {
        emit(`已初始化 ${ledger.project.name}`);
        emit(`  账本：${ledger.project.root}/.agent-beat/ledger.json`);
        emit(`  领域：${ledger.project.domain}  revision：${ledger.revision}`);
      }
      return EXIT.ok;
    }

    case 'status': {
      const status = await getStatus(projectRoot(flags), { scopeId: flagString(flags, 'scope', 'default') });
      if (asJson) emitJson(status);
      else printStatus(status);
      return EXIT.ok;
    }

    case 'plan': {
      const root = projectRoot(flags);
      const title = flagString(flags, 'title', null);
      const question = flagString(flags, 'question', null);
      if (!title || !question) throw new AgentBeatError('INVALID_INPUT', 'plan 需要 --title 和 --question');
      const options = await readJsonArg(flags.options, root);
      const result = await planDecision(root, {
        scopeId: flagString(flags, 'scope', 'default'),
        title,
        question,
        kind: flagString(flags, 'kind', 'other'),
        risk: flagString(flags, 'risk', null),
        options,
      });
      if (asJson) emitJson({ ok: true, ...result });
      else {
        emit(`已登记 ${result.decision.id}（风险 ${result.policy.risk}，动作 ${result.policy.action}）`);
        printDecisionCard(result.decision);
      }
      return EXIT.ok;
    }

    case 'next': {
      const result = await nextDecision(projectRoot(flags), { scopeId: flagString(flags, 'scope', 'default') });
      if (asJson) emitJson(result);
      else if (!result.decision) emit('没有待问的决策。');
      else {
        emit(result.alreadyAsked ? '这个决策已经问过，等待作者回答：' : '下一个决策：');
        printDecisionCard(result.decision);
      }
      return EXIT.ok;
    }

    case 'decide': {
      const root = projectRoot(flags);
      const id = flagString(flags, 'id', null);
      if (!id) throw new AgentBeatError('INVALID_INPUT', 'decide 需要 --id');
      const changes = flags.changes === undefined ? null : await readJsonArg(flags.changes, root);
      const result = await decideDecision(root, {
        id,
        optionId: flagString(flags, 'option', null),
        customText: flagString(flags, 'custom', null),
        changes,
        source: flagString(flags, 'source', 'author'),
        confirmRelayed: flagBool(flags, 'confirm-relayed', false),
        chosenSource: flagString(flags, 'chosen-source', null),
        host: flagString(flags, 'host', 'cli'),
        reason: flagString(flags, 'reason', null),
      });
      if (asJson) emitJson({ ok: true, ...result });
      else {
        emit(`已拍板 ${result.decision.id}`);
        emit(`  选择：${result.decision.chosen.label ?? result.decision.chosen.customText}`);
        emit(`  请求凭据：${result.request.id}（${result.request.origin}）`);
      }
      return EXIT.ok;
    }

    case 'list': {
      const rows = await listDecisions(projectRoot(flags), {
        scopeId: flagString(flags, 'scope', null),
        status: flagString(flags, 'status', null),
      });
      if (asJson) emitJson({ ok: true, decisions: rows });
      else printList(rows);
      return EXIT.ok;
    }

    case 'gate': {
      const verdict = await gateProject(projectRoot(flags), {
        scopeId: flagString(flags, 'scope', 'default'),
        tool: flagString(flags, 'tool', null),
        path: flagString(flags, 'path', null),
      });
      if (asJson) emitJson(verdict);
      else {
        emit(verdict.allowed ? 'gate: allowed' : `gate: denied [${verdict.code}] ${verdict.message}`);
      }
      return verdict.allowed ? EXIT.ok : EXIT.gate;
    }

    case 'doctor': {
      const result = await doctor(projectRoot(flags));
      if (asJson) emitJson(result);
      else printDoctor(result);
      return result.ok ? EXIT.ok : EXIT.conflict;
    }

    case 'help':
    default:
      printHelp();
      return command === 'help' || command === undefined ? EXIT.ok : EXIT.usage;
  }
}

export async function main(argv) {
  const parsed = parseArgv(argv);
  const { command, positional, flags } = parsed;
  if (flagBool(flags, 'help', false) || command === 'help' || !command) {
    printHelp();
    return EXIT.ok;
  }
  try {
    return await runCommand(command, positional, flags);
  } catch (error) {
    const code = error instanceof AgentBeatError ? error.code : 'UNEXPECTED';
    const message = error instanceof Error ? error.message : String(error);
    if (flagBool(flags, 'json', false)) {
      emitJson({
        ok: false,
        error: {
          code,
          message,
          details: error instanceof AgentBeatError ? error.details ?? null : null,
        },
      });
    } else {
      process.stderr.write(`[${code}] ${message}\n`);
    }
    return errorExitCode(code);
  }
}
