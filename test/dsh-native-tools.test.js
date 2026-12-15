import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../scripts/fixture.js';
import { MCP_TOOL_NAMES } from '../src/mcp/service.js';
import { createDshSkillRegistration, createDshToolDefinitions } from '../src/hosts/dsh/tools.js';

test('DSH native tools mirror the MCP catalog and execute in the live session root', async t => {
  const root = await setup(t);
  const definitions = createDshToolDefinitions(() => ({ root, cwd: root }));
  assert.deepEqual(definitions.map(tool => tool.name), [...MCP_TOOL_NAMES]);
  assert.equal(definitions.length, 10);
  for (const tool of definitions) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.execute, 'function');
  }
  const status = definitions.find(tool => tool.name === 'beat_status');
  const result = await status.execute({ scopeId: 'default' }, { agent: {} });
  assert.equal(result.ok, true);
  assert.equal(result.revision, 0);
  assert.equal(result.scope.id, 'default');
});

test('DSH native tools fail closed with an initialization hint outside a project', async () => {
  const [status] = createDshToolDefinitions(() => null);
  await assert.rejects(status.execute({}, { agent: {} }), error => {
    assert.equal(error.code, 'AGENT_BEAT_NOT_INITIALIZED');
    assert.match(error.message, /agent-beat init/);
    return true;
  });
});

test('the packaged Skill is available as a bundled runtime registration', () => {
  const skill = createDshSkillRegistration();
  assert.equal(skill.name, 'agent-beat');
  assert.match(skill.description, /agent-beat/);
  assert.equal(skill.source, 'bundled');
  assert.match(skill.content, /# agent-beat/);
  assert.ok(skill.content.includes('beat_plan'));
  assert.ok(skill.path.endsWith('SKILL.md'));
});
