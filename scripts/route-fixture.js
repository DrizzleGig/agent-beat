// Only for disposable projects with the contract.md fixture.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { answer, choose, op } from './fixture.js';
import { reviewRevert } from '../src/core/rollback.js';

export async function saveOutput(root, id, changes) {
  await op(root, id, 'prepare');
  for (const [path, value] of Object.entries(changes)) await writeFile(join(root, path), value);
  return op(root, id, 'record');
}

// Both fork points have the same output. The differences only appear in
// their successors. The independent decision between them must stay out.
export async function exampleRoutes(root) {
  const path = 'manuscript.md';
  const baseline = '标题\n保留此行\nv1\n重复\n重复\n';
  const common = baseline.replace('v1', 'v2');
  const removed = 'old-appendix.md', added = 'new-appendix.md';
  await writeFile(join(root, path), baseline);
  const left = await choose(root, { paths: [path], key: 'edition' });
  await saveOutput(root, left, { [path]: common });
  const unrelated = await choose(root, { paths: ['independent.md'], key: 'independent' });
  await saveOutput(root, unrelated, { 'independent.md': '无关路线内容' });
  const before = await choose(root, { paths: [path, removed], key: 'edition', from: 2, to: 3 });
  await saveOutput(root, before, { [path]: common.replace('v2', 'v3 原路线终稿'), [removed]: '原路线独有附录\n' });
  const { transaction: fork } = await reviewRevert(root, { id: left, fork: true }, () => true);
  const right = fork.forkId;
  await answer(root, right);
  await saveOutput(root, right, { [path]: common });
  const after = await choose(root, { key: 'edition', paths: [path], from: 2, to: 4 });
  await saveOutput(root, after, { [path]: '前言\n' + common.replace('v2', 'v4 改选终稿') });
  const appendix = await choose(root, { paths: [added], key: 'appendix', dependsOn: [after] });
  await saveOutput(root, appendix, { [added]: '改选附录 <img src=x onerror=alert(1)>\n' });
  return { path, removed, added, left, before, right, after, appendix, unrelated, forkRevision: fork.revision };
}
