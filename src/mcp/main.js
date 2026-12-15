// Stdio MCP entry. The project root must be passed explicitly with --root;
// this entry never searches parent directories or switches projects.
import { readFileSync } from 'node:fs';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { AgentBeatError, fail } from '../core/errors.js';
import { consumeRootOption } from '../cli/root-option.js';
import { SAFE_MESSAGES } from './errors.js';
import { bindProject } from './project.js';
import { buildServer, createService } from './service.js';

function packageVersion() {
  try {
    const packageFile = new URL('../../package.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(packageFile, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function parseServeArgs(argv) {
  let root;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    const rootOption = consumeRootOption(argv, index, root);
    if (rootOption) {
      root = rootOption.root;
      index = rootOption.nextIndex;
      continue;
    }
    if (arg === '--') continue;
    fail('INVALID_INPUT', `未知参数 ${arg.startsWith('--') ? arg.slice(0, 80) : 'positional'}`);
  }
  if (root === undefined) fail('INVALID_INPUT', '必须用 --root 显式指定项目目录');
  return { root };
}

function helpText() {
  return [
    'agent-beat MCP server (stdio)',
    '',
    'Usage: agent-beat-mcp --root <project-directory>',
    '',
    'The project must already be initialized with agent-beat. The root is bound',
    'for the lifetime of the process; tools never accept a different root.',
    'stdout carries only MCP protocol messages. Diagnostics go to stderr.',
    '',
  ].join('\n');
}

function startupError(error) {
  const raw = error instanceof AgentBeatError ? error.code : error?.code;
  const code = raw && Object.hasOwn(SAFE_MESSAGES, raw) ? raw : 'INTERNAL_ERROR';
  return { code, message: SAFE_MESSAGES[code] };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const parsed = parseServeArgs(argv);
    if (parsed.help) {
      process.stderr.write(helpText());
      return 0;
    }
    const binding = await bindProject(parsed.root);
    const service = createService(binding, packageVersion());
    serveStdio(() => buildServer(service), {
      legacy: 'serve',
      onerror(error) {
        const code = typeof error?.code === 'string' ? error.code.slice(0, 40) : 'ERROR';
        process.stderr.write(`[agent-beat-mcp] transport ${code}\n`);
      },
    });
    return 0;
  } catch (error) {
    const safe = startupError(error);
    process.stderr.write(`[agent-beat-mcp] ${safe.code}: ${safe.message}\n`);
    return safe.code === 'INVALID_INPUT' ? 2 : 1;
  }
}
