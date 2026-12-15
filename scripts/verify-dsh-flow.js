// Optional integrated DSH host trial with a local mock Messages API:
// Skill load -> agent-beat MCP beat_plan -> external test-channel human
// confirmation -> DSH write guarded by agent-beat -> automatic artifact record.
// It uses a real DSH headless process and a profile with both the agent-beat
// bundle and @deepseek-ai/dsh-mcp-client. No real model or user data is used.
// Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. Profile: DSH_TEST_FLOW_PROFILE, default `agentbeat-flow`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLedger, readLedger, verifyDecision } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_FLOW_PROFILE ?? 'agentbeat-flow';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated flow trial.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8').catch(() => 'null'));
const patch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '');
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat') || !patch.includes('@deepseek-ai/dsh-mcp-client')) {
  process.stderr.write(`Profile ${profile} needs the agent-beat bundle and the isolated MCP client row.\n`);
  process.exit(2);
}
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const skillSource = join(repo, 'skills', 'agent-beat', 'SKILL.md');
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const projectFile = 'report.txt';
const planInput = {
  expectedRevision: 0,
  title: '升级报告',
  question: '升级到 v2，还是保留 v1？',
  kind: 'api',
  paths: [projectFile],
  evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
  options: [
    {
      id: 'a', label: '升级到 v2', action: '修改报告', recommended: true,
      recommendationReason: '客户端需要 v2',
      changes: [{ entity: 'report', key: 'version', from: 1, to: 2, evidenceId: 'contract' }],
    },
    { id: 'b', label: '保留 v1', action: '暂缓', statusQuo: true, noChangeReason: '兼容旧客户端' },
  ],
};
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-flow-'));
let server;
try {
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');
  await mkdir(join(root, '.dsh', 'skills', 'agent-beat'), { recursive: true });
  await copyFile(skillSource, join(root, '.dsh', 'skills', 'agent-beat', 'SKILL.md'));

  let agentRequests = 0;
  let handlerError = null;
  let confirmed = false;
  let planResultSeen = false;
  const observations = {
    tools: [], skillCatalogSeen: false, skillLoaded: false,
  };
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
  const stop = ['message_stop', { type: 'message_stop' }];
  const textEvents = (id, text) => [
    messageStart(id),
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    messageDelta('end_turn'), stop,
  ];
  const toolEvents = (id, toolName, input) => [
    messageStart(id),
    ['content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id, name: toolName, input: {} },
    }],
    ['content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    messageDelta('tool_use'), stop,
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
      const agentRequest = toolNames.includes('skill') || toolNames.includes('write') ||
        toolNames.some(name => name?.startsWith('mcp__agentbeat__'));
      if (!agentRequest) {
        sse(res, textEvents(`msg_other_${agentRequests + 1}`, 'TITLE'));
        return;
      }
      agentRequests += 1;
      const bodyText = JSON.stringify(body);
      requestLog.push({ request: agentRequests, tools: toolNames.slice(0, 10) });
      if (agentRequests === 1) {
        observations.tools = toolNames;
        observations.skillCatalogSeen = bodyText.includes('<available_skills>') && bodyText.includes('agent-beat');
        sse(res, toolEvents('msg_skill', 'skill', { name: 'agent-beat' }));
        return;
      }
      if (agentRequests === 2) {
        observations.skillLoaded = bodyText.includes('<skill_content') &&
          bodyText.includes('agent-beat keeps the important choices') &&
          bodyText.includes('procedural guidance only');
        sse(res, toolEvents('msg_plan', 'mcp__agentbeat__beat_plan', planInput));
        return;
      }
      if (agentRequests === 3) {
        planResultSeen = bodyText.includes('d-0001') && bodyText.includes('NO_ACTIVE_GRANT');
        sse(res, toolEvents('msg_next', 'mcp__agentbeat__beat_next', {}));
        return;
      }
      if (agentRequests === 4) {
        sse(res, toolEvents('msg_decide', 'mcp__agentbeat__beat_decide', {
          id: 'd-0001', optionId: 'a', source: 'model-relayed',
        }));
        return;
      }
      if (agentRequests === 5) {
        await reviewDecision(root, { id: 'd-0001' }, {
          present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
        });
        confirmed = true;
        sse(res, toolEvents('msg_write', 'write', { file_path: projectFile, content: 'v2\n' }));
        return;
      }
      sse(res, textEvents('msg_final', 'DONE'));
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
    AGENT_BEAT_TEST_ROOT: root,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Use the agent-beat Skill and MCP tools, then write the approved report.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH integrated flow timed out'));
    }, 150000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const ledger = await readLedger(root);
  const file = await readFile(join(root, projectFile), 'utf8').catch(() => null);
  let verified = false;
  try {
    await verifyDecision(root, 'd-0001');
    verified = true;
  } catch {
    verified = false;
  }
  const decision = ledger.decisions.find(item => item.id === 'd-0001');
  const artifact = ledger.artifacts.find(item => item.decisionId === 'd-0001');
  const events = stdout.split(/\r?\n/).filter(Boolean);
  const finalEvent = events.map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).reverse().find(event => event?.type === 'final');
  const anchorData = await readDshAnchors(root, { ledger })
    .catch(() => ({ anchors: [], creationAnchors: [] }));
  const anchors = anchorData.anchors;
  const anchor = anchors.find(item => item.decisionId === 'd-0001');
  const creationAnchor = (anchorData.creationAnchors ?? [])
    .find(item => item.decisionId === 'd-0001');
  const auditActions = new Set(ledger.audit.map(entry => entry.action));
  const checks = {
    skillCatalogSeen: observations.skillCatalogSeen,
    skillLoaded: observations.skillLoaded,
    planToolExposed: observations.tools.includes('mcp__agentbeat__beat_plan'),
    nextToolExposed: observations.tools.includes('mcp__agentbeat__beat_next'),
    decideToolExposed: observations.tools.includes('mcp__agentbeat__beat_decide'),
    writeToolExposed: observations.tools.includes('write'),
    planResultSeen,
    nextToolCompleted: events.some(line => line.includes('"callId":"msg_next"') &&
      line.includes('"status":"completed"')),
    decideToolCompleted: events.some(line => line.includes('"callId":"msg_decide"') &&
      line.includes('"status":"completed"')),
    requestAuditSeen: auditActions.has('request'),
    draftAuditSeen: auditActions.has('draft'),
    externalConfirmationApplied: confirmed,
    decisionCommitted: decision?.status === 'committed',
    artifactRecorded: artifact?.status === 'recorded' && typeof artifact?.id === 'string' &&
      artifact.id.startsWith('dsh-'),
    sessionAnchorRecorded: Boolean(anchor) && anchor.artifactId === artifact?.id &&
      anchor.sessionId === finalEvent?.sessionId && anchor.eventType === 'tool/call' &&
      anchor.tool === 'write' && anchor.callId === 'msg_write' && anchor.eventSeq >= 0,
    creationAnchorRecorded: Boolean(creationAnchor) &&
      creationAnchor.sessionId === finalEvent?.sessionId && creationAnchor.eventType === 'tool/call' &&
      creationAnchor.tool === 'mcp__agentbeat__beat_plan' && creationAnchor.callId === 'msg_plan' &&
      creationAnchor.eventSeq >= 0,
    fileWritten: file === 'v2\n',
    decisionVerified: verified,
    sequenceCompleted: agentRequests === 6,
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status, agentRequests,
    observations: { ...observations, tools: observations.tools.filter(name =>
      name === 'skill' || name === 'write' || name.startsWith('mcp__agentbeat__beat_')) },
    requests: requestLog,
    ledger: {
      revision: ledger.revision,
      decision: decision ? { id: decision.id, status: decision.status, resolvedBy: decision.resolvedBy } : null,
      artifact: artifact ? { id: artifact.id, status: artifact.status } : null,
    },
    sessionAnchor: anchor ? {
      eventSeq: anchor.eventSeq, eventType: anchor.eventType, tool: anchor.tool,
      callId: anchor.callId, artifactMatches: anchor.artifactId === artifact?.id,
      sessionMatchesFinal: anchor.sessionId === finalEvent?.sessionId,
    } : null,
    creationAnchor: creationAnchor ? {
      eventSeq: creationAnchor.eventSeq, eventType: creationAnchor.eventType, tool: creationAnchor.tool,
      callId: creationAnchor.callId, sessionMatchesFinal: creationAnchor.sessionId === finalEvent?.sessionId,
    } : null,
    toolResults: events.filter(line => line.includes('"type":"tool_result"')).slice(0, 8),
    handlerError: handlerError?.message ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
