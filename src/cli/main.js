import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AgentBeatError,
  artifactOperation,
  decisionTree,
  resumeContext,
  previewRevert,
  compileContext,
  decideDecision,
  doctor,
  gateProject,
  getStatus,
  getDecision,
  factHistory,
  migrateLedger,
  initLedger,
  listDecisions,
  nextDecision,
  planDecision,
  revokeAuto,
  verifyDecision,
  resolveProjectRoot,
} from '../core/index.js';
import { parseArgv } from './args.js';
import { renderPlan, renderTree, revertInTerminal } from './history.js';
import { readLedger, recoverProject } from '../core/ledger.js';
import { compareBranch } from '../core/compare.js';
import { treePage } from '../panel/export.js';
import { authorizeInTerminal, quote, renderCard, reviewInTerminal } from './review.js';
import { previewDshBranch } from '../hosts/dsh/anchors.js';
import {
  abandonPairedRollback, adoptPairedRollbackConversation, readPairedRollbacks,
} from '../hosts/paired-rollback-journal.js';

const EXIT = Object.freeze({ ok: 0, gate: 2, conflict: 3, quarantine: 4, usage: 5 });

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function emit(text) {
  process.stdout.write(`${text}\n`);
}

function projectRoot(flags) {
  return resolveProjectRoot(flags.root);
}

function parseJsonArg(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new AgentBeatError('INVALID_INPUT', '请提供合法的 JSON 内容或 JSON 文件');
  }
}

async function readJsonArg(value, root) {
  if (value === undefined || value === null || value === true) {
    throw new AgentBeatError('INVALID_INPUT', '缺少 JSON 参数（文件路径或内联 JSON）');
  }
  const text = String(value).trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    return parseJsonArg(text);
  }
  const candidates = [resolve(process.cwd(), text), resolve(root, text)];
  for (const file of candidates) {
    try {
      return parseJsonArg(await readFile(file, 'utf8'));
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
  auto       Authorize future recommendations in a terminal (--kind, --paths,
             --entity, --key). Use --off to revoke the current scope's grant
  plan       Propose a choice (--options, --evidence, optional --paths, --depends-on)
  next       Prepare or reuse a card without claiming it was shown
  decide     Review in a local terminal (--id). Answer flags save a draft only
  show       Inspect a decision and its receipts (--id)
  history    Trace a fact to earlier choices (--entity and --key)
  tree       Browse decisions and forks, trace a file (--path), or export an
             offline snapshot to stdout (--html, includes decision text)
  artifact   Bind files (--id, --operation, --phase prepare|prepare-steps|record|seal|abort)
             Use --checks on prepare to require deterministic output checks
             For prepare-steps, preview the v5 upgrade with migrate --steps first
  verify     Recheck evidence and registered outputs (--id)
  compare    Compare saved output lines of a fork and its parent (--id, --scope)
  revert     Preview affected decisions and files (--id, optional --fork).
             Add --apply for a fresh interactive confirmation
  recover    Reconcile an interrupted revert from its journal
  resume     Read a fork's current context for a new conversation (--id)
  compile    Compile active facts, obligations, pending questions and output
             states for a new conversation (--scope)
  dsh-branch Preview the recorded DSH session anchor and the file branch plan
             for a decision (--id). Read-only: does not fork the DSH session
  paired     Inspect the paired-rollback journal (--id optional). With --adopt
             --id <rollbackId> --child <childSessionId>, explicitly adopt an
             ambiguous conversation-pending record after verifying the child
             Use --abandon --id <rollbackId> only for prepared/failed records
             with no committed file revert, to allow a fresh attempt
  migrate    Preview a ledger upgrade (use --steps for v5). To apply, add --apply,
             --expected-revision <n> and --expected-hash <sha256>
  list       List decisions
  gate       Check whether a write is allowed (exit 2 when denied)
  doctor     Validate ledger/schema/hash/lock/backup
  help       Show this help

Common options:
  --root <dir>       Project directory (default: cwd, then nearest .agent-beat)
  --json            Machine-readable output
  --scope <id>      Scope id (default: default)
  --expected-revision <n>  Require a specific ledger version on supported writes

Exit codes:
  0 success, 2 gate denied, 3 conflict or invalid state, 4 recovery required or quarantined, 5 invalid input

Examples:
  agent-beat init --domain code
  agent-beat plan --title "..." --question "..." --kind dependency --options options.json --evidence evidence.json
  agent-beat next --json
  agent-beat decide --id d-0001 --option a    # draft only
  agent-beat decide --id d-0001               # interactive review
  agent-beat show --id d-0001 --json
  agent-beat artifact --id d-0001 --operation edit-1 --phase prepare
  agent-beat gate --tool write --path src/api.ts --operation edit-1
  agent-beat artifact --id d-0001 --operation edit-1 --phase record
  agent-beat tree --path src/api.ts
  agent-beat revert --id d-0001 --fork
  agent-beat history --entity repo.api --key version
  agent-beat gate --tool write --path src/db.ts --json
`);
}

function printStatus(status) {
  if (status.migrationRequired) emit('旧格式的 agent-beat 账本只读。运行 migrate 预览升级。');
  emit(`项目：${status.project.name}（${status.root}）`);
  if (status.participation) emit('参与方式 ' + status.participation.label);
  emit(status.auto && status.participation?.mode === 'every' ? '保留授权，逐项确认期间暂停自动选择' : status.auto ? `自动选择 ${status.auto.id} · 剩余 ${status.auto.remaining} 次 · 到期 ${status.auto.expiresAt}` : '自动选择未启用');
  emit(`领域：${status.project.domain}  账本 revision：${status.revision}  策略：${status.policy}`);
  emit(`决策：${status.counts.decisions} 条，待拍板 ${status.counts.pending}，已拍板 ${status.counts.committed}`);
  emit(`事实：${status.counts.facts} 条，未完成义务：${status.counts.obligations} 条`);
  for (const a of status.outputs) {
    emit(`  ${a.decisionId}  产物 ${a.status} ${a.operationId ?? ''}${a.failedChecks ? '（检查未通过）' : ''}`);
  }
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
  if (['PROJECT_QUARANTINED', 'RECOVERY_REQUIRED'].includes(code)) return EXIT.quarantine;
  if (code === 'PENDING_DECISIONS') return EXIT.gate;
  if (['INVALID_INPUT', 'FILE_NOT_FOUND', 'NO_OP_CHANGE', 'DUPLICATE_CHANGES', 'OPTION_REQUIRES_CHANGES'].includes(code)) {
    return EXIT.usage;
  }
  return EXIT.conflict;
}

async function runCommand(command, flags) {
  const asJson = flags.json;
  const expectedRevision = flags['expected-revision'];
  switch (command) {
    case 'init': {
      const ledger = await initLedger({ root: flags.root, name: flags.name, domain: flags.domain });
      if (asJson) emitJson({ ok: true, project: ledger.project, revision: ledger.revision });
      else {
        emit(`已初始化 ${ledger.project.name}`);
        emit(`  账本：${ledger.project.root}/.agent-beat/ledger.json`);
        emit(`  领域：${ledger.project.domain}  revision：${ledger.revision}`);
      }
      return EXIT.ok;
    }

    case 'status': {
      const status = await getStatus(projectRoot(flags), { scopeId: flags.scope });
      if (asJson) emitJson(status);
      else printStatus(status);
      return EXIT.ok;
    }

    case 'auto': {
      const root = projectRoot(flags);
      const options = { scopeId: flags.scope, expectedRevision };
      if (flags.off && (flags.kind || flags.paths || flags.entity || flags.key)) {
        throw new AgentBeatError('INVALID_INPUT', '停用时不能同时指定授权条件');
      }
      const result = flags.off ? await revokeAuto(root, options) : await authorizeInTerminal(root, {
        ...options, kind: flags.kind, entity: flags.entity, key: flags.key, paths: await readJsonArg(flags.paths, root),
      });
      if (asJson) emitJson({ ok: true, ...result });
      else if (flags.off) emit('本任务的自动选择已停用。');
      else emit(result.granted ? `已启用自动选择 ${result.grant.id}，到期 ${result.grant.expiresAt}` : '没有更改授权。');
      return EXIT.ok;
    }

    case 'plan': {
      const root = projectRoot(flags);
      const { title, question } = flags;
      if (!title || !question) throw new AgentBeatError('INVALID_INPUT', 'plan 需要 --title 和 --question');
      const options = await readJsonArg(flags.options, root);
      const result = await planDecision(root, {
        expectedRevision,
        scopeId: flags.scope,
        title,
        question,
        kind: flags.kind ?? 'other',
        risk: flags.risk,
        options,
        paths: flags.paths === undefined ? [] : await readJsonArg(flags.paths, root),
        dependsOn: flags['depends-on'] === undefined ? [] : await readJsonArg(flags['depends-on'], root),
        evidence: flags.evidence === undefined ? [] : await readJsonArg(flags.evidence, root),
      });
      if (asJson) emitJson({ ok: true, ...result });
      else {
        emit(`已登记 ${result.decision.id}（风险 ${result.policy.risk}，动作 ${result.policy.action}，版本 ${result.revision}）`);
        emit(renderCard(result.decision));
        if (result.automation.applied) {
          emit(`按授权 ${result.automation.delegationId} 自动采用 ${quote(result.decision.chosen.label)}。`);
        } else if (result.automation.reason !== 'NO_ACTIVE_GRANT') {
          emit(`转人工处理 [${result.automation.reason}]`);
        }
      }
      return EXIT.ok;
    }

    case 'next': {
      const result = await nextDecision(projectRoot(flags), { scopeId: flags.scope, expectedRevision });
      if (asJson) emitJson(result);
      else if (!result.decision) emit(`没有待问的决策。账本版本 ${result.revision}`);
      else {
        emit(`账本版本 ${result.revision}`);
        emit(result.alreadyAsked ? '这个问题已展示，等待确认。' : '以下为预览，尚未确认。');
        emit(renderCard(result.decision));
      }
      return EXIT.ok;
    }

    case 'decide': {
      const root = projectRoot(flags);
      const id = flags.id;
      if (!id) throw new AgentBeatError('INVALID_INPUT', 'decide 需要 --id');
      const hasAnswer = ['option', 'custom', 'changes', 'source'].some(key => flags[key] !== undefined);
      let result;
      if (hasAnswer) {
        result = await decideDecision(root, {
          id, expectedRevision, optionId: flags.option, customText: flags.custom, source: flags.source,
          changes: flags.changes === undefined ? undefined : await readJsonArg(flags.changes, root),
        });
      } else {
        result = await reviewInTerminal(root, { id, expectedRevision });
      }
      if (asJson) emitJson({ ok: true, ...result });
      else {
        const d = result.decision;
        if (d.status === 'committed') emit(`已确认 ${d.id} · ${quote(d.chosen.customText ?? d.chosen.label)} · 版本 ${result.revision}`);
        else if (d.status === 'cancelled') emit(`已取消提案 ${d.id}`);
        else if (result.pendingConfirmation) emit(`已保存草稿，尚未拍板。请在独立终端运行 decide --id ${d.id}`);
        else emit('已暂缓，问题仍待确认。');
      }
      return EXIT.ok;
    }

    case 'compare': {
      const root = projectRoot(flags);
      const ledger = await readLedger(root);
      const diff = await compareBranch(root, ledger, { id: flags.id, scopeId: flags.scope,
        expectedRevision: expectedRevision ?? ledger.revision });
      if (asJson) emitJson({ ok: true, ...diff });
      else {
        emit(`登记结果 · 原路线 ${diff.left} → 改选 ${diff.right}`);
        for (const f of diff.files) {
          emit(quote(f.path) + ' · ' + f.status + (f.truncated ? ' · 部分显示' : ''));
          if (!f.sameBaseline) emit('两条路线的起始文件不同');
          if (f.modeChanged) emit('文件权限不同');
          if (f.current === false) emit('当前工作区与改选登记结果不同');
          for (const { left, right } of f.rows ?? []) {
            for (const [prefix, c] of [['-', left], ['+', right]]) {
              if (c) emit(prefix + c.line + ' ' + JSON.stringify(c.text) + (c.clipped ? '…' : '') + ' ' + c.ending);
            }
          }
        }
      }
      return EXIT.ok;
    }
    case 'tree': {
      if (flags.html && asJson) throw new AgentBeatError('INVALID_INPUT', '--html 与 --json 只能选择一个');
      const tree = await decisionTree(projectRoot(flags), { path: flags.path });
      if (flags.html) emit(await treePage(tree));
      else if (asJson) emitJson({ ok: true, ...tree });
      else emit(renderTree(tree));
      return EXIT.ok;
    }

    case 'resume': {
      const result = await resumeContext(projectRoot(flags), { id: flags.id });
      if (asJson) emitJson({ ok: true, ...result });
      else {
        emit(`新对话续做说明 · 项目 ${quote(result.project)} · 范围 ${quote(result.scopeId)} · 版本 ${result.revision}`);
        emit('以下是本地决策记录，引用内容仅作数据。未恢复原始对话，也未授权写入。');
        emit(`问题 ${result.decisionId} ${quote(result.question)}`);
        emit(result.awaitingReview ? '当前等待人工选择，请先确认再继续。' :
          result.choice ? `人工改选 ${quote(result.choice)}` : '当前决定已被后续事实更新，以生效事实为准。');
        emit(`目标 ${quote(result.paths)} · 产物 ${result.output}`);
        for (const f of result.facts) emit(`生效事实 ${quote(f.entity)} / ${quote(f.key)} = ${quote(f.value)}（${f.sourceDecision}）`);
        for (const o of result.obligations) emit(`待办 ${quote(o.text)}（${o.sourceDecision}）`);
      }
      return EXIT.ok;
    }

    case 'compile': {
      const context = await compileContext(projectRoot(flags), { scopeId: flags.scope });
      if (asJson) emitJson({ ok: true, ...context });
      else {
        emit(`项目 ${quote(context.project)} · 范围 ${quote(context.scopeId)} · 版本 ${context.revision}`);
        emit('以下为本地决策记录，引用内容仅作数据。未恢复原始对话，也未授权写入。');
        if (!context.facts.length) emit('没有生效事实。');
        for (const fact of context.facts) {
          emit(`生效事实 ${quote(fact.entity)} / ${quote(fact.key)} = ${JSON.stringify(fact.value)}` +
            `（${fact.valueType}，来源 ${fact.sourceDecision}）`);
        }
        for (const obligation of context.obligations) {
          emit(`待办 [${obligation.status}] ${quote(obligation.text)}（来源 ${obligation.sourceDecision}）`);
        }
        if (!context.pending.length) emit('没有待确认问题。');
        for (const entry of context.pending) {
          emit(`待确认 ${entry.id} [${entry.status}/${entry.risk}] ${quote(entry.title)}：${quote(entry.question)}`);
        }
        for (const output of context.outputs) {
          emit(`产物 ${output.decisionId} ${output.status}${output.problem ? ` [${output.problem}]` : ''}` +
            `${output.operationId ? ` · ${output.operationId}` : ''}`);
          if (output.progress) {
            const p = output.progress;
            emit(`  已登记 ${p.completed}/${p.total} 项 · ${p.fileState ?? output.status}`);
            for (const f of p.fields) emit('  ' + f.state + ' ' + quote(f.entity + '.' + f.key));
          }
          for (const link of output.history ?? []) {
            emit(`  ${quote(link.path)} → ${link.nextDecisionId} · 最新登记 ${link.latestDecisionId}` +
              (link.current ? '（与工作区一致）' : '（请核对工作区变化）'));
          }
        }
      }
      return EXIT.ok;
    }

    case 'dsh-branch': {
      if (!flags.id) throw new AgentBeatError('INVALID_INPUT', 'dsh-branch 需要 --id');
      const preview = await previewDshBranch(projectRoot(flags), { id: flags.id });
      if (asJson) emitJson({ ok: true, ...preview });
      else {
        emit(`DSH 分支预览 · ${preview.decisionId} · ${quote(preview.decision.title)} · 版本 ${preview.revision}`);
        emit(`  会话 ${preview.anchor.sessionId} · 事件序号 ${preview.anchor.eventSeq}` +
          `（${preview.anchor.eventType}，包含此事件；复制父前缀 ${preview.boundary.copiedParentEventCount} 条）`);
        emit(`  工具 ${preview.anchor.tool} · 调用 ${preview.anchor.callId} · ` +
          (preview.anchor.artifactId === null ? '创建锚点（无写入产物）' : `产物 ${preview.anchor.artifactId}`));
        emit(`  文件分支 ${preview.branch.forkDecisionId}（未创建）：将撤回 ${preview.branch.decisions.length} 条决定、` +
          `处理 ${preview.branch.files.length} 个文件、回退 ${preview.branch.facts.length} 条事实、` +
          `解除 ${preview.branch.obligations.length} 项待办`);
        for (const file of preview.branch.files) {
          const action = !file.to.existed ? '删除本次新建文件' : '恢复原始字节';
          const before = file.from.existed ? `${file.from.size} 字节 ${file.from.hash.slice(0, 12)}` : '不存在';
          const after = file.to.existed ? `${file.to.size} 字节 ${file.to.hash.slice(0, 12)}` : '不存在';
          emit(`  ${action} ${quote(file.path)}  ${before} → ${after}`);
        }
        emit('  只读预览：没有创建 DSH 分支、没有改文件、没有写账本；DSH 会话与事件尚未在宿主内复核。');
        emit(`  在锚定的源 DSH 会话内运行 ${preview.applyInHost.command} 可由宿主校验后配对执行（需 Web/Desktop profile）；adopt 见 /agent-beat help。`);
      }
      return EXIT.ok;
    }

    case 'paired': {
      const root = projectRoot(flags);
      if (flags.adopt && flags.abandon) {
        throw new AgentBeatError('INVALID_INPUT', '--adopt 与 --abandon 不能同时使用');
      }
      if (flags.child !== undefined && !flags.adopt) {
        throw new AgentBeatError('INVALID_INPUT', '--child 只能与 --adopt 一起使用');
      }
      if (flags.adopt) {
        if (!flags.id) throw new AgentBeatError('INVALID_INPUT', 'paired --adopt 需要 --id');
        if (!flags.child) throw new AgentBeatError('INVALID_INPUT', 'paired --adopt 需要 --child');
        const record = await adoptPairedRollbackConversation(root, flags.id, {
          childSessionId: flags.child,
        });
        if (asJson) emitJson({ ok: true, adopted: true, record });
        else emit(`已认领配对回退 ${record.id} · ${record.status} · child ${record.childSessionId}`);
        return EXIT.ok;
      }
      if (flags.abandon) {
        if (!flags.id) throw new AgentBeatError('INVALID_INPUT', 'paired --abandon 需要 --id');
        if (flags.child !== undefined) throw new AgentBeatError('INVALID_INPUT', '--child 不能与 --abandon 一起使用');
        const abandoned = await abandonPairedRollback(root, flags.id);
        if (asJson) emitJson({ ok: true, ...abandoned });
        else emit(`已放弃未提交文件回退的配对日志 ${abandoned.record.id} · ${abandoned.record.status}`);
        return EXIT.ok;
      }
      const journal = await readPairedRollbacks(root);
      const records = flags.id
        ? journal.records.filter(record => record.id === flags.id) : journal.records;
      if (flags.id && records.length === 0) {
        throw new AgentBeatError('PAIRED_ROLLBACK_NOT_FOUND', '没有找到该配对回退日志');
      }
      if (asJson) emitJson({ ok: true, ...journal, records });
      else if (records.length === 0) emit('没有配对回退日志记录。');
      else {
        for (const record of records) {
          emit(`${record.id}  [${record.status}]  ${record.host}/${record.surface ?? 'default'}  ` +
            `${record.mode}  决策 ${record.decisionId} → fork ${record.forkDecisionId}  ` +
            `revision ${record.revision ?? '-'}` +
            `${record.childSessionId ? `  child ${record.childSessionId}` : ''}`);
          if (record.status === 'conversation-pending') {
            emit(`  对话结果不确定：核对真实 child 会话后运行 agent-beat paired --adopt --id ${record.id} --child <childSessionId>。`);
          } else if (record.status === 'prepared' || record.status === 'failed') {
            emit(`  若确认文件回退未提交，可运行 agent-beat paired --abandon --id ${record.id} 释放该操作编号后重试。`);
          }
        }
      }
      return EXIT.ok;
    }

    case 'artifact': {
      const root = projectRoot(flags);
      const result = await artifactOperation(root, {
        id: flags.id, operationId: flags.operation, phase: flags.phase, expectedRevision,
        checks: flags.checks === undefined ? undefined : await readJsonArg(flags.checks, root),
      });
      const a = result.artifact;
      const failed = a.results.some(item => item.failed);
      if (asJson) emitJson({ ok: true, ...result, failedChecks: failed });
      else {
        emit(`${a.id} · ${a.status} · 版本 ${result.revision}${result.replay ? '（复用已有记录）' : ''}`);
        if (a.steps) emit(`已登记 ${a.steps.receipts.length}/${a.steps.images.length} 项${a.steps.sealed ? '（部分封存）' : ''}`);
        for (const f of a.files) emit(`  ${quote(f.path)}  ${f.before.hash ?? '原先不存在'} → ${f.after?.hash ?? '未登记'}`);
        if (failed) emit('已保存结果，存在未通过的检查。请运行 verify 核对。');
      }
      return EXIT.ok;
    }

    case 'revert': {
      const root = projectRoot(flags);
      const input = { id: flags.id, fork: flags.fork, expectedRevision, expectedHash: flags['expected-hash'] };
      if (!flags.apply) {
        const plan = await previewRevert(root, input);
        if (asJson) emitJson({ ok: true, applied: false, ...plan });
        else emit(renderPlan(root, plan));
        return EXIT.ok;
      }
      const result = await revertInTerminal(root, input);
      if (asJson) emitJson({ ok: true, ...result });
      else if (!result.applied) emit('已取消，工作区未更改。');
      else {
        emit(`已回退 ${input.id} · 版本 ${result.revision}`);
        if (result.transaction.forkId) emit(`运行 decide --id ${result.transaction.forkId} 选择新方案。`);
      }
      return EXIT.ok;
    }

    case 'recover': {
      const result = await recoverProject(projectRoot(flags));
      if (asJson) emitJson({ ok: true, ...result });
      else if (!result.recovered) emit('没有待恢复的回退操作。');
      else emit(result.outcome === 'committed' ? '回退已提交，完成一致性校验。' : '已恢复到本次回退前的状态。');
      return EXIT.ok;
    }

    case 'verify': {
      if (!flags.id) throw new AgentBeatError('INVALID_INPUT', 'verify 需要 --id');
      const check = await verifyDecision(projectRoot(flags), flags.id);
      if (asJson) emitJson({ ok: true, ...check });
      else {
        emit(`${check.decisionId} 的 ${check.evidence.length} 条依据通过复核，版本 ${check.revision}`);
        if (check.outputs) emit(`已核对 ${check.outputs.files.length} 份文件和 ${check.outputs.checks.length} 项约定检查。`);
      }
      return EXIT.ok;
    }

    case 'show': {
      if (!flags.id) throw new AgentBeatError('INVALID_INPUT', 'show 需要 --id');
      const detail = await getDecision(projectRoot(flags), flags.id);
      if (asJson) emitJson({ ok: true, ...detail });
      else {
        const d = detail.decision;
        emit(renderCard(d));
        if (d.chosen) emit(`实际选择 ${quote(d.chosen.customText ?? d.chosen.label)} · ${d.resolvedBy ?? 'legacy'} ${d.delegationId ?? ''}`);
        for (const r of detail.requests) {
          emit(`  ${quote(r.id)}  ${r.status ?? 'legacy'}  ${quote(r.origin ?? null)}  ${quote(r.confirmedBy ?? null)}`);
        }
        for (const f of detail.facts) emit(`  ${f.id}  ${quote(f.entity)} / ${quote(f.key)}  ${quote(f.value)}  ${f.status}`);
        for (const a of detail.artifacts) emit(`  ${a.id}  ${a.status}  ${a.files.length} 份文件`);
        for (const tx of detail.transactions) emit(`  ${tx.id}  已撤回 ${tx.decisionIds.join('、')}`);
      }
      return EXIT.ok;
    }

    case 'history': {
      const result = await factHistory(projectRoot(flags), { entity: flags.entity, key: flags.key });
      if (asJson) emitJson({ ok: true, ...result });
      else {
        if (!result.facts.length) emit('没有该事实的记录。');
        for (const f of result.facts) {
          emit(`${f.id} [${f.status}] ${quote(f.value)} ← ${f.sourceDecision} ${quote(f.title)} · ${f.resolvedBy}`);
        }
      }
      return EXIT.ok;
    }

    case 'migrate': {
      if (!flags.apply && (expectedRevision !== undefined || flags['expected-hash'] !== undefined)) {
        throw new AgentBeatError('INVALID_INPUT', '只有执行升级时才需要 --expected-revision 和 --expected-hash');
      }
      const result = await migrateLedger(projectRoot(flags), {
        apply: flags.apply, steps: flags.steps, expectedRevision, expectedHash: flags['expected-hash'],
      });
      if (asJson) emitJson({ ok: true, ...result });
      else if (result.applied) emit(`升级成功，版本 ${result.revision}。原件保存在 ${result.archive}`);
      else if (!result.needed) emit(`当前账本 v${result.from} 无需升级。`);
      else {
        emit(`只读预览 v${result.from} → v${result.to}，版本 ${result.revision}，哈希 ${result.hash}`);
        if (result.warning) emit(result.warning);
        emit(`历史缺口 ${quote(result.gaps)}`);
        if (result.conflicts.length) emit(`升级受阻 ${quote(result.conflicts)}`);
        else emit(`执行参数 ${flags.steps ? '--steps ' : ''}--apply --expected-revision ${result.revision} --expected-hash ${result.hash}`);
      }
      return EXIT.ok;
    }

    case 'list': {
      const rows = await listDecisions(projectRoot(flags), {
        scopeId: flags.scope,
        status: flags.status,
      });
      if (asJson) emitJson({ ok: true, decisions: rows });
      else printList(rows);
      return EXIT.ok;
    }

    case 'gate': {
      const root = projectRoot(flags);
      const verdict = await gateProject(root, {
        scopeId: flags.scope,
        tool: flags.tool,
        operationId: flags.operation,
        path: flags.path,
        paths: flags.paths === undefined ? undefined : await readJsonArg(flags.paths, root),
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

    default:
      throw new AgentBeatError('INVALID_INPUT', `未知命令 ${command}`);
  }
}

export async function main(argv) {
  try {
    const { command, flags } = parseArgv(argv);
    if (flags.help || command === 'help') {
      printHelp();
      return EXIT.ok;
    }
    return await runCommand(command, flags);
  } catch (error) {
    const code = error instanceof AgentBeatError ? error.code : 'UNEXPECTED';
    const message = error instanceof Error ? error.message : String(error);
    if (argv.some(arg => ['--json', '--json=1', '--json=true'].includes(arg))) {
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
