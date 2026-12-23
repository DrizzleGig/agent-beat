// Optional headless browser check for the panel's additional human writes:
// create decision, save/confirm an author custom answer, cancel, grant bounded
// auto-choice and revoke it. Uses a disposable project and browser profile.
import { spawn } from 'node:child_process';
import { closeTestPage } from './close-test-page.js';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { mutateLedger } from '../src/core/ledger.js';
import { startPanel } from '../src/panel/server.js';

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

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = await mkdtemp(join(tmpdir(), 'agent-beat-panel-ui-writes-'));
const profile = await mkdtemp(join(tmpdir(), 'agent-beat-chrome-writes-'));
let panel;
let chrome;
let socket;

function pendingBody(title, paths, changes) {
  return {
    title, question: '现在切换，还是保留？', kind: 'api', paths,
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: '客户端需要 v2' }],
    options: [
      {
        id: 'a', label: '切换', action: '修改', recommended: true, recommendationReason: '客户端需要 v2',
        changes: [{ entity: 'repo.api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '保留', action: '暂缓', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  };
}

try {
  const browser = chromePath();
  if (!browser) throw new Error('Chrome or Edge was not found; set CHROME_PATH');
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');
  await writeFile(join(root, 'src.txt'), 'v1');
  await planDecision(root, pendingBody('面板自定回答测试', ['src.txt']));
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
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited ${code}: ${browserLog.slice(-300)}`));
    });
  });
  const port = new URL(devtools).port;
  let target;
  for (let attempt = 0; attempt < 80 && !target; attempt += 1) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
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
  const waiting = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id || !waiting.has(message.id)) return;
    const request = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const outcome = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (outcome.exceptionDetails) throw new Error('page evaluation failed');
    return outcome.result?.value;
  };
  const waitLedger = async (predicate, attempts = 160) => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const ledger = await readLedger(root);
        if (predicate(ledger)) return ledger;
      } catch {
        // The next write may be mid-publication; poll again.
      }
      await delay(100);
    }
    return null;
  };
  const waitStamp = async revision => {
    for (let attempt = 0; attempt < 160; attempt += 1) {
      if (await evaluate(`document.getElementById('stamp')?.innerText.includes(${JSON.stringify('r' + revision)})`)) return true;
      await delay(100);
    }
    return false;
  };
  const clickButton = async (text, scope = 'document') => evaluate(`(() => {
    const rootNode = ${scope};
    const button = [...rootNode.querySelectorAll('button')].find(node => node.textContent.includes(${JSON.stringify(text)}));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await send('Runtime.enable');
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = await evaluate(`JSON.stringify({
      appHidden: document.getElementById('app')?.hidden ?? null,
      detail: document.getElementById('detail')?.innerText ?? ''
    })`);
    if (state) {
      const parsed = JSON.parse(state);
      if (parsed.appHidden === false && parsed.detail.includes('d-0001')) { ready = true; break; }
    }
    await delay(100);
  }
  if (!ready) throw new Error('panel did not render the pending decision');
  await evaluate(`window.alert = () => {}; true`);
  const checks = {};

  // The same snapshot is polled every 2.5s. Unsent text and the selection
  // must survive an actual response, a search miss and keyboard navigation.
  const pollCount = await evaluate(`(() => {
    const input = document.getElementById('custom-text');
    input.closest('details').open = true;
    input.focus();
    input.value = '尚未保存的意见';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.setSelectionRange(2, 4);
    return performance.getEntriesByType('resource').filter(r => r.name.endsWith('/api/state')).length;
  })()`);
  let polled = false;
  for (let i = 0; i < 100 && !polled; i++) {
    await delay(100);
    polled = await evaluate(`performance.getEntriesByType('resource').filter(r => r.name.endsWith('/api/state')).length > ${pollCount}`);
  }
  await delay(200);
  checks.draftDuringPoll = polled && await evaluate(`(() => {
    const input = document.getElementById('custom-text');
    return input?.value === '尚未保存的意见' && input.closest('details').open &&
      input === document.activeElement && input.selectionStart === 2 && input.selectionEnd === 4;
  })()`);
  checks.draftAfterSearch = await evaluate(`(() => {
    if (document.getElementById('route-body').hidden) document.getElementById('route-toggle').click();
    const search = document.getElementById('search');
    search.focus();
    for (const value of ['无匹配结果', '']) {
      search.value = value;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const input = document.getElementById('custom-text');
    return input?.value === '尚未保存的意见' && input.closest('details').open && document.activeElement === search;
  })()`);
  checks.unsentIsLocal = (await readLedger(root)).decisions[0].draft == null;

  // A concurrent update must not silently rebase an unsaved answer.
  const changed = await mutateLedger(root, ledger => ledger.scopes.push({ id: 'other', status: 'active' }));
  checks.recheckAfterRevision = await waitStamp(changed.ledger.revision) && await evaluate(`(() => {
    const input = () => document.getElementById('custom-text');
    const find = text => [...document.querySelectorAll('#detail button')].find(b => b.textContent === text);
    const blocked = find('保存自定回答草稿')?.disabled && input()?.value === '尚未保存的意见';
    find('已核对，继续编辑')?.click();
    return blocked && input()?.value === '尚未保存的意见' && document.activeElement === input() &&
      find('保存自定回答草稿')?.disabled === false;
  })()`);

  // 1. Save a custom author answer with a structured diff from the real page.
  await evaluate(`(() => {
    const details = document.getElementById('custom-text')?.closest('details');
    if (details) details.open = true;
    document.getElementById('custom-text').value = '采用第三条路';
    document.getElementById('custom-changes').value = ${JSON.stringify(JSON.stringify([
      { entity: 'repo.api', key: 'version', from: 1, to: 3, evidenceId: 'doc' },
    ]))};
    window.prompt = () => 'custom d-0001';
    return true;
  })()`);
  const customClicked = await clickButton('保存自定回答草稿', "document.getElementById('detail')");
  const customLedger = await waitLedger(ledger => ledger.decisions[0]?.status === 'answered');
  checks.customSavedViaUi = customClicked === true && customLedger?.decisions[0]?.draft?.origin === 'author' &&
    customLedger.decisions[0].draft.customText === '采用第三条路' &&
    customLedger.decisions[0].draft.changes[0]?.to === 3 &&
    customLedger.decisions[0].draft.changesOrigin === 'author';
  let confirmReady = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    confirmReady = await evaluate(`document.getElementById('detail')?.innerText.includes('确认当前草稿')`);
    if (confirmReady) break;
    await delay(100);
  }
  const confirmClicked = confirmReady && await clickButton('确认当前草稿', "document.getElementById('detail')");
  if (confirmClicked) await evaluate(`(() => {
    const field = document.getElementById('decision-phrase');
    field.value = 'decide d-0001 draft';
    field.dispatchEvent(new Event('input'));
    document.getElementById('decision-submit').click();
    return true;
  })()`);
  const committedLedger = await waitLedger(ledger => ledger.decisions[0]?.status === 'committed');
  checks.customDraftConfirmedViaUi = confirmClicked === true && committedLedger?.decisions[0]?.chosen?.customText === '采用第三条路' &&
    committedLedger.decisions[0].chosen.changes[0]?.to === 3 &&
    committedLedger.requests.find(item => item.decisionId === 'd-0001' && item.status === 'consumed')?.confirmedBy === 'local-panel';

  // 2. Cancel a second pending decision via the page.
  await planDecision(root, pendingBody('面板取消测试', ['src.txt']));
  let secondReady = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = await evaluate(`JSON.stringify({
      stamp: document.getElementById('stamp')?.innerText ?? '',
      routes: document.getElementById('routes')?.innerText ?? ''
    })`);
    if (state && JSON.parse(state).routes.includes('d-0002')) { secondReady = true; break; }
    await delay(100);
  }
  const selectedSecond = await evaluate(`(() => {
    const button = [...document.querySelectorAll('#routes button')].find(node => node.innerText.includes('d-0002'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  let secondDetail = '';
  for (let attempt = 0; attempt < 100; attempt += 1) {
    secondDetail = await evaluate(`document.getElementById('detail')?.innerText ?? ''`);
    if (secondDetail.includes('面板取消测试')) break;
    await delay(100);
  }
  await evaluate(`window.prompt = () => 'cancel d-0002'; true`);
  const cancelClicked = await clickButton('取消提案', "document.getElementById('detail')");
  const cancelledLedger = await waitLedger(ledger => ledger.decisions.find(item => item.id === 'd-0002')?.status === 'cancelled');
  checks.cancelViaUi = secondReady && selectedSecond === true && secondDetail.includes('面板取消测试') &&
    cancelClicked === true && cancelledLedger?.decisions.find(item => item.id === 'd-0002')?.status === 'cancelled' &&
    cancelledLedger.requests.find(item => item.decisionId === 'd-0002' && item.status === 'cancelled')?.confirmedBy === 'local-panel';

  // 3. Grant bounded automatic choice using the panel form.
  await evaluate(`(() => {
    document.getElementById('grant-kind').value = 'architecture';
    document.getElementById('grant-paths').value = ${JSON.stringify(JSON.stringify(['notes.md']))};
    document.getElementById('grant-entity').value = 'api';
    document.getElementById('grant-key').value = 'version';
    window.prompt = () => 'grant architecture';
    return true;
  })()`);
  const grantClicked = await clickButton('授予自动选择');
  const grantedLedger = await waitLedger(ledger => ledger.delegations?.some(item => item.confirmedBy === 'local-panel'));
  checks.autoGrantViaUi = grantClicked === true && grantedLedger?.delegations[0]?.confirmedBy === 'local-panel' &&
    grantedLedger.delegations[0].kind === 'architecture';
  const afterGrantRevision = grantedLedger.revision;
  await waitStamp(afterGrantRevision);

  // 4. Create a decision from the panel JSON form; the active grant commits it.
  const autoPlan = {
    title: '面板自动选择测试', question: '采用推荐方案？', kind: 'architecture', paths: ['notes.md'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '采用', action: '实施', recommended: true, recommendationReason: '在授权范围内',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '暂缓', action: '暂缓', statusQuo: true, noChangeReason: '保持现状' },
    ],
  };
  await evaluate(`(() => {
    document.getElementById('new-plan').click();
    document.getElementById('advanced-mode').click();
    document.getElementById('create-json').value = ${JSON.stringify(JSON.stringify(autoPlan, null, 2))};
    document.getElementById('plan-next').click();
    return true;
  })()`);
  for (let i = 0; i < 100 && !await evaluate("!!document.getElementById('plan-phrase')"); i++) await delay(100);
  checks.autoPreview = await evaluate(`(() => {
    const field = document.getElementById('plan-phrase');
    if (!field || !document.getElementById('create-btn').disabled ||
        !document.getElementById('plan-review').innerText.includes('直接采用推荐方案')) return false;
    field.value = 'plan ${afterGrantRevision}';
    field.dispatchEvent(new Event('input'));
    return true;
  })()`);
  const createClicked = await clickButton('创建并采用推荐方案');
  const autoLedger = await waitLedger(ledger => ledger.decisions.some(item =>
    item.title === '面板自动选择测试' && item.status === 'committed' && item.resolvedBy === 'policy'));
  const autoDecision = autoLedger?.decisions.find(item => item.title === '面板自动选择测试');
  checks.createViaUiWithAutoGrant = createClicked === true && Boolean(autoDecision) &&
    autoDecision.delegationId === 'g-0001' &&
    autoLedger.requests.find(item => item.decisionId === autoDecision.id && item.status === 'consumed')?.origin === 'policy';
  const afterCreateRevision = autoLedger?.revision;
  if (afterCreateRevision !== undefined) await waitStamp(afterCreateRevision);

  // An existing grant survives a mode change. Pending choices stay pending.
  async function changeMode(mode) {
    await evaluate(`document.getElementById('mode-select').value = '${mode}';
      window.prompt = () => 'mode ${mode}'; true`);
    if (!(await clickButton('切换参与方式'))) throw new Error('mode selector unavailable');
    const changed = await waitLedger(l => l.participation.modeByScope.default === mode);
    if (!changed || !(await waitStamp(changed.revision))) throw new Error('mode not refreshed');
    return changed;
  }
  const paused = await changeMode('every');
  checks.grantPausedViaUi = Boolean(paused.delegations.length) && await evaluate(
    `document.getElementById('auto').innerText.includes('已暂停使用授权')`);
  const waitingChoice = await planDecision(root, { ...autoPlan, title: '等待人工确认',
    options: [{ ...autoPlan.options[0], changes: [{ ...autoPlan.options[0].changes[0], from: 2, to: 3 }] },
      autoPlan.options[1]] });
  await waitStamp(waitingChoice.revision);
  const resumed = await changeMode('auto');
  checks.pendingPreserved = waitingChoice.automation.reason === 'MODE_EVERY' &&
    resumed.decisions.at(-1).status === 'proposed' && resumed.delegations[0].id === paused.delegations[0].id;

  // 5. Revoke the grant via the page.
  await evaluate(`window.prompt = () => 'revoke auto'; true`);
  let autoVisible = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    autoVisible = await evaluate(`document.getElementById('auto')?.innerText.includes('自动授权')`);
    if (autoVisible) break;
    await delay(100);
  }
  const revokeClicked = autoVisible && await clickButton('撤销当前授权');
  const revokedLedger = await waitLedger(ledger => Boolean(ledger.delegations[0]?.revokedAt));
  checks.autoRevokeViaUi = revokeClicked === true && Boolean(revokedLedger?.delegations[0]?.revokedAt);
  let autoGone = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    autoGone = await evaluate(`document.getElementById('auto')?.innerText.includes('自动授权未启用')`);
    if (autoGone) break;
    await delay(100);
  }
  checks.autoStateRefreshed = autoGone === true;

// 6. The guided discussion flow works without editing JSON or typing a command.
  const waitPage = async expression => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error('Page did not reach ' + expression);
  };
  const pendingId = waitingChoice.decision.id;
  await evaluate("document.querySelector('#new-plan').click(); true");
  checks.pendingNotice = await evaluate("document.querySelector('#plan-blocker').innerText.includes('等待人工确认')");
  await evaluate(`document.querySelector('#plan-blocker button').click();
    window.prompt = () => 'cancel ${pendingId}'; true`);
  await clickButton('取消提案', "document.getElementById('detail')");
  const cancelled = await waitLedger(l => l.decisions.find(d => d.id === pendingId)?.status === 'cancelled');
  if (!cancelled || !await waitStamp(cancelled.revision)) throw new Error('Pending choice was not cleared');
  const beforeProposal = cancelled.revision;
  await evaluate(`(() => {
    const put = (selector, text) => {
      const el = document.querySelector(selector);
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    document.querySelector('#new-plan').click();
    put('#plan-question', '目标读者是谁？');
    put('#plan-quote', '请让新用户也能读懂。');
    document.querySelector('#plan-next').click();
    const a = '.variant[data-id=a] ', b = '.variant[data-id=b] ';
    put(a + '[data-name=name]', '面向新用户');
    put(b + '[data-name=name]', '面向开发者');
    put(b + '[data-name=reason]', '保持现状');
    document.querySelector(a + '.add-todo').click();
    put(a + '[data-name=todo]', '检查首次使用引导');
    document.querySelector('#plan-next').click();
    return true;
  })()`);
  await waitPage("!document.querySelector('#plan-review').hidden");
  checks.guidedPreview = await evaluate(`document.querySelector('#plan-review').innerText.includes('检查首次使用引导')
    && !document.querySelector('#plan-phrase')`) && (await readLedger(root)).revision === beforeProposal;
  await evaluate("document.querySelector('#create-btn').click(); true");
  await waitPage("document.querySelector('#detail').innerText.includes('目标读者是谁？')");
  const proposed = (await readLedger(root)).decisions.at(-1);
  checks.guidedCreation = proposed.status === 'proposed' && proposed.question === '目标读者是谁？';
  await evaluate("document.querySelector('#detail .card .choose button').click(); true");
  await waitPage("!!document.querySelector('#decision-submit:enabled')");
  checks.ordinaryReview = await evaluate("!document.querySelector('#decision-phrase')") &&
    (await readLedger(root)).revision === beforeProposal + 1;
  await evaluate("const confirmButton = document.querySelector('#decision-submit'); confirmButton.click(); confirmButton.click(); true");
  await waitPage("!!document.querySelector('#detail .task-row')");
  const selected = await readLedger(root);
  const tasks = selected.obligations.filter(o => o.sourceDecision === proposed.id);
  checks.singleCommit = selected.revision === beforeProposal + 2 && tasks.length === 1 && tasks[0].status === 'open';
  const taskRoot = "document.querySelector('#detail .tasks')";
  await clickButton('标记完成', taskRoot);
  await waitPage(taskRoot + ".innerText.includes('重新打开')");
  const status = async () => (await readLedger(root)).obligations.find(o => o.id === tasks[0].id)?.status;
  checks.taskDone = await status() === 'done';
  await clickButton('重新打开', taskRoot);
  await waitPage(taskRoot + ".innerText.includes('标记完成')");
  checks.taskReopen = await status() === 'open';
  await clickButton('免除', taskRoot);
  checks.reasonRequired = await evaluate("document.querySelector('.task-note .primary').disabled");
  await evaluate(`(() => {
    const input = document.querySelector('.task-note input');
    input.value = '已合并到入门测试';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.task-note .primary').click();
    return true;
  })()`);
  await waitPage(taskRoot + ".innerText.includes('已免除')");
  checks.taskWaived = await status() === 'waived' &&
    await evaluate("document.querySelector('.task-log').textContent.includes('已合并到入门测试')");

  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({ ok, checks, autoDecisionId: autoDecision?.id ?? null }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
  await closeTestPage(socket, port, target.id);
  await panel.close();
  panel = null;
} catch (error) {
  process.exitCode = 1;
  process.stderr.write(`panel UI writes check failed: ${error?.message ?? error}\n`);
} finally {
  try { socket?.close(); } catch {}
  if (chrome && chrome.exitCode === null) chrome.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  if (panel) await panel.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
