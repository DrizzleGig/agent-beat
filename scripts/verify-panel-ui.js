// Optional browser smoke check for the loopback panel. Creates a disposable
// project and a temporary Chrome profile, then uses the DevTools protocol to
// confirm initial render, safe scripted text, live refresh, the recent
// timeline, preview/health actions and a controlled revert.
import { spawn } from 'node:child_process';
import { closeTestPage } from './close-test-page.js';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactOperation, decideDecision, initLedger, planDecision, readLedger } from '../src/core/index.js';
import { startPanel } from '../src/panel/server.js';
import { reviewDecision } from '../src/core/requests.js';
import { answer, choose, op } from './fixture.js';
import { enableSteps, first, multiPlan, original, outline, path, setting } from './step-fixture.js';
import { exampleRoutes } from './route-fixture.js';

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
  async function resize(width, dark) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 840, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await delay(150);
  }
  async function shot(name) {
    if (!process.env.AGENT_BEAT_UI_CAPTURE_DIR) return;
    await delay(160);
    const result = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(process.env.AGENT_BEAT_UI_CAPTURE_DIR, 'panel-' + name + '.png'), Buffer.from(result.data, 'base64'));
  }
  async function key(key) {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key });
    await delay(80);
  }
  await resize(1280, false);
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
  checks.draftNext = await evaluate("document.getElementById('next').innerText.includes('核对待确认草稿')");
  const clickedDecision = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent.startsWith('确认 a ·'));
    if (!button) return false;
    button.click();
    const field = document.getElementById('decision-phrase');
    const submit = document.getElementById('decision-submit');
    field.value = 'decide d-0001 b';
    field.dispatchEvent(new Event('input'));
    if (!submit.disabled) return false;
    field.value = 'decide d-0001 a';
    field.dispatchEvent(new Event('input'));
    submit.click();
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
  checks.verifiedLineSearch = await evaluate(`(() => {
    const q = document.getElementById('search');
    function search(value) {
      q.value = value;
      q.dispatchEvent(new Event('input', { bubbles: true }));
      return document.querySelector('#routes [data-node]')?.dataset.node;
    }
    const valid = !search('src.txt:2') && search('src.txt:1') === 'd-0001';
    search('');
    return valid;
  })()`);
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
  checks.impactCost = await evaluate(`(() => {
    const el = document.querySelector('.impact');
    return el === document.activeElement && el.innerText.includes('恢复 1 个文件') &&
      el.innerText.includes('回退 1 条事实') && el.innerText.includes('撤回 1 项待办');
  })()`);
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
  checks.followFork = await evaluate(`document.getElementById('position').innerText.includes('${fork}') &&
    document.getElementById('next').innerText.includes('确认改选方案')`);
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

  const prior = await choose(root, { paths: ['history.md', 'other.md'] });
  await op(root, prior, 'prepare');
  await writeFile(join(root, 'history.md'), 'v2');
  await writeFile(join(root, 'other.md'), 'stable');
  await op(root, prior, 'record');
  const next = await choose(root, { paths: ['history.md'], from: 2, to: 3 });
  await op(root, next, 'prepare');
  await writeFile(join(root, 'history.md'), 'v3');
  await op(root, next, 'record');
  for (const mixed of [false, true]) {
    if (mixed) await writeFile(join(root, 'other.md'), 'external');
    const key = mixed ? 'mixedDrift' : 'laterRegistration';
    await evaluate("document.getElementById('refresh').click()");
    for (let attempt = 0; attempt < 60; attempt++) {
      checks[key] = await evaluate(`(() => {
        const button = [...document.querySelectorAll('#outputs button')].find(b => b.textContent.includes('${prior}'));
        if (!button) return false;
        button.click();
        const rows = [...document.querySelectorAll('#detail .row')].map(r => r.innerText);
        const history = rows.find(text => text.includes('history.md') && text.includes('文件已有后续登记'));
        const other = rows.find(text => text.includes('other.md'));
        if (!history?.includes('工作区与最新登记一致') || !other) return false;
        return ${mixed} ? button.innerText.includes('请核对工作区文件　other.md') && other.includes('ARTIFACT_DRIFT')
          : button.innerText.includes('文件已有后续登记') && other.includes('文件与登记一致') && !history.includes('ARTIFACT_DRIFT');
      })()`);
      if (checks[key]) break;
      await delay(150);
    }
  }
  await enableSteps(root, { multiSteps: true });
  await writeFile(join(root, path), original);
  await writeFile(join(root, outline), setting);
  const { decision: { id } } = await planDecision(root, multiPlan);
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  await writeFile(join(root, path), first);
  const checkStep = async (key, expected) => {
    await evaluate("document.getElementById('refresh').click()");
    for (let i = 0; i < 60; i++) {
      const detail = await evaluate(`(() => {
        const button = [...document.querySelectorAll('#outputs button')].find(b => b.textContent.includes('${id}'));
        if (!button) return '';
        button.click();
        return document.getElementById('detail').innerText;
      })()`);
      checks[key] = expected.every(text => detail.includes(text));
      if (checks[key]) break;
      await delay(150);
    }
  };
  await checkStep('stepWritten', ['待登记 · scene.season · report.md', '未执行 · scene.place · outline.md']);
  checks.receiptFirst = await evaluate("document.querySelector('#next').innerText.includes('先登记') && document.querySelector('#next').innerText.includes('report.md')");
  await op(root, id, 'record');
  await checkStep('stepRecorded', ['已登记 · scene.season · report.md', '下一步 · scene.place · outline.md']);
  await writeFile(join(root, path), first + '作者补充');
  await checkStep('stepConflict', ['核对外部修改。report.md']);
  checks.conflictFirst = await evaluate(`(() => {
    const next = document.querySelector('#next');
    next.querySelector('button').click();
    return next.innerText.includes('暂停分步写入') && next.innerText.includes('report.md') &&
      document.activeElement?.dataset.part === 'files';
  })()`);
  const routes = await exampleRoutes(root);
  const appendix = 'work-' + 'review-'.repeat(11) + 'end.md';
  const extra = await choose(root, { paths: [appendix], key: 'extras', dependsOn: [routes.right] });
  await op(root, extra, 'prepare');
  await writeFile(join(root, appendix), 'v2');
  await op(root, extra, 'record');
  const revision = (await readLedger(root)).revision;
  await evaluate("document.getElementById('refresh').click()");
  for (let i = 0; i < 80; i++) {
    if (await evaluate(`(() => {
      if (!document.getElementById('stamp').innerText.includes('r${revision}')) return false;
      [...document.querySelectorAll('#outputs button')].find(b => b.textContent.includes('${routes.right}'))?.click();
      const button = document.querySelector('[data-compare="true"]');
      if (!button) return false;
      button.click();
      return true;
    })()`)) break;
    await delay(150);
  }
  for (let i = 0; i < 60; i++) {
    checks.routeComparison = await evaluate(`(() => {
      const body = document.getElementById('detail');
      const text = body.innerText;
      const details = body.querySelector('.route-lines');
      if (!details) return false;
      details.open = true;
      return text.includes('整条路线的登记结果') && text.includes('原路线终稿') && text.includes('改选终稿') &&
        text.includes('相对参照新增文件') && text.includes('相对参照移除文件') &&
        !text.includes('无关路线内容') && !body.querySelector('img') && !window.__pwned &&
        details.innerText.includes('旧版第 1–2 行 → 当前第 2–3 行') && details.innerText.includes('存在重复行');
    })()`);
    if (checks.routeComparison) break;
    await delay(150);
  }
  checks.routeFocus = await evaluate("document.activeElement?.dataset.compare === 'true'");
  await resize(360, true);
  checks.darkComparison = await evaluate(`(() => {
    const cells = [...document.querySelectorAll('.output-pair code')];
    return getComputedStyle(document.documentElement).colorScheme === 'dark' &&
      document.getElementById('detail').innerText.includes('${appendix}') && cells.length >= 2 &&
      getComputedStyle(cells[0]).backgroundColor !== getComputedStyle(cells[1]).backgroundColor &&
      cells[0].getBoundingClientRect().bottom <= cells[1].getBoundingClientRect().top &&
      [document.documentElement, ...document.querySelectorAll('.bar, .layout, #detail, .work-strip, .output-pair, .row')]
        .every(el => el.scrollWidth <= el.clientWidth + 1);
  })()`);
  await evaluate("document.querySelector('.route-summary')?.scrollIntoView({block:'start'})");
  await shot('dark-route');
  await evaluate("document.querySelector('[data-compare=\"false\"]')?.click()");
  for (let i = 0; i < 60; i++) {
    checks.routeSwitch = await evaluate(`(() => {
      const text = document.getElementById('detail').innerText;
      return text.includes('内容相同') && !text.includes('改选终稿') && !text.includes('整条路线的登记结果');
    })()`);
    if (checks.routeSwitch) break;
    await delay(150);
  }
  const beforeSearch = await evaluate("document.getElementById('detail').dataset.id");
  checks.lineSearch = await evaluate(`(() => {
    const q = document.getElementById('search');
    q.value = 'history.md:1';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    q.focus();
    return !!document.querySelector('[data-node="${next}"]') && !document.querySelector('[data-node="${prior}"]');
  })()`);
  await key('Escape');
  checks.returnFromSearch = await evaluate("document.getElementById('detail').dataset.id") === beforeSearch;
  await key('ArrowDown');
  await key('Home');
  checks.searchKeyboard = await evaluate("document.getElementById('search').value === '' && document.activeElement.dataset.node === 'd-0001'");
  await key('ArrowLeft');
  checks.keyboardFold = await evaluate(`document.querySelector('[data-fold="d-0001"]').getAttribute('aria-expanded') === 'false' &&
    !document.querySelector('[data-node="${fork}"]')`);
  await key('ArrowRight');
  await key('End');
  checks.keyboardEnd = await evaluate(`document.activeElement.dataset.node === '${extra}' &&
    document.querySelector('[data-fold="d-0001"]').getAttribute('aria-expanded') === 'true'`);
  await evaluate("document.getElementById('unfinished').open = true; document.querySelector('#work-list button').focus()");
  await key('Escape');
  checks.closeWork = await evaluate("!document.getElementById('unfinished').open && document.activeElement === document.querySelector('#unfinished summary')");
  checks.locateTask = await evaluate(`(() => {
    const q = document.getElementById('search');
    q.value = 'does-not-match';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('unfinished').open = true;
    document.getElementById('work-list').querySelector('button').click();
    return !q.value && !document.getElementById('unfinished').open && document.activeElement.dataset.part === 'files' &&
      document.getElementById('detail').dataset.id === '${id}' && (() => {
        const pos = document.querySelector('[aria-current="true"]').getBoundingClientRect();
        const list = document.getElementById('routes').getBoundingClientRect();
        return pos.top >= list.top && pos.bottom <= list.bottom + 1;
      })();
  })()`);
  await resize(1280, false);
  await evaluate("window.scrollTo(0,0)");
  await shot('work');
  checks.readOnlyRoute = (await readLedger(root)).revision === revision;
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({ ok, checks, title: initial.title, summary: initial.summary }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
  await closeTestPage(socket, devtoolsPort, target.id);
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
    // The DevTools socket may already be closed.
  }
  if (chrome && chrome.exitCode === null) chrome.kill();
  if (panel) await panel.close().catch(() => {});
  await delay(200);
  await rm(root, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
