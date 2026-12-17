// Only applies to calls delivered by the host. Never infer a shell
// command's effects from its text or treat an unknown tool as permission.
import { getParticipationMode } from '../core/decision-points.js';
import { readLedgerSync } from '../core/sync.js';
import { reasonText } from './host-errors.js';

const uncovered = new Set([
  'pwsh', 'pwsh_persistent', 'bash', 'bash_persistent', 'powershell',
  'terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close',
  'workflow', 'run_code', 'str_replace_editor', 'shell', 'shell_command', 'exec_command',
]);

export function mayWrite(name, args) {
  const input = Object(args);
  return uncovered.has(String(name).toLowerCase()) || ['write', 'edit', 'apply_patch'].includes(name) ||
    'command' in input || (('file_path' in input || 'path' in input) &&
    ['content', 'new_string', 'data', 'text'].some(key => Object.hasOwn(input, key)));
}

export function denyUncovered(root, scopeId, name, strict = false) {
  if (strict && uncovered.has(String(name).toLowerCase())) return true;
  return getParticipationMode(readLedgerSync(root), scopeId) === 'every';
}

export function uncoveredHook(root, scopeId, event) {
  if (!mayWrite(event.tool_name, event.tool_input) || !denyUncovered(root, scopeId, event.tool_name)) return null;
  return { block: true, code: 'UNSUPPORTED_TOOL', reason: reasonText('UNSUPPORTED_TOOL',
    'Every mode requires a supported file edit. This tool cannot be checked for extra choices.') };
}
