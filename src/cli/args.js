import { fail } from '../core/errors.js';

const COMMON = ['root', 'json', 'help'];
const BOOLEAN_FLAGS = new Set(['json', 'help', 'apply', 'steps', 'multi-steps', 'off', 'fork', 'html', 'adopt', 'abandon', 'route']);
const COMMAND_FLAGS = {
  help: [],
  init: ['domain', 'name'],
  status: ['scope'],
  task: ['scope', 'id', 'action', 'reason', 'expected-revision'],
  auto: ['scope', 'kind', 'paths', 'entity', 'key', 'off', 'expected-revision'],
  plan: ['scope', 'title', 'question', 'kind', 'risk', 'options', 'paths', 'evidence', 'depends-on', 'expected-revision'],
  next: ['scope', 'expected-revision'],
  decide: ['id', 'option', 'custom', 'changes', 'source', 'expected-revision'],
  show: ['id'],
  verify: ['id'],
  history: ['entity', 'key'],
  tree: ['path', 'html'],
  resume: ['id'],
  compile: ['scope'],
  compare: ['id', 'scope', 'expected-revision', 'route'],
  'dsh-branch': ['id'],
  paired: ['id', 'adopt', 'child', 'abandon'],
  artifact: ['id', 'operation', 'phase', 'checks', 'expected-revision'],
  revert: ['id', 'fork', 'apply', 'expected-revision', 'expected-hash'],
  recover: [],
  migrate: ['steps', 'multi-steps', 'apply', 'expected-revision', 'expected-hash'],
  list: ['scope', 'status'],
  gate: ['scope', 'tool', 'path', 'paths', 'operation'],
  doctor: [],
};
const KNOWN_FLAGS = new Set([...COMMON, ...Object.values(COMMAND_FLAGS).flat()]);

function parseValue(key, value) {
  if (BOOLEAN_FLAGS.has(key)) {
    if (value === undefined || value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
    fail('INVALID_INPUT', `--${key} 只能使用 true、false、1 或 0`);
  }
  if (!value?.trim()) fail('INVALID_INPUT', `--${key} 缺少参数值`);
  if (key === 'expected-revision') {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      fail('INVALID_INPUT', '--expected-revision 必须是非负安全整数');
    }
    return Number(value);
  }
  return value;
}

export function parseArgv(argv) {
  const flags = Object.create(null);
  let command;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      if (command || !Object.hasOwn(COMMAND_FLAGS, arg)) fail('INVALID_INPUT', `无法识别的命令或参数 ${arg}`);
      command = arg;
      continue;
    }
    const eq = arg.indexOf('=');
    const key = arg.slice(2, eq < 0 ? undefined : eq);
    if (!KNOWN_FLAGS.has(key)) fail('INVALID_INPUT', `未知参数 --${key}`);
    if (Object.hasOwn(flags, key)) fail('INVALID_INPUT', `重复参数 --${key}`);
    let value;
    if (eq >= 0) {
      value = arg.slice(eq + 1);
    } else if (!BOOLEAN_FLAGS.has(key) && argv[index + 1] && !argv[index + 1].startsWith('--')) {
      value = argv[++index];
    }
    flags[key] = parseValue(key, value);
  }
  command ??= 'help';
  for (const key of Object.keys(flags)) {
    if (!COMMON.includes(key) && !COMMAND_FLAGS[command].includes(key)) {
      fail('INVALID_INPUT', `${command} 不支持参数 --${key}`);
    }
  }
  return { command, flags };
}
