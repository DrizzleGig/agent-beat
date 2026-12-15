// Stable, redacted error envelopes for the MCP adapter. Core error messages
// may contain paths, user values or ledger internals, so only codes, fixed
// messages and a few safe identifiers leave the service.
import { AgentBeatError } from '../core/errors.js';
import { SAFE_MESSAGES } from '../core/messages.js';

export { SAFE_MESSAGES };

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
const SAFE_ID_KEYS = ['decisionId', 'requestId', 'forkId'];
const SAFE_NUMBER_KEYS = ['revision', 'expectedRevision', 'actualRevision'];

export function safeDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const out = {};
  for (const key of SAFE_ID_KEYS) {
    if (typeof details[key] === 'string' && ID.test(details[key])) out[key] = details[key];
  }
  if (Array.isArray(details.ids)) {
    const ids = details.ids.filter(id => typeof id === 'string' && ID.test(id)).slice(0, 64);
    if (ids.length) out.ids = ids;
  }
  for (const key of SAFE_NUMBER_KEYS) {
    if (Number.isSafeInteger(details[key]) && details[key] >= 0) out[key] = details[key];
  }
  return Object.keys(out).length ? out : undefined;
}

export function errorEnvelope(error, revision) {
  const rawCode = error instanceof AgentBeatError || typeof error?.code === 'string' ? error.code : null;
  const code = rawCode && Object.hasOwn(SAFE_MESSAGES, rawCode) ? rawCode : 'INTERNAL_ERROR';
  const envelope = {
    ok: false,
    error: { code, message: SAFE_MESSAGES[code] },
  };
  if (Number.isSafeInteger(revision) && revision >= 0) envelope.revision = revision;
  if (error instanceof AgentBeatError) {
    const details = safeDetails(error.details);
    if (details) envelope.error.details = details;
  }
  return envelope;
}
