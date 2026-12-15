import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServeArgs } from '../src/mcp/main.js';
import { parsePanelArgs } from '../src/panel/main.js';

test('MCP and panel share root-option parsing while keeping their own option semantics', () => {
  assert.deepEqual(parseServeArgs(['--root', 'D:/project']), { root: 'D:/project' });
  assert.deepEqual(parseServeArgs(['--root=D:/project']), { root: 'D:/project' });
  assert.deepEqual(parsePanelArgs(['--root', 'D:/project']), { root: 'D:/project', scope: 'default' });
  assert.deepEqual(parsePanelArgs(['--root=D:/project', '--scope', 'work']), {
    root: 'D:/project', scope: 'work',
  });

  for (const parse of [parseServeArgs, parsePanelArgs]) {
    assert.throws(() => parse([]), { code: 'INVALID_INPUT' });
    assert.throws(() => parse(['--root']), { code: 'INVALID_INPUT' });
    assert.throws(() => parse(['--root', '--help']), { code: 'INVALID_INPUT' });
    assert.throws(() => parse(['--root=']), { code: 'INVALID_INPUT' });
    assert.throws(() => parse(['--root', 'a', '--root', 'b']), { code: 'INVALID_INPUT' });
    assert.throws(() => parse(['--root', 'a', '--bogus']), { code: 'INVALID_INPUT' });
    assert.deepEqual(parse(['--help']), { help: true });
  }

  // MCP keeps accepting '--'; panel does not silently accept unknown syntax.
  assert.deepEqual(parseServeArgs(['--root', 'D:/project', '--']), { root: 'D:/project' });
  assert.throws(() => parsePanelArgs(['--root', 'D:/project', '--']), { code: 'INVALID_INPUT' });
  assert.deepEqual(parsePanelArgs(['--root', 'D:/project', '--scope=work']), {
    root: 'D:/project', scope: 'work',
  });
  assert.throws(() => parsePanelArgs(['--root', 'D:/project', '--scope', 'a', '--scope', 'b']),
    { code: 'INVALID_INPUT' });
});
