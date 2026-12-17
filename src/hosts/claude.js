// Claude Code hook adapter. The PreToolUse path translates Write/Edit events
// into the shared gate. With autoPrepare it may prepare one single-target
// committed artifact so the host can write; the paired PostToolUse hook then
// records (or aborts) the artifact using a deterministic session/tool-use
// operation id. It never approves a decision or grants permissions.
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { artifactFor, artifactOperation } from '../core/artifacts.js';
import { gateProject, verifyDecision } from '../core/decisions.js';
import { readLedger } from '../core/ledger.js';
import { SAFE_MESSAGES } from '../core/messages.js';
import { pathKey } from '../core/paths.js';
import { toPosix } from '../core/schema.js';
import { toolEdits } from './write-observation.js';
import { uncoveredHook } from './uncovered.js';
import { normalizedScope, reasonText, safeCode } from './host-errors.js';

const GUARDED_TOOLS = new Set(['Write', 'Edit']);

function operationIdFor(event) {
  if (typeof event?.session_id !== 'string' || !event.session_id ||
      typeof event?.tool_use_id !== 'string' || !event.tool_use_id) return null;
  const seed = `${event.session_id}\u0000${event.tool_use_id}`;
  return `claude-${createHash('sha256').update(seed).digest('hex').slice(0, 20)}`;
}

function targetFor(rootPath, event) {
  const value = event.tool_input?.file_path;
  if (typeof value !== 'string' || !value.trim()) return { ok: false, code: 'INVALID_INPUT' };
  const cwd = typeof event.cwd === 'string' && event.cwd ? resolve(event.cwd) : rootPath;
  const absolute = isAbsolute(value) ? resolve(value) : resolve(cwd, value);
  const rel = relative(rootPath, absolute);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, code: 'UNSAFE_PATH' };
  }
  return { ok: true, path: toPosix(rel) };
}

export async function claudePreToolUse(root, event, { scopeId = 'default', autoPrepare = false } = {}) {
  if (!event || event.hook_event_name !== 'PreToolUse') return null;
  const rootPath = resolve(root);
  const scope = normalizedScope(scopeId);
  try {
    if (!GUARDED_TOOLS.has(event.tool_name)) return uncoveredHook(rootPath, scope, event);
    const target = targetFor(rootPath, event);
    if (!target.ok) {
      return {
        block: true,
        code: target.code,
        reason: reasonText(target.code, SAFE_MESSAGES[target.code]),
      };
    }
    const { path } = target;
    const observe = () => toolEdits(rootPath, event.tool_name.toLowerCase(), event.tool_input, [path]);
    let verdict = await gateProject(rootPath, { scopeId: scope, tool: 'write', path }, { observe });
    if (verdict.allowed) return { block: false, code: null, reason: null };
    if (verdict.code === 'ARTIFACT_REQUIRED' && Array.isArray(verdict.decisionIds)) {
      let ledger = await readLedger(rootPath);
      if (autoPrepare && verdict.decisionIds.length === 1) {
        const decisionId = verdict.decisionIds[0];
        const artifact = artifactFor(ledger, decisionId);
        const decision = ledger.decisions.find(item => item.id === decisionId);
        const operationId = operationIdFor(event);
        if (!artifact && operationId && decision?.status === 'committed' &&
            decision.paths?.length === 1 && pathKey(decision.paths[0]) === pathKey(path)) {
          await artifactOperation(rootPath, { id: decisionId, operationId, phase: 'prepare', expectedRevision: verdict.revision });
          ledger = await readLedger(rootPath);
        }
      }
      for (const decisionId of verdict.decisionIds) {
        const artifact = artifactFor(ledger, decisionId);
        if (artifact?.status !== 'prepared') continue;
        const checked = await gateProject(rootPath, {
          scopeId: scope, tool: 'write', path, operationId: artifact.id,
        }, { observe });
        if (checked.allowed) return { block: false, code: null, reason: null };
        verdict = checked;
      }
    }
    return {
      block: true,
      code: typeof verdict.code === 'string' && verdict.code ? verdict.code : 'INTERNAL_ERROR',
      reason: reasonText(verdict.code, SAFE_MESSAGES[verdict.code] ?? verdict.message, verdict.decisionIds),
    };
  } catch (error) {
    const code = safeCode(error);
    return { block: true, code, reason: reasonText(code, SAFE_MESSAGES[code]) };
  }
}

export async function claudePostToolUse(root, event, { scopeId = 'default' } = {}) {
  if (!event || event.hook_event_name !== 'PostToolUse' || !GUARDED_TOOLS.has(event.tool_name)) {
    return null;
  }
  const rootPath = resolve(root);
  const scope = normalizedScope(scopeId);
  try {
    const target = targetFor(rootPath, event);
    if (!target.ok) return { recorded: false, code: target.code };
    const operationId = operationIdFor(event);
    if (!operationId) return { recorded: false, code: 'INVALID_INPUT' };
    const ledger = await readLedger(rootPath);
    const artifact = ledger.artifacts.find(item => item.id === operationId);
    if (!artifact || artifact.status !== 'prepared') {
      return { recorded: false, code: 'NO_PREPARED_ARTIFACT' };
    }
    if (artifact.scopeId !== scope) return { recorded: false, code: 'SCOPE_MISMATCH' };
    const decision = ledger.decisions.find(item => item.id === artifact.decisionId);
    if (decision?.status !== 'committed' ||
        !artifact.files?.some(file => pathKey(file.path) === pathKey(target.path)) ||
        !decision.paths?.some(path => pathKey(path) === pathKey(target.path))) {
      return { recorded: false, code: 'TARGET_MISMATCH' };
    }
    try {
      await artifactOperation(rootPath, { id: decision.id, operationId, phase: 'record' });
      await verifyDecision(rootPath, decision.id).catch(() => {});
      return { recorded: true, decisionId: decision.id, code: null };
    } catch (error) {
      if (error?.code === 'NO_ARTIFACT_CHANGE') {
        await artifactOperation(rootPath, { id: decision.id, operationId, phase: 'abort' }).catch(() => {});
        return { recorded: false, aborted: true, code: 'NO_ARTIFACT_CHANGE' };
      }
      return { recorded: false, code: safeCode(error) };
    }
  } catch (error) {
    return { recorded: false, code: safeCode(error) };
  }
}

export { reasonText, safeCode };
