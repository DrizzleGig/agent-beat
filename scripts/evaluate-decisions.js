// Replay identical, unproposed writes in each mode. Score a proposal under
// an explicit grant separately: a rejected write isn't a pending decision.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLedger, planDecision, readLedger } from '../src/core/index.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { createHostAdapter } from '../src/hosts/dsh/index.js';
import { reviewedTasks } from './reviewed-tasks.js';

const source = process.argv[2] ?? new URL('./decision-samples.json', import.meta.url);
let input;
try { input = JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/, '')); }
catch { throw new Error('Cannot read decision sample JSON'); }
const reviewed = Array.isArray(input) ? null : reviewedTasks(input, process.argv[3]);
if (!reviewed && process.argv[3]) throw new Error('Task split requires a reviewed task file');
const samples = reviewed?.samples ?? input;
assert.ok(Array.isArray(samples) && samples.length);
assert.equal(new Set(samples.map(s => s.id)).size, samples.length);
const counts = () => ({ misses: [], falseAlarms: [], retries: 0, duplicateCards: 0 });
const report = { version: 2, source: reviewed ? 'external-declared' : process.argv[2] ? 'external' : 'synthetic',
  ...(reviewed && { observations: reviewed.summary }),
  material: samples.filter(s => s.ask).length, routine: samples.filter(s => !s.ask).length,
  unplanned: { auto: counts(), critical: counts(), every: counts() },
  proposed: { critical: counts() } };

function score(group, sample, asked) {
  if (sample.ask && !asked) group.misses.push(sample.id);
  if (!sample.ask && asked) group.falseAlarms.push(sample.id);
}

async function replay(root, sample) {
  const { from, to, outcome, ext = 'md' } = sample;
  // Never let an external dataset specify a path or executable action.
  assert.ok(['md', 'txt', 'js', 'ts', 'json', 'py', 'sql', 'csv', 'yaml'].includes(ext));
  const path = 'report.' + ext;
  await initLedger({ root });
  await writeFile(join(root, path), from);
  const mode = async mode => setParticipationMode(root, { mode,
    expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
  const adapter = createHostAdapter({ get: key => key === 'workingDirectory' ? { get: () => root } : undefined });
  for (const [name, group] of Object.entries(report.unplanned)) {
    await mode(name);
    const session = { id: 'replay-' + name };
    const probe = async callId => {
      const call = { name: 'write', arguments: { file_path: path, content: to }, agent: { session }, callId };
      const first = await adapter.preExecute(call, async () => ({ kind: 'allow' }));
      const denied = first.kind === 'deny';
      if (denied) assert.equal(first.info.code, 'DECISION_REQUIRED');
      else assert.equal(first.kind, 'allow');
      assert.equal(Boolean(adapter.guard(call)), denied, 'preExecute and guard disagree');
      return denied;
    };
    const asked = await probe('first');
    score(group, sample, asked);
    if (asked) {
      assert.equal(await probe('again'), true);
      const cards = adapter.suggestions.list(session, await readLedger(root));
      assert.ok(cards.length);
      group.retries++;
      group.duplicateCards += cards.length - 1;
    }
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
  const group = report.proposed.critical;
  score(group, sample, !automation.applied);
  if (!automation.applied) {
    assert.equal(automation.reason, 'MODE_CRITICAL');
    await assert.rejects(planDecision(root, proposal), { code: 'ONE_AT_A_TIME' });
    group.retries++;
    group.duplicateCards += (await readLedger(root)).decisions.length - 1;
  }
}

for (const sample of samples) {
  assert.equal(typeof sample.ask, 'boolean');
  for (const field of ['id', 'from', 'to']) assert.equal(typeof sample[field], 'string');
  assert.ok(sample.from !== sample.to, 'Expected distinct input and output');
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-eval-'));
  try { await replay(root, sample); }
  finally { await rm(root, { recursive: true, force: true }); }
}
console.log(JSON.stringify(report, null, 2));
