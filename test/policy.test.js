import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionForRisk,
  classifyRisk,
  evaluateGate,
  evaluatePolicy,
} from '../src/core/index.js';

test('risk classification maps destructive to critical and dependency to medium', () => {
  assert.equal(classifyRisk({ kind: 'destructive' }), 'critical');
  assert.equal(classifyRisk({ kind: 'data' }), 'high');
  assert.equal(classifyRisk({ kind: 'dependency' }), 'medium');
  assert.equal(classifyRisk({ kind: 'other' }), 'medium');
});

test('a model-provided risk hint can only raise the classification', () => {
  assert.equal(classifyRisk({ kind: 'dependency', risk: 'low' }), 'medium');
  assert.equal(classifyRisk({ kind: 'dependency', risk: 'critical' }), 'critical');
});

test('action mapping is gate/ask/log', () => {
  assert.equal(actionForRisk('critical'), 'gate');
  assert.equal(actionForRisk('high'), 'gate');
  assert.equal(actionForRisk('medium'), 'ask');
  assert.equal(actionForRisk('low'), 'log');
});

test('evaluatePolicy exposes risk and action', () => {
  const policy = evaluatePolicy({ kind: 'api', risk: null });
  assert.equal(policy.risk, 'high');
  assert.equal(policy.action, 'gate');
});

test('gate denies while a proposed/asked/answered decision exists', () => {
  const ledger = {
    scopes: [{ id: 'default', status: 'active' }],
    decisions: [
      { id: 'd-0001', scopeId: 'default', status: 'asked', action: 'gate', title: 'x' },
      { id: 'd-0002', scopeId: 'default', status: 'committed', action: 'gate', title: 'y' },
    ],
  };
  const denied = evaluateGate({ ledger, scopeId: 'default', tool: 'write', path: 'a.ts' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'PENDING_DECISIONS');
  assert.deepEqual(denied.decisionIds, ['d-0001']);

  ledger.decisions[0].status = 'committed';
  const allowed = evaluateGate({ ledger, scopeId: 'default' });
  assert.equal(allowed.allowed, true);
});

test('an ask-level decision is advisory, not a hard block', () => {
  const ledger = {
    scopes: [{ id: 'default', status: 'active' }],
    decisions: [
      { id: 'd-0001', scopeId: 'default', status: 'asked', action: 'ask', title: 'x' },
    ],
  };
  const verdict = evaluateGate({ ledger, scopeId: 'default' });
  assert.equal(verdict.allowed, true);
  assert.deepEqual(verdict.advisoryDecisionIds, ['d-0001']);
});
