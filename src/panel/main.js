// Terminal entry for the authenticated loopback panel.
import { packageVersion } from '../version.js';
import { fail } from '../core/errors.js';
import { consumeRootOption } from '../cli/root-option.js';
import { errorEnvelope } from '../mcp/errors.js';
import { startPanel } from './server.js';

export function parsePanelArgs(argv) {
  let root;
  let scope = 'default';
  let scopeSeen = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    const rootOption = consumeRootOption(argv, index, root);
    if (rootOption) {
      root = rootOption.root;
      index = rootOption.nextIndex;
      continue;
    }
    if (arg === '--scope') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) fail('INVALID_INPUT', '--scope 需要范围编号');
      if (scopeSeen) fail('INVALID_INPUT', '--scope 只能提供一次');
      scope = value;
      scopeSeen = true;
      index += 1;
      continue;
    }
    if (arg.startsWith('--scope=')) {
      const value = arg.slice('--scope='.length);
      if (!value) fail('INVALID_INPUT', '--scope 不能为空');
      if (scopeSeen) fail('INVALID_INPUT', '--scope 只能提供一次');
      scope = value;
      scopeSeen = true;
      continue;
    }
    fail('INVALID_INPUT', `未知参数 ${arg.startsWith('--') ? arg.slice(0, 80) : 'positional'}`);
  }
  if (root === undefined) fail('INVALID_INPUT', '必须用 --root 显式指定项目目录');
  return { root, scope };
}

function helpText() {
  return [
    `agent-beat panel v${packageVersion} · loopback only`,
    '',
    'Usage: agent-beat-panel --root <project-directory> [--scope <scope-id>]',
    '',
    'The project must already be initialized with agent-beat. The panel binds',
    '127.0.0.1 on a random port, requires the one-time launch link printed here,',
    'and allows decisions, grants and file reverts after confirmation.',
    'Keep the link private. Press Ctrl+C to stop.',
    '',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const parsed = parsePanelArgs(argv);
    if (parsed.help) {
      process.stderr.write(helpText());
      return 0;
    }
    const panel = await startPanel({ root: parsed.root, scopeId: parsed.scope });
    process.stdout.write([
      `agent-beat panel v${packageVersion} · decisions, grants and file reverts require confirmation`,
      `Project: ${panel.projectName} · Scope: ${panel.scopeId}`,
      'Keep this one-time link private and open it in your browser:',
      panel.launchUrl,
      '',
      'Credentials are kept in memory and the launch token is single-use.',
      'Press Ctrl+C to stop.',
      '',
    ].join('\n'));
    const stop = () => {
      void panel.close().then(() => process.exit(0));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return 0;
  } catch (error) {
    const safe = errorEnvelope(error);
    process.stderr.write(`[agent-beat-panel] ${safe.error.code}: ${safe.error.message}\n`);
    return safe.error.code === 'INVALID_INPUT' ? 2 : 1;
  }
}
