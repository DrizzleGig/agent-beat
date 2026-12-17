// Codex CLI PreToolUse adapter for apply_patch. Codex delivers the complete
// patch in tool_input.command; this module extracts every target (including
// both ends of a move), evaluates each against the shared gate, and returns a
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
    const edits = patchEdits(command, parsed.operations.map(op => op.path));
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
      const path = toPosix(rel);
      const observe = () => edits.filter(edit => edit.path === value).map(edit => ({ ...edit, path }));
      let verdict = await gateProject(rootPath, { scopeId: scope, tool: 'write', path }, { observe });
      if (verdict.allowed) continue;
      let allowedByArtifact = false;
      if (verdict.code === 'ARTIFACT_REQUIRED' && Array.isArray(verdict.decisionIds)) {
        const ledger = await readLedger(rootPath);
        for (const decisionId of verdict.decisionIds) {
          const artifact = artifactFor(ledger, decisionId);
          if (artifact?.status !== 'prepared') continue;
          const checked = await gateProject(rootPath, {
            scopeId: scope, tool: 'write', path, operationId: artifact.id,
          }, { observe });
          if (checked.allowed) {
            allowedByArtifact = true;
            break;
          }
          verdict = checked;
        }
      }
      if (allowedByArtifact) continue;
      return {
        block: true,
        code: typeof verdict.code === 'string' && verdict.code ? verdict.code : 'INTERNAL_ERROR',
        reason: reasonText(verdict.code, SAFE_MESSAGES[verdict.code] ?? verdict.message, verdict.decisionIds),
      };
    }
    return { block: false, code: null, reason: null };
  } catch (error) {
    const code = safeCode(error);
    return { block: true, code, reason: reasonText(code, SAFE_MESSAGES[code]) };
  }
}

export { parseApplyPatchTargets, reasonText, safeCode };
