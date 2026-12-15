// Optional DSH native session-fork probe. It boots an isolated DSH headless
// profile containing a test-only plugins/dsh-fork-probe row that calls the real
// ctx.sessions.fork API from tools/post-execute. A local mock Messages API
// drives one write call, then finishes. No real model or user data is used.
// Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. Profile: DSH_TEST_FORK_PROFILE, default
// `agentbeat-fork-probe`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_FORK_PROFILE ?? 'agentbeat-fork-probe';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated fork probe.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const probe = join(profileDir, 'node_modules', 'agent-beat-fork-probe', 'index.js');
const patch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '');
if (!existsSync(probe) || !patch.includes('agent-beat-fork-probe')) {
  process.stderr.write(`Profile ${profile} needs the test-only agent-beat-fork-probe plugin.\n`);
  process.exit(2);
}
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-fork-'));
let server;
try {
  let agentRequests = 0;
  let handlerError = null;
  const agentTools = [];
  const sse = (res, events) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
    });
    for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  };
  const start = id => ['message_start', {
    type: 'message_start',
    message: {
      id, type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
    },
  }];
  const stop = ['message_stop', { type: 'message_stop' }];
  const delta = stopReason => ['message_delta', {
    type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 },
  }];
  const toolEvents = [
    start('msg_fork_1'),
    ['content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: 'toolu_fork', name: 'write', input: {} },
    }],
    ['content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: 'fork-probe.txt', content: 'fork probe\n' }) },
    }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    delta('tool_use'), stop,
  ];
  const finalEvents = [
    start('msg_fork_2'),
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'DONE' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    delta('end_turn'), stop,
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
      const names = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
      if (!names.includes('write')) {
        sse(res, finalEvents);
        return;
      }
      agentRequests += 1;
      if (agentRequests === 1) {
        agentTools.push(...names);
        sse(res, toolEvents);
      } else {
        sse(res, finalEvents);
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
    AGENT_BEAT_FORK_ROOT: root,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Write fork-probe.txt through the write tool.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH fork probe timed out'));
    }, 90000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const marker = JSON.parse(await readFile(join(root, '.fork-probe.json'), 'utf8').catch(() => '{}'));
  const events = stdout.split(/\r?\n/).filter(Boolean);
  const checks = {
    writeToolExposed: agentTools.includes('write'),
    forkSucceeded: marker?.ok === true,
    childIsSeeded: marker?.child?.isSeeded === true,
    childHasInheritedPrefix: Number.isSafeInteger(marker?.child?.inheritedEventCount) &&
      marker.child.inheritedEventCount > 0,
    childHasEndSeedMarker: marker?.child?.ownEvents?.some(event => event.type === 'session/end-seed') === true,
    childHasInheritedEndSeed: marker?.child?.ownEvents?.some(event =>
      event.type === 'session/end-seed' && event.inherited === true) === true,
    childIsLiveInStore: marker?.child?.liveLookup === true,
    childHasNoParentSession: marker?.child?.parentSession === null || marker?.child?.parentSession === undefined,
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status, agentRequests,
    marker,
    toolResults: events.filter(line => line.includes('"type":"tool_result"')).slice(0, 2),
    handlerError: handlerError?.message ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
