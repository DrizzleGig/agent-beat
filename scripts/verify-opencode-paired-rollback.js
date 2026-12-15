// Optional real OpenCode CLI + paired/journal end-to-end trial.
// Uses an isolated XDG/HOME layout, a local mock OpenAI-compatible endpoint
// and a real agent-beat pair fixture. Creates a source session, then runs
// executePairedRollbackCli with OpenCode --session <id> --fork to verify the
// real CLI fork-latest path and journal/adopt state. Mock model only.
// Required environment: OPENCODE_BIN.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedger } from '../src/core/index.js';
import { parseOpenCodeCliForkOutput } from '../src/hosts/cli-fork-adapters.js';
import {
  adoptPairedRollbackConversation, getPairedRollback, readPairedRollbacks,
  resumePairedRollbackSimulation,
} from '../src/hosts/paired-rollback.js';
import { executePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';
import { verifyOpenCodeSessionExport } from '../src/hosts/session-evidence.js';
import { original, pair } from './fixture.js';

const OPENCODE_BIN = process.env.OPENCODE_BIN;
const MODEL = process.env.OPENCODE_TEST_MODEL ?? 'mock-model';
const FIRST_TOKEN = 'agent-beat-opencode-paired-first-token';
const SECOND_TOKEN = 'agent-beat-opencode-paired-second-token';
const CRASH_HELPER = fileURLToPath(new URL('./verify-paired-crash-child.js', import.meta.url));
if (!OPENCODE_BIN) {
  process.stderr.write('Set OPENCODE_BIN to the native OpenCode executable for this optional paired trial.\n');
  process.exit(2);
}

function runOpenCode(command, args, { cwd, env }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); rejectRun(new Error('OpenCode paired trial timed out')); }, 180000);
    child.on('error', error => { clearTimeout(timer); rejectRun(error); });
    child.on('exit', (code, signal) => { clearTimeout(timer); resolveRun({ code, signal, stdout, stderr }); });
  });
}
function parseExport(stdout) {
  const start = stdout.indexOf('{');
  if (start < 0) throw new Error('OpenCode export did not return JSON');
  return JSON.parse(stdout.slice(start));
}
function exportFlags(session) {
  return {
    messageCount: Array.isArray(session?.messages) ? session.messages.length : null,
    hasFirst: JSON.stringify(session).includes(FIRST_TOKEN),
    hasSecond: JSON.stringify(session).includes(SECOND_TOKEN),
  };
}

async function main() {
  if (!existsSync(resolve(OPENCODE_BIN))) throw new Error('OPENCODE_BIN does not exist');
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-opencode-paired-'));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  const cleanups = [];
  const t = { after(fn) { cleanups.push(fn); } };
  let server;
  try {
    const { root, id } = await pair(t);
    const configRoot = join(base, 'config');
    const dataRoot = join(base, 'data');
    const cacheRoot = join(base, 'cache');
    const stateRoot = join(base, 'state');
    await mkdir(join(configRoot, 'opencode'), { recursive: true });
    const requests = [];
    server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (req.method === 'POST' && path.endsWith('/chat/completions')) {
          const firstSeen = raw.includes(FIRST_TOKEN);
          const secondSeen = raw.includes(SECOND_TOKEN);
          requests.push({ firstSeen, secondSeen });
          const chunk = (content, finish) => ({
            id: 'chatcmpl-opencode-paired', object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000), model: MODEL,
            choices: [{ index: 0, delta: content == null ? {} : { role: 'assistant', content }, finish_reason: finish ?? null }],
          });
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          for (const item of [chunk(secondSeen ? 'OPENCODE_PAIRED_SECOND_ACK' : 'OPENCODE_PAIRED_FIRST_ACK'), chunk(null, 'stop')]) {
            res.write(`data: ${JSON.stringify(item)}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        if (req.method === 'GET' && path.endsWith('/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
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
    await writeFile(join(configRoot, 'opencode', 'opencode.json'), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      provider: {
        mock: {
          npm: '@ai-sdk/openai-compatible', name: 'Mock',
          options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'dummy' },
          models: { [MODEL]: { name: MODEL } },
        },
      },
      model: `mock/${MODEL}`,
    }, null, 2));
    const env = {
      ...process.env, XDG_CONFIG_HOME: configRoot, XDG_DATA_HOME: dataRoot,
      XDG_CACHE_HOME: cacheRoot, XDG_STATE_HOME: stateRoot, HOME: home, USERPROFILE: home,
    };
    const model = `mock/${MODEL}`;
    const first = await runOpenCode(OPENCODE_BIN, ['run', '--format', 'json', '--model', model, FIRST_TOKEN], { cwd: root, env });
    let sourceSessionId = null;
    try { sourceSessionId = parseOpenCodeCliForkOutput(first.stdout).childSessionId; } catch {}
    const beforeExportRun = sourceSessionId
      ? await runOpenCode(OPENCODE_BIN, ['export', sourceSessionId], { cwd: root, env }) : null;
    const sourceBefore = beforeExportRun?.code === 0 ? parseExport(beforeExportRun.stdout) : null;
    const beforeFlags = exportFlags(sourceBefore);
    const ledgerBefore = await readLedger(root);

    let confirmPlan = null;
    const result = await executePairedRollbackCli(root, {
      host: 'opencode', decisionId: id,
      session: {
        id: sourceSessionId, host: 'opencode', cwd: root,
        messages: [
          { id: 'm1', role: 'user', text: FIRST_TOKEN },
          { id: 'm2', role: 'assistant', text: 'OPENCODE_PAIRED_FIRST_ACK' },
          { id: 'm3', role: 'user', text: SECOND_TOKEN },
        ],
      },
      atMessageId: 'm3', prompt: SECOND_TOKEN, executable: OPENCODE_BIN, cwd: root,
      env, model, confirm: async plan => { confirmPlan = plan; return true; },
    });
    const ledgerAfter = await readLedger(root);
    const record = result.rollbackId ? await getPairedRollback(root, result.rollbackId) : null;
    const childSessionId = result.conversation?.childSessionId ?? null;
    const afterSourceRun = sourceSessionId
      ? await runOpenCode(OPENCODE_BIN, ['export', sourceSessionId], { cwd: root, env }) : null;
    const afterChildRun = childSessionId
      ? await runOpenCode(OPENCODE_BIN, ['export', childSessionId], { cwd: root, env }) : null;
    const sourceAfter = afterSourceRun?.code === 0 ? parseExport(afterSourceRun.stdout) : null;
    const childExport = afterChildRun?.code === 0 ? parseExport(afterChildRun.stdout) : null;
    const sourceAfterFlags = exportFlags(sourceAfter);
    const childFlags = exportFlags(childExport);
    let childEvidence = null;
    try {
      childEvidence = verifyOpenCodeSessionExport({
        exported: childExport, sessionId: childSessionId,
      });
    } catch {}
    const checks = {
      firstCliExited: first.code === 0,
      sourceSessionKnown: typeof sourceSessionId === 'string' && sourceSessionId.length > 0,
      sourceExportBefore: sourceBefore !== null && beforeFlags.hasFirst && !beforeFlags.hasSecond,
      confirmationSawForkLatest: confirmPlan?.conversation?.mode === 'fork-latest',
      pairedResultOk: result.ok === true,
      pairedApplied: result.applied === true && result.fileApplied === true,
      completedJournal: result.journalStatus === 'completed' && record?.status === 'completed',
      childIdParsed: typeof childSessionId === 'string' && childSessionId !== sourceSessionId,
      journalChildMatches: record?.childSessionId === childSessionId,
      notAdopted: record?.adopted === false,
      sourceExportUnchanged: sourceAfter !== null && JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter),
      sourceStillNoSecondTurn: sourceAfterFlags.messageCount === beforeFlags.messageCount && !sourceAfterFlags.hasSecond,
      childHasBothTurns: childFlags.hasFirst && childFlags.hasSecond && childFlags.messageCount > beforeFlags.messageCount,
      childSessionEvidence: childEvidence?.ok === true,
      secondRequestCarriesBothTurns: requests.some(request => request.firstSeen && request.secondSeen),
      ledgerRevisionAdvanced: ledgerAfter.revision > ledgerBefore.revision,
      fileWasRevertedToOriginal: Buffer.compare(await readFile(join(root, '接口.txt')), original) === 0,
    };
    // Second fixture: the real OpenCode fork happens, but runProcess reports a
    // lost result. Only the captured real child sessionID can complete via adopt.
    const secondPair = await pair(t);
    const first2 = await runOpenCode(OPENCODE_BIN, [
      'run', '--format', 'json', '--model', model, FIRST_TOKEN,
    ], { cwd: secondPair.root, env });
    let sourceSessionId2 = null;
    try { sourceSessionId2 = parseOpenCodeCliForkOutput(first2.stdout).childSessionId; } catch {}
    let captured = null;
    const lostResult = await executePairedRollbackCli(secondPair.root, {
      host: 'opencode', decisionId: secondPair.id, atMessageId: 'm3',
      session: {
        id: sourceSessionId2, host: 'opencode', cwd: secondPair.root,
        messages: [
          { id: 'm1', role: 'user', text: FIRST_TOKEN },
          { id: 'm2', role: 'assistant', text: 'OPENCODE_PAIRED_FIRST_ACK' },
          { id: 'm3', role: 'user', text: SECOND_TOKEN },
        ],
      },
      prompt: SECOND_TOKEN, executable: OPENCODE_BIN, cwd: secondPair.root, env, model,
      confirm: async () => true,
      runProcess: async (command, args, options) => {
        captured = await runOpenCode(command, args, options);
        return { ...captured, timedOut: true, error: 'SIMULATED_RESULT_LOST' };
      },
    });
    const pending2 = lostResult.rollbackId
      ? await getPairedRollback(secondPair.root, lostResult.rollbackId) : null;
    let adoptedChild = null;
    try { adoptedChild = parseOpenCodeCliForkOutput(captured?.stdout ?? '').childSessionId; } catch {}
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
    const already = lostResult.rollbackId
      ? await resumePairedRollbackSimulation(secondPair.root, { rollbackId: lostResult.rollbackId }).catch(() => null)
      : null;
    const adoptChecks = {
      firstCli2Exited: first2.code === 0,
      lostResultPending: lostResult.ok === false && lostResult.journalStatus === 'conversation-pending' &&
        lostResult.code === 'CLI_FORK_TIMEOUT',
      pendingRecordBeforeAdopt: pending2?.status === 'conversation-pending' &&
        pending2?.adopted === false && pending2?.childSessionId === null,
      realForkProducedChild: adoptedChildKnown,
      adoptedCompleted: adopted?.status === 'completed' && adopted?.adopted === true &&
        adopted?.childSessionId === adoptedChild,
      adoptDidNotChangeLedger: revisionAfterAdopt === revisionBeforeAdopt,
      completedResumeAlready: already?.ok === true && already?.already === true,
    };
    // Third fixture: a separate Node process is killed after the real fork
    // output is captured; the parent must adopt the orphaned real child id.
    const thirdPair = await pair(t);
    const first3 = await runOpenCode(OPENCODE_BIN, [
      'run', '--format', 'json', '--model', model, FIRST_TOKEN,
    ], { cwd: thirdPair.root, env });
    let sourceSessionId3 = null;
    try { sourceSessionId3 = parseOpenCodeCliForkOutput(first3.stdout).childSessionId; } catch {}
    const crashInputPath = join(base, 'opencode-crash-input.json');
    const crashCapturedPath = join(base, 'opencode-crash-output.json');
    await writeFile(crashInputPath, JSON.stringify({
      root: thirdPair.root, capturedFile: crashCapturedPath,
      options: {
        host: 'opencode', decisionId: thirdPair.id, atMessageId: 'm3',
        session: {
          id: sourceSessionId3, host: 'opencode', cwd: thirdPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'OPENCODE_PAIRED_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: OPENCODE_BIN, cwd: thirdPair.root, env, model,
      },
    }));
    const childProcess = spawn(process.execPath, [CRASH_HELPER], {
      cwd: thirdPair.root, env: { ...process.env, AGENT_BEAT_PAIRED_CRASH_INPUT: crashInputPath },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let childStdout = '';
    childProcess.stdout.setEncoding('utf8').on('data', chunk => { childStdout += chunk; });
    const childExit = await new Promise(resolveExit => {
      const timer = setTimeout(() => { childProcess.kill(); resolveExit({ timedOut: true }); }, 180000);
      childProcess.on('error', error => { clearTimeout(timer); resolveExit({ error: String(error) }); });
      childProcess.on('exit', (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
    });
    const afterCrash = await readPairedRollbacks(thirdPair.root);
    const crashPending = afterCrash.records.find(record => record.status === 'conversation-pending') ?? null;
    let crashCaptured = null;
    try { crashCaptured = JSON.parse(await readFile(crashCapturedPath, 'utf8')); } catch {}
    let crashChild = null;
    try { crashChild = parseOpenCodeCliForkOutput(crashCaptured?.stdout ?? '').childSessionId; } catch {}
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
    const crashAlready = crashPending
      ? await resumePairedRollbackSimulation(thirdPair.root, { rollbackId: crashPending.id }).catch(() => null)
      : null;
    const crashChecks = {
      firstCli3Exited: first3.code === 0,
      childProcessExited: !childExit.timedOut && !childExit.error,
      childProcessDidNotReturnResult: !childStdout.includes('unexpectedResult'),
      journalPendingAfterProcessExit: afterCrash.records.length === 1 &&
        crashPending?.adopted === false && crashPending?.childSessionId === null,
      capturedRealChildKnown: crashChildKnown,
      adoptedAfterRestart: crashAdopted?.status === 'completed' && crashAdopted?.adopted === true &&
        crashAdopted?.childSessionId === crashChild,
      adoptDidNotChangeLedger: crashRevisionAfterAdopt === crashRevisionBeforeAdopt,
      completedResumeAlready: crashAlready?.ok === true && crashAlready?.already === true,
    };
    // Fourth fixture: the parent kills the child by PID after the child
    // reports that the real OpenCode fork output was captured.
    const fourthPair = await pair(t);
    const first4 = await runOpenCode(OPENCODE_BIN, [
      'run', '--format', 'json', '--model', model, FIRST_TOKEN,
    ], { cwd: fourthPair.root, env });
    let sourceSessionId4 = null;
    try { sourceSessionId4 = parseOpenCodeCliForkOutput(first4.stdout).childSessionId; } catch {}
    const sourceExportBefore4 = sourceSessionId4
      ? await runOpenCode(OPENCODE_BIN, ['export', sourceSessionId4], { cwd: fourthPair.root, env }) : null;
    const sourceBefore4 = sourceExportBefore4?.code === 0 ? parseExport(sourceExportBefore4.stdout) : null;
    const externalInputPath = join(base, 'opencode-external-input.json');
    const externalCapturedPath = join(base, 'opencode-external-output.json');
    await writeFile(externalInputPath, JSON.stringify({
      root: fourthPair.root, capturedFile: externalCapturedPath,
      options: {
        host: 'opencode', decisionId: fourthPair.id, atMessageId: 'm3',
        session: {
          id: sourceSessionId4, host: 'opencode', cwd: fourthPair.root,
          messages: [
            { id: 'm1', role: 'user', text: FIRST_TOKEN },
            { id: 'm2', role: 'assistant', text: 'OPENCODE_PAIRED_FIRST_ACK' },
            { id: 'm3', role: 'user', text: SECOND_TOKEN },
          ],
        },
        prompt: SECOND_TOKEN, executable: OPENCODE_BIN, cwd: fourthPair.root, env, model,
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
    try { externalChildId = parseOpenCodeCliForkOutput(externalCaptured?.stdout ?? '').childSessionId; } catch {}
    const externalChildKnown = typeof externalChildId === 'string' && externalChildId !== sourceSessionId4;
    let externalExport = null;
    if (externalChildKnown) {
      const exportRun = await runOpenCode(OPENCODE_BIN, ['export', externalChildId], { cwd: fourthPair.root, env });
      if (exportRun.code === 0) {
        try { externalExport = parseExport(exportRun.stdout); } catch {}
      }
    }
    let externalEvidence = null;
    try {
      externalEvidence = verifyOpenCodeSessionExport({
        exported: externalExport, sessionId: externalChildId,
      });
    } catch {}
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
    const externalSourceAfterRun = sourceSessionId4
      ? await runOpenCode(OPENCODE_BIN, ['export', sourceSessionId4], { cwd: fourthPair.root, env }) : null;
    const externalSourceAfter = externalSourceAfterRun?.code === 0
      ? parseExport(externalSourceAfterRun.stdout) : null;
    const externalAlready = externalPending
      ? await resumePairedRollbackSimulation(fourthPair.root, { rollbackId: externalPending.id }).catch(() => null)
      : null;
    const externalKillChecks = {
      firstCli4Exited: first4.code === 0,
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
      sourceSessionUnchanged: sourceBefore4 !== null && externalSourceAfter !== null &&
        JSON.stringify(sourceBefore4) === JSON.stringify(externalSourceAfter),
      completedResumeAlready: externalAlready?.ok === true && externalAlready?.already === true,
    };
    const ok = Object.values(checks).every(Boolean) && Object.values(adoptChecks).every(Boolean) &&
      Object.values(crashChecks).every(Boolean) && Object.values(externalKillChecks).every(Boolean);
    console.log(JSON.stringify({
      ok, checks, adoptChecks, crashChecks, externalKillChecks,
      sourceSessionId, childSessionId, rollbackId: result.rollbackId ?? null,
      code: result.code ?? null, revisionBefore: ledgerBefore.revision, revisionAfter: ledgerAfter.revision,
      sourceBefore: beforeFlags, sourceAfter: sourceAfterFlags, child: childFlags,
      childEvidence,
      resultConversation: result.conversation ?? null, requests,
      adopt: { sourceSessionId: sourceSessionId2, childSessionId: adoptedChild,
        rollbackId: lostResult.rollbackId ?? null, code: lostResult.code ?? null,
        beforeAdoptStatus: pending2?.status ?? null, afterAdoptStatus: adopted?.status ?? null },
      crash: { sourceSessionId: sourceSessionId3, childSessionId: crashChild,
        rollbackId: crashPending?.id ?? null, exit: childExit,
        beforeAdoptStatus: crashPending?.status ?? null, afterAdoptStatus: crashAdopted?.status ?? null },
      externalKill: { sourceSessionId: sourceSessionId4, childSessionId: externalChildId,
        rollbackId: externalPending?.id ?? null, exit: externalExit, stderrTail: externalErr.slice(-400),
        beforeAdoptStatus: externalPending?.status ?? null, afterAdoptStatus: externalAdopted?.status ?? null },
      note: 'real OpenCode CLI 1.19.6 + local mock chat-completions; paired success, lost-result adopt, separate-process crash/restart adopt, and parent-killed external termination adopt; fork-latest only',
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
