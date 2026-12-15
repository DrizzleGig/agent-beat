import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { ledgerPath } from '../src/core/index.js';
import { treePage } from '../src/panel/export.js';
import { pair } from '../scripts/fixture.js';

const payload = page => JSON.parse(page.match(/<script id="snapshot" type="application\/json">([\s\S]+?)<\/script>/)[1]);

test('offline exports escape executable markup, keep literal replacement strings and include no live URLs', async () => {
  const tree = { project: 'demo', revision: 1,
    nodes: [{ title: '</script><img src=x onerror="oops"> $& $1 \u2028' }] };
  const html = await treePage(tree);
  assert.deepEqual(payload(html), tree);
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('商品销量汇总'));
  assert.ok(!html.includes('https://'));
  assert.ok(html.includes("default-src 'none'"));
  assert.equal(html.match(/<\/script>/g).length, 2);
  const js = html.match(/<script nonce="beatlocal">([\s\S]+?)<\/script>/)[1];
  assert.doesNotThrow(() => new Script(js));
  assert.doesNotMatch(js, /innerHTML|document\.write|eval\(|fetch\(/);
});

test('tree --html reads a real ledger without exporting file bytes, receipts or the project root', async t => {
  const { root, id } = await pair(t);
  const before = await readFile(ledgerPath(root));
  const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
  const run = (...flags) => spawnSync(process.execPath, [cli, 'tree', '--html', ...flags],
    { cwd: root, encoding: 'utf8' });
  const child = run('--path', '接口.txt');
  assert.equal(child.status, 0, child.stderr);
  const tree = payload(child.stdout);
  assert.equal(tree.nodes[0].id, id);
  assert.equal(tree.nodes[0].match, true);
  assert.equal(tree.nodes[0].files[0].path, '接口.txt');
  assert.equal(tree.nodes[0].artifactStatus, 'recorded');
  assert.ok(!child.stdout.includes('用户未提交的改动'));
  assert.ok(!child.stdout.includes('q-0001'));
  assert.ok(!child.stdout.includes(join(root, '.agent-beat')));
  assert.equal(run('--json').status, 5);
  assert.deepEqual(await readFile(ledgerPath(root)), before);
});
