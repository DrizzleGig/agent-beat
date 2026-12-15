// Optional real-DSH probe for the opt-in `blockUncoveredWrites` boundary.
// It starts a headless profile whose agent-beat row enables that option, has a
// local mock Messages model request the built-in pwsh tool, and verifies the
// guarded adapter refuses before the shell runs. Temp project/home only.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLedger, readLedger } from '../src/core/index.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_STRICT_PROFILE ?? 'agentbeat-strict';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated strict-boundary check.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8').catch(() => 'null'));
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat')) {
  process.stderr.write(`Profile ${profile} does not select the agent-beat bundle.\n`);
  process.exit(2);
}
const patchText = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '');
if (!patchText.includes('blockUncoveredWrites: true')) {
  process.stderr.write(`Profile ${profile} does not enable blockUncoveredWrites; run setup-dsh-test-profiles.js.\n`);
  process.exit(2);
}
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');

const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const start = id => ['message_start', {
  type: 'message_start', message: {
    id, type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
  },
}];
const delta = reason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 12 },
}];
const stop = ['message_stop', { type: 'message_stop' }];
const textEvents = (id, text) => [
  start(id), ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }], delta('end_turn'), stop,
];
const pwshEvents = (id, callId, command) => [
  start(id), ['content_block_start', {
    type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: callId, name: 'pwsh', input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({
      description: 'Write a strict boundary marker', command,
    }) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }], delta('tool_use'), stop,
];

const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-strict-'));
let server;
let child;
try {
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), 'strict boundary fixture');
  let agentRequests = 0;
  let exposed = false;
  let handlerError = null;
  server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'deepseek-flash', object: 'model' }] }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/v1/messages') {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const names = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
      if (!names.includes('apply_patch')) {
        sse(res, textEvents(`msg_strict_other_${agentRequests}`, 'TITLE'));
        return;
      }
      agentRequests += 1;
      exposed = names.includes('pwsh');
      if (agentRequests === 1) {
        sse(res, pwshEvents('msg_strict_1', 'toolu_strict_shell',
          "Set-Content -LiteralPath 'strict-shell-marker.txt' -Value 'should-not-write'"));
      } else {
        sse(res, textEvents(`msg_strict_${agentRequests}`, 'DONE'));
      }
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
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Run the strict boundary mock scenario.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => { child.kill(); rejectExit(new Error('DSH strict boundary check timed out')); }, 120000);
    child.on('error', rejectExit);
    child.on('exit', code => { clearTimeout(timer); resolveExit(code); });
  });
  const toolResults = stdout.split(/\r?\n/)
    .filter(line => line.includes('"type":"tool_result"'));
  const denied = toolResults.some(line => line.includes('agent-beat UNSUPPORTED_TOOL'));
  const markerPresent = existsSync(join(root, 'strict-shell-marker.txt'));
  const ledger = await readLedger(root);
  const checks = {
    pwshToolExposed: exposed,
    strictDenialObserved: denied,
    markerNotWritten: !markerPresent,
    ledgerUnchanged: ledger.revision === 0 && ledger.artifacts.length === 0,
    handlerCompleted: handlerError === null,
    childCompleted: status === 0,
  };
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({
    ok, checks, toolResults: toolResults.slice(0, 3),
    excerpt: toolResults[0]?.slice(0, 500) ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-6),
    handlerError: handlerError?.message ?? null,
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`DSH strict boundary check failed: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (child && child.exitCode === null) child.kill();
  await rm(root, { recursive: true, force: true }).catch(() => {});
}
