// Optional isolated DSH MCP + Skill trial. It boots a real DSH headless process
// with a test profile whose patch adds @deepseek-ai/dsh-mcp-client for the
// agent-beat MCP server. A local mock Messages API drives the agent through
// `skill` and `mcp__agentbeat__beat_status`; no real model is used.
// Required environment: DSH_TEST_HOME (isolated), DSH_INSTALL_DIR,
// DSH_NODE_EXECUTABLE. The profile must have the MCP client row and use
// AGENT_BEAT_TEST_ROOT in its --root argument. See docs/phase-1d-report.md.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLedger } from '../src/core/index.js';
import { assertIsolatedTestHome } from './dsh-test-home.js';
import { findToolResults, receivedAgentBeatSkill, sse, textEvents, toolEvents } from './dsh-messages.js';

const testHome = process.env.DSH_TEST_HOME;
const profile = process.env.DSH_TEST_MCP_PROFILE ?? 'agentbeat-mcp-skill';
if (!testHome || !process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_TEST_HOME, DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for this isolated MCP/Skill check.\n');
  process.exit(2);
}
assertIsolatedTestHome(testHome);
const profileDir = join(testHome, 'profiles', profile);
const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8').catch(() => 'null'));
const patch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '');
if (!manifest || !patch.includes('@deepseek-ai/dsh-mcp-client')) {
  process.stderr.write(`Profile ${profile} needs the isolated MCP client patch from docs/phase-1d-report.md.\n`);
  process.exit(2);
}
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const skillSource = join(repo, 'skills', 'agent-beat', 'SKILL.md');
const bin = join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js');
const expectedMcp = [
  'beat_status', 'beat_list', 'beat_compile', 'beat_gate', 'beat_plan',
  'beat_next', 'beat_decide', 'beat_artifact', 'beat_verify', 'beat_revert',
].map(name => `mcp__agentbeat__${name}`);
const root = await mkdtemp(join(tmpdir(), 'agent-beat-dsh-mcp-'));
let server;
try {
  await initLedger({ root });
  await mkdir(join(root, '.dsh', 'skills', 'agent-beat'), { recursive: true });
  await copyFile(skillSource, join(root, '.dsh', 'skills', 'agent-beat', 'SKILL.md'));
  await writeFile(join(root, 'contract.md'), '客户端需要 v2');

  let agentRequests = 0;
  let handlerError = null;
  const observations = {
    tools: [],
    skillCatalogSeen: false,
    skillLoaded: false,
    mcpStatusResultSeen: false,
  };
  const requestLog = [];

  server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/messages') {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const toolNames = Array.isArray(body.tools) ? body.tools.map(tool => tool?.name) : [];
      const agentRequest = toolNames.includes('skill') || toolNames.some(name => name?.startsWith('mcp__agentbeat__'));
      if (!agentRequest) {
        sse(res, textEvents(`msg_other_${requestLog.length + 1}`, 'TITLE'));
        return;
      }
      agentRequests += 1;
      const requestText = JSON.stringify(body);
      if (agentRequests === 1) {
        observations.tools = toolNames;
        observations.skillCatalogSeen = requestText.includes('<available_skills>') &&
          requestText.includes('agent-beat');
        sse(res, toolEvents('toolu_skill', 'skill', { name: 'agent-beat' }));
      } else if (agentRequests === 2) {
        observations.skillLoaded = receivedAgentBeatSkill(body.messages);
        sse(res, toolEvents('toolu_status', 'mcp__agentbeat__beat_status', {}));
      } else {
        const results = findToolResults(body.messages);
        observations.mcpStatusResultSeen = results.some(text => /"revision"\s*:\s*0/.test(text) &&
          text.includes('"ok"'));
        sse(res, textEvents('msg_final', 'DONE'));
      }
      requestLog.push({
        request: agentRequests,
        hasSkill: toolNames.includes('skill'),
        mcpTools: toolNames.filter(name => name?.startsWith('mcp__agentbeat__')).length,
      });
    } catch (error) {
      handlerError = error;
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error?.stack ?? error));
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: testHome,
    DEEPSEEK_API_KEY: 'agent-beat-test-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`,
    AGENT_BEAT_TEST_ROOT: root,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  const child = spawn(process.env.DSH_NODE_EXECUTABLE, [
    bin, '--profile', profile, '--json', 'Use the agent-beat Skill and MCP tools for this trial.',
  ], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const status = await new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectExit(new Error('DSH MCP/Skill run timed out'));
    }, 120000);
    child.on('error', rejectExit);
    child.on('exit', code => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
  const events = stdout.split(/\r?\n/).filter(Boolean);
  const toolResults = events.filter(line => line.includes('"type":"tool_result"')).slice(0, 4);
  const checks = {
    skillToolExposed: observations.tools.includes('skill'),
    allTenMcpToolsExposed: expectedMcp.every(name => observations.tools.includes(name)),
    skillCatalogSeen: observations.skillCatalogSeen,
    skillLoaded: observations.skillLoaded,
    mcpStatusResultSeen: observations.mcpStatusResultSeen,
    handlerCompleted: handlerError === null,
  };
  const ok = Object.values(checks).every(Boolean) && status === 0;
  process.stdout.write(`${JSON.stringify({
    ok, checks, childStatus: status,
    agentRequests,
    observations: { ...observations, tools: observations.tools.filter(name => name.startsWith('mcp__agentbeat__') || name === 'skill') },
    requests: requestLog,
    toolResults,
    handlerError: handlerError?.message ?? null,
    stderr: stderr.split(/\r?\n/).filter(Boolean).slice(-8),
  }, null, 2)}\n`);
  if (!ok || status !== 0) process.exitCode = 1;
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(root, { recursive: true, force: true });
}
