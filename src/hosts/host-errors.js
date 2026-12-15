// Shared safe error wording for host adapters. Only codes present in
// SAFE_MESSAGES may cross the host boundary; unknown errors become INTERNAL_ERROR.
import { SAFE_MESSAGES } from '../core/messages.js';

export function safeCode(error) {
  return typeof error?.code === 'string' && Object.hasOwn(SAFE_MESSAGES, error.code)
    ? error.code : 'INTERNAL_ERROR';
}

export function reasonText(code, message, decisionIds) {
  const safe = message || SAFE_MESSAGES[code] || SAFE_MESSAGES.INTERNAL_ERROR;
  const ids = Array.isArray(decisionIds) && decisionIds.length ? ` [${decisionIds.join(', ')}]` : '';
  return `agent-beat ${code}: ${safe}${ids}`;
}

export function normalizedScope(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : 'default';
}
