import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setup, answer, op } from '../scripts/fixture.js';
import { enableSteps, path, original, first, final, scenePlan } from '../scripts/step-fixture.js';
import { compileContext, planDecision, previewRevert, readLedger, verifyDecision } from '../src/core/index.js';
import { reviewRevert } from '../src/core/rollback.js';
import { claudePreToolUse } from '../src/hosts/claude.js';
import { codexPreToolUse } from '../src/hosts/codex.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';
import { callTool, startServer } from '../scripts/mcp-fixture.js';
import { previewDshBranch } from '../src/hosts/dsh/anchors.js';

async function fixture(t, text = original) {
  const root = await setup(t);
  await enableSteps(root);
  const file = join(root, path);
  await writeFile(file, text);
  const { decision: { id } } = await planDecision(root, scenePlan);
  await answer(root, id);
  const event = { hook_event_name: 'PreToolUse', cwd: root };
  const claude = content => claudePreToolUse(root, { ...event, tool_name: 'Write', tool_input: { file_path: path, content } });
  const codex = (from, to) => codexPreToolUse(root, { ...event, tool_name: 'apply_patch',
    tool_input: { command: ['*** Begin Patch', '*** Update File: report.md', '@@', '-' + from, '+' + to, '*** End Patch'].join('\n') } });
  const output = async () => (await compileContext(root)).outputs[0];
  const phase = name => op(root, id, name);
  return { root, id, file, phase, claude, codex, output };
}

test('ordered exact steps survive process restart between write and receipt, verify once and revert to original', async t => {
  const { root, file, id, phase, output, claude, codex } = await fixture(t);
  assert.equal((await claude(first)).block, true);
  await phase('prepare-steps');
  await assert.rejects(phase('prepare'), { code: 'INVALID_INPUT' });
  assert.equal((await claude(first)).block, false);
  for (const edit of [final, original.replace('下雨', '晴天'), first + 'extra', original]) {
    assert.equal((await claude(edit)).block, true);
  }
  assert.equal((await codex('春天', '秋天')).block, false);
  await writeFile(file, first);
  assert.equal((await output()).progress.fileState, 'awaiting-record');
  assert.equal((await claude(final)).block, true);
  const cli = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
  const child = JSON.parse(execFileSync(process.execPath, [cli, 'artifact', '--id', id, '--operation', 'op-' + id,
    '--phase', 'record', '--json'], { cwd: root, windowsHide: true }));
  assert.equal(child.artifact.status, 'prepared');
  assert.equal((await phase('record')).replay, true);
  assert.equal((await readLedger(root)).revision, child.revision);
  const partial = await output();
  assert.deepEqual(partial.progress.fields.map(f => f.state), ['applied', 'next']);
  assert.equal(partial.verified, false);
  await assert.rejects(previewRevert(root, { id }), { code: 'ARTIFACT_REQUIRED' });
  assert.equal((await claude(first)).block, true);
  assert.equal((await codex('下雨', '晴天')).block, false);
  assert.equal((await claude(final)).block, false);
  await writeFile(file, final);
  const last = await phase('record');
  assert.equal(last.artifact.status, 'recorded');
  assert.equal((await phase('record')).revision, last.revision);
  assert.equal((await output()).verified, true);
  assert.equal((await verifyDecision(root, id)).outputs.locations.length, 2);
  await reviewRevert(root, { id }, () => true);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('partial results can be sealed and reverted but cannot adopt unknown bytes or pass verification', async t => {
  const { root, id, file, output, phase, claude } = await fixture(t);
  await phase('prepare-steps');
  await writeFile(file, first);
  await phase('record');
  await writeFile(file, first + 'user');
  assert.equal((await output()).progress.fileState, 'conflict');
  assert.equal((await claude(final)).block, true);
  for (const name of ['seal', 'record', 'abort']) await assert.rejects(phase(name));
  assert.equal(await readFile(file, 'utf8'), first + 'user');
  await writeFile(file, first);
  await phase('seal');
  assert.equal((await output()).status, 'unmatched');
  await assert.rejects(verifyDecision(root, id), { code: 'OUTPUT_MISMATCH' });
  await reviewRevert(root, { id, fork: true }, () => true);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('ambiguous plans and implicit partial executions stay blocked', async t => {
  const { root, phase, claude } = await fixture(t, original + '春天');
  await assert.rejects(phase('prepare-steps'), { code: 'INVALID_INPUT' });
  assert.equal((await readLedger(root)).artifacts.length, 0);
  await phase('prepare');
  assert.equal((await claude(first + '春天')).block, true);
});

test('DSH pre, sync guard and post use the latest receipt and keep the first snapshot', async t => {
  const { root, file, id, phase, output } = await fixture(t);
  await phase('prepare-steps');
  const adapter = createHostAdapter({}, { root });
  const session = { id: 'steps', header: { cwd: root }, readEvents: async () =>
    [0, 1].map(seq => ({ type: 'tool/call', seq, data: { callId: 's' + seq } })) };
  for (const [i, content] of [first, final].entries()) {
    const callId = 's' + i;
    const call = { name: 'write', arguments: { file_path: path, content }, callId, rootCallId: callId,
      agent: { session }, signal: new AbortController().signal };
    assert.equal((await adapter.preExecute(call, async () => ({ kind: 'allow' }))).kind, 'allow');
    assert.equal(adapter.guard(call), undefined);
    await writeFile(file, content);
    await adapter.postExecute(call, {}, async () => {});
    assert.equal((await output()).progress.completed, i + 1);
  }
  assert.equal((await output()).verified, true);
  await assert.rejects(previewDshBranch(root, { id }), { code: 'DSH_ANCHOR_NOT_FOUND' });
});

test('MCP can resume an opted-in step but cannot opt in, seal, or replay over a different revision', async t => {
  const { root, file, id, phase } = await fixture(t);
  const { client } = await startServer(t, root);
  const input = { id, operationId: 'op-' + id };
  for (const name of ['prepare-steps', 'seal']) {
    const result = await callTool(client, 'beat_artifact', { ...input, phase: name }).catch(() => null);
    assert.ok(result === null || result.isError);
  }
  const { revision } = await phase('prepare-steps');
  await writeFile(file, first);
  const record = () => callTool(client, 'beat_artifact', { ...input, phase: 'record', expectedRevision: revision });
  assert.equal((await record()).json.artifact.completed, 1);
  assert.equal((await record()).json.replay, true);
  const compiled = await callTool(client, 'beat_compile');
  assert.equal(compiled.json.outputs[0].progress.fields[1].state, 'next');
  assert.doesNotMatch(compiled.text, /留给作者|receipts|images/);
  await writeFile(file, final);
  await assert.rejects(op(root, id, 'record', { expectedRevision: revision }), { code: 'REVISION_CONFLICT' });
  assert.equal((await phase('record')).artifact.status, 'recorded');
});

test('a patch that would add an unapproved terminal newline cannot open the next step', async t => {
  const { phase, codex, claude } = await fixture(t, original.trimEnd());
  await phase('prepare-steps');
  assert.equal((await codex('春天', '秋天')).block, true);
  assert.equal((await claude(first.trimEnd())).block, false);
});

test('DSH rejects changes between step checks and preserves the operation for review', async t => {
  const { root, phase, file, output, claude } = await fixture(t);
  await phase('prepare-steps');
  assert.equal((await claude(final)).code, 'OPERATION_MISMATCH');
  const adapter = createHostAdapter({}, { root });
  const session = { id: 'concurrent', header: { cwd: root } };
  const call = { name: 'write', arguments: { file_path: path, content: first },
    callId: 'first', rootCallId: 'first', agent: { session }, signal: new AbortController().signal };
  assert.equal((await adapter.preExecute(call, async () => ({ kind: 'allow' }))).kind, 'allow');
  await writeFile(file, original + '作者补充');
  assert.equal((await claude(first)).code, 'ARTIFACT_DRIFT');
  assert.match(adapter.guard(call), /ARTIFACT_DRIFT/);
  assert.deepEqual(await adapter.waitForRelease(call), { released: true });
  await assert.rejects(phase('record'), { code: 'ARTIFACT_DRIFT' });
  const result = await output();
  assert.equal(result.progress.completed, 0);
  assert.equal(result.progress.fileState, 'conflict');
  assert.equal(await readFile(file, 'utf8'), original + '作者补充');
});

test('DSH rechecks the index after pre-execute and a changed index blocks both recording and sealing', async t => {
  const { root, phase, file } = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' });
  git('init', '-q');
  await phase('prepare-steps');
  await writeFile(file, first);
  const { revision } = await phase('record');
  const adapter = createHostAdapter({}, { root });
  const session = { id: 'index', header: { cwd: root } };
  const call = { name: 'write', arguments: { file_path: path, content: final },
    callId: 'second', rootCallId: 'second', agent: { session }, signal: new AbortController().signal };
  assert.equal((await adapter.preExecute(call, async () => ({ kind: 'allow' }))).kind, 'allow');
  git('add', '--', path);
  const index = await readFile(join(root, '.git', 'index'));
  assert.match(adapter.guard(call), /GIT_CHANGED/);
  assert.deepEqual(await adapter.waitForRelease(call), { released: true });
  for (const action of ['record', 'seal']) await assert.rejects(phase(action), { code: 'GIT_CHANGED' });
  assert.equal((await readLedger(root)).revision, revision);
  assert.equal(await readFile(file, 'utf8'), first);
  assert.deepEqual(await readFile(join(root, '.git', 'index')), index);
});
