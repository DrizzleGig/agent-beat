// Strict MCP inputs. Every object rejects unknown fields, so root switches,
// approval flags, receipts and identity claims cannot reach the core.
import { z } from 'zod';
import { DECISION_STATUSES, KINDS, RISKS } from '../core/schema.js';

const idText = z.string().min(1).max(80);
const scopeId = z.string().min(1).max(80);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const pathText = z.string().min(1).max(1000);
const operationId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
const nullableString = max => z.string().max(max).nullable().optional();
const textList = z.array(z.string().max(200)).max(12).nullable().optional();
const scalar = z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]);

const change = z.strictObject({
  entity: z.string().min(1).max(80),
  key: z.string().min(1).max(80),
  from: scalar,
  to: scalar,
  evidenceId: z.string().max(80).nullable().optional(),
});

const obligation = z.union([
  z.string().min(1).max(200),
  z.strictObject({
    text: z.string().min(1).max(200),
    due: nullableString(80),
  }),
]);

const option = z.strictObject({
  id: z.string().min(1).max(40).optional(),
  label: z.string().min(1).max(80),
  action: z.string().min(1).max(500),
  costs: textList,
  outcomes: textList,
  informationGain: textList,
  risks: textList,
  changes: z.array(change).max(8).nullable().optional(),
  obligations: z.array(obligation).max(6).nullable().optional(),
  statusQuo: z.boolean().optional(),
  noChangeReason: nullableString(200),
  recommended: z.boolean().optional(),
  recommendationReason: nullableString(500),
});

const evidenceBase = {
  id: idText,
  path: pathText,
  quote: nullableString(500),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
};

const evidence = z.discriminatedUnion('kind', [
  z.strictObject({ id: idText, kind: z.literal('statement'), quote: z.string().min(1).max(500) }),
  z.strictObject({ ...evidenceBase, kind: z.literal('file') }),
  z.strictObject({ ...evidenceBase, kind: z.literal('command'), command: z.literal('node-check') }),
  z.strictObject({
    ...evidenceBase,
    kind: z.literal('test'),
    test: z.literal('json-equals'),
    keys: z.array(z.string().max(100)).max(32),
    expected: scalar,
  }),
]);

const patchTarget = z.strictObject({
  action: z.enum(['create', 'write', 'delete', 'move']),
  path: pathText,
  to: pathText.optional(),
});

const gatePaths = z.array(z.union([pathText, patchTarget])).max(64);

export const inputSchemas = Object.freeze({
  status: z.strictObject({
    scopeId: scopeId.optional(),
  }),
  list: z.strictObject({
    scopeId: scopeId.optional(),
    status: z.enum(DECISION_STATUSES).optional(),
  }),
  compile: z.strictObject({
    scopeId: scopeId.optional(),
  }),
  gate: z.strictObject({
    scopeId: scopeId.optional(),
    tool: z.string().min(1).max(40).optional(),
    path: pathText.optional(),
    paths: gatePaths.optional(),
    operationId: operationId.optional(),
  }),
  plan: z.strictObject({
    expectedRevision: revision,
    scopeId: scopeId.optional(),
    title: z.string().min(1).max(120),
    question: z.string().min(1).max(500),
    kind: z.enum(KINDS).optional(),
    risk: z.enum(RISKS).nullable().optional(),
    options: z.array(option).min(2).max(4),
    evidence: z.array(evidence).max(32).nullable().optional(),
    paths: z.array(pathText).max(64).nullable().optional(),
    dependsOn: z.array(idText).max(64).nullable().optional(),
  }),
  next: z.strictObject({
    scopeId: scopeId.optional(),
    expectedRevision: revision.optional(),
  }),
  decide: z.strictObject({
    id: idText,
    optionId: z.string().min(1).max(40).nullable().optional(),
    customText: z.string().min(1).max(2000).nullable().optional(),
    changes: z.array(change).max(8).nullable().optional(),
    source: z.literal('model-relayed').optional(),
    expectedRevision: revision.optional(),
  }),
  artifact: z.strictObject({
    id: idText,
    operationId,
    phase: z.enum(['prepare', 'record']),
    checks: z.array(evidence).max(32).nullable().optional(),
    expectedRevision: revision.optional(),
  }),
  verify: z.strictObject({
    id: idText,
  }),
  revert: z.strictObject({
    id: idText,
    fork: z.boolean().optional(),
    expectedRevision: revision.optional(),
  }),
});
