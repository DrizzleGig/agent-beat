// Optional real Codex CLI fork trial. It creates a first non-interactive
// session against a local mock Responses API, then runs `codex exec fork` on
// that session id and checks the new thread id + inherited first turn.
// Isolated CODEX_HOME/HOME/project; no real account, model or human check.
// It verifies CLI fork-latest only (not earlier-point rewind/checkpoint).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { buildCodexCliForkArgs, parseCodexCliForkOutput } from '../src/hosts/cli-fork-adapters.js';

const CODEX_BIN = process.env.CODEX_BIN;
const MODEL = process.env.CODEX_TEST_MODEL ?? 'gpt-6.3-astra';
const FIRST_TOKEN = 'agent-beat-codex-first-turn-token';
const SECOND_TOKEN = 'agent-beat-codex-second-turn-token';
if (!CODEX_BIN) {
  process.stderr.write('Set CODEX_BIN to the native Codex executable for this optional host trial.\n');
  process.exit(2);
}

const sse = (res, events) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
  });
  for (const event of events) {
    res.write(`event: ${event.type}\n`);
    if (Object.keys(event).length > 1) res.write(`data: ${JSON.stringify(event)}\n`);
    res.write('\n');
  }
  res.end();
};
const created = id => ({ type: 'response.created', response: { id } });
const completed = id => ({ type: 'response.completed', response: {
  id, usage: {
    input_tokens: 0, input_tokens_details: null, output_tokens: 0,
    output_tokens_details: null, total_tokens: 0,
  },
} });
const message = text => ({ type: 'response.output_item.done', item: {
  type: 'message', role: 'assistant', id: 'msg_mock', content: [{ type: 'output_text', text }],
} });

function parseJsonLines(stdout) {
  const events = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    try { events.push(JSON.parse(line)); } catch {}
  }
  return events;
}
function threadIdFromEvents(events) {
  for (const event of events) {
    if (typeof event?.thread_id === 'string') return event.thread_id;
    if (typeof event?.threadId === 'string') return event.threadId;
    if (typeof event?.session_id === 'string') return event.session_id;
  }
  return null;
}

async function main() {
  const base = await mkdtemp(join(tmpdir(), 'agent-beat-codex-conv-'));
  const project = join(base, 'project');
  const codexHome = join(base, 'codexhome');
  const home = join(base, 'home');
  await mkdir(project, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(home, { recursive: true });
  const requests = [];
  let server;
  try {
    server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
          return;
        }
        if (req.method === 'POST' && path.endsWith('/responses')) {
          let body = null;
          try { body = raw ? JSON.parse(raw) : null; } catch {}
          const inputText = JSON.stringify(body?.input ?? body?.messages ?? body ?? '');
          const firstSeen = inputText.includes(FIRST_TOKEN);
          const secondSeen = inputText.includes(SECOND_TOKEN);
          requests.push({ firstSeen, secondSeen, inputItems: Array.isArray(body?.input) ? body.input.length : null });
          sse(res, [created('resp_codex_conv'), message(secondSeen ? 'CODEX_SECOND_ACK' : 'CODEX_FIRST_ACK'), completed('resp_codex_conv')]);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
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
    await writeFile(join(codexHome, 'config.toml'), [
      `model = "${MODEL}"`,
      'model_provider = "codex-conversation-mock"',
      '',
      '[model_providers.codex-conversation-mock]',
      'name = "Codex Conversation Mock"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      'env_key = "AGENT_BEAT_CODEX_MOCK_KEY"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      'request_max_retries = 0',
      'stream_max_retries = 0',
      '',
    ].join('\n'));
    const env = {
      ...process.env, CODEX_HOME: codexHome, HOME: home, USERPROFILE: home,
      AGENT_BEAT_CODEX_MOCK_KEY: 'agent-beat-test-key',
    };
    for (const key of ['CODEX_MANAGED_BY_NPM', 'OPENAI_API_KEY']) delete env[key];

    const codexExecutable = resolve(CODEX_BIN);
    const runCodex = args => new Promise((resolveRun, rejectRun) => {
      const child = spawn(codexExecutable, args, {
        cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      const timer = setTimeout(() => { child.kill(); rejectRun(new Error('Codex conversation trial timed out')); }, 180000);
      child.on('error', error => { clearTimeout(timer); rejectRun(error); });
      child.on('exit', status => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
    });

    const common = ['--skip-git-repo-check', '--json', '-m', MODEL];
    const first = await runCodex(['exec', ...common, '--dangerously-bypass-approvals-and-sandbox', FIRST_TOKEN]);
    const firstEvents = parseJsonLines(first.stdout);
    const firstThreadId = threadIdFromEvents(firstEvents);
    const second = await runCodex(buildCodexCliForkArgs({
      sessionId: firstThreadId ?? 'missing', prompt: SECOND_TOKEN, model: MODEL,
      skipGitRepoCheck: true, bypassApprovalsAndSandbox: true,
    }));
    const secondEvents = parseJsonLines(second.stdout);
    let secondThreadId = null;
    try { secondThreadId = parseCodexCliForkOutput(second.stdout).childSessionId; } catch {}

    async function listFiles(dir, out = []) {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await listFiles(full, out);
        else if (entry.isFile()) out.push({
          path: relative(codexHome, full).replaceAll('\\', '/'), size: (await stat(full)).size,
        });
      }
      return out;
    }
    const sessionFiles = (await listFiles(codexHome)).filter(file => file.path.includes('sessions') || file.path.includes('session'));
    const allTextParts = await Promise.all(sessionFiles.map(async file => ({
      path: file.path, text: await readFile(join(codexHome, ...file.path.split('/')), 'utf8'),
    })));
    const firstFile = allTextParts.find(file => file.path.includes(firstThreadId ?? '___none___') || file.text.includes(FIRST_TOKEN));
    const forkFile = allTextParts.find(file => file.path.includes(secondThreadId ?? '___none___') || file.text.includes(SECOND_TOKEN));
    let forkMeta = null;
    try { forkMeta = JSON.parse((forkFile?.text ?? '').split(/\r?\n/)[0] ?? 'null'); } catch {}
    const checks = {
      codexBinExists: existsSync(codexExecutable),
      firstExited: first.status === 0,
      firstThreadIdKnown: typeof firstThreadId === 'string' && firstThreadId.length > 0,
      secondExited: second.status === 0,
      secondThreadIdKnown: typeof secondThreadId === 'string' && secondThreadId.length > 0,
      secondThreadIsNew: typeof secondThreadId === 'string' && secondThreadId !== firstThreadId,
      secondRequestCarriesFirstTurn: requests.some(request => request.firstSeen && request.secondSeen),
      sessionFilesPresent: allTextParts.length > 0,
      firstSessionFilePresent: Boolean(firstFile),
      firstSessionFileHasFirstTurn: (firstFile?.text ?? '').includes(FIRST_TOKEN),
      firstSessionFileHasNoSecondTurn: !(firstFile?.text ?? '').includes(SECOND_TOKEN),
      forkSessionFilePresent: Boolean(forkFile),
      forkSessionLinksToFirst: forkMeta?.payload?.forked_from_id === firstThreadId,
      forkSessionRecordsOrdinal: Number.isInteger(forkMeta?.payload?.forked_from_ordinal_exclusive),
    };
    const ok = Object.values(checks).every(Boolean);
    console.log(JSON.stringify({
      ok, checks, codexVersionExpected: '0.177.4', firstThreadId, secondThreadId,
      requests, sessionFiles: allTextParts.map(file => ({ path: file.path, hasFirst: file.text.includes(FIRST_TOKEN), hasSecond: file.text.includes(SECOND_TOKEN) })),
      firstStderr: first.stderr.slice(-1200), secondStderr: second.stderr.slice(-1200),
      note: 'real Codex CLI + local mock Responses API; fork-latest only, no real account/model',
    }, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    if (server) await new Promise(resolveClose => server.close(resolveClose));
    if (process.env.KEEP_CODEX_CONVERSATION_TRIAL === '1') {
      console.error(`KEPT_CODEX_CONVERSATION_TRIAL=${base}`);
    } else {
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  }
}

main().catch(error => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
