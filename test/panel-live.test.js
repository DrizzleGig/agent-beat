import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideDecision, ledgerPath, planDecision, readLedger } from '../src/core/index.js';
import { startPanel } from '../src/panel/server.js';
import { after as afterBytes, original, setup, pair, answer, op, choose } from '../scripts/fixture.js';
import { reviewRevert } from '../src/core/rollback.js';
import { callTool, runCli, startServer } from '../scripts/mcp-fixture.js';

const PANEL_BIN = fileURLToPath(new URL('../bin/agent-beat-panel.js', import.meta.url));

function request(panel, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = httpRequest({
      host: panel.host,
      port: panel.port,
      method,
      path,
      headers: {
        Host: `${panel.host}:${panel.port}`,
        ...(payload !== null ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        } : {}),
        ...headers,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: response.statusCode, headers: response.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function launchToken(panel) {
  return decodeURIComponent(new URL(panel.launchUrl).hash.slice('#token='.length));
}

function cookieFrom(response) {
  const header = response.headers['set-cookie'];
  const first = Array.isArray(header) ? header[0] : header;
  return first?.split(';')[0] ?? null;
}

async function establish(panel) {
  const token = launchToken(panel);
  const response = await request(panel, {
    method: 'POST',
    path: '/api/session',
    headers: { Origin: panel.origin },
    body: { token },
  });
  assert.equal(response.status, 200, response.text);
  return { cookie: cookieFrom(response), token, response };
}

function state(panel, cookie, extra = {}) {
  return request(panel, {
    method: 'POST',
    path: '/api/state',
    headers: { Origin: panel.origin, Cookie: cookie, ...extra },
    body: {},
  });
}

function writeApi(panel, cookie) {
  return (name, body) => request(panel, { method: 'POST', path: '/api/' + name,
    headers: { Origin: panel.origin, Cookie: cookie }, body });
}

const proposal = {
  title: '统计方式', question: '是否去重？', kind: 'content', paths: [],
  evidence: [{ id: 'doc', kind: 'statement', quote: '每个人只计一次' }],
  options: [
    { id: 'a', label: '按人数', action: '按人去重', obligations: ['复核'],
      changes: [{ entity: 'choice', key: 'count', from: '订单', to: '人数', evidenceId: 'doc' }] },
    { id: 'b', label: '按订单', action: '不变', statusQuo: true, noChangeReason: '兼容' },
  ],
};

test('proposal reviews are read-only, short-lived and bound to the exact session, revision and option', async t => {
  const root = await setup(t);
  let now = Date.now();
  const panel = await startPanel({ root, now: () => now });
  t.after(() => panel.close());
  let { cookie } = await establish(panel);
  let post = writeApi(panel, cookie);
  const bytes = await readFile(ledgerPath(root));
  const body = { type: 'plan', expectedRevision: 0, plan: proposal };
  const review = async () => {
    const r = await post('review', body);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.phrase, null);
    assert.equal(r.json.view.options[0].obligations[0].text, '复核');
    assert.ok(!(await state(panel, cookie)).text.includes(r.json.ticket));
    return { ticket: r.json.ticket, expectedRevision: 0, confirmation: true };
  };
  assert.equal((await writeApi(panel, '')('review', body)).status, 401);
  assert.equal((await post('review', { ...body, plan: { ...proposal, scopeId: 'other' } })).json.ok, false);
  const rotated = await review();
  cookie = cookieFrom(await post('session/rotate', {}));
  post = writeApi(panel, cookie);
  assert.equal((await post('confirm', rotated)).json.ok, false);
  const expired = await review();
  now += 300001;
  assert.equal((await post('confirm', expired)).json.ok, false);
  const forged = await review();
  assert.equal((await post('confirm', { ...forged, title: 'forged' })).json.ok, false);
  assert.equal((await post('confirm', forged)).json.ok, false);
  const old = await review(), valid = await review();
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);
  const created = await post('confirm', valid);
  assert.equal(created.status, 200, created.text);
  assert.equal((await post('confirm', old)).json.ok, false);
  const choice = { type: 'choice', id: created.json.decisionId, optionId: 'a', expectedRevision: 1 };
  const ticket = (await post('review', choice)).json.ticket;
  assert.ok(ticket);
  const confirm = () => post('confirm', { ticket, confirmation: true, expectedRevision: 1 });
  const results = await Promise.all([confirm(), confirm()]);
  assert.equal(results.filter(r => r.json.applied).length, 1);
  const ledger = await readLedger(root);
  assert.equal(ledger.revision, 2);
  assert.equal(ledger.obligations.length, 1);
  assert.equal(ledger.decisions[0].status, 'committed');
  assert.ok(!JSON.stringify(ledger).includes(ticket));
});

test('a high-risk plan requires a phrase, rechecks the evidence and cannot use an ordinary choice ticket', async t => {
  const root = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const post = writeApi(panel, (await establish(panel)).cookie);
  const plan = { ...proposal, kind: 'api', paths: ['接口.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }] };
  const preview = async () => {
    const r = await post('review', { type: 'plan', plan, expectedRevision: 0 });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.phrase, 'plan 0');
    return { expectedRevision: 0, ticket: r.json.ticket, confirmation: r.json.phrase };
  };
  assert.equal((await post('confirm', { ...await preview(), confirmation: true })).json.ok, false);
  const stale = await preview();
  await writeFile(join(root, 'contract.md'), '依据已修改');
  assert.equal((await post('confirm', stale)).json.ok, false);
  assert.equal((await readLedger(root)).revision, 0);
  const created = await post('confirm', await preview());
  assert.equal(created.status, 200, created.text);
  assert.equal((await post('review', { type: 'choice', id: created.json.decisionId,
    optionId: 'a', expectedRevision: 1 })).json.ok, false);
  assert.equal((await readLedger(root)).revision, 1);
});

test('tasks update open work across panel, CLI and MCP without changing facts or reviving a reverted decision', async t => {
  const root = await setup(t);
  const decisionId = await choose(root, { paths: [] });
  const initial = await readLedger(root);
  const id = initial.obligations[0].id;
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const cookie = (await establish(panel)).cookie;
  const post = writeApi(panel, cookie);
  const { client } = await startServer(t, root);
  const count = async () => (await callTool(client, 'beat_compile')).json.work.counts.obligations;
  const view = async () => (await state(panel, cookie)).json.context.tasks[0];
  const task = (action, extra = {}) => post('task', { id, decisionId, action, expectedRevision: revision, ...extra });
  let revision = initial.revision;
  assert.equal(await count(), 1);
  assert.equal((await view()).status, 'open');
  const cli = runCli(['task', '--json'], root);
  assert.equal(cli.json.tasks[0].id, id);
  assert.notEqual(runCli(['task', '--id', id, '--action', 'done'], root).status, 0);
  for (const extra of [{ scopeId: 'other' }, { decisionId: 'fake' }, { expectedRevision: 0 }, { reason: 'fake' }]) {
    assert.equal((await task('done', extra)).json.ok, false);
  }
  assert.equal((await task('waive', { reason: '  ' })).json.ok, false);
  assert.equal((await task('reopen')).json.ok, false);
  assert.deepEqual(await readLedger(root), initial);
  const race = await Promise.all([task('done'), task('done')]);
  assert.equal(race.filter(r => r.json.applied).length, 1);
  revision++;
  assert.equal(await count(), 0);
  assert.equal((await task('done')).json.ok, false);
  assert.equal((await view()).status, 'done');
  assert.equal((await task('reopen')).json.status, 'open');
  revision++;
  assert.equal(await count(), 1);
  assert.equal((await task('waive', { reason: '已合并' })).json.status, 'waived');
  revision++;
  assert.equal(await count(), 0);
  assert.deepEqual((await view()).history.map(h => [h.action, h.reason]),
    [['done', null], ['reopen', null], ['waive', '已合并']]);
  assert.equal((await task('reopen')).json.status, 'open');
  assert.deepEqual((await readLedger(root)).facts, initial.facts);
  await reviewRevert(root, { id: decisionId }, () => true);
  revision = (await readLedger(root)).revision;
  assert.equal(await view(), undefined);
  assert.equal((await task('reopen')).json.ok, false);
  assert.equal(await count(), 0);
});

test('a panel comparison is session-bound, revision-bound, read-only and never included in the state poll', async t => {
  const { root, id } = await pair(t);
  const { transaction: { forkId } } = await reviewRevert(root, { id, fork: true }, () => true);
  await answer(root, forkId);
  await op(root, forkId, 'prepare');
  await writeFile(join(root, '接口.txt'), 'fork-only text');
  await writeFile(join(root, 'new.md'), 'new');
  const { revision } = await op(root, forkId, 'record');
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const compare = (headers, extra = {}) => request(panel, { method: 'POST', path: '/api/compare',
    headers: { Origin: panel.origin, ...headers }, body: { id: forkId, expectedRevision: revision, ...extra } });
  assert.equal((await compare({})).status, 401);
  const { cookie } = await establish(panel);
  assert.equal((await compare({ Cookie: cookie, Origin: 'https://example.org' })).status, 403);
  assert.doesNotMatch((await state(panel, cookie)).text, /fork-only text/);
  const stale = await compare({ Cookie: cookie }, { expectedRevision: revision - 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
  const result = await compare({ Cookie: cookie });
  assert.equal(result.status, 200);
  assert.match(result.text, /fork-only text/);
  assert.equal(result.json.comparison.files[1].status, 'identical');
  assert.equal((await compare({}, { route: true })).status, 401);
  assert.equal((await compare({ Cookie: cookie }, { route: 'true' })).status, 400);
  assert.equal((await compare({ Cookie: cookie }, { route: true, expectedRevision: revision - 1 })).status, 409);
  const full = await compare({ Cookie: cookie }, { route: true });
  assert.equal(full.status, 200);
  assert.deepEqual(full.json.comparison.route.rightIds, [forkId]);
  assert.match(full.text, /fork-only text/);
  assert.doesNotMatch((await state(panel, cookie)).text, /fork-only text/);
  assert.equal((await readLedger(root)).revision, revision);
});

function revertPreview(panel, cookie, body, extra = {}) {
  return request(panel, {
    method: 'POST',
    path: '/api/revert-preview',
    headers: { Origin: panel.origin, Cookie: cookie, ...extra },
    body,
  });
}

async function pending(root, { draft = false } = {}) {
  const { decision } = await planDecision(root, {
    title: '待确认升级', question: '切换到 v2？', kind: 'api', paths: ['接口.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: '支持 v2' }],
    options: [
      {
        id: 'a', label: '升级', action: '实施', recommended: true, recommendationReason: '新需求',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
        obligations: ['补充文档'],
      },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '兼容' },
    ],
  });
  if (draft) {
    await decideDecision(root, { id: decision.id, optionId: 'a', source: 'model-relayed' });
  }
  return decision.id;
}

test('the live panel serves only local assets with CSP and requires a one-time session', { timeout: 60000 }, async t => {
  const { root, id } = await pair(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  assert.equal(panel.host, '127.0.0.1');
  assert.equal(panel.origin, `http://127.0.0.1:${panel.port}`);
  assert.match(panel.launchUrl, new RegExp(`^${panel.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/#token=`));
  const bytes = await readFile(ledgerPath(root));

  const page = await request(panel, { path: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  const csp = page.headers['content-security-policy'];
  for (const directive of [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'",
  ]) {
    assert.equal(csp.includes(directive), true, directive);
  }
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal(page.text.includes('/app.js'), true);
  assert.equal(page.text.includes('/app.css'), true);
  assert.equal(page.text.includes(launchToken(panel)), false);
  assert.equal(/https?:\/\//.test(page.text), false);
  assert.equal((page.text.match(/<script/g) ?? []).length, 2);
  assert.ok(page.text.indexOf('/composer.js') < page.text.indexOf('/app.js'));
  const composer = await request(panel, { path: '/composer.js' });
  assert.equal(composer.status, 200);
  assert.match(composer.headers['content-type'], /javascript/);
  assert.doesNotMatch(composer.text, /innerHTML|document\.write|eval\(|https?:\/\//);
  assert.match(composer.text, /mountComposer/);

  const script = await request(panel, { path: '/app.js' });
  assert.equal(script.status, 200);
  assert.match(script.headers['content-type'], /javascript/);
  assert.equal(script.text.includes('innerHTML'), false);
  assert.equal(script.text.includes('document.write'), false);
  assert.equal(script.text.includes('eval('), false);
  assert.equal(/https?:\/\//.test(script.text), false);
  assert.equal(script.text.includes('textContent'), true);
  const style = await request(panel, { path: '/app.css' });
  assert.equal(style.status, 200);
  assert.equal(/https?:\/\//.test(style.text), false);
  assert.equal(/url\s*\(/i.test(style.text), false);

  const wrongHost = await request(panel, { path: '/', headers: { Host: 'evil.example' } });
  assert.equal(wrongHost.status, 403);
  assert.equal(wrongHost.json.error.code, 'FORBIDDEN');
  const wrongPath = await request(panel, { path: '/../src/core/ledger.js' });
  assert.equal(wrongPath.status, 404);

  const noSession = await state(panel, '');
  assert.equal(noSession.status, 401);
  assert.equal(noSession.json.error.code, 'AUTH_REQUIRED');
  assert.equal(noSession.text.includes('api'), false);

  const token = launchToken(panel);
  const wrongOrigin = await request(panel, {
    method: 'POST', path: '/api/session', headers: { Origin: 'http://evil.example' }, body: { token },
  });
  assert.equal(wrongOrigin.status, 403);
  const noOrigin = await request(panel, {
    method: 'POST', path: '/api/session', body: { token },
  });
  assert.equal(noOrigin.status, 403);
  const wrongType = await request(panel, {
    method: 'POST', path: '/api/session', headers: { Origin: panel.origin, 'Content-Type': 'text/plain' },
    body: JSON.stringify({ token }),
  });
  assert.equal(wrongType.status, 415);

  const established = await establish(panel);
  const cookie = established.cookie;
  assert.match(cookie, /^agent_beat_session=/);
  const cookieHeader = established.response.headers['set-cookie'][0];
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Strict/);
  assert.match(cookieHeader, /Path=\//);
  assert.equal(established.response.text.includes(token), false);

  const replay = await request(panel, {
    method: 'POST', path: '/api/session', headers: { Origin: panel.origin }, body: { token },
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.error.code, 'INVALID_TOKEN');

  const live = await state(panel, cookie);
  assert.equal(live.status, 200);
  assert.equal(live.json.ok, true);
  assert.equal(live.json.revision, (await readLedger(root)).revision);
  assert.equal(live.json.project.name, root.split(/[\\/]/).at(-1));
  assert.equal(live.json.scope.id, 'default');
  assert.equal(live.json.tree.nodes.length, 1);
  assert.equal(live.json.tree.nodes[0].id, id);
  assert.equal(live.json.tree.nodes[0].files[0].path, '接口.txt');
  assert.deepEqual(live.json.context.facts.map(fact => [fact.key, fact.value]), [['version', 2]]);
  assert.deepEqual(live.json.context.obligations.map(item => item.text), ['补充文档']);
  assert.deepEqual(live.json.context.outputs.map(item => [item.decisionId, item.status, item.verified]),
    [[id, 'verified', true]]);
  assert.equal(live.json.tree.nodes[0].evidence[0].kind, 'file');
  assert.equal(Array.isArray(live.json.timeline), true);
  assert.equal(live.json.timeline.length > 0, true);
  assert.equal(live.json.timeline.some(entry => entry.action === 'commit'), true);
  assert.equal(live.json.timeline.some(entry => entry.action === 'artifact-record'), true);
  for (const entry of live.json.timeline) {
    assert.deepEqual(Object.keys(entry).sort(), ['action', 'at', 'decisionId', 'id', 'title']);
  }
  for (const forbidden of ['ledgerHash', 'contentHash', 'snapshot', 'root', 'confirmedBy']) {
    assert.equal(live.text.includes(forbidden), false, forbidden);
  }
  assert.equal(live.text.includes(root.replaceAll('\\', '/')), false);
  assert.equal(live.text.includes(root), false);

  const crossOrigin = await state(panel, cookie, { Origin: 'http://evil.example' });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.json.error.code, 'FORBIDDEN');
  const wrongStateHost = await state(panel, cookie, { Host: 'evil.example' });
  assert.equal(wrongStateHost.status, 403);

  const getState = await request(panel, { method: 'GET', path: '/api/state' });
  assert.equal(getState.status, 404);
  assert.deepEqual(await readFile(ledgerPath(root)), bytes);

  const rotated = await request(panel, {
    method: 'POST', path: '/api/session/rotate',
    headers: { Origin: panel.origin, Cookie: cookie }, body: {},
  });
  assert.equal(rotated.status, 200);
  const nextCookie = cookieFrom(rotated);
  assert.notEqual(nextCookie, cookie);
  const oldCookie = await state(panel, cookie);
  assert.equal(oldCookie.status, 401);
  assert.equal(oldCookie.json.error.code, 'SESSION_INVALID');
  assert.equal((await state(panel, nextCookie)).status, 200);
});

test('panel state is read from the current ledger and serializes scripted decision and evidence text safely', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const scripted = '<script>alert(1)</script> 新功能需要 v5';
  await writeFile(join(root, 'contract.md'), scripted);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const before = await state(panel, cookie);
  assert.equal(before.json.revision, 0);
  assert.deepEqual(before.json.context.pending, []);

  await planDecision(root, {
    title: '<img src=x onerror="boom"> 升级接口',
    question: '现在切换到 <b>v2</b>，还是保留？',
    kind: 'api',
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: scripted }],
    options: [
      {
        id: 'a', label: '</script><script>alert(2)</script>', action: '修改接口',
        recommended: true, recommendationReason: '<i>需要</i>',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '保留', action: '暂缓', statusQuo: true, noChangeReason: '兼容' },
    ],
  });
  const after = await state(panel, cookie);
  assert.equal(after.status, 200);
  assert.equal(after.json.revision, 1);
  assert.equal(after.json.context.pending.length, 1);
  assert.equal(after.json.context.pending[0].title, '<img src=x onerror="boom"> 升级接口');
  const node = after.json.tree.nodes.find(item => item.id === 'd-0001');
  assert.equal(node.question, '现在切换到 <b>v2</b>，还是保留？');
  assert.equal(node.evidence[0].quote, scripted);
  assert.equal(node.options[0].label, '</script><script>alert(2)</script>');
  assert.equal(after.text.includes('<'), false);
  assert.equal(after.text.includes('</script>'), false);
  assert.equal(after.json.context.pending[0].options[0].recommended, true);
});

test('the panel offers an authenticated read-only revert preview without private ledger data', { timeout: 60000 }, async t => {
  const { root, id } = await pair(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const ledgerBefore = await readFile(ledgerPath(root));
  const fileBefore = await readFile(join(root, '接口.txt'));
  const current = await state(panel, cookie);
  assert.equal(current.status, 200);

  const ordinary = await revertPreview(panel, cookie, {
    id, fork: false, expectedRevision: current.json.revision,
  });
  assert.equal(ordinary.status, 200, ordinary.text);
  assert.equal(ordinary.json.ok, true);
  assert.equal(ordinary.json.preview.previewOnly, true);
  assert.equal(ordinary.json.preview.applied, false);
  assert.equal(ordinary.json.preview.decisionId, id);
  assert.equal(ordinary.json.preview.revision, current.json.revision);
  assert.match(ordinary.json.preview.planHash, /^[0-9a-f]{64}$/);
  assert.equal(ordinary.json.preview.fork, false);
  assert.equal(ordinary.json.preview.forkId, null);
  assert.equal(ordinary.json.preview.decisions[0].id, id);
  const restored = ordinary.json.preview.files.find(file => file.path === '接口.txt');
  assert.equal(restored.changed, true);
  assert.equal(restored.to.existed, true);
  const created = ordinary.json.preview.files.find(file => file.path === 'new.md');
  assert.equal(created.to.existed, false);
  for (const forbidden of ['root', 'ledgerHash', 'git', 'confirmedBy']) {
    assert.equal(ordinary.text.includes(forbidden), false, forbidden);
  }
  assert.equal(ordinary.text.includes(root), false);
  assert.equal(ordinary.text.includes(root.replaceAll('\\', '/')), false);

  const forked = await revertPreview(panel, cookie, {
    id, fork: true, expectedRevision: current.json.revision,
  });
  assert.equal(forked.status, 200, forked.text);
  assert.equal(forked.json.preview.fork, true);
  assert.equal(typeof forked.json.preview.forkId, 'string');
  assert.notEqual(forked.json.preview.forkId, id);

  const conflict = await revertPreview(panel, cookie, {
    id, fork: false, expectedRevision: current.json.revision + 1,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error.code, 'REVISION_CONFLICT');
  const invalid = await revertPreview(panel, cookie, { id, extra: true });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'INVALID_INPUT');
  const wrongType = await revertPreview(panel, cookie, { id, fork: 'yes' });
  assert.equal(wrongType.status, 400);
  assert.equal(wrongType.json.error.code, 'INVALID_INPUT');

  const noSession = await request(panel, {
    method: 'POST', path: '/api/revert-preview', headers: { Origin: panel.origin }, body: { id },
  });
  assert.equal(noSession.status, 401);
  assert.equal(noSession.json.error.code, 'AUTH_REQUIRED');
  const crossOrigin = await revertPreview(panel, cookie, { id }, { Origin: 'http://evil.example' });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.json.error.code, 'FORBIDDEN');

  assert.deepEqual(await readFile(ledgerPath(root)), ledgerBefore);
  assert.deepEqual(await readFile(join(root, '接口.txt')), fileBefore);
  assert.equal((await state(panel, cookie)).json.revision, current.json.revision);
});

test('the panel applies a revert only with previewed hash, revision and typed confirmation', { timeout: 60000 }, async t => {
  const { root, id } = await pair(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const preview = await revertPreview(panel, cookie, {
    id, fork: true, expectedRevision: current.json.revision,
  });
  assert.equal(preview.status, 200, preview.text);
  const plan = preview.json.preview;
  const apply = (body, extra = {}) => request(panel, {
    method: 'POST', path: '/api/revert-apply',
    headers: { Origin: panel.origin, Cookie: cookie, ...extra }, body,
  });
  const noSession = await request(panel, {
    method: 'POST', path: '/api/revert-apply', headers: { Origin: panel.origin },
    body: { id, fork: true, expectedRevision: plan.revision, planHash: plan.planHash, confirmation: `revert ${id}` },
  });
  assert.equal(noSession.status, 401);
  const wrongPhrase = await apply({
    id, fork: true, expectedRevision: plan.revision, planHash: plan.planHash, confirmation: 'yes',
  });
  assert.equal(wrongPhrase.status, 400);
  assert.equal(wrongPhrase.json.error.code, 'INVALID_INPUT');
  const wrongHash = await apply({
    id, fork: true, expectedRevision: plan.revision, planHash: '0'.repeat(64), confirmation: `revert ${id}`,
  });
  assert.equal(wrongHash.status, 409);
  assert.equal(wrongHash.json.error.code, 'PLAN_CHANGED');
  const wrongRevision = await apply({
    id, fork: true, expectedRevision: plan.revision + 1, planHash: plan.planHash, confirmation: `revert ${id}`,
  });
  assert.equal(wrongRevision.status, 409);
  assert.equal(wrongRevision.json.error.code, 'REVISION_CONFLICT');
  const crossOrigin = await apply({
    id, fork: true, expectedRevision: plan.revision, planHash: plan.planHash, confirmation: `revert ${id}`,
  }, { Origin: 'http://evil.example' });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await readLedger(root)).transactions.length, 0);
  assert.deepEqual(await readFile(join(root, '接口.txt')), afterBytes);

  const applied = await apply({
    id, fork: true, expectedRevision: plan.revision, planHash: plan.planHash, confirmation: `revert ${id}`,
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.ok, true);
  assert.equal(applied.json.applied, true);
  assert.equal(applied.json.fork, true);
  assert.match(applied.json.forkId, /^d-\d+$/);
  assert.equal(applied.json.revision > current.json.revision, true);
  const ledger = await readLedger(root);
  const tx = ledger.transactions.at(-1);
  assert.equal(tx.confirmedBy, 'local-panel');
  assert.equal(tx.forkId, applied.json.forkId);
  assert.equal(ledger.decisions.find(decision => decision.id === id).status, 'superseded');
  assert.equal(ledger.decisions.find(decision => decision.id === applied.json.forkId).status, 'proposed');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  await assert.rejects(readFile(join(root, 'new.md')), { code: 'ENOENT' });
  const after = await state(panel, cookie);
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.revision, applied.json.revision);
});

test('the panel confirms a pending option with typed confirmation and a local-panel receipt', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await pending(root);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const apply = (body, extra = {}) => request(panel, {
    method: 'POST', path: '/api/decision-apply',
    headers: { Origin: panel.origin, Cookie: cookie, ...extra }, body,
  });
  const optionBody = optionId => ({
    id, optionId, expectedRevision: current.json.revision,
    confirmation: `decide ${id} ${optionId}`,
  });
  const noSession = await request(panel, {
    method: 'POST', path: '/api/decision-apply', headers: { Origin: panel.origin },
    body: optionBody('a'),
  });
  assert.equal(noSession.status, 401);
  const wrongPhrase = await apply({ ...optionBody('a'), confirmation: 'yes' });
  assert.equal(wrongPhrase.status, 400);
  assert.equal(wrongPhrase.json.error.code, 'INVALID_INPUT');
  const stale = await apply({ ...optionBody('a'), expectedRevision: current.json.revision + 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
  const crossOrigin = await apply(optionBody('a'), { Origin: 'http://evil.example' });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await readLedger(root)).revision, current.json.revision);
  const applied = await apply(optionBody('a'));
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.ok, true);
  assert.equal(applied.json.applied, true);
  assert.equal(applied.json.status, 'committed');
  assert.equal(applied.json.confirmedBy, 'local-panel');
  const ledger = await readLedger(root);
  const decision = ledger.decisions.find(item => item.id === id);
  const receipt = ledger.requests.find(item => item.decisionId === id && item.status === 'consumed');
  assert.equal(decision.status, 'committed');
  assert.equal(receipt.confirmedBy, 'local-panel');
  assert.equal(receipt.origin, 'author');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  assert.equal(applied.json.revision, ledger.revision);
  const after = await state(panel, cookie);
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.revision, ledger.revision);
});

test('the panel confirms a relayed draft without inventing changes', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await pending(root, { draft: true });
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const { status, json, text } = await request(panel, {
    method: 'POST', path: '/api/decision-apply',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: {
      id, useDraft: true, expectedRevision: current.json.revision,
      confirmation: `decide ${id} draft`,
    },
  });
  assert.equal(status, 200, text);
  assert.equal(json.ok, true);
  assert.equal(json.applied, true);
  assert.equal(json.useDraft, true);
  assert.equal(json.confirmedBy, 'local-panel');
  const ledger = await readLedger(root);
  const decision = ledger.decisions.find(item => item.id === id);
  const receipt = ledger.requests.find(item => item.decisionId === id && item.status === 'consumed');
  assert.equal(decision.status, 'committed');
  assert.equal(receipt.usedDraft, true);
  assert.equal(receipt.origin, 'model-relayed');
  assert.equal(receipt.confirmedBy, 'local-panel');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
});

test('the panel creates a structured decision only with the current revision and typed phrase', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const create = (body, extra = {}) => request(panel, {
    method: 'POST', path: '/api/decision-create',
    headers: { Origin: panel.origin, Cookie: cookie, ...extra }, body,
  });
  const fields = {
    title: '面板创建的决定', question: '是否采用新方案？', kind: 'architecture', paths: ['notes.md'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      {
        id: 'a', label: '采用', action: '实施', recommended: true, recommendationReason: '与现有接口兼容',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '暂缓', action: '暂缓', statusQuo: true, noChangeReason: '兼容旧客户端' },
    ],
  };
  const body = revision => ({ ...fields, expectedRevision: revision, confirmation: `plan ${revision}` });
  const noSession = await request(panel, {
    method: 'POST', path: '/api/decision-create', headers: { Origin: panel.origin },
    body: body(current.json.revision),
  });
  assert.equal(noSession.status, 401);
  const wrongPhrase = await create({ ...body(current.json.revision), confirmation: 'plan' });
  assert.equal(wrongPhrase.status, 400);
  assert.equal(wrongPhrase.json.error.code, 'INVALID_INPUT');
  const stale = await create(body(current.json.revision + 1));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'REVISION_CONFLICT');
  assert.equal((await readLedger(root)).decisions.length, 0);

  const applied = await create(body(current.json.revision));
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.ok, true);
  assert.equal(applied.json.applied, true);
  assert.equal(applied.json.decisionId, 'd-0001');
  assert.equal(applied.json.status, 'proposed');
  assert.equal(applied.json.confirmedBy, 'local-panel');
  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.length, 1);
  assert.equal(ledger.decisions[0].title, fields.title);
  assert.equal(ledger.decisions[0].status, 'proposed');
  assert.equal(ledger.artifacts.length, 0);
  assert.equal(ledger.audit.some(entry => entry.action === 'plan' && entry.target === 'd-0001'), true);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
  const next = await state(panel, cookie);
  assert.equal(next.json.revision, ledger.revision);
  assert.equal(next.json.tree.nodes.some(node => node.id === 'd-0001'), true);
});

test('the panel saves an author custom answer with a diff, then confirms that draft as local-panel', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await pending(root);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const custom = (body) => request(panel, {
    method: 'POST', path: '/api/decision-custom',
    headers: { Origin: panel.origin, Cookie: cookie }, body,
  });
  const wrong = await custom({
    id, customText: '改为第三条路', changes: [{ entity: 'api', key: 'version', from: 1, to: 3, evidenceId: 'doc' }],
    expectedRevision: current.json.revision, confirmation: 'custom',
  });
  assert.equal(wrong.status, 400);
  const saved = await custom({
    id, customText: '改为第三条路', changes: [{ entity: 'api', key: 'version', from: 1, to: 3, evidenceId: 'doc' }],
    expectedRevision: current.json.revision, confirmation: `custom ${id}`,
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.applied, false);
  assert.equal(saved.json.pendingConfirmation, true);
  assert.equal(saved.json.status, 'answered');
  assert.equal(saved.json.hasChanges, true);
  let ledger = await readLedger(root);
  let decision = ledger.decisions.find(item => item.id === id);
  assert.equal(decision.status, 'answered');
  assert.equal(decision.draft.origin, 'author');
  assert.equal(decision.draft.customText, '改为第三条路');
  assert.equal(decision.draft.changesOrigin, 'author');
  assert.deepEqual(decision.draft.changes, [
    { entity: 'api', key: 'version', from: 1, to: 3, evidenceId: 'doc' },
  ]);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);

  const shown = await state(panel, cookie);
  const applied = await request(panel, {
    method: 'POST', path: '/api/decision-apply',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: {
      id, useDraft: true, expectedRevision: shown.json.revision, confirmation: `decide ${id} draft`,
    },
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.applied, true);
  ledger = await readLedger(root);
  decision = ledger.decisions.find(item => item.id === id);
  assert.equal(decision.status, 'committed');
  assert.equal(decision.chosen.customText, '改为第三条路');
  assert.equal(decision.chosen.optionId, null);
  assert.equal(decision.chosen.changes[0].to, 3);
  const receipt = ledger.requests.find(item => item.decisionId === id && item.status === 'consumed');
  assert.equal(receipt.origin, 'author');
  assert.equal(receipt.usedDraft, true);
  assert.equal(receipt.confirmedBy, 'local-panel');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
});

test('the panel saves custom text without a diff as a non-confirmable draft until changes are added', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await pending(root);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const saved = await request(panel, {
    method: 'POST', path: '/api/decision-custom',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: { id, customText: '先写原文', expectedRevision: current.json.revision, confirmation: `custom ${id}` },
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.needsChanges, true);
  assert.equal(saved.json.hasChanges, false);
  let ledger = await readLedger(root);
  assert.equal(ledger.decisions.find(item => item.id === id).draft.changes.length, 0);
  const shown = await state(panel, cookie);
  const added = await request(panel, {
    method: 'POST', path: '/api/decision-custom',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: {
      id, customText: '先写原文', changes: [{ entity: 'api', key: 'version', from: 1, to: 4, evidenceId: 'doc' }],
      expectedRevision: shown.json.revision, confirmation: `custom ${id}`,
    },
  });
  assert.equal(added.status, 200, added.text);
  ledger = await readLedger(root);
  const decision = ledger.decisions.find(item => item.id === id);
  assert.equal(decision.draft.origin, 'author');
  assert.equal(decision.draft.customText, '先写原文');
  assert.equal(decision.draft.changes[0].to, 4);
});

test('the panel cancels an open decision only with the current revision and typed phrase', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const id = await pending(root);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const cancel = body => request(panel, {
    method: 'POST', path: '/api/decision-cancel',
    headers: { Origin: panel.origin, Cookie: cookie }, body,
  });
  const wrong = await cancel({
    id, expectedRevision: current.json.revision, confirmation: 'cancel',
  });
  assert.equal(wrong.status, 400);
  assert.equal((await readLedger(root)).decisions[0].status, 'proposed');
  const applied = await cancel({
    id, expectedRevision: current.json.revision, confirmation: `cancel ${id}`,
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.applied, true);
  assert.equal(applied.json.status, 'cancelled');
  const ledger = await readLedger(root);
  assert.equal(ledger.decisions.find(item => item.id === id).status, 'cancelled');
  const receipt = ledger.requests.find(item => item.decisionId === id && item.status === 'cancelled');
  assert.equal(receipt.confirmedBy, 'local-panel');
  assert.equal(ledger.audit.some(entry => entry.action === 'cancel' && entry.actor?.host === 'local-panel'), true);
  const next = await state(panel, cookie);
  assert.equal(next.json.context.pending.length, 0);
  // The scope is free again after cancelling its only open proposal.
  const again = await planDecision(root, {
    title: '取消后可提出新问题', question: '继续？', kind: 'other',
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      { id: 'a', label: '继续', action: '继续', statusQuo: true, noChangeReason: '不改变' },
      {
        id: 'b', label: '换个问题', action: '修改问题状态',
        changes: [{ entity: 'question', key: 'status', from: 'old', to: 'new', evidenceId: 'doc' }],
      },
    ],
  });
  assert.equal(again.decision.id, 'd-0002');
});

test('the panel grants a bounded auto choice, a matching new decision commits automatically, and revoke stops it', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const current = await state(panel, cookie);
  const grant = await request(panel, {
    method: 'POST', path: '/api/auto-grant',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: {
      kind: 'architecture', paths: ['notes.md'], entity: 'api', key: 'version',
      expectedRevision: current.json.revision, confirmation: 'grant architecture',
    },
  });
  assert.equal(grant.status, 200, grant.text);
  assert.equal(grant.json.ok, true);
  assert.equal(grant.json.granted, true);
  assert.equal(grant.json.grant.id, 'g-0001');
  assert.equal(grant.json.grant.confirmedBy, 'local-panel');
  let ledger = await readLedger(root);
  assert.equal(ledger.delegations.length, 1);
  assert.equal(ledger.delegations[0].confirmedBy, 'local-panel');
  assert.equal(ledger.audit.some(entry => entry.action === 'grant' && entry.actor?.host === 'local-panel'), true);
  const afterGrant = await state(panel, cookie);
  assert.equal(afterGrant.json.auto.id, 'g-0001');
  const created = await request(panel, {
    method: 'POST', path: '/api/decision-create',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: {
      title: '授权范围内的自动选择', question: '采用推荐方案？', kind: 'architecture', paths: ['notes.md'],
      evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
      options: [
        {
          id: 'a', label: '采用', action: '实施', recommended: true, recommendationReason: '在授权范围内',
          changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }],
        },
        { id: 'b', label: '暂缓', action: '暂缓', statusQuo: true, noChangeReason: '保持现状' },
      ],
      expectedRevision: afterGrant.json.revision, confirmation: `plan ${afterGrant.json.revision}`,
    },
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.status, 'committed');
  assert.equal(created.json.automation.applied, true);
  ledger = await readLedger(root);
  const autoDecision = ledger.decisions.find(item => item.id === created.json.decisionId);
  assert.equal(autoDecision.status, 'committed');
  assert.equal(autoDecision.resolvedBy, 'policy');
  assert.equal(autoDecision.delegationId, 'g-0001');
  const policyReceipt = ledger.requests.find(item => item.decisionId === autoDecision.id && item.status === 'consumed');
  assert.equal(policyReceipt.origin, 'policy');
  assert.equal(policyReceipt.delegationId, 'g-0001');

  const afterUse = await state(panel, cookie);
  const revoked = await request(panel, {
    method: 'POST', path: '/api/auto-revoke',
    headers: { Origin: panel.origin, Cookie: cookie },
    body: { expectedRevision: afterUse.json.revision, confirmation: 'revoke auto' },
  });
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal(revoked.json.revoked, 'g-0001');
  assert.equal((await state(panel, cookie)).json.auto, null);
  ledger = await readLedger(root);
  assert.ok(ledger.delegations[0].revokedAt);
});

test('the panel health endpoint returns sanitized checks and reports a broken backup', { timeout: 60000 }, async t => {
  const { root } = await pair(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const health = await request(panel, {
    method: 'POST', path: '/api/health',
    headers: { Origin: panel.origin, Cookie: cookie }, body: {},
  });
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.healthy, true);
  assert.equal(Array.isArray(health.json.checks), true);
  assert.equal(health.json.checks.some(check => check.name === 'backup' && check.ok === true), true);
  for (const check of health.json.checks) {
    assert.deepEqual(Object.keys(check).sort(), ['name', 'ok']);
  }
  for (const forbidden of [root, root.replaceAll('\\', '/'), '"pid"', '"hostname"']) {
    assert.equal(health.text.includes(forbidden), false, forbidden);
  }

  const noSession = await request(panel, {
    method: 'POST', path: '/api/health', headers: { Origin: panel.origin }, body: {},
  });
  assert.equal(noSession.status, 401);
  assert.equal(noSession.json.error.code, 'AUTH_REQUIRED');
  const crossOrigin = await request(panel, {
    method: 'POST', path: '/api/health',
    headers: { Origin: 'http://evil.example', Cookie: cookie }, body: {},
  });
  assert.equal(crossOrigin.status, 403);

  await writeFile(join(root, '.agent-beat', 'ledger.json.bak'), 'not-json');
  const unhealthy = await request(panel, {
    method: 'POST', path: '/api/health',
    headers: { Origin: panel.origin, Cookie: cookie }, body: {},
  });
  assert.equal(unhealthy.status, 200, unhealthy.text);
  assert.equal(unhealthy.json.ok, true);
  assert.equal(unhealthy.json.healthy, false);
  assert.equal(unhealthy.json.checks.find(check => check.name === 'backup').ok, false);
});

test('panel credentials expire and rotating a session invalidates the previous cookie', { timeout: 60000 }, async t => {
  const root = await setup(t);
  let current = 1_700_000_000_000;
  const panel = await startPanel({
    root, now: () => current, launchTokenTtlMs: 1000, sessionTtlMs: 1000,
  });
  t.after(() => panel.close());
  const established = await establish(panel);
  const first = await state(panel, established.cookie);
  assert.equal(first.status, 200);
  const rotated = await request(panel, {
    method: 'POST', path: '/api/session/rotate',
    headers: { Origin: panel.origin, Cookie: established.cookie }, body: {},
  });
  assert.equal(rotated.status, 200);
  const secondCookie = cookieFrom(rotated);
  assert.equal((await state(panel, established.cookie)).status, 401);
  assert.equal((await state(panel, secondCookie)).status, 200);
  current += 1001;
  const expired = await state(panel, secondCookie);
  assert.equal(expired.status, 401);
  assert.equal(expired.json.error.code, 'SESSION_INVALID');

  const tokenPanel = await startPanel({
    root, now: () => current, launchTokenTtlMs: 1000, sessionTtlMs: 1000,
  });
  t.after(() => tokenPanel.close());
  const staleToken = launchToken(tokenPanel);
  current += 1001;
  const exchange = await request(tokenPanel, {
    method: 'POST', path: '/api/session', headers: { Origin: tokenPanel.origin }, body: { token: staleToken },
  });
  assert.equal(exchange.status, 401);
  assert.equal(exchange.json.error.code, 'INVALID_TOKEN');
});

test('a replaced or corrupt ledger is reported without returning stale panel state', { timeout: 60000 }, async t => {
  const root = await setup(t);
  const other = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const original = await readFile(ledgerPath(root));
  assert.equal((await state(panel, cookie)).status, 200);

  await writeFile(ledgerPath(root), await readFile(ledgerPath(other)));
  const replaced = await state(panel, cookie);
  assert.equal(replaced.status, 503);
  assert.equal(replaced.json.error.code, 'PROJECT_CHANGED');
  assert.equal('tree' in replaced.json, false);
  assert.equal('context' in replaced.json, false);

  await writeFile(ledgerPath(root), original);
  assert.equal((await state(panel, cookie)).status, 200);
  await writeFile(ledgerPath(root), `${original.toString()}x`);
  const corrupt = await state(panel, cookie);
  assert.equal(corrupt.status, 503);
  assert.equal(corrupt.json.error.code, 'LEDGER_CORRUPT');
  assert.equal('tree' in corrupt.json, false);
});

test('the panel CLI requires an explicit root and prints no protocol-like data on failure', { timeout: 30000 }, async t => {
  const help = spawnSync(process.execPath, [PANEL_BIN, '--help'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(help.status, 0);
  assert.equal(help.stdout, '');
  assert.match(help.stderr, /agent-beat-panel --root/);
  assert.match(help.stderr, /decisions, grants and file reverts after confirmation/);
  assert.doesNotMatch(help.stderr, /read-only|never writes/i);
  const missing = spawnSync(process.execPath, [PANEL_BIN], { encoding: 'utf8', timeout: 15000 });
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /INVALID_INPUT/);
  const unknown = spawnSync(process.execPath, [PANEL_BIN, '--root', 'x', '--bogus'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /INVALID_INPUT/);
  const scope = spawnSync(process.execPath, [PANEL_BIN, '--root', 'x', '--scope', 'a', '--scope', 'b'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(scope.status, 2);
  assert.match(scope.stderr, /INVALID_INPUT/);
});

test('CLI, live MCP and the authenticated panel see the same pending decision and revision; another project is isolated', { timeout: 90000 }, async t => {
  const root = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const server = await startServer(t, root);

  const cliStart = runCli(['status', '--json'], root);
  assert.equal(cliStart.status, 0, cliStart.stderr);
  assert.equal(cliStart.json.revision, 0);
  assert.equal((await callTool(server.client, 'beat_status')).json.revision, 0);
  assert.equal((await state(panel, cookie)).json.revision, 0);

  const planned = await callTool(server.client, 'beat_plan', {
    expectedRevision: 0,
    title: '跨入口一致', question: '是否切换到 v2？', kind: 'api', paths: ['接口.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [
      { id: 'a', label: '切换', action: '实施', recommended: true, recommendationReason: '需要 v2',
        changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'doc' }] },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '兼容' },
    ],
  });
  assert.equal(planned.isError, false, planned.text);
  const afterPlan = planned.json.revision;
  assert.equal(afterPlan, 1);
  const shown = runCli(['show', '--id', 'd-0001', '--json'], root);
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.json.decision.id, 'd-0001');
  assert.equal(shown.json.decision.title, '跨入口一致');
  assert.equal(shown.json.revision, afterPlan);

  const next = await callTool(server.client, 'beat_next', { expectedRevision: afterPlan });
  assert.equal(next.isError, false, next.text);
  assert.equal(next.json.request.id, 'q-0001');
  const revision = next.json.revision;
  assert.equal(revision, 2);

  const cli = runCli(['status', '--json'], root);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.json.revision, revision);
  assert.equal(cli.json.pending[0].id, 'd-0001');
  const mcpStatus = await callTool(server.client, 'beat_status');
  assert.equal(mcpStatus.json.revision, revision);
  assert.equal(mcpStatus.json.scope.pending[0].id, 'd-0001');
  const live = await state(panel, cookie);
  assert.equal(live.status, 200, live.text);
  assert.equal(live.json.revision, revision);
  assert.equal(live.json.context.pending[0].id, 'd-0001');

  const other = await setup(t);
  const otherServer = await startServer(t, other);
  const otherStatus = await callTool(otherServer.client, 'beat_status');
  assert.equal(otherStatus.json.revision, 0);
  assert.equal(otherStatus.json.scope.pending.length, 0);
  assert.equal(runCli(['status', '--json'], other).json.revision, 0);
  assert.equal(runCli(['status', '--json'], root).json.revision, revision);
});

test('changing panel participation needs the owner session, exact phrase and current revision', async t => {
  const root = await setup(t);
  const panel = await startPanel({ root });
  t.after(() => panel.close());
  const { cookie } = await establish(panel);
  const expectedRevision = (await state(panel, cookie)).json.revision;
  const update = (confirmation, token = cookie) => request(panel, {
    method: 'POST', path: '/api/participation', headers: { Origin: panel.origin, Cookie: token },
    body: { mode: 'every', expectedRevision, confirmation },
  });
  assert.equal((await update('mode every', '')).status, 401);
  assert.notEqual((await update('mode auto')).status, 200);
  assert.equal((await update('mode every')).status, 200);
  assert.notEqual((await update('mode every')).status, 200);
  const value = (await state(panel, cookie)).json;
  assert.equal(value.participation.mode, 'every');
  assert.equal(value.auto, null);
});
