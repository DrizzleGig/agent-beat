// Helpers for tests that talk to the real MCP server through the official SDK.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export const CLI_BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
export const MCP_BIN = fileURLToPath(new URL('../bin/agent-beat-mcp.js', import.meta.url));

export function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30000,
  });
  let json = null;
  try {
    json = result.stdout ? JSON.parse(result.stdout) : null;
  } catch {
    json = null;
  }
  return { ...result, json };
}

export async function startServer(t, root, { clientOptions, extraArgs = [], bin = MCP_BIN } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, '--root', root, ...extraArgs],
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
  const client = new Client({ name: 'agent-beat-test', version: '1.0.0' }, clientOptions);
  await client.connect(transport);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.close().catch(() => {});
  };
  t?.after(close);
  return { client, transport, close, pid: transport.pid, stderr: () => stderr };
}

export async function attemptConnect(root, { clientOptions, extraArgs = [], args } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: args ?? [MCP_BIN, '--root', root, ...extraArgs],
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
  const client = new Client({ name: 'agent-beat-test', version: '1.0.0' }, clientOptions);
  let error = null;
  try {
    await client.connect(transport);
  } catch (caught) {
    error = caught;
  }
  return {
    client,
    transport,
    error,
    stderr: () => stderr,
    close: async () => {
      await client.close().catch(() => {});
    },
  };
}

export async function callTool(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') ?? '';
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (json == null && result.structuredContent && typeof result.structuredContent === 'object') {
    json = result.structuredContent;
  }
  return { result, json, text, isError: result.isError === true };
}

export async function waitForExit(pid, timeoutMs = 5000) {
  if (!Number.isInteger(pid)) return false;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
