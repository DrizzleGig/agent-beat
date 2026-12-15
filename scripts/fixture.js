import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactOperation, initLedger, planDecision } from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';

export const original = Buffer.from('用户未提交的改动\r\nv1\r\n');
export const after = Buffer.from('用户未提交的改动\r\nv2\r\n');
export const answer = (root, id, optionId = 'a') => reviewDecision(root, { id }, {
  present() {}, choose: () => ({ type: 'option', optionId }),
});
export async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-outputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  await writeFile(join(root, 'contract.md'), '支持 v2');
  await writeFile(join(root, '接口.txt'), original);
  return root;
}

export async function choose(root, { paths = ['接口.txt'], key = 'version', from = 1, to = 2,
  dependsOn = [], evidence = 'contract.md', kind = 'api', option = 'a' } = {}) {
  const { decision } = await planDecision(root, {
    title: '升级', question: 'v2?', kind, paths, dependsOn,
    evidence: [{ id: 'doc', kind: 'file', path: evidence }],
    options: [
      { id: 'a', label: '升级', action: '实施', recommended: true, recommendationReason: '新需求',
        changes: [{ entity: 'api', key, from, to, evidenceId: 'doc' }], obligations: ['补充文档'] },
      { id: 'b', label: '暂缓', action: '保留', statusQuo: true, noChangeReason: '兼容' },
    ],
  });
  await answer(root, decision.id, option);
  return decision.id;
}

export const op = (root, id, phase, params = {}) =>
  artifactOperation(root, { id, phase, operationId: 'op-' + id, ...params });

export async function pair(t) {
  const root = await setup(t);
  const id = await choose(root, { paths: ['接口.txt', 'new.md'] });
  await op(root, id, 'prepare');
  await writeFile(join(root, '接口.txt'), after);
  await writeFile(join(root, 'new.md'), 'new');
  await op(root, id, 'record');
  return { root, id };
}
