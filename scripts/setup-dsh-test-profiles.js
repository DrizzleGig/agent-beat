// Optional helper for the isolated DSH verification scripts. It recreates the
// test-only profiles inside DSH_TEST_HOME with the installed DSH CLI. It
// refuses to run against the user's DSH_HOME and never touches the desktop
// profile. Use a dedicated, disposable DSH_TEST_HOME.
//
// Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. Run: node scripts/setup-dsh-test-profiles.js
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertIsolatedTestHome } from './dsh-test-home.js';

const testHome = process.env.DSH_TEST_HOME;
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE to create isolated DSH test profiles.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: resolve(testHome) };
delete env.DSH_PROFILE;
delete env.DSH_PROFILE_DIR;
delete env.DSH_SESSION_ID;

function runDsh(args) {
  const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [cli, ...args], {
    cwd: repo, env, encoding: 'utf8', timeout: 120000,
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `DSH command failed: ${args.join(' ')}\n`);
    throw new Error(`DSH command exited ${result.status}`);
  }
}

async function createProfile(name) {
  const dir = join(testHome, 'profiles', name);
  runDsh(['--profile', name, '--from-default-profile', 'headless', '--dump-config']);
  if (!existsSync(dir)) throw new Error(`profile was not created: ${name}`);
  return dir;
}

async function copyTestPlugin(dir, name) {
  const source = join(repo, 'scripts', name);
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  const dest = join(dir, 'node_modules', manifest.name);
  await rm(dest, { recursive: true, force: true });
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  await cp(source, dest, { recursive: true });
}

const mcpPatch = [
  '# Isolated test-only MCP row used by verify-dsh-mcp-skill/verify-dsh-flow.',
  '- insert:',
  '    - id: agent-beat-mcp',
  "      name: '@deepseek-ai/dsh-mcp-client'",
  '      config:',
  '        serverName: agentbeat',
  '        transport: stdio',
  '        command: !!js process.env.DSH_NODE_EXECUTABLE',
  '        args:',
  `          - '${join(repo, 'bin', 'agent-beat-mcp.js').replaceAll("'", "''")}'`,
  "          - '--root'",
  '          - !!js process.env.AGENT_BEAT_TEST_ROOT',
  '        env:',
  "          ELECTRON_RUN_AS_NODE: '1'",
  '',
].join('\n');

const profilePlan = [
  { name: 'agentbeat-test', bundle: true },
  { name: 'agentbeat-guard', bundle: true, plugin: 'dsh-guard-mutator', row: 'agent-beat-guard-mutator' },
  { name: 'agentbeat-steps', bundle: true, plugin: 'dsh-step-probe', row: 'agent-beat-step-probe' },
  { name: 'agentbeat-mcp-skill', mcp: true },
  { name: 'agentbeat-flow', bundle: true, mcp: true },
  { name: 'agentbeat-fork-probe', plugin: 'dsh-fork-probe', row: 'agent-beat-fork-probe' },
  { name: 'agentbeat-question-probe', plugin: 'dsh-question-probe', row: 'agent-beat-question-probe' },
  { name: 'agentbeat-path-probe', bundle: true, plugin: 'dsh-path-probe', row: 'agent-beat-path-probe' },
  { name: 'agentbeat-strict', bundle: true, strict: true },
];

try {
  for (const item of profilePlan) {
    const dir = await createProfile(item.name);
    if (item.bundle) runDsh(['plugin', '--profile', item.name, 'add', repo]);
    if (item.plugin) {
      await copyTestPlugin(dir, item.plugin);
      await writeFile(join(dir, 'cordis.patch.yml'), [
        `# Isolated test-only profile for the ${item.name} verification.`,
        '- insert:',
        `    - id: ${item.row ?? item.name}`,
        `      name: ${item.row ?? item.plugin}`,
        '',
      ].join('\n'));
    } else if (item.mcp) {
      await writeFile(join(dir, 'cordis.patch.yml'), mcpPatch);
    } else if (item.strict) {
      await writeFile(join(dir, 'cordis.patch.yml'), [
        '# Isolated test-only profile: conservative fence for uncovered write tools.',
        '- id: agent-beat',
        '  config:',
        '    blockUncoveredWrites: true',
        '',
      ].join('\n'));
    }
    process.stdout.write(`prepared ${item.name}\n`);
  }
  process.stdout.write(`Isolated DSH test profiles prepared in ${resolve(testHome)}\n`);
} catch (error) {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
}
