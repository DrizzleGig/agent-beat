import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDecision, readLedger } from '../src/core/index.js';
import { claudePostToolUse, claudePreToolUse } from '../src/hosts/claude.js';
import { choose, op, original, setup } from '../scripts/fixture.js';

const HOOK_BIN = fileURLToPath(new URL('../bin/agent-beat-claude-hook.js', import.meta.url));

function event(root, overrides = {}) {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: join(root, '接口.txt'), content: 'blocked' },
    cwd: root,
    session_id: 'session-test',
    tool_use_id: 'toolu-test',
    ...overrides,
  };
}

async function pending(root) {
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
  return decision.id;
}

test('Claude PreToolUse blocks pending decisions and ignores unrelated events', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const id = await pending(root);
  const blocked = await claudePreToolUse(root, event(root));
  assert.equal(blocked.block, true);
  assert.equal(blocked.code, 'PENDING_DECISIONS');
  assert.match(blocked.reason, /agent-beat PENDING_DECISIONS:/);
  assert.match(blocked.reason, new RegExp(id));
  assert.equal((await claudePreToolUse(root, event(root), { autoPrepare: true })).block, true);
  assert.equal(await claudePreToolUse(root, event(root, { tool_name: 'Read' })), null);
  assert.equal(await claudePreToolUse(root, event(root, { hook_event_name: 'PostToolUse' })), null);
  assert.equal(await claudePreToolUse(root, null), null);
});

test('Claude PreToolUse rejects malformed targets and paths outside the project', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const missing = await claudePreToolUse(root, event(root, { tool_input: { content: 'x' } }));
  assert.equal(missing.block, true);
  assert.equal(missing.code, 'INVALID_INPUT');
  const outside = await claudePreToolUse(root, event(root, {
    tool_input: { file_path: join(root, '..', 'outside.txt'), content: 'x' },
  }));
  assert.equal(outside.block, true);
  assert.equal(outside.code, 'UNSAFE_PATH');
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
});

test('Claude PreToolUse requires a prepared artifact and then admits the bound operation', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt'] });
  const first = await claudePreToolUse(root, event(root));
  assert.equal(first.block, true);
  assert.equal(first.code, 'ARTIFACT_REQUIRED');
  await op(root, id, 'prepare');
  const write = await claudePreToolUse(root, event(root));
  assert.equal(write.block, false);
  const edit = await claudePreToolUse(root, event(root, {
    tool_name: 'Edit',
    tool_input: { file_path: '接口.txt', old_string: 'v1', new_string: 'v2' },
  }));
  assert.equal(edit.block, false);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);
});

test('Claude auto-prepare prepares one single-target artifact and PostToolUse records it', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt'] });
  const pre = await claudePreToolUse(root, event(root), { autoPrepare: true });
  assert.equal(pre.block, false);
  let ledger = await readLedger(root);
  const artifact = ledger.artifacts.find(item => item.decisionId === id);
  assert.equal(artifact?.status, 'prepared');
  assert.match(artifact.id, /^claude-[0-9a-f]{20}$/);
  await writeFile(join(root, '接口.txt'), 'auto record written\n');
  const post = await claudePostToolUse(root, event(root, { hook_event_name: 'PostToolUse' }));
  assert.equal(post.recorded, true);
  ledger = await readLedger(root);
  assert.equal(ledger.artifacts.find(item => item.id === artifact.id)?.status, 'recorded');
});

test('Claude PostToolUse aborts an unchanged write and auto-prepare refuses multi-target decisions', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt'] });
  assert.equal((await claudePreToolUse(root, event(root), { autoPrepare: true })).block, false);
  const noChange = await claudePostToolUse(root, event(root, { hook_event_name: 'PostToolUse' }));
  assert.equal(noChange.recorded, false);
  assert.equal(noChange.aborted, true);
  assert.equal(noChange.code, 'NO_ARTIFACT_CHANGE');
  assert.equal((await readLedger(root)).artifacts.find(item => item.decisionId === id)?.status, 'aborted');

  const multi = await setup(t);
  await choose(multi, { paths: ['接口.txt', 'new.md'] });
  const refused = await claudePreToolUse(multi, event(multi), { autoPrepare: true });
  assert.equal(refused.block, true);
  assert.equal(refused.code, 'ARTIFACT_REQUIRED');
});

test('Claude hook CLI turns gate denials into exit 2 and permits unrelated calls', { timeout: 30000 }, async t => {
  const pendingRoot = await setup(t);
  await pending(pendingRoot);
  const denied = spawnSync(process.execPath, [HOOK_BIN, '--root', pendingRoot], {
    input: JSON.stringify(event(pendingRoot)), encoding: 'utf8',
  });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /agent-beat PENDING_DECISIONS:/);
  assert.equal(denied.stdout, '');

  const allowedRoot = await setup(t);
  const allowed = spawnSync(process.execPath, [HOOK_BIN, '--root', allowedRoot], {
    input: JSON.stringify(event(allowedRoot)), encoding: 'utf8',
  });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stderr, '');
  const unrelated = spawnSync(process.execPath, [HOOK_BIN, '--root', allowedRoot], {
    input: JSON.stringify(event(allowedRoot, { tool_name: 'Read' })), encoding: 'utf8',
  });
  assert.equal(unrelated.status, 0);
});
