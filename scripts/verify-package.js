// Pack the local package, install it into an isolated temporary directory and
// connect an official MCP client to the installed stdio entry. Never installs
// globally or touches the user's daily project or host configuration.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const npmCli = process.env.npm_execpath
  ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result;
}

function runNpm(args, options = {}) {
  if (existsSync(npmCli)) return run(process.execPath, [npmCli, ...args], options);
  return run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args,
    { ...options, shell: process.platform === 'win32' });
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), 'agent-beat-package-'));
  try {
    const packed = runNpm(['pack', '--ignore-scripts', '--json', '--pack-destination', temp], {
      cwd: repo,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    const [info] = JSON.parse(packed.stdout);
    const tarball = resolve(temp, info.filename);
    const installed = join(temp, 'installed');
    runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', installed, tarball], {
      cwd: temp,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    const packageDir = join(installed, 'node_modules', 'agent-beat');
    const serverBin = join(packageDir, 'bin', 'agent-beat-mcp.js');
    const cliBin = join(packageDir, 'bin', 'agent-beat.js');
    const project = join(temp, 'project');
    await mkdir(project);
    run(process.execPath, [cliBin, 'init'], { cwd: project });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBin, '--root', project],
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    const client = new Client({ name: 'agent-beat-package-check', version: '1.0.0' });
    await client.connect(transport);
    const listed = await client.listTools();
    const status = await client.callTool({ name: 'beat_status', arguments: {} });
    const payload = JSON.parse(status.content.find(item => item.type === 'text').text);
    const migrate = args => JSON.parse(run(process.execPath,
      [cliBin, 'migrate', '--steps', '--json', ...args], { cwd: project }).stdout);
    const preview = migrate([]);
    const upgrade = migrate(['--apply', '--expected-revision', String(preview.revision), '--expected-hash', preview.hash]);
    const refreshed = await client.callTool({ name: 'beat_status', arguments: {} });
    const after = JSON.parse(refreshed.content.find(item => item.type === 'text').text);
    const stepUpgrade = payload.schemaVersion === 4 && preview.from === 4 && preview.to === 5 && !preview.applied &&
      upgrade.applied && upgrade.revision === 1 && after.schemaVersion === 5 &&
      after.revision === upgrade.revision && after.migrationRequired === false;
    const modernTransport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBin, '--root', project],
      stderr: 'pipe',
    });
    const modern = new Client({ name: 'agent-beat-package-modern', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } });
    await modern.connect(modernTransport);
    const modernTools = await modern.listTools();
    const legacyProtocol = client.getNegotiatedProtocolVersion();
    const modernProtocol = modern.getNegotiatedProtocolVersion();
    await modern.close();
    await client.close();

    const skill = join(packageDir, 'skills', 'agent-beat', 'SKILL.md');
    const panelBin = join(packageDir, 'bin', 'agent-beat-panel.js');
    const installedManifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    const dshPatchValue = installedManifest.dsh?.bundle?.patch;
    const dshPatch = typeof dshPatchValue === 'string' ? join(packageDir, dshPatchValue) : null;
    const dshEntryTarget = installedManifest.exports?.['./dsh'];
    const dshEntry = typeof dshEntryTarget === 'string' ? join(packageDir, dshEntryTarget) : null;
    const dshLocale = join(packageDir, 'locale', 'en.json');
    const dshEntryLoad = run(process.execPath, [
      '--input-type=module', '-e',
      "import('agent-beat/dsh').then(m => { if (typeof m.apply !== 'function') process.exit(1); console.log('ok') })",
    ], { cwd: packageDir });
    const summary = {
      ok: existsSync(skill) && existsSync(panelBin) && Boolean(dshPatch) && existsSync(dshPatch) &&
        Boolean(dshEntry) && existsSync(dshEntry) && existsSync(dshLocale) &&
        listed.tools.length === 10 && modernTools.tools.length === 10 &&
        payload.revision === 0 && stepUpgrade && legacyProtocol === '2025-11-25' &&
        modernProtocol === '2026-07-28',
      packageFiles: info.files.length,
      installed: packageDir,
      skillIncluded: existsSync(skill),
      panelEntryIncluded: existsSync(panelBin),
      dshBundleEntryIncluded: Boolean(dshPatch) && existsSync(dshPatch) && Boolean(dshEntry) && existsSync(dshEntry),
      dshEntryLoadable: dshEntryLoad.stdout.trim() === 'ok',
      tools: listed.tools.map(tool => tool.name),
      revision: payload.revision,
      stepUpgrade,
      protocols: {
        legacy: legacyProtocol,
        modern: modernProtocol,
      },
      stderr,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (!summary.ok) process.exitCode = 1;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write(`verify-package failed: ${error?.message ?? error}\n`);
  process.exitCode = 1;
});
