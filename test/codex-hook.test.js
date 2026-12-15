import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDecision } from '../src/core/index.js';
import { codexPreToolUse, parseApplyPatchTargets } from '../src/hosts/codex.js';
import { choose, op, original, setup } from '../scripts/fixture.js';

const HOOK_BIN = fileURLToPath(new URL('../bin/agent-beat-codex-hook.js', import.meta.url));

function event(root, command, overrides = {}) {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: { command },
    cwd: root,
    session_id: 'session-test',
    tool_use_id: 'toolu-test',
    ...overrides,
  };
}

function patch(...operations) {
  return ['*** Begin Patch', ...operations, '*** End Patch\n'].join('\n');
}

async function pending(root, paths) {
  const { decision } = await planDecision(root, {
    title: '待确认写入', question: '允许这组文件修改？', kind: 'api', paths,
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: '支持 v2' }],
    options: [
      {
        id: 'a', label: '允许', action: '修改文件', recommended: true, recommendationReason: '测试',
        changes: [{ entity: 'file', key: 'update', from: 1, to: 2, evidenceId: 'doc' }],
      },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '测试' },
    ],
  });
  return decision.id;
}

test('Codex patch parser handles add, update, delete and both ends of a move', () => {
  const parsed = parseApplyPatchTargets(patch(
    '*** Add File: added.txt', '+hello',
    '*** Update File: old.txt', '*** Move to: moved.txt', '@@', '-old', '+new',
    '*** Delete File: gone.txt',
    '*** Update File: plain.txt', '@@', '+context',
  ));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.paths, ['added.txt', 'old.txt', 'moved.txt', 'gone.txt', 'plain.txt']);
  assert.equal(parseApplyPatchTargets('not a patch').ok, false);
  assert.equal(parseApplyPatchTargets(patch('*** Update File:   ')).ok, false);
  assert.equal(parseApplyPatchTargets(patch('*** Move to: new.txt')).ok, false);
});

test('patch parser mirrors DSH heredoc and update-header grammar', () => {
  const wrapped = [
    "<<'EOF'", '*** Begin Patch', '*** Add File: a.txt', '+x', '*** End Patch', 'EOF',
  ].join('\n');
  assert.deepEqual(parseApplyPatchTargets(wrapped), { ok: true, code: null, paths: ['a.txt'] });
  const contextLine = parseApplyPatchTargets(patch(
    '*** Update File: a.txt', ' *** Add File: not-a-file.txt', '+new',
  ));
  assert.equal(contextLine.ok, true);
  assert.deepEqual(contextLine.paths, ['a.txt']);
  assert.deepEqual(parseApplyPatchTargets(patch(
    '*** Update File: a.txt', '@@', '-old', '+new', '*** Add File: b.txt', '+x',
  )).paths, ['a.txt', 'b.txt']);
  assert.equal(parseApplyPatchTargets(patch('*** Update File: a.txt')).ok, false);
});

test('Codex PreToolUse blocks any blocked target, including delete and move endpoints', { timeout: 30000 }, async t => {
  const root = await setup(t);
  await pending(root, ['moved.txt']);
  const move = patch('*** Update File: 接口.txt', '*** Move to: moved.txt', '@@', '-v1', '+v2');
  const byMove = await codexPreToolUse(root, event(root, move));
  assert.equal(byMove.block, true);
  assert.equal(byMove.code, 'PENDING_DECISIONS');

  const deleteRoot = await setup(t);
  await writeFile(join(deleteRoot, 'gone.txt'), 'gone\n');
  await pending(deleteRoot, ['gone.txt']);
  const byDelete = await codexPreToolUse(deleteRoot, event(deleteRoot, patch('*** Delete File: gone.txt')));
  assert.equal(byDelete.block, true);
  assert.equal(byDelete.code, 'PENDING_DECISIONS');

  const mixedRoot = await setup(t);
  await writeFile(join(mixedRoot, 'gone.txt'), 'gone\n');
  await pending(mixedRoot, ['gone.txt']);
  const mixed = patch('*** Add File: added.txt', '+x', '*** Delete File: gone.txt', '*** Update File: 接口.txt', '@@', '-v1', '+v2');
  assert.equal((await codexPreToolUse(mixedRoot, event(mixedRoot, mixed))).block, true);
  assert.deepEqual(await readFile(join(mixedRoot, '接口.txt')), original);
});

test('Codex PreToolUse rejects malformed/out-of-project patches and non-patch events', { timeout: 30000 }, async t => {
  const root = await setup(t);
  assert.equal((await codexPreToolUse(root, event(root, 'not a patch'))).code, 'INVALID_INPUT');
  assert.equal((await codexPreToolUse(root, event(root, patch('*** Update File: ../outside.txt', '@@', '-x', '+y')))).code, 'UNSAFE_PATH');
  assert.equal(await codexPreToolUse(root, event(root, patch('*** Update File: 接口.txt', '@@', '-v1', '+v2'), { tool_name: 'Bash' })), null);
  assert.equal(await codexPreToolUse(root, event(root, patch('*** Update File: 接口.txt', '@@', '-v1', '+v2'), { hook_event_name: 'PostToolUse' })), null);
});

test('Codex PreToolUse admits a prepared artifact binding and fails closed without a ledger', { timeout: 30000 }, async t => {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt'] });
  const command = patch('*** Update File: 接口.txt', '@@', '-v1', '+v2');
  const first = await codexPreToolUse(root, event(root, command));
  assert.equal(first.block, true);
  assert.equal(first.code, 'ARTIFACT_REQUIRED');
  await op(root, id, 'prepare');
  const allowed = await codexPreToolUse(root, event(root, command));
  assert.equal(allowed.block, false);
  assert.deepEqual(await readFile(join(root, '接口.txt')), original);

  const empty = await mkdtemp(join(tmpdir(), 'codex-hook-empty-'));
  try {
    const failed = await codexPreToolUse(empty, event(empty, patch('*** Update File: 接口.txt', '@@', '-v1', '+v2')));
    assert.equal(failed.block, true);
    assert.match(failed.reason, /^agent-beat [A-Z_]+:/);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});

test('Codex hook CLI emits explicit deny JSON and stays silent when allowed or unrelated', { timeout: 30000 }, async t => {
  const deniedRoot = await setup(t);
  await pending(deniedRoot, ['接口.txt']);
  const deniedCommand = patch('*** Update File: 接口.txt', '@@', '-v1', '+v2');
  const denied = spawnSync(process.execPath, [HOOK_BIN, '--root', deniedRoot], {
    input: JSON.stringify(event(deniedRoot, deniedCommand)), encoding: 'utf8',
  });
  assert.equal(denied.status, 0);
  const output = JSON.parse(denied.stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /agent-beat PENDING_DECISIONS:/);

  const allowedRoot = await setup(t);
  const allowedCommand = patch('*** Update File: 接口.txt', '@@', '-v1', '+v2');
  const allowed = spawnSync(process.execPath, [HOOK_BIN, '--root', allowedRoot], {
    input: JSON.stringify(event(allowedRoot, allowedCommand)), encoding: 'utf8',
  });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
  const unrelated = spawnSync(process.execPath, [HOOK_BIN, '--root', allowedRoot], {
    input: JSON.stringify(event(allowedRoot, allowedCommand, { tool_name: 'Bash' })), encoding: 'utf8',
  });
  assert.equal(unrelated.status, 0);
  assert.equal(unrelated.stdout, '');
});
