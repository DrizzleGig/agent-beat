// Only installed in the disposable host profile. Forward stdin byte for byte
// to the shipped hook and return its actual stdout, stderr and exit status.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const host = process.argv[2];
assert.ok(['claude', 'codex'].includes(host) && process.env.AGENT_BEAT_STEP_TRACE);
const bin = fileURLToPath(new URL('../bin/agent-beat-' + host + '-hook.js', import.meta.url));
const input = readFileSync(0);
const { hook_event_name, cwd, tool_name, tool_input } = JSON.parse(input);
const result = spawnSync(process.execPath, [bin, '--root', process.env.AGENT_BEAT_STEP_ROOT], {
  input, windowsHide: true, timeout: 30000,
});
if (result.error) throw result.error;
appendFileSync(process.env.AGENT_BEAT_STEP_TRACE, JSON.stringify({
  event: hook_event_name, cwd, tool: tool_name, input: tool_input, exit: result.status,
  response: result.stdout.toString(), error: result.stderr.toString(),
}) + '\n');
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.status ?? 1;
