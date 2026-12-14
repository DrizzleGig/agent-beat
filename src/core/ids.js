import { randomBytes } from 'node:crypto';

export function nowIso() {
  return new Date().toISOString();
}

export function randomId(prefix, bytes = 6) {
  return `${prefix}_${randomBytes(bytes).toString('hex')}`;
}

export function newProjectId() {
  return randomId('proj', 8);
}

export function newRequestId(requests = []) {
  return nextSequentialId(requests, 'q');
}

export function newAuditId(audit = []) {
  return nextSequentialId(audit, 'au');
}

export function newFactId(facts = []) {
  return nextSequentialId(facts, 'f');
}

export function newObligationId(obligations = []) {
  return nextSequentialId(obligations, 'o');
}

export function nextDecisionId(decisions = []) {
  return nextSequentialId(decisions, 'd');
}

export function nextSequentialId(list, prefix) {
  let max = 0;
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item?.id === 'string' ? item.id : '';
    const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}
