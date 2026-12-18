import { migrateLedger } from '../src/core/index.js';

export const path = 'report.md';
export const original = '留给作者\n春天\n下雨\n';
export const first = original.replace('春天', '秋天');
export const final = first.replace('下雨', '晴天');
export const scenePlan = {
  title: '季节', question: '调整时间与天气？', kind: 'content', paths: [path],
  evidence: [{ id: 'source', kind: 'file', path }],
  options: [{ id: 'a', label: '调整', action: '切换场景', changes: [
    { entity: 'scene', key: 'season', from: '春天', to: '秋天', evidenceId: 'source' },
    { entity: 'scene', key: 'weather', from: '下雨', to: '晴天', evidenceId: 'source' },
  ] }, { id: 'b', label: '原文', action: '保留', statusQuo: true, noChangeReason: '保留原文' }],
};

export async function enableSteps(root) {
  const preview = await migrateLedger(root, { steps: true });
  if (!preview.needed) return preview;
  return migrateLedger(root, { steps: true, apply: true,
    expectedRevision: preview.revision, expectedHash: preview.hash });
}
