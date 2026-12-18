// Optional DSH 0.3 apply_patch gate trial with a local mock Messages API and an
// isolated DSH_HOME profile that selects this agent-beat bundle. It exercises
// pending denial, confirmation + single-target auto-snapshot/record, destructive
// delete denial, multi-target auto-snapshot/record, move endpoint gating and an
// allowed add. It never uses a real model or the daily DSH profile.
// Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. Profile: DSH_TEST_APPLY_PROFILE, default `agentbeat-test`.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { dshAnchorPath, readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_APPLY_PROFILE ?? 'agentbeat-test';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated apply_patch trial.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8').catch(() => 'null'));
if (!manifest?.dsh?.profile?.bundles?.includes('agent-beat')) {
  process.stderr.write(`Profile ${profile} does not select the agent-beat bundle.\n`);
  process.exit(2);
}
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-patch-'));
let server;

function patch(...lines) {
  return `*** Begin Patch\n${lines.join('\n')}\n*** End Patch\n`;
}

function proposal(paths, title, entity) {
  return {
    title, question: `${title}，是否实施？`, kind: 'api', paths,
    evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '实施', action: '修改文件', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity, key: 'version', from: 1, to: 2, evidenceId: 'contract' }],
      },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  };
}

const confirm = id => reviewDecision(root, { id }, {
  present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
});

function resultText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(resultText).join('');
  if (!value || typeof value !== 'object') return '';
  if (typeof value.text === 'string') return value.text;
  if (value.content !== undefined) return resultText(value.content);
  return '';
}

function lastToolResult(value, found = []) {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    for (const item of value) lastToolResult(item, found);
    return found;
  }
  if (value.type === 'tool_result') {
    found.push(resultText(value));
    return found;
  }
  for (const item of Object.values(value)) lastToolResult(item, found);
  return found;
}

try {
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');
  await writeFile(join(root, 'target.txt'), 'v1\n');
  await writeFile(join(root, 'gone.txt'), 'gone\n');
  await writeFile(join(root, 'keep.txt'), 'keep\n');
  await writeFile(join(root, 'move-from.txt'), 'move me\n');
  const { decision: first } = await planDecision(root, proposal(['target.txt'], '单目标改选', 'patch.target'));
  if (first.id !== 'd-0001') throw new Error(`unexpected first decision id ${first.id}`);

  let agentRequests = 0;
  let handlerError = null;
  let toolsSeen = [];
  let targetBeforeConfirmation = null;
  let artifactsBeforeConfirmation = null;
  let multiId = null;
  const stepResults = {};
  const stepRequests = [];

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
      content_block: { type: 'tool_use', id: toolId, name: 'apply_patch', input: {} },
    }],
    ['content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    messageDelta('tool_use'), messageStop,
  ];
  const updateTarget = () => patch('*** Update File: target.txt', '@@', '-v1', '+v2');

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
      if (!toolNames.includes('apply_patch')) {
        sse(res, textEvents(`msg_other_${agentRequests}`, 'TITLE'));
        return;
      }
      agentRequests += 1;
      toolsSeen = toolNames;
      const results = lastToolResult(body);
      const last = results.at(-1) ?? '';
      stepResults[agentRequests] = last;
      stepRequests.push({
        request: agentRequests, toolResultCount: results.length,
        lastResult: last.slice(0, 260),
      });
      if (agentRequests === 1) {
        sse(res, toolEvents('msg_patch_1', 'toolu_patch_1', { input: updateTarget() }));
        return;
      }
      if (agentRequests === 2) {
        targetBeforeConfirmation = await readFile(join(root, 'target.txt'), 'utf8').catch(() => null);
        artifactsBeforeConfirmation = (await readLedger(root)).artifacts.length;
        await confirm(first.id);
        sse(res, toolEvents('msg_patch_2', 'toolu_patch_2', { input: updateTarget() }));
        return;
      }
      if (agentRequests === 3) {
        const { decision: multi } = await planDecision(root,
          proposal(['a.txt', 'b.txt'], '多目标改选', 'patch.multi'));
        await confirm(multi.id);
        multiId = multi.id;
        sse(res, toolEvents('msg_patch_3', 'toolu_patch_3', {
          input: patch('*** Add File: a.txt', '+a', '*** Add File: b.txt', '+b'),
        }));
        return;
      }
      if (agentRequests === 4) {
        await planDecision(root, proposal(['moved-to.txt'], '移动目标待确认', 'patch.move'));
        sse(res, toolEvents('msg_patch_4', 'toolu_patch_4', {
          input: patch(
            '*** Update File: move-from.txt', '*** Move to: moved-to.txt', '@@', '-move me', '+moved',
          ),
        }));
        return;
      }
      if (agentRequests === 5) {
        sse(res, toolEvents('msg_patch_5', 'toolu_patch_5', {
          input: patch('*** Delete File: gone.txt'),
        }));
        return;
      }
      if (agentRequests === 6) {
        sse(res, toolEvents('msg_patch_6', 'toolu_patch_6', {
          input: patch('*** Add File: allowed.txt', '+allowed'),
        }));
        return;
      }
      if (agentRequests === 7) {
        await setParticipationMode(root, { mode: 'every', expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
        sse(res, toolEvents('msg_patch_7', 'toolu_patch_7', { input: patch('*** Add File: keep.txt', '+') }));
        return;
      }
      if (agentRequests === 8) {
        sse(res, toolEvents('msg_patch_8', 'toolu_patch_8', { input: patch('*** Add File: blank.txt', '+') }));
        return;
      }
      sse(res, textEvents(`msg_patch_${agentRequests}`, 'DONE'));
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
    'Use apply_patch for the mock cases. The mock model decides each call.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH apply_patch trial timed out'));
    }, 120000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const ledger = await readLedger(root);
  const finalEvent = stdout.split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).reverse().find(event => event?.type === 'final');
  const anchors = await readDshAnchors(root, { ledger }).then(data => data.anchors).catch(() => []);
  const anchor = anchors.find(item => item.decisionId === first.id);
  const artifact = ledger.artifacts.find(item => item.decisionId === first.id);
  const targetText = await readFile(join(root, 'target.txt'), 'utf8').catch(() => null);
  const allowedText = await readFile(join(root, 'allowed.txt'), 'utf8').catch(() => null);
  const moveFromText = await readFile(join(root, 'move-from.txt'), 'utf8').catch(() => null);
  const goneText = await readFile(join(root, 'gone.txt'), 'utf8').catch(() => null);
  const aText = await readFile(join(root, 'a.txt'), 'utf8').catch(() => null);
  const bText = await readFile(join(root, 'b.txt'), 'utf8').catch(() => null);
  const multiDecision = ledger.decisions.find(item => item.id === multiId);
  const multiArtifact = ledger.artifacts.find(item => item.decisionId === multiId);
  const checks = {
    applyPatchToolExposed: toolsSeen.includes('apply_patch'),
    pendingPatchDenied: stepResults[2]?.includes('PENDING_DECISIONS') === true,
    noWriteBeforeConfirmation: targetBeforeConfirmation === 'v1\n' && artifactsBeforeConfirmation === 0,
    confirmedPatchApplied: targetText === 'v2\n',
    confirmedPatchRecorded: artifact?.status === 'recorded' && artifact?.id?.startsWith('dsh-'),
    sessionAnchorRecordedForApplyPatch: Boolean(anchor) && anchor.tool === 'apply_patch' &&
      anchor.callId === 'toolu_patch_2' && anchor.eventType === 'tool/call' &&
      anchor.sessionId === finalEvent?.sessionId && anchor.artifactId === artifact?.id,
    multiTargetAutoSnapshotRecorded: Boolean(multiDecision) && multiDecision.status === 'committed' &&
      multiDecision.paths?.length === 2 && multiArtifact?.status === 'recorded' &&
      multiArtifact.files?.length === 2 && aText?.replace(/\r?\n$/, '') === 'a' &&
      bText?.replace(/\r?\n$/, '') === 'b' && stepResults[4]?.startsWith('Error:') !== true,
    moveEndpointDeniedBeforeWrite: stepResults[5]?.includes('PENDING_DECISIONS') === true &&
      !existsSync(join(root, 'moved-to.txt')) && moveFromText === 'move me\n',
    destructiveDeleteDenied: stepResults[6]?.includes('DECISION_REQUIRED') === true &&
      goneText === 'gone\n',
    allowedAddSucceeded: allowedText?.replace(/\r?\n$/, '') === 'allowed' &&
      stepResults[7]?.startsWith('Error:') !== true,
    existingTargetPreserved: stepResults[8]?.includes('CREATE_CONFLICT') === true &&
      await readFile(join(root, 'keep.txt'), 'utf8') === 'keep\n',
    blankCreationDenied: stepResults[9]?.includes('DECISION_REQUIRED') === true &&
      !existsSync(join(root, 'blank.txt')),
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status, agentRequests,
    artifacts: ledger.artifacts.map(item => ({
      id: item.id, decisionId: item.decisionId, status: item.status,
    })),
    decisions: ledger.decisions.map(item => ({
      id: item.id, title: item.title, status: item.status, paths: item.paths,
    })),
    anchor: anchor ? {
      decisionId: anchor.decisionId, sessionIdMatchesFinal: anchor.sessionId === finalEvent?.sessionId,
      eventSeq: anchor.eventSeq, eventType: anchor.eventType, tool: anchor.tool,
      callId: anchor.callId, artifactId: anchor.artifactId,
    } : null,
    anchorPathPresent: existsSync(dshAnchorPath(root)),
    steps: stepRequests,
    handlerError: handlerError?.message ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-10),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
