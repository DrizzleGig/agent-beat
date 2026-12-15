// One-time launch credential exchanged for an in-memory local session.
// No credential is written to disk, the ledger, a URL query string or logs.
import { randomBytes, timingSafeEqual } from 'node:crypto';

const newSecret = () => randomBytes(32).toString('base64url');

function sameSecret(expected, given) {
  if (typeof expected !== 'string' || typeof given !== 'string') return false;
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(given, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export class PanelAuth {
  #launchToken;
  #launchExpiresAt;
  #sessions = new Map();
  #now;
  #sessionTtlMs;

  constructor({ launchTokenTtlMs = 10 * 60_000, sessionTtlMs = 30 * 60_000, now = Date.now } = {}) {
    if (!Number.isSafeInteger(launchTokenTtlMs) || launchTokenTtlMs <= 0 ||
        !Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) {
      throw new TypeError('credential lifetimes must be positive integer milliseconds');
    }
    this.#launchToken = newSecret();
    this.#launchExpiresAt = now() + launchTokenTtlMs;
    this.#now = now;
    this.#sessionTtlMs = sessionTtlMs;
  }

  get token() {
    return this.#launchToken;
  }

  get sessionTtlMs() {
    return this.#sessionTtlMs;
  }

  redeem(token) {
    if (this.#launchToken === null) return null;
    if (this.#now() >= this.#launchExpiresAt) {
      this.#launchToken = null;
      return null;
    }
    if (!sameSecret(this.#launchToken, token)) return null;
    this.#launchToken = null;
    return this.#createSession();
  }

  authenticate(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const session = this.#sessions.get(sessionId);
    if (!session) return null;
    if (this.#now() >= session.expiresAt) {
      this.#sessions.delete(sessionId);
      return null;
    }
    return session;
  }

  rotate(sessionId) {
    if (!this.authenticate(sessionId)) return null;
    this.#sessions.delete(sessionId);
    return this.#createSession();
  }

  #createSession() {
    const id = newSecret();
    this.#sessions.set(id, { expiresAt: this.#now() + this.#sessionTtlMs });
    return id;
  }
}
