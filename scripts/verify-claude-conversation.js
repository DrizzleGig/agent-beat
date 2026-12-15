// Optional real Claude Code CLI trial for the conversation-rollback contract.
// It starts two real `claude -p` processes against a local mock Anthropic
// Messages endpoint in an isolated HOME/config/project:
//   1. create a conversation with --session-id;
//   2. --resume <id> --fork-session and check the new session id + prior turn.
// No real account, model or human confirmation is used. This verifies the
// CLI fork-latest path only; it does not verify VS Code /rewind or /branch UI.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { buildClaudeCodeForkArgs, parseClaudeCodeForkOutput } from '../src/hosts/cli-fork-adapters.js';

const CLAUDE_BIN = process.env.CLAUDE_BIN;
const MODEL = process.env.CLAUDE_TEST_MODEL ?? 'claude-sonnet-4-5';
const FIRST_TOKEN = 'agent-beat first-turn-token';
const SECOND_TOKEN = 'agent-beat second-turn-token';
if (!CLAUDE_BIN) {
  process.stderr.write('Set CLAUDE_BIN to the native Claude Code executable for this optional host trial.\n');
  process.exit(2);
}

const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const startMessage = id => ['message_start', { type: 'message_start', message: {
  id, type: 'message', role: 'assistant', model: MODEL, content: [],
  stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
} }];
const stopMessage = ['message_stop', { type: 'message_stop' }];
const delta = stopReason => ['message_delta', {
  type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 },
}];
const finalEvents = text => [
  startMessage('msg_conversation_final'),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  delta('end_turn'), stopMessage,
];

function extractText(messages) {
  return JSON.stringify(messages ?? []);
}
function parseJsonOutput(stdout) {
  const text = stdout.trim();
  try { return JSON.parse(text); } catch {}
  const lines = text.split(/\r?\n/).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
  return lines.at(-1) ?? null;
}

async function main() {
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-claude-conv-'));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const config = join(base, 'config');
  await mkdir(project, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(config, { recursive: true });
  const requests = [];
  let server;
  try {
    server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch {}
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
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
        const text = extractText(body?.messages);
        requests.push({
          firstSeen: text.includes(FIRST_TOKEN), secondSeen: text.includes(SECOND_TOKEN),
          messageCount: Array.isArray(body?.messages) ? body.messages.length : 0,
        });
        sse(res, finalEvents(text.includes(SECOND_TOKEN) ? 'SECOND_ACK' : 'FIRST_ACK'));
      } catch (error) {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(error?.stack ?? error));
      }
    });
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const port = server.address().port;
    const env = {
      ...process.env,
      ANTHROPIC_API_KEY: 'agent-beat-test-key',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      CLAUDE_CONFIG_DIR: config,
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_AUTOUPDATER: '1',
    };
    for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[key];

    const runClaude = args => new Promise((resolveRun, rejectRun) => {
      const child = spawn(CLAUDE_BIN, args, {
        cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      const timer = setTimeout(() => { child.kill(); rejectRun(new Error('Claude conversation trial timed out')); }, 120000);
      child.on('error', error => { clearTimeout(timer); rejectRun(error); });
      child.on('exit', status => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
    });

    const firstSessionId = randomUUID();
    const first = await runClaude([
      '--bare', '--model', MODEL, '--output-format', 'json', '--session-id', firstSessionId,
      '-p', FIRST_TOKEN,
    ]);
    const firstJson = parseJsonOutput(first.stdout);
    const firstReported = firstJson?.session_id ?? null;
    const second = await runClaude(buildClaudeCodeForkArgs({
      sessionId: firstReported ?? firstSessionId, prompt: SECOND_TOKEN, model: MODEL, bare: true,
    }));
    const secondJson = parseJsonOutput(second.stdout);
    let secondSessionId = null;
    try { secondSessionId = parseClaudeCodeForkOutput(second.stdout).childSessionId; } catch {}
    const sessionFiles = [];
    const configPath = join(config);
    async function walk(dir) {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith('.jsonl') && entry.isFile()) {
          const info = await stat(full);
          sessionFiles.push({ path: relative(configPath, full).replaceAll('\\', '/'), size: info.size });
        }
      }
    }
    await walk(configPath);
    const checks = {
      firstExited: first.status === 0,
      firstJsonResult: firstJson?.type === 'result' && firstJson?.is_error !== true,
      firstSessionKnown: typeof firstReported === 'string' && firstReported === firstSessionId,
      secondExited: second.status === 0,
      secondJsonResult: secondJson?.type === 'result' && secondJson?.is_error !== true,
      secondSessionNew: typeof secondSessionId === 'string' && secondSessionId !== firstReported,
      priorTurnSeen: requests.some(request => request.firstSeen && request.secondSeen),
      forkRequestCarriesFirst: requests.length >= 2 && requests.at(-1).firstSeen === true,
      sessionFilesPresent: sessionFiles.length > 0,
    };
    const firstFile = sessionFiles.find(file => file.path.includes(firstSessionId));
    const forkFile = sessionFiles.find(file => file.path.includes(secondSessionId));
    const originalText = firstFile ? await readFile(join(config, ...firstFile.path.split('/')), 'utf8') : '';
    const forkText = forkFile ? await readFile(join(config, ...forkFile.path.split('/')), 'utf8') : '';
    checks.originalSessionFileKeepsOnlyFirst = originalText.includes(FIRST_TOKEN) &&
      !originalText.includes(SECOND_TOKEN);
    checks.forkSessionFileHasBoth = forkText.includes(FIRST_TOKEN) && forkText.includes(SECOND_TOKEN);
    const ok = Object.values(checks).every(Boolean);
    console.log(JSON.stringify({
      ok, checks, firstSessionId: firstReported, secondSessionId, requests, sessionFiles,
      firstStderr: first.stderr.slice(-1000), secondStderr: second.stderr.slice(-1000),
    }, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    if (server) await new Promise(resolveClose => server.close(resolveClose));
    await rm(base, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
