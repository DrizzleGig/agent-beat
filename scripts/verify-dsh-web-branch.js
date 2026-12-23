// Optional real DSH Web UI branch trial. It creates a temporary isolated DSH
// project and browser profile and uses a local mock model. The default probe
// exercises the digest-bound slash command. --workbench covers file rollback,
// a custom choice, a reviewed child draft and a newly recorded output.
// --discussion covers text detection, prompt anchoring and continuation.
// --lost-response hides the fork reply. --restart also stops and restarts DSH before adoption.
// Browser actions are automated. --capture writes only the test workbench.
import { spawn, spawnSync } from 'node:child_process';
import { closeTestPage } from './close-test-page.js';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { reviewDecision } from '../src/core/requests.js';
import { previewDshBranch, readDshAnchors } from '../src/hosts/dsh/anchors.js';
import { readDshBranches } from '../src/hosts/dsh/branches.js';
import { choose } from './fixture.js';
import { saveOutput } from './route-fixture.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const discussion = process.argv.includes('--discussion');
const reply = '我决定采用按订单去重的统计口径';
const second = '我默认关闭公开访问';
const answer = discussion ? '按用户汇总' : '使用版本三';
const briefPrefix = '请从 agent-beat 的改选节点';
const PROMPT = discussion ? 'agent-beat web branch probe: 建议一种订单统计方式' : 'agent-beat web branch probe: write report.txt through the write tool.';
const WORKSPACE_TITLE = 'agent-beat-web-branch-test';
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

function redact(text) {
  return String(text ?? '')
    .replace(/token=[^&\s"']+/gi, 'token=<redacted>')
    .replace(/https?:\/\/127\.0\.0\.1:\d+\/\S*/g, '<loopback-url>');
}

async function hasChildFile(root, name) {
  const queue = [root];
  while (queue.length) {
    const current = queue.pop();
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.includes(name)) return true;
      if (entry.isDirectory()) queue.push(join(current, entry.name));
    }
  }
  return false;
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
  messageStart('msg_web_branch_1'),
  ['content_block_start', {
    type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id: 'toolu_web_branch_write', name: 'write', input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify({
      file_path: 'report.txt', content: 'v2\n',
    }) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('tool_use'), messageStop,
];
const finalEvents = [
  messageStart('msg_web_branch_2'),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: discussion ? second + '。' + reply + '。' : 'DONE' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  messageDelta('end_turn'), messageStop,
];

const restart = process.argv.includes('--restart');
const lostResponse = restart || process.argv.includes('--lost-response');
const workbench = discussion || lostResponse || process.argv.includes('--workbench');
const checks = {
  prerequisites: false,
  profileCreated: false,
  bundleInstalled: false,
  workspaceConfigured: false,
  webUiRendered: false,
  modelReady: false,
  writeToolExposed: false,
  ...(discussion ? { textDetected: false, noImplicitCommit: false, secondChoice: false, ignored: false } : { fileWritten: false }),
  sessionAnchorRecorded: false,
  ...workbench ? { workbenchLoaded: false, previewShown: false, customChoice: false } :
    { commandPreviewOrConfirmTyped: false, commandSubmitted: false },
  decisionReverted: false,
  fileRestored: false,
  forkTransactionRecorded: false,
  branchJournalForked: false,
  childSessionPersisted: false,
  childInWorkspace: false,
  handlerCompleted: true,
};
let testHome;
let testBundle;
let workspace;
let mockServer;
let web;
let chrome;
let socket;
let chromeProfile;
let closePage;
let stderrTail = '';
let pageText = '';
let pageDebug = null;
let handlerError = null;
let messageRequests = [];
let decisionId;

try {
  const installDir = process.env.DSH_INSTALL_DIR;
  const nodeExe = process.env.DSH_NODE_EXECUTABLE;
  if (!installDir || !nodeExe) {
    process.stderr.write('Set DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this optional DSH web branch probe.\n');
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
  const profile = process.env.DSH_TEST_WEB_BRANCH_PROFILE ?? 'agentbeat-web-branch';
  const bin = join(installDir, 'lib', 'bin.js');
  testHome = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-web-branch-'));
  workspace = join(testHome, 'workspace');
  await mkdir(workspace, { recursive: true });

  await initLedger({ root: workspace });
  if (workbench && !discussion) {
    await setParticipationMode(workspace, {
      mode: 'every', expectedRevision: (await readLedger(workspace)).revision,
    }, 'local-terminal');
    checks.everyMode = (await readLedger(workspace)).participation.modeByScope.default === 'every';
  }
  if (!discussion) {
    await writeFile(join(workspace, 'contract.md'), '客户端需要 v2');
    await writeFile(join(workspace, 'report.txt'), 'v1\n');
    const planned = await planDecision(workspace, {
      title: 'Web 分支验证', question: '把报告升级到 v2？', kind: 'api', paths: ['report.txt'],
      evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
      options: [
        {
          id: 'a', label: '升级到 v2', action: '写入报告', recommended: true, recommendationReason: '客户端需要 v2',
          changes: [{ entity: 'report', key: 'version', from: 1, to: 2, evidenceId: 'contract' }],
        },
        { id: 'b', label: '保留 v1', action: '暂存', statusQuo: true, noChangeReason: '兼容旧客户端' },
      ],
    });
    decisionId = planned.decision.id;
    await reviewDecision(workspace, { id: decisionId }, {
      present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
    });
  }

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
  let bundle = REPO;
  if (lostResponse) {
    // Interrupt only the disposable plugin after the real host has returned.
    // There is no fault injection flag in the installed product.
    // Resolve the same installed runtime dependencies as the original plugin.
    testBundle = await mkdtemp(join(REPO, 'node_modules', '.agent-beat-web-probe-'));
    bundle = testBundle;
    for (const name of ['package.json', 'dsh', 'src', 'icon.svg', 'locale', 'skills']) {
      await cp(join(REPO, name), join(bundle, name), { recursive: true });
    }
    const entry = join(bundle, 'src', 'hosts', 'dsh', 'branch-action.js');
    const source = await readFile(entry, 'utf8');
    const marker = 'childSessionId = value?.sessionId;';
    if (!source.includes(marker)) throw new Error('Missing reply capture point');
    await writeFile(entry, source.replace(marker, "throw new Error('test-only lost host response');"));
  }
  const installed = spawnSync(nodeExe, [
    bin, 'plugin', '--profile', profile, 'add', bundle,
  ], { cwd: bundle, env: childEnv, encoding: 'utf8', timeout: 120000 });
  if (installed.status !== 0) {
    throw new Error(`failed to install agent-beat bundle: ${redact(installed.stderr || installed.stdout).slice(-500)}`);
  }
  checks.profileCreated = true;
  checks.bundleInstalled = true;

  const profileDir = join(testHome, 'profiles', profile);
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
          path: workspace, title: WORKSPACE_TITLE, sessionIds: [], createdAt: now, updatedAt: now,
        },
      },
    },
  }, null, 2) + '\n');
  await writeFile(join(profileDir, 'cordis.patch.yml'), [
    '# Isolated DSH web branch probe profile.',
    '- id: ui-settings-general',
    '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '- id: session-title-llm',
    '  disabled: true',
    '',
  ].join('\n'));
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
      const result = (body?.messages ?? []).flatMap(message =>
        Array.isArray(message.content) ? message.content : []).find(block => block?.type === 'tool_result');
      const hasToolResult = Boolean(result);
      if (text.includes('agent-beat web branch probe')) {
        const errorText = result?.is_error ? redact(JSON.stringify(result.content)).replaceAll(JSON.stringify(testHome).slice(1, -1), '<fixture>') : '';
        messageRequests.push({ toolCount: names.length, hasWriteTool: names.includes('write'), hasToolResult,
          ...(errorText && { toolError: errorText.slice(0, 300) }) });
      }
      if (text.includes(briefPrefix)) {
        checks.choiceReceived = text.includes(answer);
        if (!discussion && !text.includes('toolu_web_branch_replay')) {
          const replay = structuredClone(toolEvents);
          replay[1][1].content_block.id = 'toolu_web_branch_replay';
          replay[2][1].delta.partial_json = JSON.stringify({ file_path: 'report.txt', content: 'v3\n' });
          sse(res, replay);
        } else {
          const done = structuredClone(finalEvents);
          done[2][1].delta.text = '新路线已执行 · ' + answer;
          sse(res, done);
        }
      } else if (!discussion && names.includes('write') && !hasToolResult && text.includes('agent-beat web branch probe')) {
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

  function startWeb(port = '0') {
    const webOut = [], webErr = [];
    return new Promise((resolveUrl, rejectUrl) => {
      let settled = false;
      const finish = (value, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) rejectUrl(error);
        else resolveUrl(value);
      };
      const timer = setTimeout(() => {
        stderrTail = webErr.join('');
        finish(null, new Error('DSH web server did not print a URL within 120 seconds'));
      }, 120000);
      web = spawn(nodeExe, [
        bin, '--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', port,
      ], {
        cwd: workspace,
        env: {
          ...childEnv,
          DEEPSEEK_API_KEY: 'agent-beat-test-key',
          DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}`,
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
        stderrTail = webErr.join('');
        finish(null, new Error(`DSH web server exited ${code}: ${redact(stderrTail).slice(-400)}`));
      });
    });
  }
  const webUrl = await startWeb();

  chromeProfile = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-web-branch-chrome-'));
  chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0',
    '--remote-allow-origins=*', `--user-data-dir=${chromeProfile}`, webUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let chromeLog = '';
  const devtools = await new Promise((resolveDevtools, rejectDevtools) => {
    const timer = setTimeout(() => rejectDevtools(new Error('Chrome DevTools timeout')), 60000);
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
  closePage = () => closeTestPage(socket, devtoolsPort, target.id);
  await new Promise((resolveSocket, rejectSocket) => {
    socket.onopen = resolveSocket;
    socket.onerror = () => rejectSocket(new Error('DevTools socket failed'));
  });
  let nextId = 1;
  const pending = new Map();
  const disconnected = () => {
    for (const request of pending.values()) request.reject(new Error('Isolated browser disconnected'));
    pending.clear();
  };
  socket.onclose = disconnected;
  socket.onerror = disconnected;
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
    if (socket.readyState !== WebSocket.OPEN) return rejectSend(new Error('Isolated browser is closed'));
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectSend(new Error('DevTools did not acknowledge ' + method));
    }, 30000);
    pending.set(id, {
      resolve: result => { clearTimeout(timer); resolveSend(result); },
      reject: error => { clearTimeout(timer); rejectSend(error); },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const outcome = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (outcome.exceptionDetails) throw new Error('page evaluation failed');
    return outcome.result?.value;
  };
  const readText = async () => (await evaluate('document.body?.innerText ?? ""')) ?? '';
  const pressEnter = async () => {
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
  };
  const clearComposer = async () => {
    await evaluate(`(() => {
      const editable = document.querySelector('[contenteditable="true"]');
      if (!editable) return false;
      editable.focus();
      document.execCommand('selectAll');
      document.execCommand('delete');
      return true;
    })()`);
    await delay(100);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  const capture = process.argv.includes('--capture');
  if (capture) await send('Emulation.setDeviceMetricsOverride', {
    width: 1600, height: 864, deviceScaleFactor: 1, mobile: false,
  });

  async function openWorkspace() {
    let initialText = '';
    // On a cold start the composer can render before the workspace reconnects.
    for (let attempt = 0; attempt < 300; attempt += 1) {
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
      if (parsed.editable && initialText.includes(WORKSPACE_TITLE) && !initialText.includes('重新连接中')) return initialText;
      await delay(150);
    }
    pageText = initialText;
    throw new Error('The isolated workspace and composer did not become ready');
  }
  const initialText = await openWorkspace();
  pageText = initialText;
  checks.webUiRendered = Boolean(initialText) && initialText.includes(WORKSPACE_TITLE);
  checks.modelReady = !initialText.includes('请选择模型') && !initialText.includes('添加 API Key');
  if (!checks.webUiRendered) throw new Error('DSH web UI did not show the isolated workspace');
  if (!checks.modelReady) throw new Error('DSH web model was not ready');

  const focused = await evaluate(`(() => {
    const editable = document.querySelector('[contenteditable="true"]');
    if (!editable) return false;
    editable.focus();
    return document.activeElement === editable;
  })()`);
  if (!focused) throw new Error('composer not focusable');
  await clearComposer();
  await send('Input.insertText', { text: PROMPT });
  await delay(200);
  const composed = await evaluate(`document.querySelector('[contenteditable="true"]')?.innerText ?? null`);
  if (!composed || !composed.includes('agent-beat web branch probe')) throw new Error('prompt did not enter the composer');
  const sent = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送消息"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!sent) throw new Error('composer send button was unavailable');

  let anchor = null;
  if (discussion) {
    for (let attempt = 0; attempt < 120 && !(await readText()).includes(reply); attempt++) await delay(150);
    checks.noImplicitCommit = (await readLedger(workspace)).decisions.length === 0;
  } else {
    for (let attempt = 0; attempt < 160; attempt += 1) {
      try {
        const ledger = await readLedger(workspace);
        const anchors = await readDshAnchors(workspace, { ledger });
        if (anchors.anchors.length === 1) { anchor = anchors.anchors[0]; break; }
      } catch {
        // The adapter writes the anchor after the artifact record; poll until present.
      }
      await delay(150);
    }
    checks.fileWritten = (await readFile(join(workspace, 'report.txt'), 'utf8').catch(() => null)) === 'v2\n';
    checks.sessionAnchorRecorded = Boolean(anchor) && anchor.decisionId === decisionId &&
      anchor.tool === 'write' && anchor.eventType === 'tool/call';
    if (!checks.sessionAnchorRecorded) {
      pageDebug = { text: await readText().catch(() => ''), requests: messageRequests };
      const state = await readLedger(workspace);
      throw new Error('DSH web UI write did not produce a session anchor ' + JSON.stringify({
        requests: messageRequests, fileWritten: checks.fileWritten,
        artifacts: state.artifacts.map(a => a.status), revision: state.revision,
      }));
    }
  }
  checks.writeToolExposed = messageRequests[0]?.hasWriteTool === true;

  // A branch journal can be on disk while the web client is still waiting
  // for the new snapshot. Poll the expected UI state, never replay a mutation.
  async function waitForUI(label, expression) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate(expression)) return;
      await delay(125);
    }
    pageText = await readText();
    throw new Error('Page did not reach ' + label);
  }
  async function captureWorkbench(stage) {
    await delay(200);
    const clip = await evaluate(`(() => {
      const node = document.querySelector('.ab-workbench');
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height, scale: 1 };
    })()`);
    const shot = await send('Page.captureScreenshot', { format: 'png', clip });
    const destination = process.env.AGENT_BEAT_UI_CAPTURE_DIR;
    await writeFile(destination ? join(destination, 'dsh-' + stage + '.png') :
      join(REPO, 'docs', 'phase-11-' + stage + '.png'), Buffer.from(shot.data, 'base64'));
  }
  async function click(label) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const pressed = await evaluate(`(() => {
        const label = ${JSON.stringify(label)};
        const element = [...document.querySelectorAll('button,[role=button],[title]')].find(el =>
          !el.disabled && (!el.closest('.ab-workbench') || el.getClientRects().length) &&
          [el.getAttribute('title'), el.getAttribute('aria-label'), el.innerText?.split('\\n')[0]].includes(label));
        if (element) element.click();
        return Boolean(element);
      })()`);
      if (pressed) { await delay(450); return; }
      await delay(150);
    }
    pageText = await readText();
    throw new Error('Missing action ' + label);
  }
  async function input(label, text) {
    await waitForUI(label, `!!document.querySelector('.ab-workbench [aria-label="' + ${JSON.stringify(label)} + '"]')`);
    const ok = await evaluate(`(() => {
      const field = document.querySelector('.ab-workbench [aria-label="' + ${JSON.stringify(label)} + '"]');
      if (!field?.getClientRects().length) return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event('input',{ bubbles: true }));
      return true;
    })()`);
    if (!ok) { pageText = await readText(); throw new Error('Missing field ' + label); }
    await delay(200);
  }

  if (workbench) {
    await click('打开右侧边栏');
    await click('Agent Beat 决策树');
    if (discussion) {
      await waitForUI('two suggestions', `document.querySelector('.ab-workbench [aria-label="选择补录建议"]')?.options.length === 3`);
      await evaluate(`(() => {
        const list = document.querySelector('.ab-workbench [aria-label="选择补录建议"]');
        if (!list || list.options.length !== 3) throw Error('Expected two suggestions and manual entry');
        list.selectedIndex = 1;
        list.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitForUI('selected quote', `document.querySelector('[aria-label="讨论原文"]')?.value === ${JSON.stringify(reply)}`);
      checks.textDetected = (await evaluate(`document.querySelector('[aria-label="讨论原文"]')?.value`)) === reply;
      await input('要决定什么', 'Web 分支验证 · 统计口径');
      await input('现有选择', '按明细');
      await input('另一种选择', '按订单');
      await input('新方案待办（可选）', '复核订单样本');
      await input('期限（可选）', '下周五');
      const beforePreview = (await readLedger(workspace)).revision;
      await click('预览提案');
      checks.capturePreview = (await readLedger(workspace)).revision === beforePreview &&
        await evaluate("document.querySelector('.ab-workbench').innerText.includes('复核订单样本')");
      await click('返回修改');
      checks.editProposal = await evaluate("document.querySelector('[aria-label=\"期限（可选）\"]').value === '下周五'");
      await click('预览提案');
      await click('加入决策树，等待确认');
      await waitForUI('captured decision', `document.querySelector('.ab-workbench')?.innerText.includes('已加入决策树')`);
      const captured = await readLedger(workspace);
      decisionId = captured.decisions[0]?.id;
      anchor = (await readDshAnchors(workspace)).creationAnchors[0];
      checks.sessionAnchorRecorded = Boolean(anchor && anchor.eventType === 'user/message' &&
        Number.isSafeInteger(anchor.eventSeq) && captured.decisions[0].status === 'proposed');
      await click('选择 change · 按订单');
      await click('选择并确认');
      await click('结果与依据');
      await click('标记完成');
      await waitForUI('task done', "document.querySelector('.ab-task')?.innerText.includes('已完成')");
      checks.taskDone = (await readLedger(workspace)).obligations[0]?.status === 'done';
      await click('重新打开');
      await click('免除');
      await input('免除原因', '已经并入总体验收');
      await click('确认免除');
      await waitForUI('waived task', "document.querySelector('.ab-task')?.innerText.includes('已免除')");
      checks.taskHistory = await evaluate("document.querySelector('.ab-task details')?.textContent.includes('已经并入总体验收')");
      await click('重新打开');
      checks.taskReopen = (await readLedger(workspace)).obligations[0]?.status === 'open';
      await click('查看建议');
      await waitForUI('remaining quote', `document.querySelector('[aria-label="讨论原文"]')?.value === ${JSON.stringify(second)}`);
      checks.secondChoice = (await evaluate(`document.querySelector('[aria-label="讨论原文"]')?.value`)) === second;
      const beforeIgnore = await readLedger(workspace);
      await click('忽略此条');
      await waitForUI('dismissed suggestion', `document.querySelector('.ab-workbench')?.innerText.includes('已忽略此条建议')`);
      checks.ignored = !(await evaluate(`!!document.querySelector('[aria-label="选择补录建议"]')`)) &&
        (await readLedger(workspace)).integrity.ledgerHash === beforeIgnore.integrity.ledgerHash;
    }
    if (!discussion) {
      const narrow = await evaluate("!document.querySelector('.ab-search input')?.getClientRects().length");
      if (narrow) await click('展开决策路线');
      await input('搜索问题、选项或编号', 'report.txt:2');
      checks.noWrongLine = await evaluate("document.querySelectorAll('.ab-tree-scroll .ab-node').length === 0");
      await input('搜索问题、选项或编号', 'report.txt:1');
      await waitForUI('matched line', "document.querySelector('.ab-detail')?.textContent.includes('report.txt · 第 1 行')");
      checks.lineSearch = await evaluate("document.querySelectorAll('.ab-tree-scroll .ab-node').length === 1");
      await click('清空搜索');
      if (narrow) await click('收起决策路线');
    }
    await click('查看附近公开对话');
    await waitForUI('public context', `document.querySelector('.ab-workbench')?.innerText.includes(${JSON.stringify(PROMPT)})`);
    const text = await evaluate(`document.querySelector('.ab-workbench')?.innerText`);
    checks.workbenchLoaded = Boolean(text?.includes('Web 分支验证') && text?.includes('当时采用'));
    checks.publicMessage = text?.includes(PROMPT) === true;
    await click('查看改选影响');
    await waitForUI('branch preview', `document.querySelector('.ab-workbench')?.innerText.includes('将撤回 1 个决定')`);
    checks.previewShown = (await readText()).includes('将撤回 1 个决定');
    checks.impactCost = await evaluate(`document.querySelector('.ab-detail')?.innerText.includes(
      ${JSON.stringify(discussion ? '文件无变化' : '恢复 1 个文件')}) && document.activeElement?.classList.contains('ab-question')`);
    await input('输入 revert ' + decisionId + ' 确认', 'revert ' + decisionId);
    if (capture && !discussion) await captureWorkbench('impact');
    await click('确认回退并分叉对话');
  } else {
    // Type the human command into the real composer. The command has an input
    // descriptor, so the UI first turns it into a leading claim; a second Enter
    // submits the arguments if the first only accepted the command token.
    await clearComposer();
    await send('Input.insertText', { text: (await previewDshBranch(workspace, { id: decisionId })).applyInHost.command });
    await delay(250);
    const commandDraft = await evaluate(`document.querySelector('[contenteditable="true"]')?.innerText ?? null`);
    checks.commandPreviewOrConfirmTyped = Boolean(commandDraft && commandDraft.includes('agent-beat branch'));
    await pressEnter();
    await delay(400);
    await pressEnter();
    checks.commandSubmitted = true;
  }

  let ledger = null;
  let branch = null;
  let recoveredId = null;
  let beforeAdopt;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    try {
      ledger = await readLedger(workspace);
      const journal = await readDshBranches(workspace, { ledger });
      branch = journal.branches.find(item => item.decisionId === decisionId) ?? null;
      if (branch?.status === 'forked' && branch.childSessionId) break;
    } catch {
      // The command runs asynchronously after the UI submission; poll the result.
    }
    if (lostResponse && !recoveredId && branch?.errorCode === 'UNCONFIRMED') {
      checks.pendingAfterLoss = branch.status === 'forking' && branch.childSessionId === null;
      const stored = await readFile(join(testHome, 'storages', 'workspace.json'), 'utf8')
        .then(JSON.parse).catch(() => null);
      const ids = stored?.tables?.workspaces?.[workspaceId]?.sessionIds ?? [];
      recoveredId = ids.find(id => id !== anchor.sessionId);
      if (!recoveredId) { await delay(150); continue; }
      checks.singleChild = ids.length === 2 && ids.includes(anchor.sessionId);
      beforeAdopt = ledger.integrity.ledgerHash;
      const field = `Boolean(document.querySelector('[aria-label="子会话编号"]'))`;
      await waitForUI('recovery', field);
      if (restart) {
        // Only the subprocess started by this test is stopped. Keep the
        // profile and browser origin but reload the client from the new DSH.
        const previous = web;
        await send('Page.navigate', { url: 'about:blank' });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('DSH did not stop')), 15000);
          previous.once('exit', () => { clearTimeout(timer); resolve(); });
          if (!previous.kill()) { clearTimeout(timer); reject(new Error('Cannot stop test DSH')); }
        });
        const restartedUrl = await startWeb(new URL(webUrl).port);
        checks.newHostProcess = web.pid !== previous.pid && (previous.exitCode !== null || previous.signalCode !== null);
        await send('Page.navigate', { url: restartedUrl });
        await delay(500);
        pageText = await openWorkspace();
        if (!await evaluate("Boolean(document.querySelector('.ab-workbench'))")) {
          if (await evaluate("Boolean(document.querySelector('[aria-label=\"打开右侧边栏\"]'))")) await click('打开右侧边栏');
          await click('Agent Beat 决策树');
        }
        await waitForUI('recovery after host restart', field);
        const resumed = (await readDshBranches(workspace)).branches.find(b => b.id === branch.id);
        checks.pendingAfterRestart = resumed?.status === 'forking' && resumed.childSessionId === null &&
          resumed.parentSessionId === anchor.sessionId && resumed.transactionId === branch.transactionId;
      } else {
        await click('刷新');
        await waitForUI('recovery after refresh', field);
      }
      checks.recoveryFirst = await evaluate("document.querySelector('.ab-work .ab-next')?.innerText.includes('核对子会话并认领')") === true;
      checks.noRetry = !(await readText()).includes('仅重试分叉');
      await input('子会话编号', recoveredId);
      await click('核验并认领子会话');
    }
    await delay(150);
  }
  if (lostResponse) {
    checks.adoptedChild = Boolean(recoveredId && branch?.childSessionId === recoveredId);
    checks.adoptReadOnly = ledger?.integrity.ledgerHash === beforeAdopt && ledger?.transactions.length === 1;
    checks.inheritedBoundary = branch?.childInheritedEventCount === anchor.eventSeq + 1;
  }
  checks.handlerCompleted = handlerError === null;
  if (!ledger) ledger = await readLedger(workspace);
  const original = ledger.decisions.find(item => item.id === decisionId);
  const transaction = ledger.transactions.find(item => item.decisionIds?.includes(decisionId));
  checks.decisionReverted = original?.status === 'superseded';
  checks.forkTransactionRecorded = transaction?.action === 'revert' &&
    transaction?.confirmedBy === (workbench ? 'dsh-workbench' : 'dsh-command') && original?.revertedBy === transaction?.id;
  if (discussion) {
    delete checks.fileRestored;
    checks.textOnly = ledger.artifacts.length === 0 && branch?.parentEventSeq === anchor?.eventSeq;
  } else checks.fileRestored = (await readFile(join(workspace, 'report.txt'), 'utf8').catch(() => null)) === 'v1\n';
  checks.branchJournalForked = branch?.status === 'forked' && typeof branch.childSessionId === 'string';
  if (branch?.childSessionId) {
    checks.childSessionPersisted = await hasChildFile(testHome, branch.childSessionId);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        const stored = JSON.parse(await readFile(join(testHome, 'storages', 'workspace.json'), 'utf8'));
        const members = stored.tables?.workspaces?.[workspaceId]?.sessionIds ?? [];
        checks.childInWorkspace = members.includes(anchor.sessionId) && members.includes(branch.childSessionId);
        if (lostResponse && checks.childInWorkspace) checks.singleChild &&= members.length === 2;
      } catch {
        checks.childInWorkspace = false;
      }
      if (checks.childInWorkspace) break;
      await delay(100);
    }
  }
  if (workbench && checks.branchJournalForked) {
    const custom = `[...document.querySelectorAll('.ab-workbench summary')].find(s => s.innerText === '自定义我的选择')`;
    await waitForUI('fork choice editor', `Boolean(${custom})`);
    if (capture && !discussion) await captureWorkbench('choose');
    await evaluate(`${custom}.click()`);
    await input('自定义原文', answer);
    await input('目标值', discussion ? '按用户' : '3');
    // Exercise the real client in a narrow sidebar without changing the DSH profile.
    const width = await evaluate(`document.querySelector('.ab-workbench').style.width`);
    await evaluate(`document.querySelector('.ab-workbench').style.width = '360px'`);
    checks.workNext = await evaluate(`document.querySelector('.ab-work .ab-next')?.innerText.includes('确认改选方案')`);
    await click('展开决策路线');
    await evaluate("document.querySelector('.ab-search input').focus()");
    for (const key of ['ArrowDown', 'Home', 'End']) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key });
      await delay(100);
    }
    checks.keyboardRoute = await evaluate(`document.activeElement?.classList.contains('ab-node') &&
      document.activeElement.getAttribute('aria-pressed') === 'true' &&
      document.activeElement.title.startsWith('${transaction.forkId} ·')`);
    await click('收起分支 ' + decisionId);
    checks.collapsed = await evaluate(`document.querySelectorAll('.ab-tree-scroll .ab-node').length === 1`);
    await click('历史');
    await click('交给你决定，前往 ' + original.title);
    await waitForUI('unsaved choice editor', `document.querySelector('[aria-label="自定义原文"]')?.getClientRects().length > 0`);
    checks.jumpFocus = await evaluate("document.activeElement?.classList.contains('ab-detail')");
    checks.inputPreserved = await evaluate(`document.querySelector('[aria-label="自定义原文"]').value === ${JSON.stringify(answer)}
      && document.querySelector('[aria-label="目标值"]').value === ${JSON.stringify(discussion ? '按用户' : '3')}`);
    checks.narrowNavigation = await evaluate(`(() => {
      const root = document.querySelector('.ab-workbench');
      return root.querySelector('.ab-mobile.ab-route-toggle').getAttribute('aria-expanded') === 'false' &&
        root.querySelectorAll('.ab-tree-scroll .ab-node').length === 2 &&
        [...root.querySelectorAll('.ab-panel,.ab-detail,.ab-top,.ab-route,.ab-pick,.ab-work')].every(el => el.scrollWidth <= el.clientWidth + 1);
    })()`);
    await click('保存自定义草稿');
    await click('核对草稿');
    checks.inlineConfirm = await evaluate(`(() => {
      const review = document.querySelector('.ab-box .ab-confirm');
      const option = document.querySelector('.ab-pick');
      return !!review && !!option && review.getBoundingClientRect().bottom <= option.getBoundingClientRect().top &&
        document.querySelector('.ab-detail').scrollWidth <= 361;
    })()`);
    if (capture && !discussion) await captureWorkbench('narrow');
    await click('选择并确认');
    await waitForUI('confirmed choice', `document.querySelector('.ab-workbench')?.innerText.includes('生成续接摘要')`);
    await evaluate(`document.querySelector('.ab-workbench').style.width = ${JSON.stringify(width)}`);
    if (capture && !discussion) await captureWorkbench('workbench');
    await click('生成续接摘要');
    await waitForUI('new brief', `!!document.querySelector('[aria-label="续接摘要"]')`);
    checks.resumeShown = (await evaluate(`document.querySelector('[aria-label="续接摘要"]')?.value`))?.includes(answer) === true;
    const fork = (await readLedger(workspace)).decisions.find(d => d.id === transaction.forkId);
    checks.customChoice = fork?.chosen?.customText === answer && fork.chosen.changes[0].to === (discussion ? '按用户' : 3);
    await click('打开子会话并填入摘要');
    for (let i = 0; i < 60; i++) {
      const draft = await evaluate(`document.querySelector('[contenteditable="true"]')?.innerText`);
      if (draft?.includes(briefPrefix) && draft.includes(answer)) { checks.childDraft = true; break; }
      await delay(100);
    }
    if (!checks.childDraft) { pageText = await readText(); throw new Error('Child composer did not receive the reviewed brief'); }
    checks.notSentAutomatically = checks.choiceReceived === undefined;
    // The browser driver acts as the user in this disposable mock-only project.
    await click('发送消息');
    for (let i = 0; i < 100 && !(await readText()).includes('新路线已执行'); i++) await delay(100);
    checks.childResponded = Boolean(checks.choiceReceived && (await readText()).includes('新路线已执行'));
    if (!discussion) {
      const updated = await readLedger(workspace);
      checks.forkOutput = (await readFile(join(workspace, 'report.txt'), 'utf8')) === 'v3\n' &&
        updated.artifacts.some(a => a.decisionId === fork.id && a.status === 'recorded');
      // Opening a child session can close the source workspace's sidebar.
      if (!await evaluate("!!document.querySelector('.ab-workbench')?.getClientRects().length")) {
        if (await evaluate(`!!document.querySelector('[aria-label="打开右侧边栏"],[title="打开右侧边栏"]')`)) {
          await click('打开右侧边栏');
        }
        if (!await evaluate("!!document.querySelector('.ab-workbench')?.getClientRects().length")) {
          await click('Agent Beat 决策树');
        }
      }
      await click('刷新');
      await click('对照两次登记结果');
      await waitForUI('output comparison', "document.querySelectorAll('.ab-pair code').length === 2");
      checks.comparison = await evaluate(`(() => {
        const cells = document.querySelectorAll('.ab-pair code');
        return cells[0].textContent.includes('v2') && cells[1].textContent.includes('v3');
      })()`);
      // Only the fixture appends this dependent output, after the child
      // session has written and registered the actual replacement.
      const appendix = 'chapters-' + 'review-'.repeat(11) + 'route-appendix.md';
      const extra = await choose(workspace, { paths: [appendix], key: 'appendix', dependsOn: [fork.id] });
      await saveOutput(workspace, extra, { [appendix]: 'v2\n' });
      const prior = await readLedger(workspace);
      await click('刷新');
      await click('对照整条路线');
      await waitForUI('route comparison', "document.querySelector('.ab-workbench')?.innerText.includes('整条路线的登记结果')");
      const compared = await evaluate("document.querySelector('.ab-workbench')?.innerText");
      checks.dependentOutput = compared.includes('改选路线　' + fork.id + ' → ' + extra) &&
        compared.includes('route-appendix.md') && compared.includes('相对参照新增文件');
      checks.compareFocus = await evaluate(`document.activeElement?.dataset.comparison === 'true'`);
      // Give only this test sidebar a dark parent, the same theme signal
      // used by Web and Desktop. No host theme preference is changed.
      const style = await evaluate(`(() => {
        const root = document.querySelector('.ab-workbench');
        const before = [root.style.width, root.parentElement.style.backgroundColor];
        root.style.width = '340px';
        root.parentElement.style.backgroundColor = 'rgb(20, 26, 24)';
        return before;
      })()`);
      await waitForUI('dark theme', "document.querySelector('.ab-workbench')?.hasAttribute('data-dark')");
      checks.darkLongPath = await evaluate(`(() => {
        const root = document.querySelector('.ab-workbench');
        const cells = [...root.querySelectorAll('.ab-pair code')];
        return root.innerText.includes(${JSON.stringify(appendix)}) && getComputedStyle(root).colorScheme === 'dark' &&
          cells.length >= 2 && cells[0].getBoundingClientRect().bottom <= cells[1].getBoundingClientRect().top &&
          getComputedStyle(cells[0]).backgroundColor !== getComputedStyle(cells[1]).backgroundColor &&
          [...root.querySelectorAll('.ab-panel,.ab-detail,.ab-work,.ab-box,.ab-pair,code')].every(el => el.scrollWidth <= el.clientWidth + 1);
      })()`);
      if (capture && process.env.AGENT_BEAT_UI_CAPTURE_DIR) {
        await evaluate("document.querySelector('.ab-pair')?.closest('.ab-box')?.scrollIntoView({block:'start'})");
        await captureWorkbench('dark-route');
      }
      await evaluate(`(() => {
        const root = document.querySelector('.ab-workbench');
        [root.style.width, root.parentElement.style.backgroundColor] = ${JSON.stringify(style)};
      })()`);
      await click('对照两次登记结果');
      await waitForUI('direct output only', "document.querySelector('.ab-workbench')?.innerText.includes('两次登记的文件结果')");
      checks.directOutputOnly = (await evaluate("document.querySelectorAll('.ab-pair code').length")) === 2;
      checks.comparisonReadOnly = (await readLedger(workspace)).revision === prior.revision;
    }
  }
  pageText = await readText().catch(() => pageText);
  if (!checks.decisionReverted || !checks.branchJournalForked) {
    pageDebug = { text: pageText.slice(-3000), requests: messageRequests };
  }

  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({
    ok, checks, decisionId, anchor, branch, transaction: transaction ? {
      id: transaction.id, action: transaction.action, confirmedBy: transaction.confirmedBy,
      forkId: transaction.forkId, decisionIds: transaction.decisionIds,
    } : null,
    ledgerState: {
      decisionStatus: original?.status, forkDecisionId: transaction?.forkId ?? null,
      artifactStatus: ledger.artifacts.find(item => item.decisionId === decisionId)?.status ?? null,
      reportText: await readFile(join(workspace, 'report.txt'), 'utf8').catch(() => null),
    },
    messageRequests, pageDebug, handlerError: handlerError?.message ?? null,
    pageTextTail: pageText.slice(-1200),
    stderr: redact(stderrTail).split(/\r?\n/).filter(Boolean).slice(-10),
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  if (process.exitCode !== 2) process.exitCode = 1;
  process.stderr.write(`DSH web branch probe failed: ${error?.message ?? error}\n`);
  if (stderrTail) process.stderr.write(`${redact(stderrTail).slice(-500)}\n`);
  if (pageText) process.stderr.write(`page text tail: ${pageText.slice(-1200)}\n`);
} finally {
  if (closePage) await closePage().catch(() => {});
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
  if (testBundle) await rm(testBundle, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (testHome) await rm(testHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
