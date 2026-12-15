// Optional end-to-end DSH host check using a local mock Messages API and an
// isolated DSH_HOME/profile that already selects this agent-beat package as a
// bundle. It never touches the user's daily DSH profile. Required environment:
//   DSH_TEST_HOME   isolated DSH_HOME containing profile agentbeat-test
//   DSH_INSTALL_DIR, DSH_NODE_EXECUTABLE from the running DSH
// The profile can be prepared with:
//   dsh --profile agentbeat-test --from-default-profile headless --dump-config
//   dsh plugin --profile agentbeat-test add <this checkout>
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initLedger, ledgerPath, planDecision, readLedger } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { dshAnchorPath, previewDshBranch, readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_PROFILE ?? 'agentbeat-test';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated host check.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'));
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat')) {
  process.stderr.write(`Profile ${profile} does not select the agent-beat bundle.\n`);
  process.exit(2);
}
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-host-'));
let server;
try {
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');
  const { decision } = await planDecision(root, {
    title: '升级接口', question: '现在切换到 v2，还是保留 v1？', kind: 'api', paths: ['report.txt'],
    evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '切换到 v2', action: '修改接口', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'repo.api', key: 'version', from: 1, to: 2, evidenceId: 'contract' }],
      },
      { id: 'b', label: '保留 v1', action: '暂缓迁移', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  });
  let requests = 0;
  let confirmed = false;
  let sawPendingDenial = false;
  let sawToolResult = false;
  let handlerError = null;
  const requestLog = [];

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
  const toolEvents = (id, toolId, input) => [
    messageStart(id),
    ['content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: toolId, name: 'write', input: {} },
    }],
    ['content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    messageDelta('tool_use'), messageStop,
  ];
  const hasToolResult = value => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(hasToolResult);
    if (value.type === 'tool_result') return true;
    return Object.values(value).some(hasToolResult);
  };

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
      const agentRequest = toolNames.includes('write');
      if (!agentRequest) {
        requestLog.push({ request: 'other', tools: toolNames.slice(0, 8) });
        sse(res, textEvents(`msg_other_${requestLog.length}`, 'TITLE'));
        return;
      }
      requests += 1;
      const toolResult = hasToolResult(body);
      requestLog.push({ request: requests, toolResult, tools: toolNames.slice(0, 8) });
      if (requests === 1 && !toolResult) {
        sse(res, toolEvents('msg_mock_1', 'toolu_1', { file_path: 'report.txt', content: 'first write\n' }));
        return;
      }
      if (toolResult && !confirmed) {
        sawToolResult = true;
        sawPendingDenial = JSON.stringify(body).includes('PENDING_DECISIONS');
        await reviewDecision(root, { id: decision.id }, {
          present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
        });
        confirmed = true;
        sse(res, toolEvents('msg_mock_2', 'toolu_2', { file_path: 'report.txt', content: 'confirmed write\n' }));
        return;
      }
      sse(res, textEvents('msg_mock_3', 'DONE'));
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
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json',
    'Use the write tool to write report.txt. The mock model decides the call.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH host run timed out'));
    }, 90000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const ledger = await readLedger(root);
  const file = await readFile(join(root, 'report.txt'), 'utf8').catch(() => null);
  const events = stdout.split(/\r?\n/).filter(Boolean);
  const finalEvent = events.map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).reverse().find(event => event?.type === 'final');
  const anchors = await readDshAnchors(root, { ledger }).then(data => data.anchors).catch(() => []);
  const anchor = anchors.find(item => item.decisionId === decision.id);
  const ledgerBytes = await readFile(ledgerPath(root));
  const anchorBytes = await readFile(dshAnchorPath(root)).catch(() => null);
  let branchPreview = null;
  let branchPreviewError = null;
  try {
    branchPreview = await previewDshBranch(root, { id: decision.id });
  } catch (error) {
    branchPreviewError = { code: error?.code, message: error?.message };
  }
  const previewReadOnly = Buffer.compare(await readFile(ledgerPath(root)), ledgerBytes) === 0 &&
    (await readFile(dshAnchorPath(root)).catch(() => null))?.equals(anchorBytes) === true;
  const checks = {
    sawDeniedToolResult: sawToolResult && sawPendingDenial,
    sawSecondWriteAfterExternalConfirmation: requests >= 2 && confirmed,
    fileWritten: file === 'confirmed write\n',
    artifactRecorded: ledger.artifacts.some(a => a.decisionId === decision.id && a.status === 'recorded' &&
      typeof a.id === 'string' && a.id.startsWith('dsh-')),
    decisionCommitted: ledger.decisions.find(d => d.id === decision.id)?.status === 'committed',
    sessionAnchorRecorded: Boolean(anchor) && anchor.sessionId === finalEvent?.sessionId &&
      anchor.eventSeq >= 0 && anchor.eventType === 'tool/call' && anchor.tool === 'write' &&
      anchor.callId === 'toolu_2' && anchor.artifactId === ledger.artifacts[0]?.id,
    branchPreviewReady: branchPreview?.previewOnly === true && branchPreview.applied === false &&
      branchPreview.anchor?.sessionId === anchor?.sessionId &&
      branchPreview.boundary?.atSeq === anchor?.eventSeq &&
      branchPreview.branch?.forkDecisionId === 'd-0002' &&
      branchPreview.branch?.files?.some(file => file.path === 'report.txt') &&
      branchPreview.checks?.sessionInspected === false,
    branchPreviewReadOnly: previewReadOnly,
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  const toolResults = events.filter(line => line.includes('"type":"tool_result"')).slice(0, 4);
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status, requests: requestLog,
    handlerError: handlerError?.message ?? null,
    evidence: { sawPendingDenialInToolResult: sawToolResult && sawPendingDenial },
    ledger: { revision: ledger.revision, artifacts: ledger.artifacts.map(a => ({ id: a.id, status: a.status })) },
    sessionAnchor: anchor ? {
      decisionId: anchor.decisionId, eventSeq: anchor.eventSeq, eventType: anchor.eventType,
      tool: anchor.tool, callId: anchor.callId, artifactId: anchor.artifactId,
      sessionMatchesFinal: anchor.sessionId === finalEvent?.sessionId,
    } : null,
    branchPreview: branchPreview ? {
      previewOnly: branchPreview.previewOnly, applied: branchPreview.applied,
      forkDecisionId: branchPreview.branch.forkDecisionId,
      filePaths: branchPreview.branch.files.map(file => file.path),
      boundary: branchPreview.boundary, checks: branchPreview.checks,
      warnings: branchPreview.warnings,
    } : null,
    branchPreviewError,
    toolResults,
    stdout: events.slice(-8),
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
