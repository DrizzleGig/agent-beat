// Stable error type for every public core operation.
export class AgentBeatError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'AgentBeatError';
    this.code = code;
    this.details = details;
  }
}

export function fail(code, message, details = undefined) {
  throw new AgentBeatError(code, message, details);
}

export function isAgentBeatError(value) {
  return value instanceof AgentBeatError;
}
