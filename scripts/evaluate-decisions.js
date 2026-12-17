// Offline replay. Only temporary ledgers and synthetic report.md targets are
// created. A separate JSON file can supply labels from independent reviewers.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';

const source = process.argv[2] ?? new URL('./decision-samples.json', import.meta.url);
const samples = JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/, ''));
assert.ok(Array.isArray(samples) && samples.length);
assert.equal(new Set(samples.map(s => s.id)).size, samples.length);
const path = 'report.md';
const counts = () => ({ misses: [], falseAlarms: [], retries: 0, duplicateCards: 0 });
const report = { source: process.argv[2] ? 'external' : 'synthetic',
  material: samples.filter(s => s.ask).length, routine: samples.filter(s => !s.ask).length,
  every: counts(), critical: counts() };

function score(group, sample, asked) {
  if (sample.ask && !asked) group.misses.push(sample.id);
  if (!sample.ask && asked) group.falseAlarms.push(sample.id);
}

async function replay(root, sample) {
  const { from, to, outcome } = sample;
  await initLedger({ root });
  await writeFile(join(root, path), from);
  const mode = async mode => setParticipationMode(root, { mode,
    expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
  await mode('every');
  const adapter = createHostAdapter({ get: key => key === 'workingDirectory' ? { get: () => root } : undefined });
  const session = { id: 'replay' };
  const probe = async callId => adapter.preExecute({
    name: 'write', arguments: { file_path: path, content: to }, agent: { session }, callId,
  }, async () => ({ kind: 'allow' }));
  const first = await probe('first');
  const asked = first.kind === 'deny';
  score(report.every, sample, asked);
  if (asked) {
    assert.equal(first.info.code, 'DECISION_REQUIRED');
    assert.equal((await probe('again')).info.code, 'DECISION_REQUIRED');
    const cards = adapter.suggestions.list(session, await readLedger(root));
    assert.ok(cards.length);
    report.every.retries++;
    report.every.duplicateCards += cards.length - 1;
  }

  await authorizeAuto(root, { kind: 'content', paths: [path], entity: 'report', key: 'fragment' }, async () => true);
  await mode('critical');
  const proposal = {
    title: '处理文本', question: '是否按候选更新这一段？', kind: 'content', paths: [path],
    evidence: [{ id: 'doc', kind: 'file', path }],
    options: [
      { id: 'a', label: '更新', action: '采用新文本', recommended: true, recommendationReason: '当前编辑方案',
        outcomes: outcome ? [outcome] : [], changes: [{ entity: 'report', key: 'fragment', from, to, evidenceId: 'doc' }] },
      { id: 'b', label: '维持', action: '保留原文', statusQuo: true, noChangeReason: '维持原文' },
    ],
  };
  const { automation } = await planDecision(root, proposal);
  score(report.critical, sample, !automation.applied);
  if (!automation.applied) {
    assert.equal(automation.reason, 'MODE_CRITICAL');
    await assert.rejects(planDecision(root, proposal), { code: 'ONE_AT_A_TIME' });
    report.critical.retries++;
    report.critical.duplicateCards += (await readLedger(root)).decisions.length - 1;
  }
}

for (const sample of samples) {
  assert.equal(typeof sample.ask, 'boolean');
  for (const field of ['id', 'from', 'to']) assert.equal(typeof sample[field], 'string');
  assert.notEqual(sample.from, sample.to);
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-eval-'));
  try { await replay(root, sample); }
  finally { await rm(root, { recursive: true, force: true }); }
}
console.log(JSON.stringify(report, null, 2));
