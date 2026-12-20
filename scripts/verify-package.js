// Pack the local package, install it into an isolated temporary directory and
// connect an official MCP client to the installed stdio entry. Never installs
// globally or touches the user's daily project or host configuration.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { exampleRoutes } from './route-fixture.js';
import { reviewRevert } from '../src/core/rollback.js';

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
    const packedFile = resolve(temp, info.filename);
    const tarball = process.env.AGENT_BEAT_CANDIDATE_TGZ ? resolve(process.env.AGENT_BEAT_CANDIDATE_TGZ) : packedFile;
    const bytes = readFileSync(tarball);
    if (tarball !== packedFile && !bytes.equals(readFileSync(packedFile))) {
      throw new Error('The candidate differs from npm pack of the current sources');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const installed = join(temp, 'installed');
    runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', installed, tarball], {
      cwd: temp,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    const packageDir = join(installed, 'node_modules', 'agent-beat');
    const serverBin = join(packageDir, 'bin', 'agent-beat-mcp.js');
    const cliBin = join(packageDir, 'bin', 'agent-beat.js');
    const installedManifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    const entryVersions = {};
    assert.equal(installedManifest.version, info.version);
    for (const [name, relative] of Object.entries(installedManifest.bin)) {
      const entry = join(packageDir, relative);
      const version = JSON.parse(run(process.execPath, [entry, '--version', '--json'], { cwd: temp }).stdout);
      assert.equal(version.entry, entry);
      assert.equal(version.manifest, join(packageDir, 'package.json'));
      assert.equal(version.version, info.version);
      entryVersions[name] = version.version;
    }
    const help = run(process.execPath, ['--input-type=module', '-e',
      "import { handleDshCommand } from './src/hosts/dsh/command.js'; console.log((await handleDshCommand({}, null, {rawInput: 'help'})).text)",
    ], { cwd: packageDir });
    assert.ok(help.stdout.includes('agent-beat v' + info.version));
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
    const upgradeSteps = async (flag, from, revision) => {
      const migrate = args => JSON.parse(run(process.execPath,
        [cliBin, 'migrate', flag, '--json', ...args], { cwd: project }).stdout);
      const preview = migrate([]);
      const upgrade = migrate(['--apply', '--expected-revision', String(preview.revision), '--expected-hash', preview.hash]);
      const refreshed = await client.callTool({ name: 'beat_status', arguments: {} });
      const after = JSON.parse(refreshed.content.find(item => item.type === 'text').text);
      return preview.from === from && preview.to === from + 1 && !preview.applied &&
        upgrade.applied && upgrade.revision === revision && after.schemaVersion === preview.to &&
        after.revision === upgrade.revision && after.migrationRequired === false;
    };
    const stepUpgrade = payload.schemaVersion === 4 && await upgradeSteps('--steps', 4, 1);
    const multiStepUpgrade = await upgradeSteps('--multi-steps', 5, 2);
    const modernTransport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBin, '--root', project],
      stderr: 'pipe',
    });
    const modern = new Client({ name: 'agent-beat-package-modern', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } });
    await modern.connect(modernTransport);
    const modernTools = await modern.listTools();
    const compiled = await modern.callTool({ name: 'beat_compile', arguments: {} });
    const initialWork = JSON.parse(compiled.content.find(item => item.type === 'text').text).work;
    const legacyProtocol = client.getNegotiatedProtocolVersion();
    const modernProtocol = modern.getNegotiatedProtocolVersion();
    const serverVersions = [client, modern].map(c => c.getServerVersion()?.version);
    await modern.close();
    await client.close();

    // Seed the disposable upgraded project with the shared test fixture.
    // Both views must come from the packed CLI, without a project migration.
    await writeFile(join(project, 'contract.md'), '支持 v2');
    const fork = await exampleRoutes(project);
    const compare = (...flags) => JSON.parse(run(process.execPath,
      [cliBin, 'compare', '--id', fork.right, '--json', ...flags], { cwd: project }).stdout);
    const direct = compare(), route = compare('--route');
    const routeComparison = direct.ok && route.ok && direct.revision === route.revision &&
      direct.files.length === 1 && direct.files[0].status === 'identical' &&
      route.files.length === 3 && route.route.totals.added === 1 && route.route.totals.removed === 1 &&
      route.route.totals.changed === 1 && route.files[0].mapping.ranges[0].current.startLine === 2;

    // A local fork has no host child. The installed CLI must still produce a
    // portable brief and expose the real recovery adapter independently.
    const local = await reviewRevert(project, { id: fork.appendix, fork: true }, () => true);
    const active = JSON.parse(run(process.execPath, [cliBin, 'compile', '--json'], { cwd: project }).stdout);
    const workGuidance = initialWork?.items.length === 0 && active.work?.items[0]?.action === 'choose' &&
      active.work.items[0].decisionId === local.transaction.forkId && active.revision === local.revision;
    const brief = JSON.parse(run(process.execPath,
      [cliBin, 'resume', '--id', local.transaction.forkId, '--json'], { cwd: project }).stdout);
    const paired = JSON.parse(run(process.execPath, [cliBin, 'paired', '--json'], { cwd: project }).stdout);
    const adapter = run(process.execPath, ['--input-type=module', '-e',
      "import { resumePairedRollbackCli } from 'agent-beat/paired-rollback-cli'; console.log(typeof resumePairedRollbackCli)",
    ], { cwd: installed });
    const conversationRecovery = brief.ok && brief.mode === 'new-conversation' && brief.awaitingReview &&
      brief.decisionId === local.transaction.forkId && brief.revision === local.revision && paired.ok &&
      paired.records.length === 0 && paired.recovery.length === 0 && adapter.stdout.trim() === 'function';

    const skill = join(packageDir, 'skills', 'agent-beat', 'SKILL.md');
    const panelBin = join(packageDir, 'bin', 'agent-beat-panel.js');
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
        dshEntryLoad.stdout.trim() === 'ok' && serverVersions.every(v => v === info.version) &&
        listed.tools.length === 10 && modernTools.tools.length === 10 &&
        payload.revision === 0 && stepUpgrade && multiStepUpgrade && legacyProtocol === '2025-11-25' &&
        modernProtocol === '2026-07-28' && routeComparison && conversationRecovery && workGuidance,
      packageFiles: info.files.length, version: info.version, sha256, entryVersions, serverVersions,
      candidateMatched: tarball !== packedFile,
      installed: packageDir,
      skillIncluded: existsSync(skill),
      panelEntryIncluded: existsSync(panelBin),
      dshBundleEntryIncluded: Boolean(dshPatch) && existsSync(dshPatch) && Boolean(dshEntry) && existsSync(dshEntry),
      dshEntryLoadable: dshEntryLoad.stdout.trim() === 'ok',
      tools: listed.tools.map(tool => tool.name),
      revision: payload.revision,
      stepUpgrade,
      multiStepUpgrade,
      routeComparison,
      conversationRecovery,
      workGuidance,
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
