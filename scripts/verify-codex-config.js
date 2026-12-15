// Optional Codex CLI configuration/discovery check. It runs the real Codex
// executable against an isolated temporary CODEX_HOME and project, registers
// agent-beat MCP with `codex mcp add`, installs the Skill in the project, and
// checks the model-visible prompt input. It does not call a model API and does
// not perform a Codex task; real Codex account/model testing is currently
// deferred. Required environment: CODEX_BIN (native Codex executable).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLedger } from '../src/core/index.js';

const CODEX_BIN = process.env.CODEX_BIN;
const MCP_BIN = fileURLToPath(new URL('../bin/agent-beat-mcp.js', import.meta.url));
const SKILL_SOURCE = fileURLToPath(new URL('../skills/agent-beat/SKILL.md', import.meta.url));

if (!CODEX_BIN) {
  process.stderr.write('Set CODEX_BIN to the native Codex executable for this optional configuration check.\n');
  process.exit(2);
}

let base;
const checks = {
  codexBinAvailable: false,
  isolatedLayout: false,
  ledgerInitialized: false,
  skillInstalled: false,
  mcpServerAdded: false,
  mcpServerRegistered: false,
  promptInputRendered: false,
  skillCatalogSeen: false,
  mcpNamespaceSeen: false,
  handlerCompleted: true,
};
let version = null;
let configText = '';
let promptText = '';
let codexStderr = '';
let mcpStderr = '';

try {
  const codexBin = resolve(CODEX_BIN);
  checks.codexBinAvailable = existsSync(codexBin);
  if (!checks.codexBinAvailable) throw new Error('CODEX_BIN does not exist');
  base = await mkdtemp(join(tmpdir(), 'codex-host-trial-'));
  const project = join(base, 'project');
  const codexHome = join(base, 'codexhome');
  const home = join(base, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(home, { recursive: true });
  checks.isolatedLayout = resolve(project).startsWith(resolve(base)) &&
    resolve(codexHome).startsWith(resolve(base)) && resolve(home).startsWith(resolve(base));
  await initLedger({ root: project });
  checks.ledgerInitialized = true;
  const skillDir = join(project, '.agents', 'skills', 'agent-beat');
  await mkdir(skillDir, { recursive: true });
  await copyFile(SKILL_SOURCE, join(skillDir, 'SKILL.md'));
  checks.skillInstalled = existsSync(join(skillDir, 'SKILL.md'));

  const env = {
    ...process.env,
    CODEX_HOME: codexHome,
    HOME: home,
    USERPROFILE: home,
    OPENAI_API_KEY: 'agent-beat-test-key',
  };
  delete env.CODEX_MANAGED_BY_NPM;
  const versionRun = spawnSync(codexBin, ['--version'], {
    cwd: project, env, encoding: 'utf8', timeout: 60000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (versionRun.status !== 0) throw new Error(`codex --version failed: ${(versionRun.stderr ?? '').slice(-300)}`);
  version = (versionRun.stdout ?? '').trim() || null;

  const addRun = spawnSync(codexBin, [
    'mcp', 'add', 'agentbeat', '--', process.execPath, MCP_BIN, '--root', project,
  ], {
    cwd: project, env, encoding: 'utf8', timeout: 90000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  mcpStderr = addRun.stderr ?? '';
  if (addRun.status !== 0) throw new Error(`codex mcp add failed: ${mcpStderr.slice(-300)}`);
  const configPath = join(codexHome, 'config.toml');
  configText = await readFile(configPath, 'utf8').catch(() => '');
  checks.mcpServerAdded = configText.includes('[mcp_servers.agentbeat]') &&
    configText.includes('agent-beat-mcp.js') && configText.includes(project);
  const listRun = spawnSync(codexBin, ['mcp', 'list'], {
    cwd: project, env, encoding: 'utf8', timeout: 90000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  checks.mcpServerRegistered = listRun.status === 0 &&
    (listRun.stdout ?? '').includes('agentbeat') && (listRun.stdout ?? '').includes('enabled');

  const promptRun = spawnSync(codexBin, ['debug', 'prompt-input', 'Say hi'], {
    cwd: project, env, encoding: 'utf8', timeout: 90000, windowsHide: true,
    maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  codexStderr = promptRun.stderr ?? '';
  if (promptRun.status !== 0) throw new Error(`codex debug prompt-input failed: ${codexStderr.slice(-300)}`);
  promptText = promptRun.stdout ?? '';
  checks.promptInputRendered = promptText.trimStart().startsWith('[') && promptText.includes('additional_tools');
  checks.skillCatalogSeen = promptText.includes('agent-beat: (file:') &&
    promptText.includes('agent-beat/SKILL.md');
  checks.mcpNamespaceSeen = promptText.includes('mcp__agentbeat');
  checks.handlerCompleted = true;
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({
    ok, checks, codexVersion: version,
    note: 'codex debug prompt-input only; no Codex model/API task was run',
    configHasAgentbeat: checks.mcpServerAdded,
    stderr: codexStderr.split(/\r?\n/).filter(Boolean).slice(-4),
    mcpAddStderr: mcpStderr.split(/\r?\n/).filter(Boolean).slice(-4),
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  if (process.exitCode !== 2) process.exitCode = 1;
  process.stderr.write(`Codex configuration check failed: ${error?.message ?? error}\n`);
  if (codexStderr) process.stderr.write(`${codexStderr.slice(-400)}\n`);
} finally {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
