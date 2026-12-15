// Shared CLI output, exit-code mapping and human-readable formatters.
export const EXIT = Object.freeze({ ok: 0, gate: 2, conflict: 3, quarantine: 4, usage: 5 });

export function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function emit(text) {
  process.stdout.write(`${text}\n`);
}

export function printHelp() {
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
  artifact   Bind files (--id, --operation, --phase prepare|record|abort)
             Use --checks on prepare to require deterministic output checks
  verify     Recheck evidence and registered outputs (--id)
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
  migrate    Preview an agent-beat v1/v2 upgrade. To apply, add --apply,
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

export function printStatus(status) {
  if (status.migrationRequired) emit('旧格式的 agent-beat 账本只读。运行 migrate 预览升级。');
  emit(`项目：${status.project.name}（${status.root}）`);
  emit(status.auto ? `自动选择 ${status.auto.id} · 剩余 ${status.auto.remaining} 次 · 到期 ${status.auto.expiresAt}` : '自动选择未启用');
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

export function printList(rows) {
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

export function printDoctor(result) {
  for (const check of result.checks) {
    emit(`${check.ok ? 'OK  ' : 'FAIL'}  ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
  }
  emit(result.ok ? 'doctor: OK' : 'doctor: FAILED');
}

export function errorExitCode(code) {
  if (['PROJECT_QUARANTINED', 'RECOVERY_REQUIRED'].includes(code)) return EXIT.quarantine;
  if (code === 'PENDING_DECISIONS') return EXIT.gate;
  if (['INVALID_INPUT', 'FILE_NOT_FOUND', 'NO_OP_CHANGE', 'DUPLICATE_CHANGES', 'OPTION_REQUIRES_CHANGES'].includes(code)) {
    return EXIT.usage;
  }
  return EXIT.conflict;
}
