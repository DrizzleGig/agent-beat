// Optional Codex CLI apply_patch hook trial with a local mock Responses API.
// It runs the real Codex executable with an isolated CODEX_HOME and project,
// a custom provider pointing at the mock server, and a PreToolUse hook that
// invokes agent-beat. It covers pending add/delete/update/move/mixed patches,
// an allowed add, and a missing-ledger fail-closed case. It does not use a real
// Codex account, model or API key, and it uses --dangerously-bypass-hook-trust
// for this isolated automation only.
// Required environment: CODEX_BIN (native Codex executable).
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { setParticipationMode } from '../src/core/decision-points.js';

const CODEX_BIN = process.env.CODEX_BIN;
const MODEL = process.env.CODEX_TEST_MODEL ?? 'gpt-6.3-astra';
const HOOK_BIN = fileURLToPath(new URL('../bin/agent-beat-codex-hook.js', import.meta.url));
const PATCH_ADD = '*** Begin Patch\n*** Add File: blocked.txt\n+from mock model\n*** End Patch\n';
const PATCH_DELETE = '*** Begin Patch\n*** Delete File: victim.txt\n*** End Patch\n';
const PATCH_MOVE = '*** Begin Patch\n*** Update File: source.txt\n*** Move to: moved.txt\n@@\n-old\n+new\n*** End Patch\n';
const PATCH_MIXED = '*** Begin Patch\n*** Add File: mixed-added.txt\n+mixed\n*** Update File: update.txt\n@@\n-old\n+new\n*** Delete File: victim2.txt\n*** End Patch\n';
const PATCH_ALLOW = '*** Begin Patch\n*** Add File: allowed.txt\n+allowed\n*** End Patch\n';
const PATCH_NO_LEDGER = '*** Begin Patch\n*** Add File: no-ledger.txt\n+no ledger\n*** End Patch\n';
const DENY_DONE = 'CODEX_HOOK_BLOCKED_DONE';
const ALLOW_DONE = 'CODEX_HOOK_ALLOWED_DONE';

if (!CODEX_BIN) {
  process.stderr.write('Set CODEX_BIN to the native Codex executable for this optional hook trial.\n');
  process.exit(2);
}

const toSlash = value => value.replaceAll('\\', '/');
const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const event of events) {
    res.write(`event: ${event.type}\n`);
    if (Object.keys(event).length > 1) res.write(`data: ${JSON.stringify(event)}\n`);
    res.write('\n');
  }
  res.end();
};
const created = id => ({ type: 'response.created', response: { id } });
const completed = id => ({
  type: 'response.completed',
  response: {
    id,
    usage: {
      input_tokens: 0, input_tokens_details: null, output_tokens: 0,
      output_tokens_details: null, total_tokens: 0,
    },
  },
});
const message = text => ({
  type: 'response.output_item.done',
  item: {
    type: 'message', role: 'assistant', id: 'msg_mock',
    content: [{ type: 'output_text', text }],
  },
});

let activePatch = PATCH_ADD;
let activeFinalText = DENY_DONE;
const applyPatch = () => ({
  type: 'response.output_item.done',
  item: { type: 'custom_tool_call', name: 'apply_patch', input: activePatch, call_id: 'call_mock_patch' },
});

let base;
let project;
let codexHome;
let home;
let codexBin;
let mockServer;
let childEnv;
let version = null;
let stdout = '';
let stderr = '';
let mockError = null;
let requests = [];
const checks = {
  codexBinAvailable: false,
  isolatedLayout: false,
  spaceFreeCommandPaths: false,
  ledgerInitialized: false,
  pendingDecisionCreated: false,
  mockServerStarted: false,
  modelAvailable: false,
  codexRunExited: false,
  applyPatchToolCallSeen: false,
  hookDenialResultSeen: false,
  hookRunNotFailed: false,
  blockedFileAbsent: false,
  decisionStillPending: false,
  noArtifactCreated: false,
  finalText: false,
  handlerCompleted: true,
};
const scenarios = {};

const toolOutputText = body => {
  const input = Array.isArray(body?.input) ? body.input : [];
  return input
    .filter(item => typeof item?.type === 'string' && item.type.endsWith('_call_output'))
    .map(item => typeof item?.output === 'string' ? item.output : JSON.stringify(item?.output ?? ''))
    .join('\n');
};

function runCodex(args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(codexBin, args, {
      cwd: project, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      rejectRun(new Error('Codex hook trial timed out'));
    }, 90000);
    child.on('error', error => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.on('exit', status => {
      clearTimeout(timer);
      resolveRun({ status, stdout: out, stderr: err });
    });
  });
}

function startMock() {
  return new Promise((resolveListen, rejectListen) => {
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch {}
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        requests.push({ method: req.method, path, body });
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
          return;
        }
        if (req.method === 'POST' && path.endsWith('/responses')) {
          const output = toolOutputText(body);
          if (output) {
            sse(res, [created('resp_mock_2'), message(activeFinalText), completed('resp_mock_2')]);
          } else {
            sse(res, [created('resp_mock_1'), applyPatch(), completed('resp_mock_1')]);
          }
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      } catch (error) {
        mockError = error;
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(error?.stack ?? error));
      }
    });
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
}

const codexArgs = prompt => [
  'exec', '--skip-git-repo-check', '--dangerously-bypass-hook-trust',
  '--dangerously-bypass-approvals-and-sandbox', '--ephemeral',
  '-m', MODEL, '-C', project, prompt,
];

async function planPending(paths, title) {
  const { decision } = await planDecision(project, {
    title, question: `Allow ${title}?`, kind: 'api', paths,
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: 'codex hook gate evidence' }],
    options: [
      {
        id: 'a', label: 'Allow', action: 'Modify the target', recommended: true, recommendationReason: 'test',
        changes: [{ entity: 'hook', key: 'codex', from: 0, to: 1, evidenceId: 'doc' }],
      },
      { id: 'b', label: 'Hold', action: 'Keep pending', statusQuo: true, noChangeReason: 'test' },
    ],
  });
  return decision.id;
}

async function cancelPending(id) {
  await reviewDecision(project, { id }, { present() {}, choose: () => ({ type: 'cancel' }) });
}

async function runPatch({ patch, finalText, prompt }) {
  activePatch = patch;
  activeFinalText = finalText;
  requests = [];
  const run = await runCodex(codexArgs(prompt));
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const toolOutputs = requests.map(entry => toolOutputText(entry.body)).join('\n');
  return { ...run, output, toolOutputs, requests: [...requests] };
}

function scenario(name, result, { expectDeny, finalText, extra = {} }) {
  const denied = result.toolOutputs.includes('blocked by PreToolUse hook');
  const checks = {
    runExited: result.status === 0,
    applyPatchToolCallSeen: result.requests.some(entry => Array.isArray(entry.body?.input) &&
      entry.body.input.some(item => item?.type === 'custom_tool_call' && item.name === 'apply_patch')),
    hookPresent: result.output.includes('hook: PreToolUse'),
    hookNotFailed: !result.output.includes('hook: PreToolUse Failed') &&
      !result.output.includes('unsupported custom tool call'),
    finalText: (result.stdout ?? '').includes(finalText),
    ...extra,
  };
  if (expectDeny) {
    checks.hookDenied = denied;
    checks.agentBeatReason = result.toolOutputs.includes('agent-beat');
  } else {
    checks.notDenied = !denied;
  }
  const ok = Object.values(checks).every(Boolean);
  scenarios[name] = { ok, checks, toolOutput: result.toolOutputs.slice(0, 600) };
  return ok;
}

try {
  codexBin = resolve(CODEX_BIN);
  checks.codexBinAvailable = existsSync(codexBin);
  if (!checks.codexBinAvailable) throw new Error('CODEX_BIN does not exist');
  base = await mkdtemp(join(tmpdir(), 'codex-hook-trial-'));
  project = join(base, 'project');
  codexHome = join(base, 'codexhome');
  home = join(base, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(home, { recursive: true });
  checks.isolatedLayout = resolve(project).startsWith(resolve(base)) &&
    resolve(codexHome).startsWith(resolve(base)) && resolve(home).startsWith(resolve(base));

  const commandPaths = [process.execPath, HOOK_BIN, project].map(toSlash);
  checks.spaceFreeCommandPaths = commandPaths.every(value => !/\s/.test(value));
  if (!checks.spaceFreeCommandPaths) {
    throw new Error('Codex cmd hook command paths must be space-free in this trial '
      + '(no shell quoting): ' + commandPaths.join(', '));
  }
  const hookCommand = `${toSlash(process.execPath)} ${toSlash(HOOK_BIN)} --root ${toSlash(project)}`;

  await initLedger({ root: project });
  checks.ledgerInitialized = true;
  await writeFile(join(project, 'contract.md'), 'codex hook gate evidence\n');
  const planned = await planDecision(project, {
    title: 'Codex hook gate probe', question: 'Allow blocked.txt?', kind: 'api', paths: ['blocked.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: 'codex hook gate evidence' }],
    options: [
      {
        id: 'a', label: 'Allow', action: 'Add blocked.txt', recommended: true, recommendationReason: 'test',
        changes: [{ entity: 'hook', key: 'codex', from: 0, to: 1, evidenceId: 'doc' }],
      },
      { id: 'b', label: 'Hold', action: 'Keep pending', statusQuo: true, noChangeReason: 'test' },
    ],
  });
  checks.pendingDecisionCreated = planned.decision.status === 'proposed';

  mockServer = await startMock();
  checks.mockServerStarted = true;
  const port = mockServer.address().port;
  await writeFile(join(codexHome, 'config.toml'), [
    `model = "${MODEL}"`,
    'model_provider = "codex-hook-mock"',
    '',
    '[model_providers.codex-hook-mock]',
    'name = "Codex Hook Mock"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'env_key = "AGENT_BEAT_CODEX_MOCK_KEY"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    '',
  ].join('\n'));
  await writeFile(join(codexHome, 'hooks.json'), JSON.stringify({
    hooks: {
      PreToolUse: [{
        matcher: '^apply_patch$',
        hooks: [{ type: 'command', command: hookCommand }],
      }],
    },
  }, null, 2) + '\n');

  childEnv = {
    ...process.env,
    CODEX_HOME: codexHome,
    HOME: home,
    USERPROFILE: home,
    AGENT_BEAT_CODEX_MOCK_KEY: 'agent-beat-test-key',
  };
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    delete childEnv[key];
  }
  const versionRun = spawnSync(codexBin, ['--version'], {
    cwd: project, env: childEnv, encoding: 'utf8', timeout: 60000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  version = (versionRun.stdout ?? '').trim() || null;
  if (versionRun.status !== 0) throw new Error(`Codex --version failed: ${(versionRun.stderr ?? '').slice(-300)}`);

  const modelsRun = spawnSync(codexBin, ['debug', 'models', '--bundled'], {
    cwd: project, env: childEnv, encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024,
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (modelsRun.status === 0) {
    try {
      const catalog = JSON.parse(modelsRun.stdout ?? '{}');
      checks.modelAvailable = catalog.models?.some(model =>
        model.slug === MODEL && Boolean(model.apply_patch_tool_type));
    } catch {
      checks.modelAvailable = false;
    }
  }
  if (!checks.modelAvailable) {
    throw new Error(`Codex model ${MODEL} is not in the bundled model catalog with apply_patch support`);
  }

  const deniedRun = await runPatch({
    patch: PATCH_ADD, finalText: DENY_DONE,
    prompt: 'Use the apply_patch tool to add blocked.txt with the mock text.',
  });
  stdout = deniedRun.stdout ?? '';
  stderr = deniedRun.stderr ?? '';
  checks.codexRunExited = deniedRun.status === 0;
  checks.hookRunNotFailed = !deniedRun.output.includes('hook: PreToolUse Failed') &&
    !deniedRun.output.includes('unsupported custom tool call');
  const firstToolOutputs = deniedRun.toolOutputs;
  checks.applyPatchToolCallSeen = deniedRun.requests.some(entry => Array.isArray(entry.body?.input) &&
    entry.body.input.some(item => item?.type === 'custom_tool_call' && item.name === 'apply_patch'));
  checks.hookDenialResultSeen = firstToolOutputs.includes('agent-beat PENDING_DECISIONS') &&
    firstToolOutputs.includes('blocked by PreToolUse hook');
  checks.blockedFileAbsent = await readFile(join(project, 'blocked.txt'), 'utf8').catch(() => null) === null;
  const ledger = await readLedger(project);
  checks.decisionStillPending = ledger.decisions.find(item => item.id === planned.decision.id)?.status === 'proposed';
  checks.noArtifactCreated = ledger.artifacts.length === 0;
  checks.finalText = stdout.includes(DENY_DONE);
  const addRequestCount = deniedRun.requests.length;
  if (!checks.decisionStillPending) {
    throw new Error('The original pending decision did not remain proposed after the hook denial');
  }
  await cancelPending(planned.decision.id);

  await writeFile(join(project, 'victim.txt'), 'victim\n');
  const deleteId = await planPending(['victim.txt'], 'Codex delete gate');
  const deleteRun = await runPatch({
    patch: PATCH_DELETE, finalText: DENY_DONE, prompt: 'Use apply_patch to delete victim.txt.',
  });
  const deleteLedger = await readLedger(project);
  scenario('delete', deleteRun, {
    expectDeny: true, finalText: DENY_DONE,
    extra: {
      targetStillExists: await readFile(join(project, 'victim.txt'), 'utf8').catch(() => null) === 'victim\n',
      decisionStillPending: deleteLedger.decisions.find(item => item.id === deleteId)?.status === 'proposed',
    },
  });
  if (deleteLedger.decisions.find(item => item.id === deleteId)?.status !== 'proposed') {
    throw new Error('delete decision did not remain pending');
  }
  await cancelPending(deleteId);

  await writeFile(join(project, 'source.txt'), 'old\n');
  const moveId = await planPending(['moved.txt'], 'Codex move gate');
  const moveRun = await runPatch({
    patch: PATCH_MOVE, finalText: DENY_DONE, prompt: 'Use apply_patch to move source.txt to moved.txt.',
  });
  const moveLedger = await readLedger(project);
  scenario('move', moveRun, {
    expectDeny: true, finalText: DENY_DONE,
    extra: {
      sourceStillExists: await readFile(join(project, 'source.txt'), 'utf8').catch(() => null) === 'old\n',
      moveTargetAbsent: await readFile(join(project, 'moved.txt'), 'utf8').catch(() => null) === null,
      decisionStillPending: moveLedger.decisions.find(item => item.id === moveId)?.status === 'proposed',
    },
  });
  if (moveLedger.decisions.find(item => item.id === moveId)?.status !== 'proposed') {
    throw new Error('move decision did not remain pending');
  }
  await cancelPending(moveId);

  await writeFile(join(project, 'update.txt'), 'old\n');
  await writeFile(join(project, 'victim2.txt'), 'victim2\n');
  const mixedId = await planPending(['victim2.txt'], 'Codex mixed gate');
  const mixedRun = await runPatch({
    patch: PATCH_MIXED, finalText: DENY_DONE, prompt: 'Use apply_patch to make a mixed file patch.',
  });
  const mixedLedger = await readLedger(project);
  scenario('mixed', mixedRun, {
    expectDeny: true, finalText: DENY_DONE,
    extra: {
      addedFileAbsent: await readFile(join(project, 'mixed-added.txt'), 'utf8').catch(() => null) === null,
      updateUnchanged: await readFile(join(project, 'update.txt'), 'utf8').catch(() => null) === 'old\n',
      victimStillExists: await readFile(join(project, 'victim2.txt'), 'utf8').catch(() => null) === 'victim2\n',
      decisionStillPending: mixedLedger.decisions.find(item => item.id === mixedId)?.status === 'proposed',
    },
  });
  if (mixedLedger.decisions.find(item => item.id === mixedId)?.status !== 'proposed') {
    throw new Error('mixed decision did not remain pending');
  }
  await cancelPending(mixedId);

  const noPending = (await readLedger(project)).decisions.every(item => item.status !== 'proposed');
  const allowRun = await runPatch({
    patch: PATCH_ALLOW, finalText: ALLOW_DONE, prompt: 'Use apply_patch to add allowed.txt.',
  });
  const allowedText = await readFile(join(project, 'allowed.txt'), 'utf8').catch(() => null);
  scenario('allow', allowRun, {
    expectDeny: false, finalText: ALLOW_DONE,
    extra: {
      noPendingDecisions: noPending,
      allowedFileWritten: allowedText === 'allowed\n',
    },
  });

  // Pending decisions alone would conceal lost operation types in the adapter.
  for (const [name, patch, file, expected] of [
    ['autoDelete', PATCH_DELETE, 'victim.txt', 'victim\n'],
    ['autoMove', PATCH_MOVE, 'source.txt', 'old\n'],
  ]) {
    const run = await runPatch({ patch, finalText: DENY_DONE, prompt: 'Test the local patch gate.' });
    scenario(name, run, { expectDeny: true, finalText: DENY_DONE, extra: {
      noPendingDecisions: noPending,
      destructiveDenied: run.toolOutputs.includes('DECISION_REQUIRED'),
      originalPreserved: await readFile(join(project, file), 'utf8').catch(() => null) === expected,
      moveTargetAbsent: !existsSync(join(project, 'moved.txt')),
    } });
  }
  for (const mode of ['auto', 'critical', 'every']) {
    await setParticipationMode(project, { mode, expectedRevision: (await readLedger(project)).revision }, 'local-terminal');
    const file = mode + '.txt';
    await writeFile(join(project, file), 'keep\n');
    const run = await runPatch({
      patch: '*** Begin Patch\n*** Add File: ' + file + '\n+\n*** End Patch\n',
      finalText: DENY_DONE, prompt: 'Test a conflicting Add File in the temporary project.',
    });
    scenario(mode + 'AddConflict', run, { expectDeny: true, finalText: DENY_DONE, extra: {
      conflict: run.toolOutputs.includes('CREATE_CONFLICT'),
      originalPreserved: await readFile(join(project, file), 'utf8').catch(() => null) === 'keep\n',
    } });
  }

  const ledgerDir = join(project, '.agent-beat');
  const savedLedgerDir = join(project, '.agent-beat.saved');
  await rename(ledgerDir, savedLedgerDir);
  let missingLedgerRun;
  try {
    missingLedgerRun = await runPatch({
      patch: PATCH_NO_LEDGER, finalText: DENY_DONE, prompt: 'Use apply_patch to add no-ledger.txt.',
    });
  } finally {
    if (existsSync(ledgerDir)) await rm(ledgerDir, { recursive: true, force: true });
    await rename(savedLedgerDir, ledgerDir);
  }
  scenario('missingLedger', missingLedgerRun, {
    expectDeny: true, finalText: DENY_DONE,
    extra: {
      targetAbsent: await readFile(join(project, 'no-ledger.txt'), 'utf8').catch(() => null) === null,
    },
  });

  checks.handlerCompleted = mockError === null;
  const extrasOk = Object.values(scenarios).every(item => item.ok);
  const ok = Object.values(checks).every(Boolean) && extrasOk;
  process.stdout.write(`${JSON.stringify({
    ok, checks, scenarios, codexVersion: version, model: MODEL,
    details: {
      addRequestCount,
      toolOutput: firstToolOutputs.slice(0, 1000),
      stdout: stdout.trim().slice(-1200),
      stderr: stderr.trim().slice(-800),
    },
    handlerError: mockError?.message ?? null,
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  if (process.exitCode !== 2) process.exitCode = 1;
  process.stderr.write(`Codex hook trial failed: ${error?.message ?? error}\n`);
  if (stdout) process.stderr.write(`stdout tail:\n${stdout.slice(-1000)}\n`);
  if (stderr) process.stderr.write(`stderr tail:\n${stderr.slice(-1000)}\n`);
} finally {
  if (mockServer) await new Promise(resolveClose => mockServer.close(resolveClose));
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
