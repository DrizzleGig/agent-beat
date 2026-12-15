// Optional real DSH Web UI interaction probe. Requires DSH_INSTALL_DIR and
// DSH_NODE_EXECUTABLE, plus a local Chrome/Edge. It creates a temporary,
// isolated DSH home and web profile, installs the test-only question probe
// plugin, starts a local mock Messages API and the DSH web server, then drives
// the real browser UI to answer a plugin-originated userQuestions ask. The
// answer is submitted by an automated test click, not a human; this verifies
// UI plumbing and fail-closed behavior, not human provenance.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const PROBE_DIR = fileURLToPath(new URL('./dsh-question-probe/', import.meta.url));
const PROMPT = 'agent-beat web probe: write question-probe.txt through the write tool.';
const QUESTION = 'Can this DSH client receive a human confirmation?';
const WEB_TIMEOUT_MS = 60_000;
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find(candidate => existsSync(candidate)) ?? null;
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
const messageStop = ['message_stop', { type: 'message_stop' }];
const messageDelta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 },
}];
const toolEvents = [
  messageStart('msg_dsh_web_1'),
  ['content_block_start', {
    type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id: 'toolu_dsh_web_probe', name: 'write', input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify({
      file_path: 'question-probe.txt', content: 'web question probe\n',
    }) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('tool_use'), messageStop,
];
const finalEvents = [
  messageStart('msg_dsh_web_2'),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'DONE' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('end_turn'), messageStop,
];

function redact(text) {
  return String(text ?? '')
    .replace(/token=[^&\s"']+/gi, 'token=<redacted>')
    .replace(/https?:\/\/127\.0\.0\.1:\d+\/\S*/g, '<loopback-url>');
}

let testHome;
let workspace;
let mockServer;
let web;
let chrome;
let socket;
let chromeProfile;
const checks = {
  prerequisites: false,
  profileCreated: false,
  workspaceConfigured: false,
  webUiRendered: false,
  modelReady: false,
  questionCardShown: false,
  writeToolExposed: false,
  noAutoAnswerBeforeClick: false,
  answerClicked: false,
  askTimedResolved: false,
  selectedConfirmProbe: false,
  fileWritten: false,
  modelReceivedToolResult: false,
  handlerCompleted: true,
};
let marker = null;
let messageRequests = [];
let handlerError = null;
let stderrTail = '';
let webServerStopped = false;

try {
  const installDir = process.env.DSH_INSTALL_DIR;
  const nodeExe = process.env.DSH_NODE_EXECUTABLE;
  if (!installDir || !nodeExe) {
    process.stderr.write('Set DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this optional DSH web UI probe.\n');
    process.exitCode = 2;
    throw new Error('missing DSH environment');
  }
  const browser = chromePath();
  if (!browser) {
    process.stderr.write('Chrome or Edge was not found; set CHROME_PATH to run this check.\n');
    process.exitCode = 2;
    throw new Error('browser unavailable');
  }
  checks.prerequisites = true;
  const profile = process.env.DSH_TEST_WEB_PROFILE ?? 'agentbeat-web';
  const bin = join(installDir, 'lib', 'bin.js');
  testHome = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-web-'));
  workspace = join(testHome, 'workspace');
  await mkdir(workspace, { recursive: true });

  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: testHome,
  };
  delete childEnv.DSH_PROFILE;
  delete childEnv.DSH_PROFILE_DIR;
  delete childEnv.DSH_SESSION_ID;
  const created = spawnSync(nodeExe, [
    bin, '--profile', profile, '--from-default-profile', 'web', '--dump-config',
  ], { env: childEnv, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 });
  if (created.status !== 0) throw new Error(`failed to create web test profile: ${redact(created.stderr).slice(-400)}`);
  const profileDir = join(testHome, 'profiles', profile);
  const pluginDir = join(profileDir, 'node_modules', 'agent-beat-question-probe');
  await mkdir(pluginDir, { recursive: true });
  await copyFile(join(PROBE_DIR, 'package.json'), join(pluginDir, 'package.json'));
  await copyFile(join(PROBE_DIR, 'index.js'), join(pluginDir, 'index.js'));
  const workspaceTitle = 'agent-beat-web-test';
  const workspaceId = randomUUID();
  const now = new Date().toISOString();
  await mkdir(join(testHome, 'storages'), { recursive: true });
  await writeFile(join(testHome, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true, workspaceIds: [workspaceId], archivedSessionIds: [],
      pinnedSessionIds: [], defaultWorkspaceId: workspaceId,
    },
    tables: {
      workspaces: {
        [workspaceId]: {
          path: workspace, title: workspaceTitle, sessionIds: [], createdAt: now, updatedAt: now,
        },
      },
    },
  }, null, 2) + '\n');
  await writeFile(join(profileDir, 'cordis.patch.yml'), [
    '# Isolated DSH web question probe profile.',
    '- id: ui-settings-general',
    '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '- id: session-title-llm',
    '  disabled: true',
    '- insert:',
    '    - id: agent-beat-question-probe',
    "      name: 'agent-beat-question-probe'",
    '',
  ].join('\n'));
  checks.profileCreated = true;
  checks.workspaceConfigured = resolve(workspace).startsWith(resolve(testHome));

  const mockMessages = async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'deepseek-flash', object: 'model' }] }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/v1/messages') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const names = Array.isArray(body?.tools) ? body.tools.map(tool => tool?.name) : [];
      const text = JSON.stringify(body?.messages ?? []);
      const hasToolResult = (body?.messages ?? []).some(message =>
        Array.isArray(message.content) && message.content.some(block => block?.type === 'tool_result'));
      if (text.includes('agent-beat web probe') || hasToolResult) {
        messageRequests.push({
          toolCount: names.length, hasWriteTool: names.includes('write'), hasToolResult,
          hasProbePrompt: text.includes('agent-beat web probe'),
        });
      }
      if (names.includes('write') && !hasToolResult && text.includes('agent-beat web probe')) {
        sse(res, toolEvents);
      } else {
        sse(res, finalEvents);
      }
    } catch (error) {
      handlerError = error;
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error?.stack ?? error));
    }
  };
  mockServer = createServer(mockMessages);
  await new Promise((resolveListen, rejectListen) => {
    mockServer.once('error', rejectListen);
    mockServer.listen(0, '127.0.0.1', resolveListen);
  });
  const mockPort = mockServer.address().port;

  const webOut = [];
  const webErr = [];
  const webUrl = await new Promise((resolveUrl, rejectUrl) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectUrl(error);
      else resolveUrl(value);
    };
    const timer = setTimeout(() => finish(null, new Error('DSH web server did not print a URL')), 45000);
    web = spawn(nodeExe, [
      bin, '--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', '0',
    ], {
      cwd: workspace,
      env: {
        ...childEnv,
        DEEPSEEK_API_KEY: 'agent-beat-test-key',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}`,
        AGENT_BEAT_QUESTION_ROOT: workspace,
        AGENT_BEAT_QUESTION_TIMEOUT_MS: String(WEB_TIMEOUT_MS),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    web.stdout.setEncoding('utf8').on('data', chunk => {
      webOut.push(chunk);
      const match = webOut.join('').match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/\S+)/);
      if (match) finish(match[1]);
    });
    web.stderr.setEncoding('utf8').on('data', chunk => { webErr.push(chunk); });
    web.on('error', error => finish(null, error));
    web.on('exit', code => {
      webServerStopped = true;
      stderrTail = webErr.join('');
      finish(null, new Error(`DSH web server exited ${code}: ${redact(stderrTail).slice(-400)}`));
    });
  });

  chromeProfile = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-web-chrome-'));
  chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0',
    '--remote-allow-origins=*', `--user-data-dir=${chromeProfile}`, webUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let chromeLog = '';
  const devtools = await new Promise((resolveDevtools, rejectDevtools) => {
    const timer = setTimeout(() => rejectDevtools(new Error('Chrome DevTools timeout')), 20000);
    chrome.stderr.on('data', chunk => {
      chromeLog += chunk.toString();
      const match = chromeLog.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolveDevtools(match[1]);
      }
    });
    chrome.on('exit', code => {
      clearTimeout(timer);
      rejectDevtools(new Error(`Chrome exited ${code}: ${chromeLog.slice(-400)}`));
    });
  });
  const devtoolsPort = new URL(devtools).port;
  let target;
  for (let attempt = 0; attempt < 80 && !target; attempt += 1) {
    const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
    target = targets.find(item => item.type === 'page' && item.url.startsWith(new URL(webUrl).origin));
    if (!target) await delay(100);
  }
  if (!target) throw new Error('DSH web page target not found');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveSocket, rejectSocket) => {
    socket.onopen = resolveSocket;
    socket.onerror = () => rejectSocket(new Error('DevTools socket failed'));
  });
  let nextId = 1;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = nextId++;
    pending.set(id, { resolve: resolveSend, reject: rejectSend });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const outcome = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (outcome.exceptionDetails) throw new Error('page evaluation failed');
    return outcome.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');

  let initialText = '';
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = await evaluate(`JSON.stringify({
      text: document.body?.innerText ?? null,
      editable: Boolean(document.querySelector('[contenteditable="true"]')),
      continueButton: [...document.querySelectorAll('button')].some(button => button.innerText.trim() === '继续'),
    })`);
    const parsed = state ? JSON.parse(state) : null;
    if (!parsed) { await delay(150); continue; }
    initialText = parsed.text ?? '';
    if (parsed.continueButton) {
      await evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(item => item.innerText.trim() === '继续');
        if (button) button.click();
        return true;
      })()`);
      await delay(300);
      continue;
    }
    if (initialText.includes('添加 API Key') || initialText.includes('登录 DeepSeek 账号')) {
      throw new Error('DSH web UI requires a provider credential (test env key was not used)');
    }
    if (parsed.editable && initialText.includes(workspaceTitle)) break;
    await delay(150);
  }
  checks.webUiRendered = Boolean(initialText) && initialText.includes(workspaceTitle) &&
    !initialText.includes('请选择模型') && !initialText.includes('添加 API Key');
  checks.modelReady = !initialText.includes('请选择模型') && !initialText.includes('添加 API Key');
  if (!initialText.includes(workspaceTitle)) throw new Error('DSH web UI did not show the isolated workspace');
  if (initialText.includes('添加 API Key')) throw new Error('DSH web model was not ready');
  if (initialText.includes('请选择模型')) throw new Error('DSH web model was not selected');

  const focused = await evaluate(`(() => {
    const editable = document.querySelector('[contenteditable="true"]');
    if (!editable) return false;
    editable.focus();
    return document.activeElement === editable;
  })()`);
  if (!focused) throw new Error('composer not focusable');
  await send('Input.insertText', { text: PROMPT });
  await delay(200);
  const composed = await evaluate(`document.querySelector('[contenteditable="true"]')?.innerText ?? null`);
  if (!composed || !composed.includes('agent-beat web probe')) throw new Error('prompt did not enter the composer');
  const sent = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送消息"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!sent) throw new Error('composer send button was unavailable');

  let questionShown = false;
  for (let attempt = 0; attempt < 160; attempt += 1) {
    const state = await evaluate(`JSON.stringify({
      confirm: [...document.querySelectorAll('[role="radio"]')]
        .some(node => (node.getAttribute('aria-label') ?? node.innerText).includes('Confirm probe')),
      reject: [...document.querySelectorAll('[role="radio"]')]
        .some(node => (node.getAttribute('aria-label') ?? node.innerText).includes('Reject probe')),
      submit: [...document.querySelectorAll('button')].some(node => node.innerText.trim() === '提交'),
    })`);
    const parsed = state ? JSON.parse(state) : null;
    if (parsed?.confirm && parsed?.reject && parsed?.submit) {
      questionShown = true;
      break;
    }
    await delay(150);
  }
  checks.questionCardShown = questionShown;
  checks.writeToolExposed = messageRequests[0]?.hasWriteTool === true;
  if (!questionShown) throw new Error('DSH web UI did not show the question card');
  const markerBefore = await readFile(join(workspace, '.question-probe.json'), 'utf8').catch(() => null);
  checks.noAutoAnswerBeforeClick = markerBefore === null;

  const selected = await evaluate(`(() => {
    const option = [...document.querySelectorAll('[role="radio"]')]
      .find(node => (node.getAttribute('aria-label') ?? node.innerText).includes('Confirm probe'));
    if (!option) return false;
    option.click();
    return true;
  })()`);
  let submitted = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    submitted = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(node => node.innerText.trim() === '提交');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    if (submitted) break;
    await delay(100);
  }
  checks.answerClicked = selected === true && submitted === true;
  if (!submitted) throw new Error('question could not be submitted in the DSH web UI');

  for (let attempt = 0; attempt < 160; attempt += 1) {
    const raw = await readFile(join(workspace, '.question-probe.json'), 'utf8').catch(() => null);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.ok === true && parsed?.pending === false && parsed?.answerCount === 1) {
          marker = parsed;
          break;
        }
      } catch {
        // The plugin writes once; ignore a partially visible intermediate read.
      }
    }
    await delay(150);
  }
  if (!marker) throw new Error('userQuestions probe did not resolve after the UI answer');
  checks.askTimedResolved = marker.ok === true && marker.pending === false &&
    marker.answerCount === 1 && Number.isSafeInteger(marker.elapsedMs) && marker.elapsedMs < WEB_TIMEOUT_MS;
  const answer = marker.answers?.find(item => item.id === 'confirm');
  checks.selectedConfirmProbe = Array.isArray(answer?.selected) && answer.selected.includes('Confirm probe');
  let file = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    file = await readFile(join(workspace, 'question-probe.txt'), 'utf8').catch(() => null);
    if (file === 'web question probe\n') break;
    await delay(100);
  }
  checks.fileWritten = file === 'web question probe\n';
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (messageRequests.length >= 2 && messageRequests[1]?.hasToolResult === true) break;
    await delay(100);
  }
  checks.modelReceivedToolResult = messageRequests.length >= 2 &&
    messageRequests[0].hasToolResult === false && messageRequests[1].hasToolResult === true;
  checks.handlerCompleted = handlerError === null;
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({
    ok, checks, agentRequests: messageRequests.length, messageRequests, marker,
    fileWritten: file, handlerError: handlerError?.message ?? null,
    stderr: redact(stderrTail).split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  if (process.exitCode !== 2) process.exitCode = 1;
  process.stderr.write(`DSH web UI probe failed: ${error?.message ?? error}\n`);
  if (stderrTail) process.stderr.write(`${redact(stderrTail).slice(-400)}\n`);
} finally {
  try { socket?.close(); } catch {}
  if (chrome && chrome.exitCode === null) {
    try { chrome.kill(); } catch {}
  }
  if (chromeProfile) await rm(chromeProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  if (web && web.exitCode === null) {
    try { web.kill(); } catch {}
    await delay(300);
  }
  if (mockServer) await new Promise(resolveClose => mockServer.close(resolveClose));
  if (testHome) await rm(testHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
