import test from 'node:test';
import assert from 'node:assert/strict';
import { autoView, changeView, draftView } from '../src/core/views.js';

test('shared MCP/panel projections keep an exact field whitelist', () => {
  assert.equal(draftView(null), null);
  assert.equal(draftView(undefined), null);
  assert.equal(autoView(null), null);
  assert.equal(autoView(undefined), null);

  const draft = {
    origin: 'author', optionId: 'a', customText: 'custom', changesOrigin: 'model-relayed',
    secret: 'do-not-leak',
    changes: [{
      entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'e1', secret: 'do-not-leak',
    }],
  };
  assert.deepEqual(changeView(draft.changes[0]), {
    entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'e1',
  });
  assert.deepEqual(draftView(draft), {
    origin: 'author', optionId: 'a', customText: 'custom', changesOrigin: 'model-relayed',
    changes: [{ entity: 'api', key: 'version', from: 1, to: 2, evidenceId: 'e1' }],
  });
  assert.deepEqual(draftView({ origin: 'model' }), {
    origin: 'model', optionId: null, customText: null, changesOrigin: null, changes: [],
  });

  assert.deepEqual(autoView({
    id: 'auto-1', kind: 'paths', entity: 'api', key: 'version', paths: ['a.txt'],
    expiresAt: '2026-12-15T00:00:00.000Z', remaining: 3, secret: 'do-not-leak',
  }), {
    id: 'auto-1', kind: 'paths', entity: 'api', key: 'version', paths: ['a.txt'],
    expiresAt: '2026-12-15T00:00:00.000Z', remaining: 3,
  });
  const paths = ['a.txt'];
  const auto = autoView({ id: 'auto-1', paths });
  paths.push('b.txt');
  assert.deepEqual(auto.paths, ['a.txt'], 'paths must be copied, not shared with the ledger view');
});
