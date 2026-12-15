// Native DSH projection of the same ten beat_* tools that the MCP adapter
// serves. DSH calls these on the live agent's session, so the project root is
// resolved per call from the session working directory instead of from a
// per-profile MCP command line.
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAFE_MESSAGES } from '../../core/messages.js';
import { bindProject } from '../../core/project.js';
import { createService, invokeTool, toolCatalog } from '../../mcp/service.js';
import { safeCode } from '../host-errors.js';

function safeToolError(error) {
  const code = safeCode(error);
  const message = SAFE_MESSAGES[code] ?? SAFE_MESSAGES.INTERNAL_ERROR;
  const wrapped = new Error(message);
  wrapped.code = code;
  return wrapped;
}

export function createDshToolDefinitions(projectForAgent) {
  return toolCatalog().map(meta => ({
    name: meta.name,
    description: meta.description,
    parameters: meta.parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(rawArgs, exec) {
      const project = projectForAgent(exec?.agent);
      if (!project?.root) {
        const error = new Error('当前 DSH 会话目录没有已初始化的 agent-beat 账本（缺少 .agent-beat/ledger.json）；请先在项目根运行 agent-beat init。');
        error.code = 'AGENT_BEAT_NOT_INITIALIZED';
        throw error;
      }
      try {
        const binding = await bindProject(project.root);
        const payload = await invokeTool(createService(binding, '0.3.0'), meta.name, rawArgs ?? {});
        const plain = JSON.parse(JSON.stringify(payload));
        return plain && typeof plain === 'object' && !Array.isArray(plain) ? plain : { value: plain };
      } catch (error) {
        throw safeToolError(error);
      }
    },
  }));
}

export function createDshSkillRegistration() {
  const path = fileURLToPath(new URL('../../../skills/agent-beat/SKILL.md', import.meta.url));
  const raw = readFileSync(path, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return null;
  const meta = {};
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1];
      meta[key] = pair[2].trim();
    } else if (key && /^\s+/.test(line) && line.trim()) {
      meta[key] = `${meta[key]} ${line.trim()}`;
    }
  }
  if (typeof meta.name !== 'string' || !meta.name || typeof meta.description !== 'string' || !meta.description) {
    return null;
  }
  return {
    name: meta.name,
    description: meta.description,
    ...(meta.whenToUse ? { whenToUse: meta.whenToUse } : {}),
    content: match[2],
    source: 'bundled',
    path,
    resourceBase: { kind: 'directory', path: dirname(path) },
  };
}
