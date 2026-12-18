// DeepSeek Harness host adapter. It keeps the policy, ledger and snapshot
// semantics in agent-beat core and only translates DSH's native tool pipeline:
//
//   tools/pre-execute (async): re-read the project, gate the declared write,
//   prepare one snapshot operation when the decision requires it;
//   tools.guard (sync): repeat the gate and only pass a prepared claim with the
//   same revision; tools/post-execute: record and verify the actual files.
//
// The adapter never grants approvals. A human still commits the decision
// through the independent terminal (or another trusted human entry point).
import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { fail } from '../../core/errors.js';
import { checkGitIndexSync, digest } from '../../core/snapshots.js';
import { checkBaseline, fileVersions, toolEdits } from '../write-observation.js';
import { denyUncovered, mayWrite } from '../uncovered.js';
import { messageChoices, createSuggestions, publicText } from './observation.js';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { artifactFor, artifactOperation } from '../../core/artifacts.js';
import { stepImages } from '../../core/steps.js';
import { gateProject, verifyDecision } from '../../core/decisions.js';
import { readLedger } from '../../core/ledger.js';
import { SAFE_MESSAGES } from '../../core/messages.js';
import { pathKey } from '../../core/paths.js';
import { toPosix } from '../../core/schema.js';
import { readLedgerSync, evaluateSync } from '../../core/sync.js';
import { parseApplyPatch } from '../apply-patch.js';
import { reasonText, safeCode } from '../host-errors.js';
import {
  claimDshArtifactLease, recordDshAnchor, recordDshCreationAnchor, releaseDshArtifactLease,
} from './anchors.js';
import { registerDshBranchCommand } from './command.js';
import { createDshSkillRegistration, createDshToolDefinitions } from './tools.js';
import { registerWorkbench } from './workbench.js';

export const inject = ['tools'];

const DEFAULT_TOOLS = ['write', 'edit', 'apply_patch'];

function normalizeConfig(config = {}) {
  const tools = Array.isArray(config.guardTools)
    ? [...new Set(config.guardTools.filter(name => typeof name === 'string' && name.trim()))]
    : [];
  return {
    guardTools: tools.length ? tools : DEFAULT_TOOLS,
    scopeId: typeof config.scopeId === 'string' && config.scopeId.trim() ? config.scopeId.trim() : 'default',
    root: typeof config.root === 'string' && config.root.trim() ? resolve(config.root) : null,
    mcpServerName: typeof config.mcpServerName === 'string' && config.mcpServerName.trim()
      ? config.mcpServerName.trim() : 'agentbeat',
    blockUncoveredWrites: config.blockUncoveredWrites === true,
  };
}

function ledgerRoot(start) {
  let current = resolve(start);
  for (;;) {
    try {
      if (statSync(join(current, '.agent-beat', 'ledger.json')).isFile()) return current;
    } catch (error) {
      // Permission/IO failures must not turn a project into an uncovered path.
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function denial(code, message, decisionIds = []) {
  const reason = reasonText(code, message, decisionIds);
  return { kind: 'deny', reason, info: { name: 'agent-beat', code, reason } };
}

function denialFromError(error) {
  const code = safeCode(error);
  return denial(code, SAFE_MESSAGES[code]);
}

function denialFromVerdict(verdict) {
  const code = typeof verdict?.code === 'string' && verdict.code ? verdict.code : 'INTERNAL_ERROR';
  const message = SAFE_MESSAGES[code] ?? verdict?.message ?? SAFE_MESSAGES.INTERNAL_ERROR;
  return denial(code, message, verdict?.decisionIds ?? []);
}

function operationIdFor(exec) {
  const seed = `${exec.callId ?? ''}\u0000${exec.rootCallId ?? ''}\u0000${exec.agent?.id ?? ''}`;
  return `dsh-${createHash('sha256').update(seed).digest('hex').slice(0, 20)}`;
}

export function createHostAdapter(ctx, config = {}) {
  const options = normalizeConfig(config);
  const claims = new WeakMap();
  const leases = new Map();
  const releases = new WeakMap();
  const suggestions = createSuggestions();
  const prompts = new WeakMap();

  // Assistant text is advisory only. Never create or confirm a decision here.
  function onSessionEvent(session, event) {
    try {
      if (!session?.id || !Number.isSafeInteger(event?.seq) || event.seq < 0) return;
      if (event.type === 'user/message') {
        const text = publicText(event);
        if (!text) return;
        const project = projectForAgent({ session });
        prompts.delete(session);
        if (project) prompts.set(session, { root: project.root, eventSeq: event.seq, promptHash: digest(text) });
        return;
      }
      const choices = messageChoices(event);
      if (!choices.length) return;
      const project = projectForAgent({ session });
      if (!project) return;
      const ledger = readLedgerSync(project.root);
      const fresh = choices.filter(choice => !ledger.decisions.some(d => d.scopeId === options.scopeId &&
        (choice.quote.includes(d.id) || d.evidence.some(e => e.quote === choice.quote))));
      const prompt = prompts.get(session);
      const anchor = prompt?.root === project.root && prompt.eventSeq < event.seq
        ? { sessionId: session.id, eventSeq: prompt.eventSeq, promptHash: prompt.promptHash, tool: null, callId: null }
        : null;
      suggestions.add(session, ledger, fresh.map(choice => ({
        scopeId: options.scopeId, paths: [], ...choice, messageSeq: event.seq, anchor,
      })));
    } catch {
      // A failed hint must not interrupt the host or become a decision.
    }
  }
  const fingerprint = exec => createHash('sha256').update(JSON.stringify([exec.name, exec.arguments])).digest('hex');

  // The guard cannot await I/O. Keep a completion for the denied execution
  // and retain ownership until the durable release (including unlock) ends.
  function releaseLease(exec, claim = claims.get(exec)) {
    if (!claim?.operationId) return;
    if (releases.has(exec)) return releases.get(exec);
    const { root, operationId, ownerId } = claim;
    const done = releaseDshArtifactLease(root, { operationId, ownerId })
      .catch(error => ({ released: false, code: safeCode(error) }))
      .finally(() => {
        if (leases.get(operationId) === exec) leases.delete(operationId);
      });
    releases.set(exec, done);
    return done;
  }

  function service(name) {
    return typeof ctx.get === 'function' ? ctx.get(name) : undefined;
  }

  function workingDirectory(agent) {
    const directory = service('workingDirectory');
    if (directory && typeof directory.get === 'function' && agent?.session) {
      try {
        const cwd = directory.get(agent.session);
        if (typeof cwd === 'string' && cwd) return cwd;
      } catch {
        // Fall through to the explicit config or session header.
      }
    }
    const header = agent?.session?.header?.cwd;
    return typeof header === 'string' && header ? header : null;
  }

  async function ensuredWorkingDirectory(agent, signal) {
    const directory = service('workingDirectory');
    if (directory && typeof directory.ensure === 'function' && agent) {
      const cwd = await directory.ensure(agent, signal);
      if (typeof cwd === 'string' && cwd) return cwd;
    }
    return workingDirectory(agent);
  }

  function projectFromCwd(cwd) {
    if (options.root) return { root: options.root, cwd: cwd ?? options.root };
    if (!cwd) return null;
    const root = ledgerRoot(cwd);
    return root ? { root, cwd } : null;
  }

  function projectForAgent(agent) {
    return projectFromCwd(workingDirectory(agent));
  }

  async function projectForExec(exec) {
    return projectFromCwd(await ensuredWorkingDirectory(exec.agent, exec.signal));
  }

  function projectFor(exec) {
    return projectForAgent(exec.agent);
  }

  function homeRelative(value) {
    return typeof value === 'string' &&
      (value === '~' || value.startsWith('~/') || value.startsWith('~\\'));
  }

  function pathFor(project, value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    // The DSH local filesystem expands a leading home prefix before resolving.
    // Reject it in the pure fallback; the real host path goes through fs.resolve.
    if (homeRelative(value)) return null;
    let absolute;
    try {
      absolute = isAbsolute(value) ? resolve(value) : resolve(project.cwd, value);
    } catch {
      return null;
    }
    return toPosix(relative(project.root, absolute));
  }

  async function resolvedPathFor(project, value, signal) {
    const filesystem = service('fs');
    if (filesystem && typeof filesystem.resolve === 'function') {
      const target = await filesystem.resolve(value, {
        cwd: project.cwd, ...(signal ? { signal } : {}),
      });
      let actual = null;
      if (typeof filesystem.processPath === 'function') {
        try { actual = filesystem.processPath(target); } catch { actual = null; }
      }
      if (typeof actual !== 'string' || !actual) actual = target?.targetKey ?? target?.displayPath;
      if (typeof actual !== 'string' || !actual) return null;
      return toPosix(relative(project.root, actual));
    }
    return pathFor(project, value);
  }

  function rawTargetsFor(exec) {
    if (exec.name === 'apply_patch') {
      const parsed = parseApplyPatch(exec.arguments?.input);
      if (!parsed.ok) return null;
      return { kind: 'patch', operations: parsed.operations };
    }
    const value = exec.arguments?.file_path;
    if (typeof value !== 'string' || !value.trim()) return null;
    return { kind: 'write', operations: [{ action: 'write', path: value }] };
  }

  function addPath(paths, seen, value) {
    if (value === null) return false;
    const key = pathKey(value);
    if (!seen.has(key)) {
      seen.add(key);
      paths.push(value);
    }
    return true;
  }

  async function targetsFor(exec, project) {
    const raw = rawTargetsFor(exec);
    if (!raw) return null;
    if (raw.kind === 'write') {
      const path = await resolvedPathFor(project, raw.operations[0].path, exec.signal);
      return path === null ? null : { kind: 'write', paths: [path], structured: null };
    }
    const paths = [];
    const seen = new Set();
    const structured = [];
    for (const operation of raw.operations) {
      const path = await resolvedPathFor(project, operation.path, exec.signal);
      if (!addPath(paths, seen, path)) return null;
      if (operation.action === 'move') {
        const to = await resolvedPathFor(project, operation.to, exec.signal);
        if (!addPath(paths, seen, to)) return null;
        structured.push({ action: 'move', path, to });
      } else {
        structured.push({ action: operation.action, path });
      }
    }
    if (!paths.length) return null;
    return { kind: 'patch', paths, structured };
  }

  function syncTargetsFor(exec, project) {
    const raw = rawTargetsFor(exec);
    if (!raw) return null;
    if (raw.kind === 'write') {
      const path = pathFor(project, raw.operations[0].path);
      return path === null ? null : { kind: 'write', paths: [path], structured: null };
    }
    const paths = [];
    const seen = new Set();
    const structured = [];
    for (const operation of raw.operations) {
      const path = pathFor(project, operation.path);
      if (!addPath(paths, seen, path)) return null;
      if (operation.action === 'move') {
        const to = pathFor(project, operation.to);
        if (!addPath(paths, seen, to)) return null;
        structured.push({ action: 'move', path, to });
      } else {
        structured.push({ action: operation.action, path });
      }
    }
    if (!paths.length) return null;
    return { kind: 'patch', paths, structured };
  }

  function gateInputFor(targets) {
    return targets.kind === 'patch'
      ? { tool: 'patch', paths: targets.structured }
      : { tool: 'write', path: targets.paths[0] };
  }

  function guarded(exec) {
    return options.guardTools.includes(exec.name);
  }

  function blockedUncovered(exec) {
    if (!mayWrite(exec.name, exec.arguments)) return false;
    const project = projectFor(exec);
    if (!project) return false;
    try {
      return denyUncovered(project.root, options.scopeId, options.blockUncoveredWrites);
    } catch {
      return true;
    }
  }

  function observe(root, exec, targets) {
    const paths = targets.structured?.map(op => op.path) ?? targets.paths;
    return toolEdits(root, exec.name, exec.arguments ?? {}, paths);
  }

  function isMcpPlan(exec) {
    return exec.name === 'beat_plan' || exec.name === `mcp__${options.mcpServerName}__beat_plan`;
  }

  function isMcpPlanOrNext(exec) {
    return isMcpPlan(exec) || exec.name === 'beat_next' || exec.name === `mcp__${options.mcpServerName}__beat_next`;
  }

  function mcpPayload(result) {
    const value = result?.value;
    if (value?.structuredContent && typeof value.structuredContent === 'object') {
      return value.structuredContent;
    }
    if (Array.isArray(value?.content)) {
      const block = value.content.find(item => item?.type === 'text' && typeof item.text === 'string');
      if (block) {
        try { return JSON.parse(block.text); } catch { return null; }
      }
    }
    return null;
  }

  async function recordCreatingCall(exec, result) {
    if (!isMcpPlanOrNext(exec) || result?.isError === true) return;
    const payload = ['beat_plan', 'beat_next'].includes(exec.name) ? result?.value : mcpPayload(result);
    if (!payload || payload.ok !== true || typeof payload.decision?.id !== 'string' ||
        !payload.decision.id.trim()) return;
    const project = await projectForExec(exec);
    if (!project) return;
    const ledger = await readLedger(project.root);
    const decision = ledger.decisions.find(item => item.id === payload.decision.id);
    if (!decision) return;
    const session = exec.agent?.session;
    if (!session || typeof session.readEvents !== 'function' || typeof session.id !== 'string') return;
    const events = await session.readEvents();
    const call = [...events].reverse().find(event =>
      event?.type === 'tool/call' && event?.data?.callId === exec.callId &&
      event?.data?.name === exec.name);
    if (!call || !Number.isSafeInteger(call.seq) || call.seq < 0) return;
    await recordDshCreationAnchor(project.root, {
      decisionId: decision.id,
      sessionId: session.id,
      eventSeq: call.seq,
      tool: exec.name,
      callId: exec.callId,
    });
  }

  function foreignHost(exec) {
    return exec.host !== undefined && exec.host !== null;
  }

  async function preExecute(exec, next) {
    if (!guarded(exec)) {
      if (blockedUncovered(exec)) {
        return denial('UNSUPPORTED_TOOL', '该工具可能通过未覆盖的路径写入，逐项确认或严格工具保护已拒绝');
      }
      return next();
    }
    if (exec.signal?.aborted) return next();
    let project;
    try {
      project = await projectForExec(exec);
    } catch (error) {
      if (exec.signal?.aborted) return next();
      return denialFromError(error);
    }
    if (!project) return next();
    if (foreignHost(exec)) return denial('UNSUPPORTED_TOOL', SAFE_MESSAGES.UNSUPPORTED_TOOL);
    const signature = fingerprint(exec);
    let targets;
    try {
      targets = await targetsFor(exec, project);
    } catch (error) {
      if (exec.signal?.aborted) return next();
      return denialFromError(error);
    }
    if (!targets) return denial('INVALID_INPUT', SAFE_MESSAGES.INVALID_INPUT);
    if (fingerprint(exec) !== signature) return denial('OPERATION_MISMATCH', SAFE_MESSAGES.OPERATION_MISMATCH);
    const gateInput = gateInputFor(targets);

    let verdict, current, versions, observed;
    try {
      current = await readLedger(project.root);
      verdict = await gateProject(project.root, { scopeId: options.scopeId, ...gateInput }, {
        ledger: current, observe: () => {
          versions = fileVersions(project.root, targets.paths);
          observed = observe(project.root, exec, targets);
          return observed;
        },
      });
      if (verdict.signals?.length) {
        suggestions.add(exec.agent?.session, current, [{
          scopeId: options.scopeId, paths: targets.paths, signals: verdict.signals,
          editHash: digest(JSON.stringify(observed.map(e => [e.path, e.before, e.after, !!e.multiple]))),
        }]);
        return denial(verdict.code, verdict.message, verdict.decisionIds);
      }
    } catch (error) {
      return denialFromError(error);
    }
    if (verdict.allowed) {
      claims.set(exec, {
        root: project.root, scopeId: options.scopeId, decisionId: null, operationId: null,
        tool: exec.name, gateInput, targets, paths: targets.paths, cwd: project.cwd,
        revision: verdict.revision, signature, projectId: current.project.id, versions,
      });
      return next();
    }
    if (verdict.code !== 'ARTIFACT_REQUIRED') return denialFromVerdict(verdict);
    if (!Array.isArray(verdict.decisionIds) || verdict.decisionIds.length !== 1) {
      return denial('ARTIFACT_REQUIRED', '需要唯一的目标决定才能准备写前快照');
    }
    const decisionId = verdict.decisionIds[0];

    try {
      const ledger = await readLedger(project.root);
      if (ledger.integrity.ledgerHash !== current.integrity.ledgerHash) return denial('REVISION_CONFLICT', SAFE_MESSAGES.REVISION_CONFLICT);
      const artifact = artifactFor(ledger, decisionId);
      const decision = ledger.decisions.find(item => item.id === decisionId);
      if (decision?.scopeId !== options.scopeId) return denial('OPERATION_MISMATCH', '该决定属于另一个范围');
      let operationId;
      if (artifact?.status === 'prepared') {
        operationId = artifact.id;
      } else if (artifact) {
        return denial('ARTIFACT_CONFLICT', '该决定已有登记产物；下一次修改需要新的决定');
      } else {
        const decisionPaths = new Set((decision?.paths ?? []).map(pathKey));
        const targetPaths = new Set(targets.paths.map(pathKey));
        if (!decision || decision.status !== 'committed' || decisionPaths.size === 0 ||
            decisionPaths.size !== targetPaths.size ||
            [...targetPaths].some(path => !decisionPaths.has(path))) {
          return denial('ARTIFACT_REQUIRED',
            'DSH 适配器只自动准备目标与已提交决定整组完全一致的写前快照；部分目标或组外目标需先处理决定');
        }
        operationId = operationIdFor(exec);
        await artifactOperation(project.root, { id: decisionId, operationId, phase: 'prepare', expectedRevision: ledger.revision });
      }
      const checked = await gateProject(project.root, {
        scopeId: options.scopeId, ...gateInput, operationId,
      }, { observe: () => observe(project.root, exec, targets) });
      if (!checked.allowed) return denialFromVerdict(checked);
      const owner = leases.get(operationId);
      if (owner && owner !== exec) {
        if (releases.has(owner)) await releases.get(owner);
        else if (owner.signal?.aborted) await releaseLease(owner);
        else return denial('ARTIFACT_CONFLICT', '该写前快照正被另一个 DSH 调用使用');
      }
      // A delayed release must never remove a new attempt's lease.
      const ownerId = randomUUID();
      await claimDshArtifactLease(project.root, { operationId, ownerId });
      claims.set(exec, {
        root: project.root, scopeId: options.scopeId, decisionId, operationId, ownerId,
        stepped: Boolean(artifact?.steps),
        tool: exec.name, gateInput, targets, paths: targets.paths, cwd: project.cwd,
        revision: checked.revision, signature, projectId: ledger.project.id,
      });
      leases.set(operationId, exec);
      return next();
    } catch (error) {
      return denialFromError(error);
    }
  }

  function guard(exec) {
    const claim = claims.get(exec);
    if (claim && exec.name !== claim.tool) {
      claims.delete(exec);
      void releaseLease(exec, claim);
      return reasonText('OPERATION_MISMATCH');
    }
    if (!guarded(exec)) {
      if (blockedUncovered(exec)) {
        return reasonText('UNSUPPORTED_TOOL', '该工具可能通过未覆盖的路径写入，逐项确认或严格工具保护已拒绝');
      }
      return undefined;
    }
    if (claim) {
      const deny = (text) => {
        claims.delete(exec);
        void releaseLease(exec, claim);
        return text;
      };
      let cwd = null;
      try { cwd = workingDirectory(exec.agent); } catch { cwd = null; }
      let current = false;
      try {
        current = cwd === claim.cwd && statSync(cwd).isDirectory();
      } catch {
        current = false;
      }
      if (!current) return deny(reasonText('DSH_CWD_CHANGED', SAFE_MESSAGES.DSH_CWD_CHANGED));
      let verdict;
      try {
        if (foreignHost(exec) || claim.signature !== fingerprint(exec)) return deny(reasonText('OPERATION_MISMATCH'));
        const ledger = readLedgerSync(claim.root);
        if (ledger.project.id !== claim.projectId) return deny(reasonText('PROJECT_CHANGED'));
        verdict = evaluateSync(claim.root, { scopeId: options.scopeId, ...claim.gateInput }, ledger, () => {
          if (claim.operationId) {
            const artifact = ledger.artifacts.find(a => a.id === claim.operationId && a.status === 'prepared');
            if (artifact?.steps) checkGitIndexSync(claim.root, artifact.gitBefore);
            if (artifact) checkBaseline(claim.root, artifact.steps ?
              [{ path: artifact.files[0].path, before: stepImages(artifact).current }] : artifact.files);
          } else if (claim.versions !== fileVersions(claim.root, claim.paths)) {
            fail('ARTIFACT_DRIFT', SAFE_MESSAGES.ARTIFACT_DRIFT);
          }
          return observe(claim.root, exec, claim.targets);
        });
        if (claim.operationId && claim.scopeId === options.scopeId && claim.revision === verdict.revision &&
            verdict.code === 'ARTIFACT_REQUIRED' && verdict.decisionIds.includes(claim.decisionId)) {
          const artifact = ledger.artifacts.find(a => a.id === claim.operationId && a.status === 'prepared' &&
            a.decisionId === claim.decisionId);
          if (!artifact || leases.get(claim.operationId) !== exec) return deny(reasonText('OPERATION_MISMATCH'));
          return undefined;
        }
      } catch (error) {
        const code = safeCode(error);
        return deny(reasonText(code, SAFE_MESSAGES[code]));
      }
      if (verdict.allowed && !claim.operationId) {
        return claim.revision === verdict.revision ? undefined : deny(reasonText('REVISION_CONFLICT'));
      }
      return deny(reasonText(verdict.code, SAFE_MESSAGES[verdict.code] ?? verdict.message, verdict.decisionIds));
    }
    const project = projectFor(exec);
    if (!project) return undefined;
    if (foreignHost(exec)) return reasonText('UNSUPPORTED_TOOL', SAFE_MESSAGES.UNSUPPORTED_TOOL);
    const targets = syncTargetsFor(exec, project);
    if (!targets) return reasonText('INVALID_INPUT', SAFE_MESSAGES.INVALID_INPUT);
    let verdict;
    try {
      const ledger = readLedgerSync(project.root);
      verdict = evaluateSync(project.root, { scopeId: options.scopeId, ...gateInputFor(targets) }, ledger,
        () => observe(project.root, exec, targets));
    } catch (error) {
      const code = safeCode(error);
      return reasonText(code, SAFE_MESSAGES[code]);
    }
    if (verdict.allowed) return undefined;
    return reasonText(verdict.code, SAFE_MESSAGES[verdict.code] ?? verdict.message, verdict.decisionIds);
  }

  async function postExecute(exec, result, next) {
    const claim = claims.get(exec);
    if (!claim) {
      const outcome = await next();
      if (!exec.signal?.aborted) {
        try { await recordCreatingCall(exec, result); } catch {
          // Creation anchors are optional host evidence; never hide a tool result.
        }
      }
      return outcome;
    }
    claims.delete(exec);
    if (!claim.operationId) return next();
    try {
      return await finalizeClaim(exec, claim, result, next);
    } finally {
      await releaseLease(exec, claim);
    }
  }

  async function finalizeClaim(exec, claim, result, next) {
    if (exec.signal?.aborted) return next();
    const abortPrepared = async () => {
      if (claim.stepped) return;
      try {
        await artifactOperation(claim.root, {
          id: claim.decisionId, operationId: claim.operationId, phase: 'abort',
        });
      } catch {
        // A changed file keeps the prepared artifact for human review.
      }
    };
    if (result?.isError === true) {
      await abortPrepared();
      return next();
    }
    if (exec.name === 'apply_patch' && result?.value && typeof result.value === 'object' &&
        (result.value.cancelled === true || !Array.isArray(result.value.operations) ||
         result.value.operations.some(operation => operation?.status !== 'completed'))) {
      // DSH reports a partial/unknown/cancelled commit as a successful tool
      // result. Never register that as a complete artifact write.
      await abortPrepared();
      return next();
    }
    let recorded = false;
    try {
      const outcome = await artifactOperation(claim.root, {
        id: claim.decisionId, operationId: claim.operationId, phase: 'record',
        ...(claim.stepped && { expectedRevision: claim.revision }),
      });
      if (outcome?.replay === true || outcome.artifact.status !== 'recorded') return next();
      recorded = true;
      await verifyDecision(claim.root, claim.decisionId).catch(() => {});
    } catch (error) {
      if (error?.code === 'NO_ARTIFACT_CHANGE') {
        await abortPrepared();
      }
      // A snapshot/drift/check failure stays in the ledger for human review.
      // Never hide the host tool's own result.
    }
    // The last step cannot represent the start of a multi-call edit. Keep
    // the verified creation boundary or fall back to a local file revert.
    if (recorded && !claim.stepped) {
      try {
        const session = exec.agent?.session;
        if (session && typeof session.readEvents === 'function' && typeof session.id === 'string') {
          const events = await session.readEvents();
          const call = [...events].reverse().find(event =>
            event?.type === 'tool/call' && event?.data?.callId === exec.callId);
          if (call && Number.isSafeInteger(call.seq) && call.seq >= 0) {
            await recordDshAnchor(claim.root, {
              decisionId: claim.decisionId,
              sessionId: session.id,
              eventSeq: call.seq,
              tool: claim.tool,
              callId: exec.callId,
              artifactId: claim.operationId,
            });
          }
        }
      } catch {
        // Anchors are optional host evidence; never hide the host tool's result.
      }
    }
    return next();
  }

  return { options, preExecute, guard, postExecute, projectForAgent, suggestions, onSessionEvent,
    waitForRelease: exec => releases.get(exec) };
}

export function apply(ctx, config = {}) {
  const adapter = createHostAdapter(ctx, config);
  for (const definition of createDshToolDefinitions(adapter.projectForAgent)) {
    ctx.tools.register(definition);
  }
  ctx.tools.guard(adapter.guard);
  ctx.on('tools/pre-execute', adapter.preExecute);
  ctx.on('tools/post-execute', adapter.postExecute);
  ctx.on('session/event', adapter.onSessionEvent);

  const installCommand = (serviceCtx) => {
    const commands = (typeof serviceCtx?.get === 'function' ? serviceCtx.get('commands') : undefined) ??
      serviceCtx?.commands;
    if (!commands || typeof commands.register !== 'function') return;
    registerDshBranchCommand(commands, {
      ctx, projectForAgent: adapter.projectForAgent, scopeId: adapter.options.scopeId,
    });
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], installCommand);
    ctx.inject(['skills'], installSkill);
  } else {
    installCommand(ctx);
    installSkill(ctx);
  }
  registerWorkbench(ctx, { suggestions: adapter.suggestions, projectForAgent: adapter.projectForAgent, scopeId: adapter.options.scopeId });
}

function installSkill(serviceCtx) {
  const skills = (typeof serviceCtx?.get === 'function' ? serviceCtx.get('skills') : undefined) ??
    serviceCtx?.skills;
  if (!skills || typeof skills.register !== 'function') return;
  try {
    const registration = createDshSkillRegistration();
    if (registration) skills.register(registration);
  } catch {
    // A malformed packaged skill must not disable the write gate or native tools.
  }
}
