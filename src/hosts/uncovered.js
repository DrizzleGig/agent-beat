// Only applies to calls delivered by the host. Never infer a shell
// command's effects from its text or treat an unknown tool as permission.
import { getParticipationMode } from '../core/decision-points.js';
import { readLedgerSync } from '../core/sync.js';
import { reasonText } from './host-errors.js';

const uncovered = new Set([
  'pwsh', 'pwsh_persistent', 'bash', 'bash_persistent', 'powershell',
  'terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close',
  'workflow', 'run_code', 'str_replace_editor', 'shell', 'shell_command', 'exec_command',
  'cua_run_code', 'cua', 'notebookedit', 'notebook_edit', 'edit_file', 'write_file', 'multiedit',
]);

export function mayWrite(name, args) {
  const input = Object(args);
  const tool = String(name).toLowerCase();
  return uncovered.has(tool) || ['write', 'edit', 'apply_patch'].includes(tool) ||
    'command' in input || (('file_path' in input || 'path' in input || 'notebook_path' in input) &&
    ['content', 'new_string', 'new_str', 'new_source', 'edits', 'data', 'text'].some(key => Object.hasOwn(input, key)));
}

// Call only after mayWrite. Explicit strict protection includes aliases
// recognized by their argument shape as well as known tool names.
export function denyUncovered(root, scopeId, strict = false) {
  return strict || getParticipationMode(readLedgerSync(root), scopeId) === 'every';
}

export function uncoveredHook(root, scopeId, event) {
  if (!mayWrite(event.tool_name, event.tool_input) || !denyUncovered(root, scopeId)) return null;
  return { block: true, code: 'UNSUPPORTED_TOOL', reason: reasonText('UNSUPPORTED_TOOL',
    'Every mode requires a supported file edit. This tool cannot be checked for extra choices.') };
}
