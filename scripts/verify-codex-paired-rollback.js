// Optional real Codex CLI + paired/journal end-to-end trial.
// Creates a real Codex CLI session in an isolated CODEX_HOME next to a real
// agent-beat file revert fixture, then executes executePairedRollbackCli:
// core reviewRevert -> conversation-pending -> real `codex exec fork` ->
// completed with the parsed child thread id. Mock Responses API only; no
// real account/model. Required environment: CODEX_BIN.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedger } from '../src/core/index.js';
import { parseCodexCliForkOutput } from '../src/hosts/cli-fork-adapters.js';
import {
  adoptPairedRollbackConversation, getPairedRollback, readPairedRollbacks,
  resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import { executePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';
import { verifyCodexSessionFile } from '../src/hosts/session-evidence.js';
import { original, pair } from './fixture.js';

const CODEX_BIN = process.env.CODEX_BIN;
const MODEL = process.env.CODEX_TEST_MODEL ?? 'gpt-6.3-astra';
const FIRST_TOKEN = 'agent-beat-paired-codex-first-token';
const SECOND_TOKEN = 'agent-beat-paired-codex-second-token';
const CRASH_HELPER = fileURLToPath(new URL('./verify-paired-crash-child.js', import.meta.url));
if (!CODEX_BIN) {
  process.stderr.write('Set CODEX_BIN to the native Codex executable for this optional paired trial.\n');
  process.exit(2);
}
const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const event of events) {
    res.write(`event: ${event.type}\n`);
    if (Object.keys(event).length > 1) res.write(`data: ${JSON.stringify(event)}\n`);
    res.write('\n');
  }
  res.end();
};
const created = id => ({ type: 'response.created', response: { id } });
const completed = id => ({ type: 'response.completed', response: { id, usage: {
  input_tokens: 0, input_tokens_details: null, output_tokens: 0,
  output_tokens_details: null, total_tokens: 0,
} } });
const message = text => ({ type: 'response.output_item.done', item: {
  type: 'message', role: 'assistant', id: 'msg_mock', content: [{ type: 'output_text', text }],
} });

function runCodex(command, args, { cwd, env }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); rejectRun(new Error('Codex paired trial timed out')); }, 180000);
    child.on('error', error => { clearTimeout(timer); rejectRun(error); });
    child.on('exit', status => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
  });
}
async function listFiles(dir, out = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await listFiles(full, out);
    else if (entry.isFile()) out.push({ path: relative(dir, full).replaceAll('\\', '/'), full });
  }
  return out;
}

async function main() {
  if (!existsSync(resolve(CODEX_BIN))) throw new Error('CODEX_BIN does not exist');
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-codex-paired-'));
  const codexHome = join(base, 'codexhome');
  const home = join(base, 'home');
  await mkdir(codexHome, { recursive: true });
  await mkdir(home, { recursive: true });
  const cleanups = [];
  const t = { after(fn) { cleanups.push(fn); } };
  let server;
  try {
    const { root, id } = await pair(t);
    const requests = [];
    server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
          return;
        }
        if (req.method === 'POST' && path.endsWith('/responses')) {
          let body = null;
          try { body = raw ? JSON.parse(raw) : null; } catch {}
          const inputText = JSON.stringify(body?.input ?? body?.messages ?? body ?? '');
          const firstSeen = inputText.includes(FIRST_TOKEN);
          const secondSeen = inputText.includes(SECOND_TOKEN);
          requests.push({ firstSeen, secondSeen, inputItems: Array.isArray(body?.input) ? body.input.length : null });
          sse(res, [created('resp_codex_paired'), message(secondSeen ? 'PAIRED_CODEX_SECOND_ACK' : 'PAIRED_CODEX_FIRST_ACK'), completed('resp_codex_paired')]);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      } catch (error) {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(error?.stack ?? error));
      }
    });
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const port = server.address().port;
    await writeFile(join(codexHome, 'config.toml'), [
      `model = "${MODEL}"`, 'model_provider = "codex-paired-mock"', '',
      '[model_providers.codex-paired-mock]', 'name = "Codex Paired Mock"',
      `base_url = "http://127.0.0.1:${port}/v1"`, 'env_key = "AGENT_BEAT_CODEX_MOCK_KEY"',
      'wire_api = "responses"', 'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    const env = {
      ...process.env, CODEX_HOME: codexHome, HOME: home, USERPROFILE: home,
      AGENT_BEAT_CODEX_MOCK_KEY: 'agent-beat-test-key',
    };
    for (const key of ['CODEX_MANAGED_BY_NPM', 'OPENAI_API_KEY']) delete env[key];

    const first = await runCodex(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '--json', '-m', MODEL,
      '--dangerously-bypass-approvals-and-sandbox', FIRST_TOKEN,
    ], { cwd: root, env });
    if (first.status !== 0) throw new Error(`first codex run failed: ${first.stderr.slice(-500)}`);
    const sourceThreadId = parseCodexCliForkOutput(first.stdout).childSessionId;
    const sessionsBefore = (await listFiles(join(codexHome, 'sessions'))).filter(file => file.path.endsWith('.jsonl'));
    const sourceFile = sessionsBefore.find(file => file.path.includes(sourceThreadId));
    const sourceBefore = sourceFile ? await readFile(sourceFile.full) : null;
    const ledgerBefore = await readLedger(root);

    const session = {
      id: sourceThreadId, host: 'codex-cli', cwd: root,
      messages: [
        { id: 'm1', role: 'user', text: FIRST_TOKEN },
        { id: 'm2', role: 'assistant', text: 'PAIRED_CODEX_FIRST_ACK' },
        { id: 'm3', role: 'user', text: SECOND_TOKEN },
      ],
    };
    let confirmPlan = null;
    const result = await executePairedRollbackCli(root, {
      host: 'codex-cli', decisionId: id, session, atMessageId: 'm3',
      prompt: SECOND_TOKEN, executable: CODEX_BIN, cwd: root, env, model: MODEL,
      confirm: async plan => { confirmPlan = plan; return true; },
    });
    const ledgerAfter = await readLedger(root);
    const record = result.rollbackId ? await getPairedRollback(root, result.rollbackId) : null;
    const sessionsAfter = await listFiles(join(codexHome, 'sessions'));
    const sourceAfter = sourceFile ? await readFile(sourceFile.full).catch(() => null) : null;
    const childThreadId = result.conversation?.childSessionId ?? null;
    const forkFile = childThreadId
      ? sessionsAfter.find(file => file.path.endsWith('.jsonl') && file.path.includes(childThreadId)) : null;
    let forkMeta = null;
    if (forkFile) {
      try { forkMeta = JSON.parse((await readFile(forkFile.full, 'utf8')).split(/\r?\n/)[0]); } catch {}
    }
    let childEvidence = null;
    try {
      childEvidence = await verifyCodexSessionFile({
        codexHome, sessionId: childThreadId, parentSessionId: sourceThreadId,
      });
    } catch {}
    const checks = {
      firstCliExited: first.status === 0,
      sourceThreadKnown: typeof sourceThreadId === 'string' && sourceThreadId.length > 0,
      confirmationSawForkLatest: confirmPlan?.conversation?.mode === 'fork-latest',
      pairedResultOk: result.ok === true,
      pairedApplied: result.applied === true && result.fileApplied === true,
      completedJournal: result.journalStatus === 'completed' && record?.status === 'completed',
      childIdParsed: typeof childThreadId === 'string' && childThreadId !== sourceThreadId,
      journalChildMatches: record?.childSessionId === childThreadId,
      notAdopted: record?.adopted === false,
      sourceSessionUnchanged: sourceBefore !== null && sourceAfter !== null && Buffer.compare(sourceBefore, sourceAfter) === 0,
      forkFileLinksToSource: forkMeta?.payload?.forked_from_id === sourceThreadId &&
        Number.isInteger(forkMeta?.payload?.forked_from_ordinal_exclusive),
      childSessionEvidence: childEvidence?.ok === true,
      secondRequestCarriesBothTurns: requests.some(r => r.firstSeen && r.secondSeen),
      ledgerRevisionAdvanced: ledgerAfter.revision > ledgerBefore.revision,
      fileWasRevertedToOriginal: Buffer.compare(await readFile(join(root, '接口.txt')), original) === 0,
    };
    // Second isolated fixture: real `codex exec fork` succeeds, but the
    // runner reports a lost result. Only the captured host child id can adopt.
    const secondPair = await pair(t);
    const first2 = await runCodex(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '--json', '-m', MODEL,
      '--dangerously-bypass-approvals-and-sandbox', FIRST_TOKEN,
    ], { cwd: secondPair.root, env });
    if (first2.status !== 0) throw new Error(`second codex source run failed: ${first2.stderr.slice(-500)}`);
    const sourceThreadId2 = parseCodexCliForkOutput(first2.stdout).childSessionId;
    const sourceFile2 = (await listFiles(join(codexHome, 'sessions')))
      .find(file => file.path.endsWith('.jsonl') && file.path.includes(sourceThreadId2));
    const sourceBefore2 = sourceFile2 ? await readFile(sourceFile2.full) : null;
    let captured = null;
    const lostResult = await executePairedRollbackCli(secondPair.root, {
      host: 'codex-cli', decisionId: secondPair.id, atMessageId: 'm3',
      session: {
        id: sourceThreadId2, host: 'codex-cli', cwd: secondPair.root,
        messages: [
          { id: 'm1', role: 'user', text: FIRST_TOKEN },
          { id: 'm2', role: 'assistant', text: 'PAIRED_CODEX_FIRST_ACK' },
          { id: 'm3', role: 'user', text: SECOND_TOKEN },
        ],
      },
      prompt: SECOND_TOKEN, executable: CODEX_BIN, cwd: secondPair.root, env, model: MODEL,
      confirm: async () => true,
      runProcess: async (command, args, options) => {
        captured = await runCodex(command, args, options);
        return { ...captured, timedOut: true, error: 'SIMULATED_RESULT_LOST' };
      },
    });
    const pending = lostResult.rollbackId
      ? await getPairedRollback(secondPair.root, lostResult.rollbackId) : null;
    let adoptedChild = null;
    try { adoptedChild = parseCodexCliForkOutput(captured?.stdout ?? '').childSessionId; } catch {}
    const adoptedChildKnown = typeof adoptedChild === 'string' && adoptedChild !== sourceThreadId2;
    const revisionBeforeAdopt = (await readLedger(secondPair.root)).revision;
    let adopted = null;
    if (adoptedChildKnown && lostResult.rollbackId) {
      try {
        adopted = await adoptPairedRollbackConversation(secondPair.root, lostResult.rollbackId, {
          childSessionId: adoptedChild,
        });
      } catch {}
    }
    const revisionAfterAdopt = (await readLedger(secondPair.root)).revision;
    const sourceAfter2 = sourceFile2 ? await readFile(sourceFile2.full).catch(() => null) : null;
    const already = lostResult.rollbackId
      ? await resumePairedRollbackSimulation(secondPair.root, { rollbackId: lostResult.rollbackId }).catch(() => null)
      : null;
    const adoptChecks = {
      firstCli2Exited: first2.status === 0,
      lostResultPending: lostResult.ok === false && lostResult.journalStatus === 'conversation-pending' &&
        lostResult.code === 'CLI_FORK_TIMEOUT',
      pendingRecordBeforeAdopt: pending?.status === 'conversation-pending' &&
        pending?.adopted === false && pending?.childSessionId === null,
      realForkProducedChild: adoptedChildKnown,
      adoptedCompleted: adopted?.status === 'completed' && adopted?.adopted === true &&
        adopted?.childSessionId === adoptedChild,
      adoptDidNotChangeLedger: revisionAfterAdopt === revisionBeforeAdopt,
      sourceSessionUnchanged: sourceBefore2 !== null && sourceAfter2 !== null &&
        Buffer.compare(sourceBefore2, sourceAfter2) === 0,
      completedResumeAlready: already?.ok === true && already?.already === true,
    };
    // Third isolated fixture: a separate Node process runs the paired Codex
    // CLI step and is terminated via SIGKILL after the real fork output is captured.
    const thirdPair = await pair(t);
    const first3 = await runCodex(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '--json', '-m', MODEL,
      '--dangerously-bypass-approvals-and-sandbox', FIRST_TOKEN,
    ], { cwd: thirdPair.root, env });
    if (first3.status !== 0) throw new Error(`third codex source run failed: ${first3.stderr.slice(-500)}`);
    const sourceThreadId3 = parseCodexCliForkOutput(first3.stdout).childSessionId;
    const sourceFile3 = (await listFiles(join(codexHome, 'sessions')))
      .find(file => file.path.endsWith('.jsonl') && file.path.includes(sourceThreadId3));
    const sourceBefore3 = sourceFile3 ? await readFile(sourceFile3.full) : null;
    const crashInputPath = join(base, 'codex-crash-input.json');
    const capturedPath = join(base, 'codex-crash-output.json');
    await writeFile(crashInputPath, JSON.stringify({
      root: thirdPair.root, capturedFile: capturedPath,
      options: {
        host: 'codex-cli', decisionId: thirdPair.id, atMessageId: 'm3',
        session: {
          id: sourceThreadId3, host: 'codex-cli', cwd: thirdPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'PAIRED_CODEX_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: CODEX_BIN, cwd: thirdPair.root, env, model: MODEL,
      },
    }));
    const childProcess = spawn(process.execPath, [CRASH_HELPER], {
      cwd: thirdPair.root, env: { ...process.env, AGENT_BEAT_PAIRED_CRASH_INPUT: crashInputPath },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let childStdout = '';
    let childStderr = '';
    childProcess.stdout.setEncoding('utf8').on('data', chunk => { childStdout += chunk; });
    childProcess.stderr.setEncoding('utf8').on('data', chunk => { childStderr += chunk; });
    const childExit = await new Promise(resolveExit => {
      const timer = setTimeout(() => { childProcess.kill(); resolveExit({ timedOut: true }); }, 180000);
      childProcess.on('error', error => { clearTimeout(timer); resolveExit({ error: String(error) }); });
      childProcess.on('exit', (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
    });
    const afterCrash = await readPairedRollbacks(thirdPair.root);
    const crashPending = afterCrash.records.find(record => record.status === 'conversation-pending') ?? null;
    let crashCaptured = null;
    try { crashCaptured = JSON.parse(await readFile(capturedPath, 'utf8')); } catch {}
    let crashChild = null;
    try { crashChild = parseCodexCliForkOutput(crashCaptured?.stdout ?? '').childSessionId; } catch {}
    const crashChildKnown = typeof crashChild === 'string' && crashChild !== sourceThreadId3;
    const crashRevisionBeforeAdopt = (await readLedger(thirdPair.root)).revision;
    let crashAdopted = null;
    if (crashChildKnown && crashPending) {
      try {
        crashAdopted = await adoptPairedRollbackConversation(thirdPair.root, crashPending.id, {
          childSessionId: crashChild,
        });
      } catch {}
    }
    const crashRevisionAfterAdopt = (await readLedger(thirdPair.root)).revision;
    const sourceAfter3 = sourceFile3 ? await readFile(sourceFile3.full).catch(() => null) : null;
    const crashAlready = crashPending
      ? await resumePairedRollbackSimulation(thirdPair.root, { rollbackId: crashPending.id }).catch(() => null)
      : null;
    const crashChecks = {
      firstCli3Exited: first3.status === 0,
      childProcessExited: !childExit.timedOut && !childExit.error,
      childProcessDidNotReturnResult: !childStdout.includes('unexpectedResult'),
      journalPendingAfterProcessExit: afterCrash.records.length === 1 &&
        crashPending?.adopted === false && crashPending?.childSessionId === null,
      capturedRealChildKnown: crashChildKnown,
      adoptedAfterRestart: crashAdopted?.status === 'completed' && crashAdopted?.adopted === true &&
        crashAdopted?.childSessionId === crashChild,
      adoptDidNotChangeLedger: crashRevisionAfterAdopt === crashRevisionBeforeAdopt,
      sourceSessionUnchanged: sourceBefore3 !== null && sourceAfter3 !== null &&
        Buffer.compare(sourceBefore3, sourceAfter3) === 0,
      completedResumeAlready: crashAlready?.ok === true && crashAlready?.already === true,
    };
    // Fourth isolated fixture: the parent kills the child by PID after the
    // child reports that the real Codex fork output was captured.
    const fourthPair = await pair(t);
    const first4 = await runCodex(CODEX_BIN, [
      'exec', '--skip-git-repo-check', '--json', '-m', MODEL,
      '--dangerously-bypass-approvals-and-sandbox', FIRST_TOKEN,
    ], { cwd: fourthPair.root, env });
    if (first4.status !== 0) throw new Error(`fourth codex source run failed: ${first4.stderr.slice(-500)}`);
    const sourceThreadId4 = parseCodexCliForkOutput(first4.stdout).childSessionId;
    const sourceFile4 = (await listFiles(join(codexHome, 'sessions')))
      .find(file => file.path.endsWith('.jsonl') && file.path.includes(sourceThreadId4));
    const sourceBefore4 = sourceFile4 ? await readFile(sourceFile4.full) : null;
    const externalInputPath = join(base, 'codex-external-input.json');
    const externalCapturedPath = join(base, 'codex-external-output.json');
    await writeFile(externalInputPath, JSON.stringify({
      root: fourthPair.root, capturedFile: externalCapturedPath,
      options: {
        host: 'codex-cli', decisionId: fourthPair.id, atMessageId: 'm3',
        session: {
          id: sourceThreadId4, host: 'codex-cli', cwd: fourthPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'PAIRED_CODEX_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: CODEX_BIN, cwd: fourthPair.root, env, model: MODEL,
      },
    }));
    const externalChild = spawn(process.execPath, [CRASH_HELPER], {
      cwd: fourthPair.root, env: {
        ...process.env, AGENT_BEAT_PAIRED_CRASH_INPUT: externalInputPath,
        AGENT_BEAT_PAIRED_CRASH_MODE: 'external',
      },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let externalOut = '';
    let externalErr = '';
    externalChild.stdout.setEncoding('utf8').on('data', chunk => { externalOut += chunk; });
    externalChild.stderr.setEncoding('utf8').on('data', chunk => { externalErr += chunk; });
    const externalReady = await new Promise(resolveReady => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolveReady(false);
      }, 180000);
      externalChild.stdout.on('data', () => {
        if (!settled && externalOut.includes('READY_FOR_EXTERNAL_KILL')) {
          settled = true;
          clearTimeout(timer);
          resolveReady(true);
        }
      });
      externalChild.once('exit', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveReady(false);
      });
    });
    const externalSignalled = externalReady ? externalChild.kill() : false;
    const externalExit = await new Promise(resolveExit => {
      const timer = setTimeout(() => { externalChild.kill(); resolveExit({ timedOut: true }); }, 30000);
      externalChild.on('exit', (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
      externalChild.on('error', error => { clearTimeout(timer); resolveExit({ error: String(error) }); });
    });
    const externalRecords = await readPairedRollbacks(fourthPair.root);
    const externalPending = externalRecords.records.find(record => record.status === 'conversation-pending') ?? null;
    let externalCaptured = null;
    try { externalCaptured = JSON.parse(await readFile(externalCapturedPath, 'utf8')); } catch {}
    let externalChildId = null;
    try { externalChildId = parseCodexCliForkOutput(externalCaptured?.stdout ?? '').childSessionId; } catch {}
    const externalChildKnown = typeof externalChildId === 'string' && externalChildId !== sourceThreadId4;
    let externalEvidence = null;
    if (externalChildKnown) {
      try {
        externalEvidence = await verifyCodexSessionFile({
          codexHome, sessionId: externalChildId, parentSessionId: sourceThreadId4,
        });
      } catch {}
    }
    const externalRevisionBeforeAdopt = (await readLedger(fourthPair.root)).revision;
    let externalAdopted = null;
    if (externalChildKnown && externalPending) {
      try {
        externalAdopted = await adoptPairedRollbackConversation(fourthPair.root, externalPending.id, {
          childSessionId: externalChildId,
        });
      } catch {}
    }
    const externalRevisionAfterAdopt = (await readLedger(fourthPair.root)).revision;
    const sourceAfter4 = sourceFile4 ? await readFile(sourceFile4.full).catch(() => null) : null;
    const externalAlready = externalPending
      ? await resumePairedRollbackSimulation(fourthPair.root, { rollbackId: externalPending.id }).catch(() => null)
      : null;
    const externalKillChecks = {
      firstCli4Exited: first4.status === 0,
      parentSawReadyAndSignalled: externalReady && externalSignalled === true,
      childExitedByParent: !externalExit.timedOut && !externalExit.error,
      childDidNotReturnResult: !externalOut.includes('unexpectedResult'),
      journalPendingAfterExternalKill: externalRecords.records.length === 1 &&
        externalPending?.adopted === false && externalPending?.childSessionId === null,
      capturedRealChildKnown: externalChildKnown,
      childSessionEvidence: externalEvidence?.ok === true && externalEvidence?.parentLinked === true,
      adoptedAfterExternalKill: externalAdopted?.status === 'completed' && externalAdopted?.adopted === true &&
        externalAdopted?.childSessionId === externalChildId,
      adoptDidNotChangeLedger: externalRevisionAfterAdopt === externalRevisionBeforeAdopt,
      sourceSessionUnchanged: sourceBefore4 !== null && sourceAfter4 !== null &&
        Buffer.compare(sourceBefore4, sourceAfter4) === 0,
      completedResumeAlready: externalAlready?.ok === true && externalAlready?.already === true,
    };
    const ok = Object.values(checks).every(Boolean) && Object.values(adoptChecks).every(Boolean) &&
      Object.values(crashChecks).every(Boolean) && Object.values(externalKillChecks).every(Boolean);
    console.log(JSON.stringify({
      ok, checks, adoptChecks, crashChecks, externalKillChecks,
      sourceThreadId, childThreadId, rollbackId: result.rollbackId ?? null,
      code: result.code ?? null, revisionBefore: ledgerBefore.revision, revisionAfter: ledgerAfter.revision,
      requests, resultConversation: result.conversation ?? null,
      childEvidence,
      forkMeta: forkMeta?.payload ? { forked_from_id: forkMeta.payload.forked_from_id,
        forked_from_ordinal_exclusive: forkMeta.payload.forked_from_ordinal_exclusive } : null,
      adopt: { sourceThreadId: sourceThreadId2, childThreadId: adoptedChild,
        rollbackId: lostResult.rollbackId ?? null, code: lostResult.code ?? null,
        beforeAdoptStatus: pending?.status ?? null, afterAdoptStatus: adopted?.status ?? null },
      crash: { sourceThreadId: sourceThreadId3, childThreadId: crashChild,
        rollbackId: crashPending?.id ?? null, exit: childExit, childStderrTail: childStderr.slice(-400),
        beforeAdoptStatus: crashPending?.status ?? null, afterAdoptStatus: crashAdopted?.status ?? null },
      externalKill: { sourceThreadId: sourceThreadId4, childThreadId: externalChildId,
        rollbackId: externalPending?.id ?? null, exit: externalExit, stderrTail: externalErr.slice(-400),
        beforeAdoptStatus: externalPending?.status ?? null, afterAdoptStatus: externalAdopted?.status ?? null },
      note: 'real Codex CLI + mock Responses; paired success, lost-result adopt, separate-process crash/restart adopt, and parent-killed external termination adopt; fork-latest only',
    }, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    if (server) await new Promise(resolveClose => server.close(resolveClose));
    for (const fn of cleanups.reverse()) await fn().catch(() => {});
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

main().catch(error => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
