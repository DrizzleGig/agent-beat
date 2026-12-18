// Codex CLI PreToolUse adapter for apply_patch. Codex delivers the complete
// patch in tool_input.command; this module extracts every target (including
// both ends of a move), evaluates the entire patch against the shared gate, and returns a
// deny decision when any target is not allowed. It never approves decisions,
// prepares snapshots, records artifacts, or executes commands. Forwarded shell
// events can be denied in the 'every' participation mode.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { artifactFor } from '../core/artifacts.js';
import { gateProject } from '../core/decisions.js';
import { readLedger } from '../core/ledger.js';
import { SAFE_MESSAGES } from '../core/messages.js';
import { toPosix } from '../core/schema.js';
import { uncoveredHook } from './uncovered.js';
import { patchEdits } from './write-observation.js';
import { parseApplyPatch, parseApplyPatchTargets } from './apply-patch.js';
import { normalizedScope, reasonText, safeCode } from './host-errors.js';

export async function codexPreToolUse(root, event, { scopeId = 'default' } = {}) {
  if (!event || event.hook_event_name !== 'PreToolUse') return null;
  const rootPath = resolve(root);
  const scope = normalizedScope(scopeId);
  try {
    if (event.tool_name !== 'apply_patch') return uncoveredHook(rootPath, scope, event);
    const command = event.tool_input?.command;
    const parsed = parseApplyPatch(command);
    if (!parsed.ok) {
      return {
        block: true,
        code: 'INVALID_INPUT',
        reason: reasonText('INVALID_INPUT', SAFE_MESSAGES.INVALID_INPUT),
      };
    }
    const cwd = typeof event.cwd === 'string' && event.cwd ? resolve(event.cwd) : rootPath;
    const resolved = new Map();
    for (const value of parsed.paths) {
      const absolute = isAbsolute(value) ? resolve(value) : resolve(cwd, value);
      const rel = relative(rootPath, absolute);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return {
          block: true,
          code: 'UNSAFE_PATH',
          reason: reasonText('UNSAFE_PATH', SAFE_MESSAGES.UNSAFE_PATH),
        };
      }
      resolved.set(value, toPosix(rel));
    }
    const paths = parsed.operations.map(({ action, path, to }) => ({
      action, path: resolved.get(path), ...(to ? { to: resolved.get(to) } : {}),
    }));
    const input = { scopeId: scope, tool: 'patch', paths };
    const observe = () => patchEdits(rootPath, parsed, paths.map(op => op.path));
    let verdict = await gateProject(rootPath, input, { observe });
    if (verdict.code === 'ARTIFACT_REQUIRED' && verdict.decisionIds.length === 1) {
      const artifact = artifactFor(await readLedger(rootPath), verdict.decisionIds[0]);
      if (artifact?.status === 'prepared') {
        verdict = await gateProject(rootPath, { ...input, operationId: artifact.id }, { observe });
      }
    }
    if (!verdict.allowed) {
      const code = safeCode(verdict);
      return { block: true, code, reason: reasonText(code, SAFE_MESSAGES[code], verdict.decisionIds) };
    }
    return { block: false, code: null, reason: null };
  } catch (error) {
    const code = safeCode(error);
    return { block: true, code, reason: reasonText(code, SAFE_MESSAGES[code]) };
  }
}

export { parseApplyPatchTargets, reasonText, safeCode };
