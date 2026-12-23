// Bind one declared write group to a decision. The actual writer is external.
import { isDeepStrictEqual } from 'node:util';
import { fail } from './errors.js';
import { locateChanges, requiresLiteralChanges, reviewEdits } from './edit-review.js';
import { captureEvidence, checkDescriptor, verifyEvidence } from './evidence.js';
import { newAuditId, nowIso } from './ids.js';
import { mutateLedger } from './ledger.js';
import { pathKey, relativePath } from './paths.js';
import { evaluateGate } from './policy.js';
import { assertCurrentLedger, normalizeEvidenceList } from './schema.js';
import { checkGitIndexSync, currentImage, expectImage, gitState, readBlob } from './snapshots.js';
import { MAX_FILE_BYTES, OPERATION, sameImage, stepBaseline } from './timeline.js';
import { inspectStepFiles, planSteps } from './steps.js';

export const fileKey = path => pathKey(relativePath(path));
export const hasOutputs = d => Boolean(d.chosen?.changes?.length && d.paths?.length);
export const artifactFor = (ledger, id) => ledger.artifacts.find(a => a.decisionId === id && a.status !== 'aborted');

export function assertLocalDecision(d) {
  if (!d) fail('DECISION_NOT_FOUND', '找不到指定决定');
  if (d.status !== 'committed' || d.importedVersion || !['human', 'policy'].includes(d.resolvedBy) ||
      d.risk === 'critical' || ['destructive', 'ops', 'data'].includes(d.kind)) {
    fail('NOT_REVERSIBLE', '仅支持本地可核验的已提交决定，历史导入、外部和破坏性操作除外', { id: d.id });
  }
}

function assertEligible(ledger, d) {
  assertLocalDecision(d);
  if (!hasOutputs(d)) fail('ARTIFACT_NOT_REQUIRED', '维持现状或未指定文件的选择没有产物目标');
  const targets = new Set(d.paths.map(fileKey));
  const newer = ledger.decisions.find(other => other.status === 'committed' && other.commitRevision > d.commitRevision &&
    other.paths?.some(p => targets.has(fileKey(p))));
  if (newer || ledger.facts.some(f => f.sourceDecision === d.id && f.status !== 'active')) {
    fail('DEPENDENCY_CHANGED', '更新的决策已经影响同一目标', { decisionId: newer?.id });
  }
  const verdict = evaluateGate({ ledger, scopeId: d.scopeId, tool: 'write', paths: d.paths });
  if (!verdict.allowed && !(verdict.code === 'ARTIFACT_REQUIRED' && verdict.decisionIds.includes(d.id))) {
    fail(verdict.code, verdict.message, { decisionIds: verdict.decisionIds });
  }
}

export async function verifyInputs(root, decision, files = []) {
  const source = uri => {
    const file = files.find(f => fileKey(f.path) === fileKey(uri));
    if (file && !file.before.existed) fail('EVIDENCE_STALE', '原始依据不在写前版本中');
    if (file) return readBlob(root, file.before);
  };
  return verifyEvidence(root, decision, source);
}

async function checkInputsAndIndex(root, ledger, artifact) {
  const d = ledger.decisions.find(d => d.id === artifact.decisionId);
  assertEligible(ledger, d);
  if (artifact.steps) await verifyInputs(root, d, artifact.files);
  else await verifyEvidence(root, d);
  for (const { before } of artifact.files) await readBlob(root, before);
  const git = await gitState(root, artifact.files);
  if (!isDeepStrictEqual(git, artifact.gitBefore)) fail('GIT_CHANGED', '写前登记后暂存区已改变');
}

export async function checkPrepared(root, ledger, artifact) {
  await checkInputsAndIndex(root, ledger, artifact);
  for (const { path, before } of artifact.steps ? stepBaseline(artifact) : artifact.files) {
    await expectImage(root, path, before);
  }
}

async function prepare(root, ledger, d, operationId, checks) {
  assertEligible(ledger, d);
  if (artifactFor(ledger, d.id)) fail('ARTIFACT_CONFLICT', '该决定已有文件操作，不能重置写前版本');
  const paths = new Set(d.paths.map(fileKey));
  for (const spec of checks) {
    if (!paths.has(fileKey(checkDescriptor(spec)))) fail('INVALID_INPUT', '产物检查必须在本次目标范围内');
  }
  await verifyEvidence(root, d);
  const files = [];
  for (const path of d.paths) {
    const before = await currentImage(root, path, { save: true });
    const prior = ledger.artifacts.filter(a => a.status === 'recorded').flatMap(a => a.files)
      .findLast(f => fileKey(f.path) === fileKey(path));
    if (prior && !sameImage(prior.after, before)) {
      fail('ARTIFACT_DRIFT', '目标与上一版登记内容不连续，保留现有文件', { path });
    }
    files.push({ path, before, after: null });
  }
  const artifact = {
    id: operationId, projectId: ledger.project.id, decisionId: d.id, scopeId: d.scopeId,
    status: 'prepared', preparedAt: nowIso(), preparedRevision: ledger.revision + 1,
    files, gitBefore: await gitState(root, files), checks, results: [],
  };
  await verifyInputs(root, d, files);
  for (const f of files) await expectImage(root, f.path, f.before);
  ledger.artifacts.push(artifact);
  return artifact;
}

async function record(root, d, artifact, revision) {
  const { files, checks } = artifact;
  const expected = artifact.steps && stepBaseline(artifact);
  await verifyInputs(root, d, files);
  for (const [index, f] of files.entries()) {
    await readBlob(root, f.before);
    f.after = await currentImage(root, f.path, { save: true });
    if (expected && !sameImage(expected[index].before, f.after)) fail('ARTIFACT_DRIFT', '文件与分步登记不一致', { path: f.path });
    if (!f.after.existed) fail('ARTIFACT_MISSING', '缺少写后目标，不接受删除', { path: f.path });
  }
  if (files.every(f => sameImage(f.before, f.after))) fail('NO_ARTIFACT_CHANGE', '尚未观察到文件变化');
  for (const spec of checks) {
    try {
      const [result] = await captureEvidence(root, [spec], []);
      artifact.results.push(result);
    } catch (error) {
      if (error.code !== 'EVIDENCE_STALE') throw error;
      // A failing output must still be recoverable.
      artifact.results.push({ id: spec.id, failed: true, code: error.code });
    }
  }
  for (const f of files) await expectImage(root, f.path, f.after);
  Object.assign(artifact, { status: 'recorded', recordedAt: nowIso(), recordedRevision: revision });
}

export async function artifactOperation(root, { id, operationId, phase, checks, expectedRevision } = {}) {
  const preparing = phase === 'prepare' || phase === 'prepare-steps';
  if (typeof operationId !== 'string' || !OPERATION.test(operationId) || !id ||
      (!preparing && !['record', 'abort', 'seal'].includes(phase)) || (!preparing && checks !== undefined)) {
    fail('INVALID_INPUT', '需要决策编号、操作编号和 prepare / prepare-steps / record / seal / abort。仅准备时可传检查项');
  }
  const specs = normalizeEvidenceList(checks);
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    fail('INVALID_INPUT', 'expectedRevision 必须是非负安全整数');
  }
  const { ledger, result } = await mutateLedger(root, async draft => {
    let artifact = draft.artifacts.find(a => a.id === operationId);
    const d = draft.decisions.find(row => row.id === id);
    if (artifact && (artifact.decisionId !== id || (preparing &&
        (!isDeepStrictEqual(specs, artifact.checks) || Boolean(artifact.steps) !== (phase === 'prepare-steps'))))) {
      fail('INVALID_INPUT', '操作编号已经绑定其他决定或检查条件');
    }
    if (artifact && (preparing || (phase === 'record' && artifact.recordedRevision) ||
        (phase === 'seal' && artifact.steps?.sealed) ||
        (phase === 'abort' && artifact.status === 'aborted'))) return { artifact, replay: true };
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      if (phase === 'record' && artifact?.status === 'prepared' && artifact.steps?.receipts.length &&
          expectedRevision === artifact.steps.receipts.at(-1) - 1 &&
          (await inspectStepFiles(root, artifact)).fileState === 'current') {
        await checkInputsAndIndex(root, draft, artifact);
        return { artifact, replay: true };
      }
      fail('REVISION_CONFLICT', '产物操作的账本版本不一致', { expectedRevision, actualRevision: draft.revision });
    }
    if (preparing) {
      if (phase === 'prepare-steps') assertCurrentLedger(draft, { steps: true, multiSteps: d?.paths?.length > 1 });
      artifact = await prepare(root, draft, d, operationId, specs);
      if (phase === 'prepare-steps') artifact.steps = await planSteps(root, d, artifact.files);
    } else {
      if (artifact?.status !== 'prepared') fail('ARTIFACT_REQUIRED', '当前操作缺少有效的写前快照');
      if (phase === 'abort') {
        if (artifact.steps?.receipts.length) fail('ARTIFACT_CONFLICT', '已有分步登记，请先封存再预览回退');
        for (const f of artifact.files) await expectImage(root, f.path, f.before);
        artifact.status = 'aborted';
      } else if (artifact.steps) {
        const { receipts, images } = artifact.steps;
        const revision = draft.revision + 1;
        if (phase === 'seal') {
          if (!receipts.length) fail('NO_ARTIFACT_CHANGE', '没有可封存的已登记步骤');
          await checkPrepared(root, draft, artifact);
          artifact.steps.sealed = true;
          await record(root, d, artifact, revision);
        } else {
          await checkInputsAndIndex(root, draft, artifact);
          const { fileState, conflictPaths } = await inspectStepFiles(root, artifact);
          if (fileState === 'current') {
            if (receipts.length) return { artifact, replay: true };
            fail('NO_ARTIFACT_CHANGE', '尚未观察到第一步写入');
          }
          if (fileState !== 'awaiting-record') fail('ARTIFACT_DRIFT', '与预期步骤不同，请保留现场并核对', { conflictPaths });
          receipts.push(revision);
          if (receipts.length === images.length) {
            await record(root, d, artifact, revision);
          } else {
            for (const { path, before } of stepBaseline(artifact)) await expectImage(root, path, before);
          }
        }
        if (artifact.files.length > 1) checkGitIndexSync(root, artifact.gitBefore);
      } else if (phase === 'seal') {
        fail('INVALID_INPUT', '仅分步操作可封存');
      } else {
        await record(root, d, artifact, draft.revision + 1);
      }
    }
    const action = phase === 'record' && artifact.status === 'prepared' ? 'step' : phase;
    draft.audit.push({ id: newAuditId(draft.audit), action: 'artifact-' + action, target: id,
      reason: operationId, at: nowIso(), actor: { host: 'cli', agentId: null } });
    return { artifact, replay: false };
  });
  return { ...result, revision: ledger.revision };
}

export async function verifyOutputs(root, d, artifact) {
  if (!artifact && (!hasOutputs(d) || d.status !== 'committed')) {
    return { evidence: await verifyEvidence(root, d), outputs: null };
  }
  if (artifact?.status !== 'recorded') fail('ARTIFACT_REQUIRED', '没有可验证的当前产物');
  const literal = requiresLiteralChanges(d);
  const edits = [];
  let remaining = 2 * MAX_FILE_BYTES;
  for (const f of artifact.files) {
    const prior = await readBlob(root, f.before);
    const current = await readBlob(root, f.after);
    await expectImage(root, f.path, f.after);
    if (!current) continue;
    remaining -= (prior?.length ?? 0) + current.length;
    if (remaining < 0) continue;
    const before = prior?.toString('utf8') ?? '';
    const after = current.toString('utf8');
    if ((prior && !prior.equals(Buffer.from(before))) || !current.equals(Buffer.from(after))) continue;
    edits.push({ path: f.path, before, after, existed: f.before.existed });
  }
  const evidence = await verifyInputs(root, d, artifact.files);
  if (artifact.results.some(r => r.failed)) fail('CHECK_FAILED', '产物未通过写前约定的检查', { results: artifact.results });
  const checks = artifact.results.length ? await verifyEvidence(root, { evidence: artifact.results, options: [] }) : [];
  // Also covers manually recorded and older outputs. Keep mismatched bytes
  // recoverable, but never tell a subsequent conversation they were verified.
  const outputs = { operationId: artifact.id, files: artifact.files, checks, verified: true };
  if (artifact.steps?.sealed) {
    fail('OUTPUT_MISMATCH', '分步操作仅封存了部分变化', { locations: locateChanges(edits, d, false) });
  }
  if (literal) {
    const options = { mode: d.routing?.mode, decision: d };
    if (edits.length !== artifact.files.length) {
      fail('OUTPUT_MISMATCH', '无法核对全部已选差分，请检查登记结果与原方案');
    }
    let checked = edits;
    if (reviewEdits(edits, options).length) {
      checked = edits.map(logicalLines);
      if (reviewEdits(checked, options).length) {
        const raw = locateChanges(edits, d, false);
        const locations = raw.length ? raw : locateChanges(checked, d, false);
        fail('OUTPUT_MISMATCH', '无法核对全部已选差分，请检查登记结果与原方案', { locations });
      }
    }
    const locations = locateChanges(checked, d, true);
    if (locations.length) outputs.locations = locations;
  } else if (edits.length === artifact.files.length && d.chosen?.changes?.length) {
    // A non-literal implementation may still happen to be an exact edit.
    // Missing positions must not change this decision's verification contract.
    const raw = locateChanges(edits, d, true);
    const locations = raw.length ? raw : locateChanges(edits.map(logicalLines), d, true);
    if (locations.length) outputs.locations = locations;
  }
  // A verified snapshot may implement a non-literal plan. Keep the legacy
  // verdict, but make its limits explicit without exposing assertion values.
  const located = outputs.locations?.length ?? 0;
  const selected = d.chosen?.changes?.length ?? 0;
  outputs.coverage = {
    located, selected, needsReview: located < selected,
    checks: checks.map(({ id, kind }) => ({ id, kind })),
  };
  return { evidence, outputs };
}

// Local patch tools may normalize CRLF and append one final newline.
function logicalLines(edit) {
  const before = edit.before.replaceAll('\r\n', '\n');
  const after = edit.after.replaceAll('\r\n', '\n');
  return { ...edit, before, after: before.endsWith('\n') ? after : after.replace(/\n$/, '') };
}
