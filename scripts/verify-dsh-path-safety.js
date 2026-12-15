// Optional real-DSH path-safety regression. It exercises two issues that a
// fake unit context cannot: DSH's local filesystem expands a leading ~ to the
// user's home, and workingDirectory.ensure() may restore a deleted session cwd
// before a tool resolves a relative path. Both runs use isolated temp homes,
// the test-only agent-beat-path-probe profile and a local mock Messages API.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_PATH_PROFILE ?? 'agentbeat-path-probe';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated path-safety check.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8').catch(() => 'null'));
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat')) {
  process.stderr.write(`Profile ${profile} does not select the agent-beat bundle.\n`);
  process.exit(2);
}

const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const messageStart = id => ['message_start', {
  type: 'message_start',
  message: {
    id, type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
  },
}];
const messageDelta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 },
}];
const messageStop = ['message_stop', { type: 'message_stop' }];
const textEvents = (id, text) => [
  messageStart(id),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('end_turn'), messageStop,
];
const writeEvents = (id, callId, filePath, content) => [
  messageStart(id),
  ['content_block_start', {
    type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id: callId, name: 'write', input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: filePath, content }) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('tool_use'), messageStop,
];

function runMock(handler) {
  let server;
  return {
    async start() {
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
          await handler(body, res);
        } catch (error) {
          handler.error = error;
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end(String(error?.stack ?? error));
        }
      });
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', resolveListen);
      });
      return server.address().port;
    },
    async close() {
      if (server) await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

function runDsh(root, port, extraEnv) {
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: testHome,
    DEEPSEEK_API_KEY: 'agent-beat-test-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`,
    ...extraEnv,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Run the path safety mock scenario.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH path-safety scenario timed out'));
    }, 120000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  return { child, done, output: () => ({ stdout, stderr }) };
}

const checks = {};
const details = {};
let tildeRoot;
let fakeHome;
let cwdRoot;
let subdir;

try {
  // Scenario A: DSH's fs-local expands a leading ~ to homedir. The adapter
  // must resolve through DSH's own fs service and refuse the outside target.
  tildeRoot = await mkdtemp(join(tmpdir(), 'agent-beat-path-tilde-'));
  fakeHome = await mkdtemp(join(tmpdir(), 'agent-beat-fake-home-'));
  await initLedger({ root: tildeRoot });
  let tildeRequests = 0;
  const tildeMock = runMock(async (body, res) => {
    const names = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
    if (!names.includes('write')) {
      sse(res, textEvents('msg_path_tilde_other', 'TITLE'));
      return;
    }
    tildeRequests += 1;
    if (tildeRequests === 1) {
      sse(res, writeEvents('msg_path_tilde_1', 'toolu_path_tilde', '~/agent-beat-tilde-probe.txt', 'tilde\n'));
    } else {
      sse(res, textEvents(`msg_path_tilde_${tildeRequests}`, 'DONE'));
    }
  });
  const tildePort = await tildeMock.start();
  const tildeRun = runDsh(tildeRoot, tildePort, { USERPROFILE: fakeHome, HOME: fakeHome });
  const tildeStatus = await tildeRun.done;
  const tildeOutput = tildeRun.output();
  await tildeMock.close();
  const tildeToolResults = tildeOutput.stdout.split(/\r?\n/).filter(line => line.includes('"type":"tool_result"'));
  const tildeDenied = tildeToolResults.some(line => line.includes('agent-beat UNSAFE_PATH'));
  details.tilde = {
    status: tildeStatus, requests: tildeRequests, toolResults: tildeToolResults.slice(0, 2),
    ledger: (await readLedger(tildeRoot)).revision,
    stderr: tildeOutput.stderr.split(/\r?\n/).filter(Boolean).slice(-4),
  };
  checks.tildeResolvedOutsideAndDenied = tildeDenied;
  checks.tildeNoFileInHome = !existsSync(join(fakeHome, 'agent-beat-tilde-probe.txt'));
  checks.tildeCompleted = tildeStatus === 0 && tildeMock.error === undefined;

  // Scenario B: after a first write, the probe moves the Session cwd to an
  // existing subdirectory. The mock deletes that subdirectory before the next
  // write, so DSH workingDirectory.ensure() restores the project root. The
  // adapter must gate the restored path, where a pending decision exists.
  cwdRoot = await mkdtemp(join(tmpdir(), 'agent-beat-path-cwd-'));
  subdir = join(cwdRoot, 'sub');
  await mkdir(subdir);
  await initLedger({ root: cwdRoot });
  await writeFile(join(cwdRoot, 'contract.md'), '客户端需要 v2');
  await planDecision(cwdRoot, {
    title: '路径恢复校验', question: '是否允许写入？', kind: 'api', paths: ['file.txt'],
    evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '允许', action: '写入', recommended: true, recommendationReason: '测试',
        changes: [{ entity: 'path', key: 'value', from: 1, to: 2, evidenceId: 'contract' }],
      },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '测试' },
    ],
  });
  let cwdRequests = 0;
  let subRemoved = false;
  const cwdMock = runMock(async (body, res) => {
    const names = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
    if (!names.includes('write')) {
      sse(res, textEvents('msg_path_cwd_other', 'TITLE'));
      return;
    }
    cwdRequests += 1;
    if (cwdRequests === 1) {
      sse(res, writeEvents('msg_path_cwd_1', 'toolu_path_cwd_1', 'setup.txt', 'setup\n'));
    } else if (cwdRequests === 2) {
      await rm(subdir, { recursive: true, force: true });
      subRemoved = !existsSync(subdir);
      sse(res, writeEvents('msg_path_cwd_2', 'toolu_path_cwd_2', 'file.txt', 'should-not-write\n'));
    } else {
      sse(res, textEvents(`msg_path_cwd_${cwdRequests}`, 'DONE'));
    }
  });
  const cwdPort = await cwdMock.start();
  const cwdRun = runDsh(cwdRoot, cwdPort, {
    AGENT_BEAT_PATH_ROOT: cwdRoot, AGENT_BEAT_PATH_SUBDIR: subdir,
  });
  const cwdStatus = await cwdRun.done;
  const cwdOutput = cwdRun.output();
  await cwdMock.close();
  const marker = JSON.parse(await readFile(join(cwdRoot, '.path-probe.json'), 'utf8').catch(() => 'null'));
  const cwdToolResults = cwdOutput.stdout.split(/\r?\n/).filter(line => line.includes('"type":"tool_result"'));
  const cwdDenied = cwdToolResults.some(line => line.includes('agent-beat PENDING_DECISIONS'));
  const cwdLedger = await readLedger(cwdRoot);
  details.cwd = {
    status: cwdStatus, requests: cwdRequests, marker, subRemoved,
    toolResults: cwdToolResults.slice(0, 2),
    decision: cwdLedger.decisions.map(item => ({ id: item.id, status: item.status })),
    artifacts: cwdLedger.artifacts.length,
    stderr: cwdOutput.stderr.split(/\r?\n/).filter(Boolean).slice(-4),
  };
  checks.workingDirectorySetToSubdir = marker?.ok === true;
  checks.subdirectoryRemovedBeforeSecondWrite = subRemoved;
  checks.ensureRestoredProjectAndDenied = cwdDenied;
  checks.restoredTargetPending = cwdLedger.decisions[0]?.status === 'proposed' &&
    cwdLedger.artifacts.length === 0;
  checks.firstWriteStillSucceeded = (await readFile(join(cwdRoot, 'setup.txt'), 'utf8').catch(() => null)) === 'setup\n';
  checks.restoredPathNotWritten = !existsSync(join(cwdRoot, 'file.txt'));
  checks.cwdCompleted = cwdStatus === 0 && cwdMock.error === undefined;

  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({ ok, checks, details }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`DSH path-safety check failed: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
} finally {
  for (const root of [tildeRoot, fakeHome, cwdRoot]) {
    if (root) await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
