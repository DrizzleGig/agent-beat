import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { answer, op, setup } from '../scripts/fixture.js';
import { callTool, startServer } from '../scripts/mcp-fixture.js';
import { enableSteps, final, first, multiPlan, original, outline, path, revised, setting } from '../scripts/step-fixture.js';
import { compileContext, gateProject, planDecision, previewRevert, readLedger, verifyDecision } from '../src/core/index.js';
import { validateLedger } from '../src/core/schema.js';
import { reviewRevert } from '../src/core/rollback.js';
import { claudePreToolUse } from '../src/hosts/claude.js';
import { codexPreToolUse } from '../src/hosts/codex.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';

async function fixture(t, { a = original, b = setting, plan = multiPlan, upgrade = true } = {}) {
  const root = await setup(t);
  if (upgrade) await enableSteps(root, { multiSteps: true });
  const report = join(root, path), notes = join(root, outline);
  await writeFile(report, a);
  await writeFile(notes, b);
  const { decision: { id } } = await planDecision(root, plan);
  await answer(root, id);
  const operationId = 'op-' + id;
  const phase = (name, expectedRevision) => op(root, id, name, { expectedRevision });
  const output = async () => (await compileContext(root)).outputs[0];
  const files = () => Promise.all([report, notes].map(f => readFile(f, 'utf8')));
  const gate = (...paths) => gateProject(root, { operationId, tool: 'write', paths });
  return { root, id, operationId, report, notes, phase, output, files, gate };
}

test('multi-file steps are opt-in for both v4 and v5; ordinary groups still require all files', async t => {
  const { root, phase, gate } = await fixture(t, { upgrade: false });
  for (const version of [4, 5]) {
    if (version === 5) await enableSteps(root);
    const before = await readLedger(root);
    assert.equal(before.schemaVersion, version);
    await assert.rejects(phase('prepare-steps'), { code: 'MIGRATION_REQUIRED', message: /--multi-steps/ });
    assert.deepEqual(await readLedger(root), before);
  }
  await phase('prepare');
  assert.equal((await gate(path)).code, 'OPERATION_MISMATCH');
  assert.equal((await gate(path, outline)).allowed, true);
});

test('MCP resumes A, B, A as one operation, with one receipt per exact write and one reversible result', async t => {
  const { root, id, operationId, report, notes, phase, output, files } = await fixture(t);
  const { revision: r, artifact } = await phase('prepare-steps');
  assert.deepEqual(artifact.files.map(f => f.path), [outline, path]);
  assert.deepEqual(artifact.steps.images.map(f => f.path), [path, outline, path]);
  const { client } = await startServer(t, root);
  const gate = async (...paths) => (await callTool(client, 'beat_gate', { tool: 'write', paths, operationId })).json;
  const record = async expectedRevision => (await callTool(client, 'beat_artifact', {
    id, operationId, expectedRevision, phase: 'record',
  })).json;
  assert.equal((await gate(path)).allowed, true);
  for (const paths of [[outline], [path, outline], [path, 'other.md'], ['other.md']]) {
    assert.equal((await gate(...paths)).code, 'OPERATION_MISMATCH');
  }
  await writeFile(report, first);
  const compiled = await callTool(client, 'beat_compile');
  const progress = compiled.json.outputs[0].progress;
  assert.equal(progress.fileState, 'awaiting-record');
  assert.deepEqual(progress.fields.map(f => [f.key, f.path, f.state]), [
    ['season', path, 'next'], ['place', outline, 'pending'], ['weather', path, 'pending'],
  ]);
  assert.doesNotMatch(compiled.text, /留给作者|receipts|images/);
  assert.equal((await gate(path)).allowed, false);
  assert.equal((await record(r)).artifact.nextPath, outline);
  assert.equal((await record(r)).replay, true);
  assert.equal((await gate(outline)).allowed, true);
  assert.equal((await gate(path)).allowed, false);
  await assert.rejects(previewRevert(root, { id }), { code: 'ARTIFACT_REQUIRED' });
  await writeFile(notes, revised);
  assert.equal((await record(r)).error.code, 'REVISION_CONFLICT');
  assert.equal((await record(r + 1)).artifact.nextPath, path);
  assert.equal((await record(r + 1)).replay, true);
  assert.equal((await record(r)).error.code, 'REVISION_CONFLICT');
  assert.equal((await gate(path)).allowed, true);
  await writeFile(report, final);
  assert.equal((await record(r + 1)).error.code, 'REVISION_CONFLICT');
  const done = await record(r + 2);
  assert.equal(done.artifact.status, 'recorded');
  assert.equal(done.artifact.nextPath, undefined);
  assert.equal((await record(r + 2)).replay, true);
  const ledger = await readLedger(root);
  assert.equal(ledger.artifacts.length, 1);
  assert.deepEqual(ledger.artifacts[0].steps.receipts, [r + 1, r + 2, r + 3]);
  assert.deepEqual(ledger.artifacts[0].files.map(f => f.before), artifact.files.map(f => f.before));
  assert.equal((await output()).verified, true);
  const verified = await verifyDecision(root, id);
  assert.deepEqual(verified.outputs.locations.map(l => [l.path, l.after.startLine]), [[path, 2], [outline, 1], [path, 3]]);
  await reviewRevert(root, { id }, () => true);
  assert.deepEqual(await files(), [original, setting]);
  assert.equal((await readLedger(root)).schemaVersion, 6);
});

test('a mixed patch, a jump and a later field in the same target cannot bypass the ordered gate', async t => {
  const { root, phase, files } = await fixture(t);
  await phase('prepare-steps');
  const event = { hook_event_name: 'PreToolUse', cwd: root };
  const codex = (...extra) => codexPreToolUse(root, { ...event, tool_name: 'apply_patch',
    tool_input: { command: ['*** Begin Patch', '*** Update File: report.md', '@@', '-春天', '+秋天',
      ...extra, '*** End Patch'].join('\n') } });
  assert.equal((await codex()).block, false);
  assert.equal((await codex('*** Update File: outline.md', '@@', '-大桥', '+码头')).block, true);
  assert.equal((await codex('*** Add File: other.md', '+outside')).block, true);
  for (const [file_path, content] of [[outline, revised], [path, final], [path, original.replace('下雨', '晴天')]]) {
    const result = await claudePreToolUse(root, { ...event, tool_name: 'Write', tool_input: { file_path, content } });
    assert.equal(result.code, 'OPERATION_MISMATCH');
  }
  assert.deepEqual(await files(), [original, setting]);
});

test('enforcing one new image per receipt never absorbs out-of-order edits, deletions or changed file modes', async t => {
  const { root, report, notes, phase, output, files } = await fixture(t);
  const { revision } = await phase('prepare-steps');
  await writeFile(report, first);
  await writeFile(notes, revised);
  assert.deepEqual((await output()).progress.conflictPaths, [outline]);
  for (const action of ['record', 'abort']) await assert.rejects(phase(action), { code: 'ARTIFACT_DRIFT' });
  assert.deepEqual(await files(), [first, revised]);
  await unlink(notes);
  await assert.rejects(phase('record'), { code: 'ARTIFACT_DRIFT' });
  await writeFile(notes, setting);
  const mode = (await stat(notes)).mode & 0o777;
  await chmod(notes, 0o444);
  try {
    await assert.rejects(phase('record'), { code: 'ARTIFACT_DRIFT' });
    assert.equal((await readLedger(root)).revision, revision);
  } finally {
    await chmod(notes, mode);
  }
  await phase('record');
  await writeFile(report, first + '作者修订');
  await writeFile(notes, revised);
  for (const action of ['record', 'seal']) await assert.rejects(phase(action), { code: 'ARTIFACT_DRIFT' });
  assert.equal((await output()).progress.completed, 1);
  assert.deepEqual((await output()).progress.conflictPaths, [path]);
  assert.deepEqual(await files(), [first + '作者修订', revised]);
});

test('progress identifies every changed path even when one file is no longer readable as a file', async t => {
  const { phase, notes, report, output } = await fixture(t);
  await phase('prepare-steps');
  await unlink(notes);
  await mkdir(notes);
  await writeFile(report, '作者修订');
  assert.deepEqual((await output()).progress.conflictPaths, [outline, path]);
  await assert.rejects(phase('record'), { code: 'UNSAFE_PATH' });
  assert.equal(await readFile(report, 'utf8'), '作者修订');
});

test('concurrent registration retries commit a single receipt and stale external evidence blocks the next write', async t => {
  const plan = { ...multiPlan, evidence: [...multiPlan.evidence, { id: 'extra', kind: 'file', path: 'contract.md' }] };
  const { root, phase, report, gate } = await fixture(t, { plan });
  const { revision } = await phase('prepare-steps');
  await writeFile(report, first);
  const responses = await Promise.all([phase('record', revision), phase('record', revision)]);
  assert.equal(responses.filter(r => r.replay).length, 1);
  assert.deepEqual((await readLedger(root)).artifacts[0].steps.receipts, [revision + 1]);
  await writeFile(join(root, 'contract.md'), '依据已变化');
  assert.equal((await gate(outline)).code, 'EVIDENCE_STALE');
  for (const action of ['seal', 'record']) await assert.rejects(phase(action), { code: 'EVIDENCE_STALE' });
  assert.equal((await readLedger(root)).revision, revision + 1);
});

test('DSH rechecks the other file and the Git index between preExecute and its final synchronous guard', async t => {
  const { root, phase, report, notes, files } = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' });
  git('init', '-q');
  await phase('prepare-steps');
  await writeFile(report, first);
  const { revision } = await phase('record');
  const adapter = createHostAdapter({}, { root });
  const session = { id: 'cross', header: { cwd: root } };
  const start = async callId => {
    const call = { name: 'write', arguments: { file_path: outline, content: revised }, callId, rootCallId: callId,
      agent: { session }, signal: new AbortController().signal };
    assert.equal((await adapter.preExecute(call, async () => ({ kind: 'allow' }))).kind, 'allow');
    return call;
  };
  const change = await start('change');
  await writeFile(report, first + '作者修订');
  assert.match(adapter.guard(change), /ARTIFACT_DRIFT/);
  assert.deepEqual(await adapter.waitForRelease(change), { released: true });
  await writeFile(report, first);
  const stage = await start('stage');
  git('add', '--', path);
  assert.match(adapter.guard(stage), /GIT_CHANGED/);
  assert.deepEqual(await adapter.waitForRelease(stage), { released: true });
  await writeFile(notes, revised);
  for (const action of ['record', 'seal']) await assert.rejects(phase(action), { code: 'GIT_CHANGED' });
  assert.equal((await readLedger(root)).revision, revision);
  assert.deepEqual(await files(), [first, revised]);
});

test('a partial seal covers untouched siblings, fails verification and rolls back only the changed bytes', async t => {
  const { root, id, report, notes, files, phase, output } = await fixture(t);
  const modified = async () => (await stat(notes, { bigint: true })).mtimeNs;
  const before = await modified();
  await phase('prepare-steps');
  await assert.rejects(phase('seal'), { code: 'NO_ARTIFACT_CHANGE' });
  await writeFile(report, first);
  await phase('record');
  await assert.rejects(phase('abort'), { code: 'ARTIFACT_CONFLICT' });
  const { artifact } = await phase('seal');
  assert.deepEqual(artifact.files[0].before, artifact.files[0].after);
  assert.equal((await output()).status, 'unmatched');
  assert.deepEqual((await output()).progress.fields.map(f => f.state), ['applied', 'pending', 'pending']);
  await assert.rejects(verifyDecision(root, id), { code: 'OUTPUT_MISMATCH' });
  await reviewRevert(root, { id, fork: true }, () => true);
  assert.deepEqual(await files(), [original, setting]);
  assert.equal(await modified(), before);
});

test('ambiguous original groups, duplicates introduced by a step, binary files and unused paths fail preparation', async t => {
  const extra = { ...multiPlan, paths: [...multiPlan.paths, 'contract.md'] };
  const changed = structuredClone(multiPlan);
  changed.options[0].changes[0].to = '大桥';
  for (const input of [{ b: setting + '春天' }, { a: original + '下雨' }, { plan: changed }, { plan: extra },
    { b: setting + '\0' }, { b: setting + 'x'.repeat(1024 * 1024) },
    { b: Buffer.concat([Buffer.from(setting), Buffer.from([0xff])]) }]) {
    const { root, phase } = await fixture(t, input);
    const previous = await readLedger(root);
    await assert.rejects(phase('prepare-steps'), { code: 'INVALID_INPUT' });
    assert.deepEqual(await readLedger(root), previous);
  }
});

test('all eight declared targets may be visited in a different order and reverted as one group', async t => {
  const root = await setup(t);
  await enableSteps(root, { multiSteps: true });
  const paths = Array.from({ length: 8 }, (_, i) => '附件' + i + '.md');
  const changes = [];
  for (const [i, file] of paths.entries()) {
    await writeFile(join(root, file), '旧值' + i + '\r\n');
    changes.push({ entity: 'scene', key: 'item' + i, from: '旧值' + i, to: '新值' + i, evidenceId: 'doc' });
  }
  const { decision: { id } } = await planDecision(root, { ...multiPlan, paths: paths.toReversed(),
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
    options: [{ ...multiPlan.options[0], changes }, multiPlan.options[1]] });
  await answer(root, id);
  await op(root, id, 'prepare-steps');
  for (const [i, file] of paths.entries()) {
    await writeFile(join(root, file), changes[i].to + '\r\n');
    const { artifact } = await op(root, id, 'record');
    assert.equal(artifact.status, i === paths.length - 1 ? 'recorded' : 'prepared');
  }
  assert.deepEqual((await verifyDecision(root, id)).outputs.locations.map(l => l.path), paths);
  await reviewRevert(root, { id }, () => true);
  for (const [i, file] of paths.entries()) assert.equal(await readFile(join(root, file), 'utf8'), changes[i].from + '\r\n');
});

test('v6 history must agree with every target, receipt, mode and final file even when the last step returns to A', async t => {
  const { root, phase, report, notes } = await fixture(t);
  await phase('prepare-steps');
  for (const [file, content] of [[report, first], [notes, revised], [report, final]]) {
    await writeFile(file, content);
    await phase('record');
  }
  const ledger = await readLedger(root);
  for (const corrupt of [
    (a, copy) => { copy.schemaVersion = 5; },
    a => { delete a.steps.images[0].path; },
    a => { a.steps.images[0].path = 'outside.md'; },
    a => { a.steps.images[1].path = path; },
    a => { a.steps.images[2].mode ^= 0o200; },
    a => { a.steps.receipts[1] = a.steps.receipts[0]; },
    a => { a.steps.receipts.pop(); },
    a => { a.files[0].after = a.files[0].before; },
    a => { a.files[1].after = a.steps.images[0]; },
  ]) {
    const copy = structuredClone(ledger);
    corrupt(copy.artifacts[0], copy);
    assert.throws(() => validateLedger(copy, { verifyHash: false }),
      error => error.code === 'LEDGER_CORRUPT' && error.details?.reason === 'STEP_HISTORY_MISMATCH');
  }
});
