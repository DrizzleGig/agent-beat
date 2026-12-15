// Optional real Claude Code CLI + paired/journal end-to-end trial.
// It creates a real Claude CLI session in an isolated HOME/config next to a
// real agent-beat file revert fixture, then executes executePairedRollbackCli:
// core reviewRevert -> conversation-pending -> real `--resume --fork-session`
// -> completed with the parsed child session id. Mock Anthropic endpoint only;
// no real account/model. Required environment: CLAUDE_BIN.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedger } from '../src/core/index.js';
import {
  adoptPairedRollbackConversation, getPairedRollback, readPairedRollbacks,
  resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import { executePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';
import { verifyClaudeSessionFile } from '../src/hosts/session-evidence.js';
import { original, pair } from './fixture.js';

const CLAUDE_BIN = process.env.CLAUDE_BIN;
const MODEL = process.env.CLAUDE_TEST_MODEL ?? 'claude-sonnet-4-5';
const FIRST_TOKEN = 'agent-beat-paired-first-turn-token';
const SECOND_TOKEN = 'agent-beat-paired-second-turn-token';
const CRASH_HELPER = fileURLToPath(new URL('./verify-paired-crash-child.js', import.meta.url));
if (!CLAUDE_BIN) {
  process.stderr.write('Set CLAUDE_BIN to the native Claude Code executable for this optional paired trial.\n');
  process.exit(2);
}

const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const startMessage = id => ['message_start', { type: 'message_start', message: {
  id, type: 'message', role: 'assistant', model: MODEL, content: [],
  stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
} }];
const stopMessage = ['message_stop', { type: 'message_stop' }];
const delta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 },
}];
const finalEvents = text => [
  startMessage('msg_paired_final'),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  delta('end_turn'), stopMessage,
];
function parseJsonOutput(stdout) {
  const text = stdout.trim();
  try { return JSON.parse(text); } catch {}
  for (const line of text.split(/\r?\n/).reverse()) {
    try { return JSON.parse(line); } catch {}
  }
  return null;
}
function runClaude(command, args, { cwd, env }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); rejectRun(new Error('Claude paired trial timed out')); }, 120000);
    child.on('error', error => { clearTimeout(timer); rejectRun(error); });
    child.on('exit', status => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
  });
}
async function listJsonl(dir, base = dir, out = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await listJsonl(full, base, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push({ path: relative(base, full).replaceAll('\\', '/'), full, size: (await stat(full)).size });
    }
  }
  return out;
}

async function main() {
  if (!existsSync(resolve(CLAUDE_BIN))) throw new Error('CLAUDE_BIN does not exist');
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-claude-paired-'));
  const home = join(base, 'home');
  const config = join(base, 'config');
  await mkdir(home, { recursive: true });
  await mkdir(config, { recursive: true });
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
        if (req.method === 'POST' && path === '/v1/messages/count_tokens') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ input_tokens: 42 }));
          return;
        }
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: MODEL, type: 'model' }] }));
          return;
        }
        if (req.method === 'POST' && path === '/v1/messages') {
          let body = null;
          try { body = raw ? JSON.parse(raw) : null; } catch {}
          const text = JSON.stringify(body?.messages ?? []);
          requests.push({
            firstSeen: text.includes(FIRST_TOKEN), secondSeen: text.includes(SECOND_TOKEN),
            messageCount: Array.isArray(body?.messages) ? body.messages.length : 0,
          });
          sse(res, finalEvents(text.includes(SECOND_TOKEN) ? 'PAIRED_SECOND_ACK' : 'PAIRED_FIRST_ACK'));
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
    const env = {
      ...process.env, ANTHROPIC_API_KEY: 'agent-beat-test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      CLAUDE_CONFIG_DIR: config, HOME: home, USERPROFILE: home,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTOUPDATER: '1',
    };
    for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[key];

    const sourceSessionId = randomUUID();
    const first = await runClaude(CLAUDE_BIN, [
      '--bare', '--model', MODEL, '--output-format', 'json', '--session-id', sourceSessionId, '-p', FIRST_TOKEN,
    ], { cwd: root, env });
    const firstJson = parseJsonOutput(first.stdout);
    const firstFile = (await listJsonl(config)).find(file => file.path.includes(sourceSessionId));
    const originalBefore = firstFile ? await readFile(firstFile.full) : null;
    const ledgerBefore = await readLedger(root);

    const session = {
      id: sourceSessionId, host: 'claude-code', cwd: root,
      messages: [
        { id: 'm1', role: 'user', text: FIRST_TOKEN },
        { id: 'm2', role: 'assistant', text: 'PAIRED_FIRST_ACK' },
        { id: 'm3', role: 'user', text: SECOND_TOKEN },
      ],
    };
    let confirmPlan = null;
    const result = await executePairedRollbackCli(root, {
      host: 'claude-code', decisionId: id, session, atMessageId: 'm3',
      prompt: SECOND_TOKEN, executable: CLAUDE_BIN, cwd: root, env, model: MODEL, bare: true,
      confirm: async plan => { confirmPlan = plan; return true; },
    });
    const ledgerAfter = await readLedger(root);
    const record = result.rollbackId ? await getPairedRollback(root, result.rollbackId) : null;
    const files = await listJsonl(config);
    const sourceAfter = firstFile ? await readFile(firstFile.full).catch(() => null) : null;
    const forkFile = result.conversation?.childSessionId
      ? files.find(file => file.path.includes(result.conversation.childSessionId)) : null;
    const forkText = forkFile ? await readFile(forkFile.full, 'utf8') : '';
    let childEvidence = null;
    try {
      childEvidence = await verifyClaudeSessionFile({
        configDir: config, sessionId: result.conversation?.childSessionId,
      });
    } catch {}
    const checks = {
      firstCliExited: first.status === 0 && firstJson?.session_id === sourceSessionId,
      confirmationSawForkLatest: confirmPlan?.conversation?.mode === 'fork-latest',
      pairedResultOk: result.ok === true,
      pairedApplied: result.applied === true && result.fileApplied === true,
      completedJournal: result.journalStatus === 'completed' && record?.status === 'completed',
      childIdParsed: typeof result.conversation?.childSessionId === 'string' &&
        result.conversation.childSessionId !== sourceSessionId,
      journalChildMatches: record?.childSessionId === result.conversation?.childSessionId,
      notAdopted: record?.adopted === false,
      sourceSessionUnchanged: originalBefore !== null && sourceAfter !== null &&
        Buffer.compare(originalBefore, sourceAfter) === 0,
      forkFileHasBothTurns: forkText.includes(FIRST_TOKEN) && forkText.includes(SECOND_TOKEN),
      childSessionEvidence: childEvidence?.ok === true,
      secondRequestCarriesBothTurns: requests.some(r => r.firstSeen && r.secondSeen),
      ledgerRevisionAdvanced: ledgerAfter.revision > ledgerBefore.revision,
      fileWasRevertedToOriginal: (await readFile(join(root, '接口.txt'))) instanceof Buffer &&
        Buffer.compare(await readFile(join(root, '接口.txt')), original) === 0,
    };
    // Second isolated fixture: the real fork succeeds, but the runner reports
    // the result as lost (simulated timeout after the host side effect).
    const secondPair = await pair(t);
    const sourceSessionId2 = randomUUID();
    const first2 = await runClaude(CLAUDE_BIN, [
      '--bare', '--model', MODEL, '--output-format', 'json', '--session-id', sourceSessionId2, '-p', FIRST_TOKEN,
    ], { cwd: secondPair.root, env });
    const sourceFile2 = (await listJsonl(config)).find(file => file.path.includes(sourceSessionId2));
    const sourceBefore2 = sourceFile2 ? await readFile(sourceFile2.full) : null;
    let captured = null;
    const lostResult = await executePairedRollbackCli(secondPair.root, {
      host: 'claude-code', decisionId: secondPair.id, atMessageId: 'm3',
      session: {
        id: sourceSessionId2, host: 'claude-code', cwd: secondPair.root,
        messages: [
          { id: 'm1', role: 'user', text: FIRST_TOKEN },
          { id: 'm2', role: 'assistant', text: 'PAIRED_FIRST_ACK' },
          { id: 'm3', role: 'user', text: SECOND_TOKEN },
        ],
      },
      prompt: SECOND_TOKEN, executable: CLAUDE_BIN, cwd: secondPair.root, env, model: MODEL, bare: true,
      confirm: async () => true,
      runProcess: async (command, args, options) => {
        captured = await runClaude(command, args, options);
        return { ...captured, timedOut: true, error: 'SIMULATED_RESULT_LOST' };
      },
    });
    const pending = lostResult.rollbackId
      ? await getPairedRollback(secondPair.root, lostResult.rollbackId) : null;
    let adoptedChild = null;
    try { adoptedChild = parseJsonOutput(captured?.stdout ?? '')?.session_id ?? null; } catch {}
    const adoptedChildKnown = typeof adoptedChild === 'string' && adoptedChild !== sourceSessionId2;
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
    // Third isolated fixture: a separate OS process runs the paired CLI step
    // and is forcibly terminated after the real fork produced its child id.
    const thirdPair = await pair(t);
    const sourceSessionId3 = randomUUID();
    const first3 = await runClaude(CLAUDE_BIN, [
      '--bare', '--model', MODEL, '--output-format', 'json', '--session-id', sourceSessionId3, '-p', FIRST_TOKEN,
    ], { cwd: thirdPair.root, env });
    const sourceFile3 = (await listJsonl(config)).find(file => file.path.includes(sourceSessionId3));
    const sourceBefore3 = sourceFile3 ? await readFile(sourceFile3.full) : null;
    const crashInputPath = join(base, 'claude-crash-input.json');
    const capturedPath = join(base, 'claude-crash-output.json');
    await writeFile(crashInputPath, JSON.stringify({
      root: thirdPair.root, capturedFile: capturedPath,
      options: {
        host: 'claude-code', decisionId: thirdPair.id, atMessageId: 'm3',
        session: {
          id: sourceSessionId3, host: 'claude-code', cwd: thirdPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'PAIRED_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: CLAUDE_BIN, cwd: thirdPair.root, env, model: MODEL, bare: true,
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
      const timer = setTimeout(() => { childProcess.kill(); resolveExit({ timedOut: true }); }, 120000);
      childProcess.on('error', error => { clearTimeout(timer); resolveExit({ error: String(error) }); });
      childProcess.on('exit', (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
    });
    const afterCrash = await readPairedRollbacks(thirdPair.root);
    const crashPending = afterCrash.records.find(record => record.status === 'conversation-pending') ?? null;
    let crashCaptured = null;
    try { crashCaptured = JSON.parse(await readFile(capturedPath, 'utf8')); } catch {}
    let crashChild = null;
    try { crashChild = parseJsonOutput(crashCaptured?.stdout ?? '')?.session_id ?? null; } catch {}
    const crashChildKnown = typeof crashChild === 'string' && crashChild !== sourceSessionId3;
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
    // Fourth fixture: the parent kills the child by PID after the child
    // reports that the real host fork was captured (external termination).
    const fourthPair = await pair(t);
    const sourceSessionId4 = randomUUID();
    const first4 = await runClaude(CLAUDE_BIN, [
      '--bare', '--model', MODEL, '--output-format', 'json', '--session-id', sourceSessionId4, '-p', FIRST_TOKEN,
    ], { cwd: fourthPair.root, env });
    const sourceFile4 = (await listJsonl(config)).find(file => file.path.includes(sourceSessionId4));
    const sourceBefore4 = sourceFile4 ? await readFile(sourceFile4.full) : null;
    const externalInputPath = join(base, 'claude-external-input.json');
    const externalCapturedPath = join(base, 'claude-external-output.json');
    await writeFile(externalInputPath, JSON.stringify({
      root: fourthPair.root, capturedFile: externalCapturedPath,
      options: {
        host: 'claude-code', decisionId: fourthPair.id, atMessageId: 'm3',
        session: {
          id: sourceSessionId4, host: 'claude-code', cwd: fourthPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'PAIRED_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: CLAUDE_BIN, cwd: fourthPair.root, env, model: MODEL, bare: true,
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
      }, 120000);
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
    try { externalChildId = parseJsonOutput(externalCaptured?.stdout ?? '')?.session_id ?? null; } catch {}
    const externalChildKnown = typeof externalChildId === 'string' && externalChildId !== sourceSessionId4;
    let externalEvidence = null;
    if (externalChildKnown) {
      try { externalEvidence = await verifyClaudeSessionFile({ configDir: config, sessionId: externalChildId }); } catch {}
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
      childSessionEvidence: externalEvidence?.ok === true,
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
      sourceSessionId, childSessionId: result.conversation?.childSessionId ?? null,
      rollbackId: result.rollbackId ?? null, code: result.code ?? null,
      revisionBefore: ledgerBefore.revision, revisionAfter: ledgerAfter.revision, requests,
      firstStderr: first.stderr.slice(-600), resultConversation: result.conversation ?? null,
      childEvidence,
      adopt: { sourceSessionId: sourceSessionId2, childSessionId: adoptedChild,
        rollbackId: lostResult.rollbackId ?? null, code: lostResult.code ?? null,
        beforeAdoptStatus: pending?.status ?? null, afterAdoptStatus: adopted?.status ?? null },
      crash: { sourceSessionId: sourceSessionId3, childSessionId: crashChild,
        rollbackId: crashPending?.id ?? null, exit: childExit, childStderrTail: childStderr.slice(-400),
        beforeAdoptStatus: crashPending?.status ?? null, afterAdoptStatus: crashAdopted?.status ?? null },
      externalKill: { sourceSessionId: sourceSessionId4, childSessionId: externalChildId,
        rollbackId: externalPending?.id ?? null, exit: externalExit, stderrTail: externalErr.slice(-400),
        beforeAdoptStatus: externalPending?.status ?? null, afterAdoptStatus: externalAdopted?.status ?? null },
      note: 'real Claude CLI + mock Anthropic; paired success, lost-result adopt, self-term SIGKILL, and parent-killed external termination adopt; fork-latest only',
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
