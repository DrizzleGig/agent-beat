// Shared `--root` / `--root=<value>` parsing for the stdio MCP and live-panel
// entry points. Each entry keeps its own help/scope/'--' handling.
import { fail } from '../core/errors.js';

export function consumeRootOption(argv, index, currentRoot) {
  const arg = argv[index];
  if (arg === '--root') {
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail('INVALID_INPUT', '--root 需要项目目录');
    if (currentRoot !== undefined) fail('INVALID_INPUT', '--root 只能提供一次');
    return { root: value, nextIndex: index + 1 };
  }
  if (arg.startsWith('--root=')) {
    const value = arg.slice('--root='.length);
    if (!value || currentRoot !== undefined) fail('INVALID_INPUT', '--root 只能提供一次且不能为空');
    return { root: value, nextIndex: index };
  }
  return null;
}
