// Optional browser smoke check for the loopback panel. Creates a disposable
// project and a temporary Chrome profile, then uses the DevTools protocol to
// confirm initial render, safe scripted text, live refresh, the recent
// timeline, preview/health actions and a controlled revert.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactOperation, decideDecision, initLedger, planDecision, readLedger } from '../src/core/index.js';
import { startPanel } from '../src/panel/server.js';
import { reviewDecision } from '../src/core/requests.js';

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

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const root = await mkdtemp(join(tmpdir(), 'agent-beat-panel-ui-'));
const profile = await mkdtemp(join(tmpdir(), 'agent-beat-chrome-'));
let panel;
let chrome;
let socket;
try {
  const browser = chromePath();
  if (!browser) {
    console.error('Chrome or Edge was not found; set CHROME_PATH to run this check.');
    process.exitCode = 1;
    throw new Error('browser unavailable');
  }
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');
  await writeFile(join(root, 'src.txt'), 'v1');
  const scriptedTitle = '升级接口 <img src=x onerror="window.__pwned=1">';
  await planDecision(root, {
    title: scriptedTitle,
    question: '现在切换到 v2，还是保留 v1？',
    kind: 'api',
    paths: ['src.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: '客户端需要 v2' }],
    options: [
      {
        id: 'a', label: '切换到 v2', action: '修改接口，并补迁移说明', recommended: true,
        recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'repo.api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
        obligations: ['补迁移说明'],
      },
      { id: 'b', label: '保留 v1', action: '暂缓迁移', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  });
  panel = await startPanel({ root });
  chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0',
    '--remote-allow-origins=*', `--user-data-dir=${profile}`, panel.launchUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let browserLog = '';
  const devtools = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 20000);
    chrome.stderr.on('data', chunk => {
      browserLog += chunk.toString();
      const match = browserLog.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    chrome.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited ${code}: ${browserLog.slice(-400)}`));
    });
  });
  const devtoolsPort = new URL(devtools).port;
  let target;
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
    target = targets.find(item => item.type === 'page' && item.url.startsWith(panel.origin));
    if (!target) await delay(100);
  }
  if (!target) throw new Error('panel page target not found');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('DevTools socket failed'));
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
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const outcome = await send('Runtime.evaluate', { expression, returnByValue: true });
    return outcome.exceptionDetails ? null : outcome.result?.value;
  };
  await send('Runtime.enable');
  let initial = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    initial = await evaluate(`JSON.stringify({
      ready: document.readyState,
      title: document.title,
      appHidden: document.getElementById('app')?.hidden ?? null,
      authHidden: document.getElementById('auth')?.hidden ?? null,
      summary: document.getElementById('summary')?.innerText ?? null,
      pending: document.getElementById('pending')?.innerText ?? null,
      timeline: document.getElementById('timeline')?.innerText ?? null,
      detail: document.getElementById('detail')?.innerText ?? null,
      scriptedImage: document.querySelector('img') !== null,
      pwned: window.__pwned === 1
    })`);
    initial = initial ? JSON.parse(initial) : null;
    if (initial?.appHidden === false) break;
    await delay(100);
  }
  if (!initial || initial.appHidden !== false) throw new Error('panel did not render in the browser');

  await decideDecision(root, { id: 'd-0001', optionId: 'a' });
  let updated = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    updated = await evaluate(`JSON.stringify({
      stamp: document.getElementById('stamp')?.innerText ?? null,
      routes: document.getElementById('routes')?.innerText ?? null,
      detail: document.getElementById('detail')?.innerText ?? null,
      pwned: window.__pwned === 1,
      scriptedImage: document.querySelector('img') !== null
    })`);
    updated = updated ? JSON.parse(updated) : null;
    if (updated?.detail?.includes('待确认草稿')) break;
    await delay(150);
  }
  const checks = {
    pageRendered: initial.appHidden === false && initial.authHidden === true,
    pendingVisible: initial.pending.includes('d-0001') && initial.detail.includes('升级接口'),
    evidenceVisible: initial.detail.includes('客户端需要 v2'),
    optionVisible: initial.detail.includes('切换到 v2'),
    timelineVisible: Boolean(initial.timeline?.includes('初始化项目')) &&
      initial.timeline.includes('提出决定'),
    scriptSafe: initial.scriptedImage === false && initial.pwned === false &&
      initial.detail.includes('<img src=x onerror="window.__pwned=1">'),
    liveRefresh: Boolean(updated?.stamp?.includes('r2')) && updated.detail.includes('待确认草稿') &&
      updated.pwned === false && updated.scriptedImage === false,
  };

  await evaluate(`window.prompt = () => 'decide d-0001 a'; window.alert = () => {}; true`);
  const clickedDecision = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent.startsWith('确认 a ·'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  let decisionLedger = null;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    decisionLedger = await readLedger(root).catch(() => null);
    if (decisionLedger?.decisions?.find(item => item.id === 'd-0001')?.status === 'committed') break;
    await delay(150);
  }
  checks.decisionConfirmed = clickedDecision === true && Boolean(decisionLedger) &&
    decisionLedger.requests.find(item => item.decisionId === 'd-0001' && item.status === 'consumed')
      ?.confirmedBy === 'local-panel';
  if (decisionLedger?.decisions?.find(item => item.id === 'd-0001')?.status !== 'committed') {
    throw new Error('panel did not confirm the decision');
  }
  await artifactOperation(root, { id: 'd-0001', operationId: 'op-preview', phase: 'prepare' });
  await writeFile(join(root, 'src.txt'), 'v2');
  await artifactOperation(root, { id: 'd-0001', operationId: 'op-preview', phase: 'record' });
  const recordedRevision = (await readLedger(root)).revision;
  let committed = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    committed = await evaluate(`JSON.stringify({
      stamp: document.getElementById('stamp')?.innerText ?? null,
      detail: document.getElementById('detail')?.innerText ?? null,
      pwned: window.__pwned === 1,
      scriptedImage: document.querySelector('img') !== null
    })`);
    committed = committed ? JSON.parse(committed) : null;
    if (committed?.stamp?.includes('r' + recordedRevision) &&
        committed.detail?.includes('预览回退') && committed.detail.includes('src.txt')) break;
    await delay(150);
  }
  checks.fieldLocation = Boolean(committed?.detail?.includes('repo.api.version · 已对应 · 第 1 行'));
  const clickedPreview = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent === '预览改选分支');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  let previewState = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    previewState = await evaluate(`JSON.stringify({
      stamp: document.getElementById('stamp')?.innerText ?? null,
      detail: document.getElementById('detail')?.innerText ?? null,
      pwned: window.__pwned === 1,
      scriptedImage: document.querySelector('img') !== null
    })`);
    previewState = previewState ? JSON.parse(previewState) : null;
    if (previewState?.detail?.includes('受影响文件') &&
        previewState.detail.includes('agent-beat revert --id d-0001')) break;
    await delay(150);
  }
  checks.previewOffered = Boolean(committed?.detail?.includes('回退与改选') &&
    committed.detail.includes('预览改选分支'));
  checks.previewRendered = clickedPreview === true && Boolean(previewState?.detail?.includes('只读预览')) &&
    previewState.detail.includes('src.txt') &&
    previewState.detail.includes('agent-beat revert --id d-0001 --fork --apply') &&
    previewState.pwned === false && previewState.scriptedImage === false;
  const clickedHealth = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent === '健康检查');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  let healthState = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    healthState = await evaluate(`JSON.stringify({
      healthHidden: document.getElementById('healthbox')?.hidden ?? null,
      health: document.getElementById('healthchecks')?.innerText ?? null,
      pwned: window.__pwned === 1,
      scriptedImage: document.querySelector('img') !== null
    })`);
    healthState = healthState ? JSON.parse(healthState) : null;
    if (healthState?.healthHidden === false && healthState.health?.includes('账本完整性')) break;
    await delay(150);
  }
  checks.healthRendered = clickedHealth === true && healthState?.healthHidden === false &&
    healthState.health.includes('账本完整性') && healthState.health.includes('通过') &&
    healthState.pwned === false && healthState.scriptedImage === false;

  await evaluate(`window.prompt = () => 'revert d-0001'; window.alert = () => {}; true`);
  const clickedApply = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent === '确认执行改选分支');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  let appliedState = null;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    appliedState = await evaluate(`JSON.stringify({
      note: document.getElementById('note')?.innerText ?? null,
      pwned: window.__pwned === 1,
      scriptedImage: document.querySelector('img') !== null
    })`);
    appliedState = appliedState ? JSON.parse(appliedState) : null;
    if (appliedState?.note?.includes('回退完成')) break;
    await delay(150);
  }
  const restoredFile = await readFile(join(root, 'src.txt'), 'utf8').catch(() => null);
  const ledgerAfterRevert = await readLedger(root).catch(() => null);
  checks.applyReverted = clickedApply === true && Boolean(appliedState?.note?.includes('回退完成')) &&
    appliedState.pwned === false && appliedState.scriptedImage === false;
  checks.applyRestoredFile = restoredFile === 'v1' &&
    ledgerAfterRevert?.transactions?.at(-1)?.confirmedBy === 'local-panel';
  const fork = ledgerAfterRevert?.transactions?.at(-1)?.forkId;
  if (fork) {
    await reviewDecision(root, { id: fork }, { present() {}, choose: () => ({ type: 'option', optionId: 'a' }) });
    const operation = { id: fork, operationId: 'op-second' };
    await artifactOperation(root, { ...operation, phase: 'prepare' });
    await writeFile(join(root, 'src.txt'), 'v2 ' + scriptedTitle);
    await artifactOperation(root, { ...operation, phase: 'record' });
    for (let i = 0; i < 60; i++) {
      if (await evaluate(`(() => {
        [...document.querySelectorAll('.node button')].find(b => b.textContent.includes('${fork}'))?.click();
        const toggle = [...document.querySelectorAll('button')].find(b => b.textContent === '对照两次登记结果');
        toggle?.click();
        return !!toggle;
      })()`)) break;
      await delay(150);
    }
    for (let i = 0; i < 40; i++) {
      checks.comparison = await evaluate(`(() => {
        const cells = document.querySelectorAll('.output-pair code');
        return cells.length === 2 && cells[0].textContent.includes('v2') && cells[1].textContent.includes('<img') &&
          !document.querySelector('img') && !window.__pwned;
      })()`);
      if (checks.comparison) break;
      await delay(150);
    }
  } else checks.comparison = false;
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({ ok, checks, title: initial.title, summary: initial.summary }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
  // Chromium may exit before replying to its own close command.
  await Promise.race([send('Browser.close').catch(() => {}), delay(1500)]);
  await panel.close();
  panel = null;
} catch (error) {
  process.exitCode = 1;
  if (!/browser unavailable/.test(String(error?.message))) {
    process.stderr.write(`panel UI check failed: ${error?.message ?? error}\n`);
  }
} finally {
  try {
    socket?.close();
  } catch {
    // The DevTools socket may already be closed by Browser.close.
  }
  if (chrome && chrome.exitCode === null) chrome.kill();
  if (panel) await panel.close().catch(() => {});
  await delay(200);
  await rm(root, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
