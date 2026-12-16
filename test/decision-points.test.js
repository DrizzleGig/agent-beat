import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyDecisionPoint, getParticipationMode, getStatus, initLedger, planDecision, readLedger,
} from '../src/core/index.js';
import { setParticipationMode } from '../src/core/decision-points.js';
import { authorizeAuto } from '../src/core/delegations.js';
import { reviewDecision } from '../src/core/requests.js';

function proposal({ kind = 'content', entity = 'doc', key = 'tone', from = 'plain', to = 'clear', obligations = [] } = {}) {
  return {
    title: '选择做法',
    question: '这里应该怎样处理？',
    kind,
    paths: ['notes.md'],
    evidence: [{ id: 'e', kind: 'file', path: 'notes.md', quote: 'hello' }],
    options: [
      { id: 'a', label: '采用推荐做法', action: '按推荐做法处理', recommended: true,
        recommendationReason: '证据支持', changes: [{ entity, key, from, to, evidenceId: 'e' }], obligations },
      { id: 'b', label: '保持现状', action: '不改', statusQuo: true, noChangeReason: '现状可接受' },
    ],
  };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-points-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initLedger({ root });
  await writeFile(join(root, 'notes.md'), 'hello');
  return root;
}

async function authorize(root, kind, entity, key) {
  return authorizeAuto(root, {
    scopeId: 'default', kind, paths: ['notes.md'], entity, key,
    expectedRevision: (await readLedger(root)).revision,
  }, async () => true, 'local-terminal');
}

test('decision points are classified from risk, kind, choices and obligations', () => {
  const base = proposal();
  assert.equal(classifyDecisionPoint(base).level, 'routine');
  assert.equal(classifyDecisionPoint({ ...base, kind: 'architecture' }).level, 'material');
  assert.equal(classifyDecisionPoint({ ...base, options: proposal().options.map(o => ({ ...o, obligations: ['写文档'] })) }).level, 'material');
  assert.equal(classifyDecisionPoint({ ...base, risk: 'high', action: 'gate' }).level, 'critical');
});

test('participation modes gate automatic choice and are persisted in the ledger audit', async t => {
  const root = await setup(t);
  assert.equal(getParticipationMode(await readLedger(root), 'default'), 'auto');
  await authorize(root, 'architecture', 'doc', 'layout');
  const architecture = await planDecision(root, proposal({ kind: 'architecture', key: 'layout' }));
  assert.equal(architecture.automation.applied, true);

  const revision = (await readLedger(root)).revision;
  const changed = await setParticipationMode(root, { mode: 'critical', expectedRevision: revision }, 'local-terminal');
  assert.equal(changed.changed, true);
  assert.equal(changed.revision, revision + 1);
  assert.equal((await getStatus(root)).participation.mode, 'critical');
  assert.equal((await readLedger(root)).audit.at(-1).action, 'participation-mode');

  await authorize(root, 'architecture', 'doc', 'layout2');
  const blocked = await planDecision(root, proposal({ kind: 'architecture', key: 'layout2' }));
  assert.equal(blocked.automation.applied, false);
  assert.equal(blocked.automation.reason, 'MODE_CRITICAL');
  assert.equal(blocked.decision.status, 'proposed');
  await reviewDecision(root, { id: blocked.decision.id }, {
    present() {}, choose() { return { type: 'cancel' }; },
  });

  await authorize(root, 'content', 'doc', 'tone');
  const routine = await planDecision(root, proposal());
  assert.equal(routine.automation.applied, true);
  assert.equal(routine.decision.resolvedBy, 'policy');

  await setParticipationMode(root, { mode: 'every', expectedRevision: (await readLedger(root)).revision }, 'local-terminal');
  await authorize(root, 'content', 'doc', 'tone2');
  const explicit = await planDecision(root, proposal({ key: 'tone2' }));
  assert.equal(explicit.automation.applied, false);
  assert.equal(explicit.automation.reason, 'MODE_EVERY');
  assert.equal(explicit.decision.status, 'proposed');
});

test('setParticipationMode rejects invalid modes and stale revisions', async t => {
  const root = await setup(t);
  await assert.rejects(setParticipationMode(root, { mode: 'anything' }), { code: 'INVALID_INPUT' });
  const revision = (await readLedger(root)).revision;
  await assert.rejects(setParticipationMode(root, { mode: 'every', expectedRevision: revision + 1 }, 'local-terminal'), {
    code: 'REVISION_CONFLICT',
  });
});

test('visible stakes drive critical participation even when the model labels them content', async t => {
  const root = await setup(t);
  await authorize(root, 'content', 'doc', 'tone');
  const set = async mode => setParticipationMode(root, {
    mode, expectedRevision: (await readLedger(root)).revision,
  }, 'dsh-client');
  await set('critical');
  const data = proposal();
  data.question = '默认开启同步并共享用户数据吗？';
  const result = await planDecision(root, data);
  assert.equal(result.automation.reason, 'MODE_CRITICAL');
  assert.equal(result.decision.routing.level, 'material');
  assert.match(classifyDecisionPoint(result.decision).reasons.join(' '), /数据去向/);
  await set('auto');
  const { gateProject } = await import('../src/core/decisions.js');
  assert.equal((await gateProject(root, { tool: 'write', path: 'notes.md' })).code, 'PENDING_DECISIONS');
  assert.equal((await gateProject(root, { tool: 'write', path: 'else.md' })).allowed, true);
  assert.equal((await readLedger(root)).decisions[0].routing.mode, 'critical');
  assert.equal('setParticipationMode' in (await import('../src/root.js')), false);
});

test('a conversation choice can be reviewed, replayed and forked without giving write authority', async t => {
  const root = await setup(t);
  const input = { ...proposal(), evidence: [{ kind: 'statement', id: 'e', quote: '读者是初学者' }] };
  await assert.rejects(planDecision(root, input), { code: 'INVALID_INPUT' });
  const { decision } = await planDecision(root, { ...input, paths: [] });
  assert.equal(decision.evidence[0].uri, null);
  await reviewDecision(root, { id: decision.id }, { present() {}, choose: () => ({ type: 'option', optionId: 'a' }) });
  const { previewRevert } = await import('../src/core/rollback.js');
  const view = await previewRevert(root, { id: decision.id, fork: true });
  assert.equal(view.files.length, 0);
  assert.equal(view.facts.length, 1);
});
test('keeping the current result protects its target even for an ordinary choice', async t => {
  const root = await setup(t);
  const { decision } = await planDecision(root, proposal());
  await reviewDecision(root, { id: decision.id }, { present() {}, choose: () => ({ type: 'option', optionId: 'b' }) });
  const { gateProject } = await import('../src/core/decisions.js');
  assert.equal((await gateProject(root, { tool: 'write', path: 'notes.md' })).code, 'DECISION_REQUIRED');
  assert.equal((await gateProject(root, { tool: 'write', path: 'other.md' })).allowed, true);
});