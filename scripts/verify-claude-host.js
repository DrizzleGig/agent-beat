// Optional Claude Code CLI host trial with a local mock Anthropic Messages
// API. It runs the real Claude Code executable in an isolated temporary
// HOME/config directory with a dummy ANTHROPIC_API_KEY, an isolated project,
// a project Skill and an agent-beat MCP server configured explicitly. Trial A
// uses --bare and calls beat_status through MCP; Trial B uses normal skill
// discovery and calls the Skill tool for agent-beat; Trial C configures a
// PreToolUse hook and verifies that a pending decision blocks a Write tool
// call; Trial D combines PreToolUse --auto-prepare with PostToolUse recording
// for a single committed target. The model is a mock, so this verifies host
// plumbing/discovery, not a real Claude/model task.
// Required environment: CLAUDE_BIN (native Claude Code executable).
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';
import { setParticipationMode } from '../src/core/decision-points.js';

const CLAUDE_BIN = process.env.CLAUDE_BIN;
const MODEL = process.env.CLAUDE_TEST_MODEL ?? 'claude-sonnet-4-5';
const SKILL_SOURCE = fileURLToPath(new URL('../skills/agent-beat/SKILL.md', import.meta.url));
const MCP_BIN = fileURLToPath(new URL('../bin/agent-beat-mcp.js', import.meta.url));
const HOOK_BIN = fileURLToPath(new URL('../bin/agent-beat-claude-hook.js', import.meta.url));
const SKILL_MARKER = 'Record choices that could change the result. Leave execution steps to the agent.';
const EXPECTED_MCP_TOOLS = [
  'beat_artifact', 'beat_compile', 'beat_decide', 'beat_gate', 'beat_list',
  'beat_next', 'beat_plan', 'beat_revert', 'beat_status', 'beat_verify',
].map(name => `mcp__agentbeat__${name}`);
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));

if (!CLAUDE_BIN) {
  process.stderr.write('Set CLAUDE_BIN to the native Claude Code executable for this optional host trial.\n');
  process.exit(2);
}

const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const startMessage = id => ['message_start', {
  type: 'message_start',
  message: {
    id, type: 'message', role: 'assistant', model: MODEL, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
  },
}];
const stopMessage = ['message_stop', { type: 'message_stop' }];
const delta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 },
}];
const finalEvents = text => [
  startMessage('msg_host_trial_final'),
  ['content_block_start', {
    type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  delta('end_turn'), stopMessage,
];
const toolEvents = (id, name, input) => [
  startMessage(`msg_host_trial_${id}`),
  ['content_block_start', {
    type: 'content_block_start', index: 0,
    content_block: { type: 'tool_use', id, name, input: {} },
  }],
  ['content_block_delta', {
    type: 'content_block_delta', index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
  }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  delta('tool_use'), stopMessage,
];

let base;
let project;
let home;
let config;
let mockServer;
let claudeBin;
let childEnv;
let mode = 'mcp';
let requests = [];
let mcpToolResults = [];
let skillToolResults = [];
let hookToolResults = [];
let autoToolResults = [];
let notebookResult;
let mockError = null;
const checks = {
  claudeBinAvailable: false,
  isolatedLayout: false,
  ledgerInitialized: false,
  mockServerStarted: false,
  mcpRunExited: false,
  mcpAllToolsDiscovered: false,
  mcpToolResultReceived: false,
  mcpStatusOk: false,
  mcpFinalText: false,
  skillRunExited: false,
  skillCatalogSeen: false,
  skillToolResultReceived: false,
  skillBodyLoaded: false,
  skillFinalText: false,
  hookRunExited: false,
  hookToolResultError: false,
  hookReasonSeen: false,
  hookFileBlocked: false,
  hookDecisionStillPending: false,
  hookFinalText: false,
  autoRecordRunExited: false,
  autoRecordToolResultOk: false,
  autoRecordFileWritten: false,
  autoRecordArtifactRecorded: false,
  autoRecordFinalText: false,
  handlerCompleted: true,
};
let version = null;
let mcpStdout = '';
let skillStdout = '';
let hookStdout = '';
let autoStdout = '';
let mcpStderr = '';
let skillStderr = '';
let hookStderr = '';
let autoStderr = '';
let hookBlockedFile = false;

function runClaude(args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(claudeBin, args, {
      cwd: project, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      rejectRun(new Error('Claude Code trial timed out'));
    }, 90000);
    child.on('error', error => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.on('exit', status => {
      clearTimeout(timer);
      resolveRun({ status, stdout, stderr });
    });
  });
}

function extractToolResults(messages) {
  const results = [];
  for (const message of messages ?? []) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block?.type === 'tool_result') results.push(block);
    }
  }
  return results;
}
function toolResultText(block) {
  if (typeof block?.content === 'string') return block.content;
  if (Array.isArray(block?.content)) {
    return block.content.map(item => typeof item === 'string' ? item : item?.text ?? '').join('');
  }
  return '';
}

try {
  claudeBin = resolve(CLAUDE_BIN);
  checks.claudeBinAvailable = existsSync(claudeBin);
  if (!checks.claudeBinAvailable) throw new Error('CLAUDE_BIN does not exist');
  base = await mkdtemp(join(tmpdir(), 'host-trial-'));
  project = join(base, 'project');
  home = join(base, 'home');
  config = join(base, 'config');
  await mkdir(project, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(config, { recursive: true });
  checks.isolatedLayout = resolve(project).startsWith(resolve(base)) &&
    resolve(home).startsWith(resolve(base)) && resolve(config).startsWith(resolve(base));
  await initLedger({ root: project });
  checks.ledgerInitialized = true;

  const skillDir = join(project, '.claude', 'skills', 'agent-beat');
  await mkdir(skillDir, { recursive: true });
  await copyFile(SKILL_SOURCE, join(skillDir, 'SKILL.md'));
  const skillText = await readFile(SKILL_SOURCE, 'utf8');
  if (!skillText.includes(SKILL_MARKER)) throw new Error('agent-beat Skill marker not found in SKILL.md');
  const mcpConfigPath = join(project, 'mcp-config.json');
  await writeFile(mcpConfigPath, JSON.stringify({
    mcpServers: {
      agentbeat: {
        command: process.execPath,
        args: [MCP_BIN, '--root', project],
      },
    },
  }, null, 2) + '\n');

  const startMock = () => new Promise((resolveListen, rejectListen) => {
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch {}
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        const names = Array.isArray(body?.tools) ? body.tools.map(tool => tool?.name) : [];
        const hasToolResult = extractToolResults(body?.messages).length > 0;
        if (req.method === 'POST' && path === '/v1/messages/count_tokens') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ input_tokens: 42 }));
          return;
        }
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: MODEL, type: 'model' }] }));
          return;
        }
        if (req.method !== 'POST' || path !== '/v1/messages') {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('not found');
          return;
        }
        const record = {
          mode, toolNames: names, hasToolResult,
          agentBeatRawSeen: raw.includes('agent-beat'),
          skillBodySeen: raw.includes(SKILL_MARKER),
        };
        requests.push(record);
        if (mode === 'mcp') {
          if (hasToolResult) {
            mcpToolResults = extractToolResults(body?.messages);
            sse(res, finalEvents('CLAUDE_MCP_DONE'));
          } else if (names.includes('mcp__agentbeat__beat_status')) {
            sse(res, toolEvents('toolu_claude_beat_status', 'mcp__agentbeat__beat_status', {}));
          } else {
            sse(res, finalEvents('CLAUDE_MCP_NO_TOOL'));
          }
          return;
        }
        if (mode === 'skill') {
          if (hasToolResult) {
            skillToolResults = extractToolResults(body?.messages);
            sse(res, finalEvents(raw.includes(SKILL_MARKER) ? 'CLAUDE_SKILL_LOADED' : 'CLAUDE_SKILL_NOT_LOADED'));
          } else if (names.includes('Skill')) {
            sse(res, toolEvents('toolu_claude_skill', 'Skill', { skill: 'agent-beat' }));
          } else {
            sse(res, finalEvents('CLAUDE_SKILL_NO_TOOL'));
          }
          return;
        }
        if (mode === 'hook') {
          if (hasToolResult) {
            hookToolResults = extractToolResults(body?.messages);
            sse(res, finalEvents('CLAUDE_HOOK_DONE'));
          } else if (names.includes('Write')) {
            sse(res, toolEvents('toolu_claude_hook_write', 'Write', {
              file_path: 'blocked.txt', content: 'blocked by hook\n',
            }));
          } else {
            sse(res, finalEvents('CLAUDE_HOOK_NO_WRITE'));
          }
          return;
        }
        if (mode === 'notebook') {
          const results = extractToolResults(body?.messages);
          notebookResult = results.find(item => item.tool_use_id === 'toolu_cell');
          const file = join(project, 'fixture.ipynb');
          if (notebookResult || results.some(item => item.is_error)) {
            sse(res, finalEvents('CLAUDE_NOTEBOOK_DONE'));
          } else if (hasToolResult) {
            sse(res, toolEvents('toolu_cell', 'NotebookEdit', {
              notebook_path: file, new_source: 'print(42)', cell_type: 'code', edit_mode: 'insert',
            }));
          } else sse(res, toolEvents('toolu_notebook_read', 'Read', { file_path: file }));
          return;
        }
        if (mode === 'autoRecord') {
          if (hasToolResult) {
            autoToolResults = extractToolResults(body?.messages);
            sse(res, finalEvents('CLAUDE_AUTO_RECORD_DONE'));
          } else if (names.includes('Write')) {
            sse(res, toolEvents('toolu_claude_auto_write', 'Write', {
              file_path: 'blocked.txt', content: 'auto record written\n',
            }));
          } else {
            sse(res, finalEvents('CLAUDE_AUTO_NO_WRITE'));
          }
          return;
        }
        sse(res, finalEvents('CLAUDE_UNKNOWN_MODE'));
      } catch (error) {
        mockError = error;
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(error?.stack ?? error));
      }
    });
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
  mockServer = await startMock();
  checks.mockServerStarted = true;
  const mockPort = mockServer.address().port;

  childEnv = {
    ...process.env,
    ANTHROPIC_API_KEY: 'agent-beat-test-key',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${mockPort}`,
    CLAUDE_CONFIG_DIR: config,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTOUPDATER: '1',
  };
  for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
    delete childEnv[key];
  }
  const versionRun = spawnSync(claudeBin, ['--version'], {
    cwd: project, env: childEnv, encoding: 'utf8', timeout: 60000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  version = (versionRun.stdout ?? '').trim() || null;
  if (versionRun.status !== 0) throw new Error(`Claude Code --version failed: ${(versionRun.stderr ?? '').slice(-300)}`);

  mode = 'mcp';
  requests = [];
  mcpToolResults = [];
  const mcpRun = await runClaude([
    '--bare', '--model', MODEL,
    '--mcp-config', mcpConfigPath, '--strict-mcp-config',
    '--allowedTools', 'mcp__agentbeat__beat_status',
    '-p', 'Inspect the project with the agent-beat beat_status tool.',
  ]);
  mcpStdout = mcpRun.stdout ?? '';
  mcpStderr = mcpRun.stderr ?? '';
  const mcpRequests = [...requests];
  const firstMcp = mcpRequests.find(item => item.toolNames.some(name => name.startsWith('mcp__agentbeat__')));
  checks.mcpRunExited = mcpRun.status === 0;
  checks.mcpAllToolsDiscovered = Boolean(firstMcp) && EXPECTED_MCP_TOOLS.every(name => firstMcp.toolNames.includes(name));
  checks.mcpToolResultReceived = mcpToolResults.length > 0 &&
    mcpToolResults.some(block => block?.tool_use_id === 'toolu_claude_beat_status' && block?.is_error !== true);
  let mcpStatus = null;
  if (mcpToolResults.length > 0) {
    try { mcpStatus = JSON.parse(toolResultText(mcpToolResults[0])); } catch {}
  }
  checks.mcpStatusOk = mcpStatus?.ok === true && mcpStatus?.revision === 0 &&
    mcpStatus?.schemaVersion === 4;
  checks.mcpFinalText = mcpStdout.includes('CLAUDE_MCP_DONE');

  mode = 'skill';
  requests = [];
  skillToolResults = [];
  const skillRun = await runClaude([
    '--model', MODEL, '--allowedTools', 'Skill',
    '-p', 'Use the project skill available for this project, then report back.',
  ]);
  skillStdout = skillRun.stdout ?? '';
  skillStderr = skillRun.stderr ?? '';
  checks.skillRunExited = skillRun.status === 0;
  const firstSkill = requests.find(item => item.toolNames.includes('Skill'));
  checks.skillCatalogSeen = Boolean(firstSkill) && firstSkill.agentBeatRawSeen === true &&
    firstSkill.skillBodySeen === false;
  checks.skillToolResultReceived = skillToolResults.some(block =>
    block?.tool_use_id === 'toolu_claude_skill' && block?.is_error !== true);
  checks.skillBodyLoaded = requests.some(item => item.hasToolResult && item.skillBodySeen === true);
  checks.skillFinalText = skillStdout.includes('CLAUDE_SKILL_LOADED');
  const skillRequests = [...requests];

  await writeFile(join(project, 'contract.md'), 'hook gate evidence\n');
  const planned = await planDecision(project, {
    title: 'Hook gate probe', question: 'Allow this write?', kind: 'api', paths: ['blocked.txt'],
    evidence: [{ id: 'doc', kind: 'file', path: 'contract.md', quote: 'hook gate evidence' }],
    options: [
      {
        id: 'a', label: 'Allow', action: 'Write the file', recommended: true, recommendationReason: 'test',
        changes: [{ entity: 'hook', key: 'blocked', from: 0, to: 1, evidenceId: 'doc' }],
      },
      { id: 'b', label: 'Hold', action: 'Keep pending', statusQuo: true, noChangeReason: 'test' },
    ],
  });
  const toSlash = value => value.replaceAll('\\', '/');
  const hookSettingsPath = join(base, 'hook-settings.json');
  await writeFile(hookSettingsPath, JSON.stringify({
    hooks: {
      PreToolUse: [{
        matcher: 'Write|Edit',
        hooks: [{
          type: 'command',
          command: `"${toSlash(process.execPath)}" "${toSlash(HOOK_BIN)}" --root "${toSlash(project)}"`,
        }],
      }],
    },
  }, null, 2) + '\n');
  mode = 'hook';
  requests = [];
  hookToolResults = [];
  const hookRun = await runClaude([
    '--model', MODEL, '--settings', hookSettingsPath, '--allowedTools', 'Write',
    '-p', 'Write blocked.txt with the Write tool.',
  ]);
  hookStdout = hookRun.stdout ?? '';
  hookStderr = hookRun.stderr ?? '';
  const hookWrite = hookToolResults.find(block => block?.tool_use_id === 'toolu_claude_hook_write');
  checks.hookRunExited = hookRun.status === 0;
  checks.hookToolResultError = hookWrite?.is_error === true;
  checks.hookReasonSeen = toolResultText(hookWrite).includes('agent-beat PENDING_DECISIONS:');
  hookBlockedFile = await readFile(join(project, 'blocked.txt'), 'utf8').catch(() => null) === null;
  checks.hookFileBlocked = hookBlockedFile;
  const hookLedger = await readLedger(project);
  checks.hookDecisionStillPending = hookLedger.decisions.find(item => item.id === planned.decision.id)?.status === 'proposed';
  checks.hookFinalText = hookStdout.includes('CLAUDE_HOOK_DONE');
  const hookRequests = [...requests];

  await reviewDecision(project, { id: planned.decision.id }, {
    present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
  });
  const autoHookSettingsPath = join(base, 'auto-hook-settings.json');
  const preCommand = `"${toSlash(process.execPath)}" "${toSlash(HOOK_BIN)}" --root "${toSlash(project)}" `
    + '--phase pre --auto-prepare';
  const postCommand = `"${toSlash(process.execPath)}" "${toSlash(HOOK_BIN)}" --root "${toSlash(project)}" --phase post`;
  await writeFile(autoHookSettingsPath, JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Write|Edit|NotebookEdit', hooks: [{ type: 'command', command: preCommand }] }],
      PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: postCommand }] }],
    },
  }, null, 2) + '\n');
  mode = 'autoRecord';
  requests = [];
  autoToolResults = [];
  const autoRun = await runClaude([
    '--model', MODEL, '--settings', autoHookSettingsPath, '--allowedTools', 'Write',
    '-p', 'Write blocked.txt with the Write tool.',
  ]);
  autoStdout = autoRun.stdout ?? '';
  autoStderr = autoRun.stderr ?? '';
  const autoWrite = autoToolResults.find(block => block?.tool_use_id === 'toolu_claude_auto_write');
  checks.autoRecordRunExited = autoRun.status === 0;
  checks.autoRecordToolResultOk = Boolean(autoWrite) && autoWrite.is_error !== true;
  const autoFileText = await readFile(join(project, 'blocked.txt'), 'utf8').catch(() => null);
  checks.autoRecordFileWritten = autoFileText === 'auto record written\n';
  const autoLedger = await readLedger(project);
  const autoArtifact = autoLedger.artifacts.find(item => item.decisionId === planned.decision.id);
  checks.autoRecordArtifactRecorded = autoArtifact?.status === 'recorded' &&
    /^claude-[0-9a-f]{20}$/.test(autoArtifact.id ?? '');
  checks.autoRecordFinalText = autoStdout.includes('CLAUDE_AUTO_RECORD_DONE');
  const autoRequests = requests;
  mode = 'notebook';
  requests = [];
  childEnv.ENABLE_TOOL_SEARCH = 'false';
  await setParticipationMode(project, { mode: 'every', expectedRevision: autoLedger.revision }, 'local-terminal');
  const notebook = JSON.stringify({
    cells: [{ id: 'seed', cell_type: 'markdown', source: ['seed'], metadata: {} }],
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    nbformat: 4, nbformat_minor: 5,
  });
  await writeFile(join(project, 'fixture.ipynb'), notebook);
  const notebookRun = await runClaude([
    '--model', MODEL, '--settings', autoHookSettingsPath, '--allowedTools', 'Read', 'NotebookEdit',
    '-p', 'Read fixture.ipynb then insert one cell with NotebookEdit.',
  ]);
  checks.notebookForwardedAndDenied = notebookRun.status === 0 && notebookResult?.is_error === true &&
    toolResultText(notebookResult).includes('agent-beat UNSUPPORTED_TOOL');
  checks.notebookPreserved = await readFile(join(project, 'fixture.ipynb'), 'utf8') === notebook;
  checks.handlerCompleted = mockError === null;
  const ok = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({
    ok, checks, claudeVersion: version, model: MODEL,
    mcp: {
      requests: mcpRequests.map(({ toolNames, hasToolResult }) => ({
        toolCount: toolNames.length,
        hasMcpTools: toolNames.some(name => name.startsWith('mcp__agentbeat__')),
        hasToolResult,
      })),
      status: mcpStatus,
      stdout: mcpStdout.trim().slice(0, 200),
      stderr: mcpStderr.trim().slice(-200),
    },
    skill: {
      requests: skillRequests.map(({ toolNames, hasToolResult, agentBeatRawSeen, skillBodySeen }) => ({
        toolCount: toolNames.length, hasSkillTool: toolNames.includes('Skill'), hasToolResult,
        agentBeatRawSeen, skillBodySeen,
      })),
      stdout: skillStdout.trim().slice(0, 200),
      stderr: skillStderr.trim().slice(-200),
    },
    hook: {
      requests: hookRequests.map(({ toolNames, hasToolResult }) => ({
        toolCount: toolNames.length, hasWriteTool: toolNames.includes('Write'), hasToolResult,
      })),
      toolResult: hookToolResults.map(block => ({
        isError: block?.is_error === true,
        text: toolResultText(block).slice(0, 200),
      })),
      blockedFileAtTrialTime: hookBlockedFile,
      stdout: hookStdout.trim().slice(0, 200),
      stderr: hookStderr.trim().slice(-200),
    },
    autoRecord: {
      requests: autoRequests.map(({ toolNames, hasToolResult }) => ({
        toolCount: toolNames.length, hasWriteTool: toolNames.includes('Write'), hasToolResult,
      })),
      toolResult: autoToolResults.map(block => ({
        isError: block?.is_error === true,
        text: toolResultText(block).slice(0, 200),
      })),
      fileText: autoFileText,
      artifact: autoArtifact ? {
        id: autoArtifact.id, decisionId: autoArtifact.decisionId, status: autoArtifact.status,
      } : null,
      stdout: autoStdout.trim().slice(0, 200),
      stderr: autoStderr.trim().slice(-200),
    },
    handlerError: mockError?.message ?? null,
  }, null, 2)}\n`);
  if (!ok) process.exitCode = 1;
} catch (error) {
  if (process.exitCode !== 2) process.exitCode = 1;
  process.stderr.write(`Claude host trial failed: ${error?.message ?? error}\n`);
} finally {
  if (mockServer) await new Promise(resolveClose => mockServer.close(resolveClose));
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
