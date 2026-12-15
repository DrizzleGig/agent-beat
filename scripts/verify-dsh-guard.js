// Optional direct synchronous-guard check in a real DSH headless process.
// The isolated test profile must also load a test-only plugin that adds a
// pending decision after pre-execute returns allow and before DSH runs guards.
// The product adapter is unchanged; this only makes the guard deny path
// observable. Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. The test profile is DSH_TEST_GUARD_PROFILE, default
// `agentbeat-guard`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initLedger, readLedger } from '../src/core/index.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_GUARD_PROFILE ?? 'agentbeat-guard';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated guard check.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'));
const mutator = join(profileDir, 'node_modules', 'agent-beat-guard-mutator', 'index.js');
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat') || !existsSync(mutator)) {
  process.stderr.write(`Profile ${profile} needs the agent-beat bundle and the test-only guard mutator.\n`);
  process.exit(2);
}
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const target = 'guard-probe.txt';
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-guard-'));
let server;
try {
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), 'guard probe evidence');
  let agentRequests = 0;
  let handlerError = null;
  const requestLog = [];

  const sse = (res, events) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
    });
    for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  };
  const start = ['message_start', {
    type: 'message_start',
    message: {
      id: 'msg_guard_1', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
    },
  }];
  const delta = ['message_delta', {
    type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 12 },
  }];
  const stop = ['message_stop', { type: 'message_stop' }];
  const toolCall = [
    start,
    ['content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: 'toolu_guard', name: 'write', input: {} },
    }],
    ['content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: target, content: 'must not be written\n' }) },
    }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    delta, stop,
  ];
  const finalText = [
    ['message_start', {
      type: 'message_start',
      message: {
        id: 'msg_guard_2', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
      },
    }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'DONE' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', {
      type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 },
    }],
    stop,
  ];
  server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/messages') {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const toolNames = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
      if (!toolNames.includes('write')) {
        sse(res, finalText);
        return;
      }
      agentRequests += 1;
      const toolResult = JSON.stringify(body).includes('"tool_result"');
      requestLog.push({ request: agentRequests, toolResult, tools: toolNames.slice(0, 8) });
      sse(res, agentRequests === 1 && !toolResult ? toolCall : finalText);
    } catch (error) {
      handlerError = error;
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error?.stack ?? error));
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: testHome,
    DEEPSEEK_API_KEY: 'agent-beat-test-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`,
    AGENT_BEAT_GUARD_ROOT: root,
    AGENT_BEAT_GUARD_TARGET: target,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Write guard-probe.txt through the write tool.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH guard run timed out'));
    }, 90000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const ledger = await readLedger(root);
  const marker = JSON.parse(await readFile(join(root, '.guard-probe-pre-execute.json'), 'utf8').catch(() => '{}'));
  const events = stdout.split(/\r?\n/).filter(Boolean);
  const toolResults = events.filter(line => line.includes('"type":"tool_result"')).slice(0, 4);
  const denied = toolResults.some(line => line.includes('PENDING_DECISIONS') && line.includes('"status":"error"'));
  const fileWritten = existsSync(join(root, target));
  const checks = {
    preExecuteWasAllow: marker?.decision?.kind === 'allow',
    guardDeniedTheWrite: denied,
    fileNotWritten: !fileWritten,
    pendingDecisionStillOpen: ledger.decisions.some(d => d.paths?.includes(target) &&
      ['proposed', 'asked', 'answered'].includes(d.status)),
    noArtifactCreated: ledger.artifacts.length === 0,
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status, requests: requestLog,
    preExecuteDecision: marker?.decision ?? null,
    toolResults,
    ledger: { revision: ledger.revision, decisions: ledger.decisions.map(d => ({ id: d.id, status: d.status })) },
    handlerError: handlerError?.message ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
