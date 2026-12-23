import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TOOLS = ['beat_status', 'beat_list', 'beat_compile', 'beat_gate', 'beat_plan', 'beat_next',
  'beat_decide', 'beat_artifact', 'beat_verify', 'beat_revert'];

test('package manifest exposes all bins, the Skill, DSH bundle metadata and pinned runtime dependencies', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['agent-beat'], 'bin/agent-beat.js');
  assert.equal(pkg.bin['agent-beat-mcp'], 'bin/agent-beat-mcp.js');
  assert.equal(pkg.bin['agent-beat-panel'], 'bin/agent-beat-panel.js');
  assert.equal(pkg.bin['agent-beat-claude-hook'], 'bin/agent-beat-claude-hook.js');
  assert.equal(pkg.bin['agent-beat-codex-hook'], 'bin/agent-beat-codex-hook.js');
  assert.equal(pkg.files.includes('skills'), true);
  assert.equal(pkg.files.includes('bin'), true);
  assert.equal(pkg.files.includes('src'), true);
  assert.equal(pkg.files.includes('dsh'), true);
  assert.equal(pkg.files.includes('locale'), true);
  assert.equal(pkg.files.includes('icon.svg'), true);
  assert.equal(pkg.dsh.bundle.patch, './dsh/cordis.patch.yml');
  assert.equal(pkg.exports['./dsh'], './src/hosts/dsh/index.js');
  assert.equal(pkg.exports['./conversation-probes'], './src/hosts/conversation-probes.js');
  assert.equal(pkg.exports['./dsh/icon'], './src/hosts/dsh/icon.svg');
  assert.equal(pkg.exports['./dsh/locale/*.json'], './src/hosts/dsh/locale/*.json');
  assert.equal(pkg.scripts['verify:dsh-fork'], 'node scripts/verify-dsh-fork.js');
  assert.equal(pkg.scripts['verify:dsh-question'], 'node scripts/verify-dsh-question.js');
  assert.equal(pkg.scripts['verify:dsh-web-question'], 'node scripts/verify-dsh-web-question.js');
  assert.equal(pkg.scripts['verify:claude-host'], 'node scripts/verify-claude-host.js');
  assert.equal(pkg.scripts['verify:claude-steps'], 'node scripts/verify-cli-steps.js claude');
  assert.equal(pkg.scripts['verify:codex-steps'], 'node scripts/verify-cli-steps.js codex');
  assert.equal(pkg.scripts['verify:codex-config'], 'node scripts/verify-codex-config.js');
  assert.equal(pkg.scripts['verify:codex-hook'], 'node scripts/verify-codex-hook.js');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.engines.node, '>=20');
  assert.equal(pkg.dependencies['@modelcontextprotocol/server'], '2.5.0');
  assert.equal(pkg.dependencies.zod, '4.6.7');
  assert.equal(pkg.devDependencies['@modelcontextprotocol/client'], '2.5.0');
  assert.equal(Object.values(pkg.dependencies).some(value => /^[~^]/.test(value)), false);
  for (const [name, spec] of Object.entries(pkg.dependencies)) {
    assert.match(name, /^(@[a-z0-9-]+\/)?[a-z0-9-]+$/);
    assert.match(spec, /^\d+\.\d+\.\d+$/);
  }
});

test('all local entry points report the loaded installation without binding or creating a project', async t => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  const cwd = await mkdtemp(join(tmpdir(), 'agent-beat-version-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (entry, ...args) => promisify(execFile)(process.execPath, [entry, ...args], { cwd, timeout: 30000 });
  for (const bin of Object.values(pkg.bin)) {
    const entry = join(ROOT, bin);
    const { stdout, stderr } = await run(entry, '--version', '--json');
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout), { ok: true, version: pkg.version, entry, manifest: join(ROOT, 'package.json') });
  }
  const cli = join(ROOT, pkg.bin['agent-beat']);
  assert.equal((await run(cli, '--version')).stdout.trim(), pkg.version);
  await assert.rejects(run(cli, '--version', 'init'));
  assert.equal(existsSync(join(cwd, '.agent-beat')), false);
});

test('the packaged Skill names the tested tools and keeps the human-only boundary', async () => {
  const skill = await readFile(join(ROOT, 'skills', 'agent-beat', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: agent-beat\ndescription: /);
  for (const tool of TOOLS) assert.equal(skill.includes(`\`${tool}\``), true, tool);
  for (const required of [
    'beat_plan', 'expectedRevision', 'beat_next', 'beat_decide', 'beat_artifact', 'beat_verify',
    'beat_revert', 'beat_compile', 'beat_gate', 'source', 'model-relayed',
    'PENDING_DECISIONS', 'PROJECT_QUARANTINED', 'ARTIFACT_DRIFT', 'EVIDENCE_STALE',
    'REVISION_CONFLICT', 'HUMAN_OVERRIDE', 'decision.status', 'verified: true',
    'agent-beat decide --id', 'agent-beat revert --id', '--fork', '--apply',
  ]) {
    assert.equal(skill.includes(required), true, `Skill is missing ${required}`);
  }
  assert.match(skill, /procedural guidance only/i);
  assert.match(skill, /does not intercept tools/i);
  assert.match(skill, /No tool accepts a different root/i);
});

test('npm pack contains the entry points, Skill and docs but no tests, handoff or private data', { timeout: 60000 }, async t => {
  const npmCli = process.env.npm_execpath
    ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  assert.equal(existsSync(npmCli), true, 'the test needs the npm CLI script');
  const cache = await mkdtemp(join(tmpdir(), 'agent-beat-pack-cache-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const start = performance.now();
  let stdout;
  try {
    ({ stdout } = await promisify(execFile)(process.execPath, [
      npmCli, 'pack', '--dry-run', '--ignore-scripts', '--json', '--offline', '--cache', cache,
    ], { cwd: ROOT, encoding: 'utf8', timeout: 55000, windowsHide: true, signal: t.signal,
      env: { ...process.env, npm_config_update_notifier: 'false' } }));
  } catch (error) {
    t.diagnostic(JSON.stringify({ elapsedMs: Math.round(performance.now() - start),
      code: error.code, signal: error.signal, killed: error.killed }));
    throw error;
  }
  const [info] = JSON.parse(stdout);
  const paths = info.files.map(file => file.path);
  for (const expected of [
    'package.json', 'README.md', 'LICENSE',
    'bin/agent-beat.js', 'bin/agent-beat-mcp.js', 'bin/agent-beat-panel.js', 'bin/agent-beat-claude-hook.js', 'bin/agent-beat-codex-hook.js',
    'src/version.js', 'src/core/index.js', 'src/core/compile.js', 'src/core/project.js',
    'src/core/work.js', 'src/core/routes.js', 'src/core/line-map.js', 'src/core/steps.js',
    'src/core/obligations.js', 'src/panel/composer.js', 'src/panel/review.js', 'docs/v1.1.0.md',
    'src/hosts/revert-link.js', 'src/hosts/session-boundary.js', 'docs/v1.0.0.md',
    'src/mcp/main.js', 'src/mcp/service.js', 'src/mcp/schemas.js', 'src/mcp/project.js', 'src/mcp/errors.js',
    'src/panel/server.js', 'src/panel/state.js', 'src/panel/auth.js', 'src/panel/preview.js',
    'src/panel/decide.js', 'src/panel/live.html', 'src/panel/app.js', 'src/panel/app.css',
    'skills/agent-beat/SKILL.md',
    'examples/fork-demo.js', 'examples/dsh-mcp.patch.yml', 'docs/dsh-native-fork.md', 'src/panel/tree.html',
    'dsh/cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg',
    'src/hosts/claude.js', 'src/hosts/codex.js', 'src/hosts/apply-patch.js',
    'src/hosts/dsh/index.js', 'src/hosts/dsh/anchors.js',
    'src/hosts/dsh/locale/en.json', 'src/hosts/dsh/locale/zh.json',
    'src/hosts/dsh/icon.svg',
  ]) {
    assert.equal(paths.includes(expected), true, `missing ${expected}`);
  }
  assert.equal(paths.some(path => path.startsWith('test/')), false);
  assert.equal(paths.some(path => path.startsWith('handoff/')), false);
  assert.equal(paths.some(path => path.startsWith('node_modules/')), false);
  assert.equal(paths.some(path => path.startsWith('scripts/')), false);
  assert.equal(paths.some(path => path.startsWith('.agent-beat/')), false);
  assert.equal(paths.some(path => path.includes('DSH-handoff')), false);
  assert.equal(paths.some(path => path.startsWith('.agent-beat/snapshots/') || path.includes('/snapshots/')), false);
  assert.equal(paths.length > 40, true);
  const patch = await readFile(join(ROOT, 'dsh', 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /name: 'agent-beat'/);
  const locale = JSON.parse(await readFile(join(ROOT, 'src', 'hosts', 'dsh', 'locale', 'en.json'), 'utf8'));
  assert.equal(locale.meta.title, 'Agent Beat');
  assert.match(locale.meta.description, /write, edit and apply_patch/);
  assert.match(locale.meta.description, /write\/edit\/apply_patch/);
  assert.match(locale.meta.description, /pwsh/);
  const mcpExample = await readFile(join(ROOT, 'examples', 'dsh-mcp.patch.yml'), 'utf8');
  for (const required of ['@deepseek-ai/dsh-mcp-client', 'agent-beat-mcp', 'agent-beat-mcp.js',
    '--root', 'ELECTRON_RUN_AS_NODE', '.dsh/skills/agent-beat/SKILL.md']) {
    assert.equal(mcpExample.includes(required), true, `DSH MCP example is missing ${required}`);
  }
});
