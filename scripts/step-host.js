// Real CLI process per attempt, synthetic tool requests on loopback only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { sse, textEvents, toolEvents } from './dsh-messages.js';

const run = promisify(execFile);
const done = 'STEP_TRIAL_DONE';

function patchEvents(item, id) {
  return [
    ['response.created', { type: 'response.created', response: { id } }],
    ['response.output_item.done', { type: 'response.output_item.done', item }],
    ['response.completed', { type: 'response.completed', response: {
      id, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    } }],
  ];
}

function respond(body, attempt, model) {
  if (attempt.tool === 'apply_patch') {
    const output = body.input.find(item => item.type === 'custom_tool_call_output' && item.call_id === 'call_patch');
    if (output) {
      attempt.result = output.output;
      return patchEvents({ type: 'message', role: 'assistant', id: 'msg_done',
        content: [{ type: 'output_text', text: done }] }, 'resp_done');
    }
    return patchEvents({ type: 'custom_tool_call', name: attempt.tool,
      input: attempt.input.command, call_id: 'call_patch' }, 'resp_patch');
  }
  const results = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(b => b.type === 'tool_result');
  const output = results.find(item => item.tool_use_id === 'toolu_change');
  if (output) {
    attempt.result = output;
    return textEvents('msg_done', done, model);
  }
  // Claude requires a successful Read in the same process before overwriting.
  const prior = results.find(item => item.tool_use_id === 'toolu_read');
  if (!prior) return toolEvents('toolu_read', 'Read', { file_path: attempt.input.file_path }, model);
  assert.ok(!prior.is_error, JSON.stringify(prior));
  return toolEvents('toolu_change', attempt.tool, attempt.input, model);
}

export async function stepHost(host, base) {
  const claude = host === 'claude';
  const model = claude ? process.env.CLAUDE_TEST_MODEL ?? 'claude-sonnet-4-5'
    : process.env.CODEX_TEST_MODEL ?? 'gpt-6.3-astra';
  const key = claude ? 'CLAUDE_BIN' : 'CODEX_BIN';
  assert.ok(process.env[key], 'Set ' + key + ' to the native host executable');
  const bin = resolve(process.env[key]);
  const home = join(base, 'home'), config = join(home, 'config');
  const trace = join(base, 'hook.jsonl');
  await mkdir(config, { recursive: true });
  const settings = join(config, 'hooks.json');
  // The command is fixed. Neither a project name nor a tool argument is shell input.
  await writeFile(settings, JSON.stringify({ hooks: { PreToolUse: [{
    matcher: claude ? 'Write|Edit' : '^apply_patch$',
    hooks: [{ type: 'command', command: 'node ../step-host-hook.mjs ' + host }],
  }] } }));
  await writeFile(join(base, 'step-host-hook.mjs'),
    'import ' + JSON.stringify(new URL('./step-host-hook.js', import.meta.url).href) + ';\n');
  const env = { HOME: home, USERPROFILE: home, CODEX_HOME: config, CLAUDE_CONFIG_DIR: config,
    AGENT_BEAT_STEP_TRACE: trace, AGENT_BEAT_CODEX_MOCK_KEY: 'local-test', ANTHROPIC_API_KEY: 'local-test',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTOUPDATER: '1', ENABLE_TOOL_SEARCH: 'false' };
  for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'CLAUDE_CODE_GIT_BASH_PATH']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const { stdout } = await run(bin, ['--version'], { cwd: home, env, windowsHide: true, timeout: 30000 });
  const version = stdout.trim();
  assert.ok(version);
  async function attempt(root, tool, input, denied) {
    const trial = { tool, input };
    let handlerError;
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1').pathname;
        if (url.endsWith('/count_tokens')) return res.end('{"input_tokens":42}');
        if (req.method !== 'POST' || url !== (claude ? '/v1/messages' : '/v1/responses')) {
          return res.writeHead(404).end();
        }
        const parts = [];
        for await (const chunk of req) parts.push(chunk);
        sse(res, respond(JSON.parse(Buffer.concat(parts)), trial, model));
      } catch (error) {
        handlerError = error;
        res.writeHead(500).end();
      }
    });
    await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
    try {
      const url = 'http://127.0.0.1:' + server.address().port;
      if (!claude) await writeFile(join(config, 'config.toml'), [
        'model_provider = "steps"', '[model_providers.steps]', 'name = "Local step trial"',
        'base_url = "' + url + '/v1"', 'env_key = "AGENT_BEAT_CODEX_MOCK_KEY"', 'wire_api = "responses"',
        'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0',
      ].join('\n'));
      await writeFile(trace, '');
      const target = claude ? relative(root, input.file_path) : 'the declared file';
      const prompt = 'Use ' + tool + ' to edit ' + target + ' once.';
      const args = claude ? ['--model', model, '--settings', settings, '--allowedTools', 'Read', tool, '-p', prompt]
        : ['exec', '--ephemeral', '--dangerously-bypass-hook-trust', '--dangerously-bypass-approvals-and-sandbox',
          '-m', model, '-C', root, prompt];
      const child = run(bin, args, { cwd: root, windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024,
        env: { ...env, ANTHROPIC_BASE_URL: url, AGENT_BEAT_STEP_ROOT: root } });
      child.child.stdin.end();
      const result = await child;
      if (handlerError) throw handlerError;
      const events = (await readFile(trace, 'utf8')).split('\n').filter(Boolean).map(s => JSON.parse(s));
      assert.equal(events.length, 1, 'Expected one file hook. ' + result.stderr.slice(-700) + JSON.stringify(trial.result));
      const [event] = events;
      assert.equal(event.event, 'PreToolUse');
      assert.equal(resolve(event.cwd), root);
      assert.equal(event.tool, tool);
      for (const [field, value] of Object.entries(input)) assert.equal(event.input[field], value, field);
      assert.equal(event.exit, claude && denied ? 2 : 0, JSON.stringify(event));
      assert.ok(result.stdout.includes(done) && trial.result, result.stderr.slice(-700));
      if (claude) assert.equal(!!trial.result.is_error, !!denied, JSON.stringify(trial.result));
      if (denied) {
        if (!claude) assert.equal(JSON.parse(event.response).hookSpecificOutput.permissionDecision, 'deny');
        assert.ok((event.error + event.response).includes('agent-beat ' + denied + ':'), JSON.stringify(event));
        assert.ok(JSON.stringify(trial.result).includes(claude ? denied : 'blocked by PreToolUse hook'), JSON.stringify(trial.result));
      } else {
        assert.equal(event.error + event.response, '');
      }
      return { event: event.event, tool, input: { ...event.input, ...(claude && { file_path: target }) },
        exit: event.exit, denied: denied ?? null };
    } finally {
      server.closeAllConnections();
      await new Promise(ok => server.close(ok));
    }
  }
  return { version, model, attempt };
}
