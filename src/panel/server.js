// Loopback-only live panel. The launch credential lives in the URL fragment
// and is exchanged once for an HttpOnly session cookie. State, timeline,
// health and previews are read-only. Writes require a session and revision.
// Review tickets bind proposals and ordinary choices to their exact payload.
// Controlled rollback also requires a plan hash and typed phrase.
// No access log is written and no credential is stored on disk.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { AgentBeatError, fail } from '../core/errors.js';
import { loadBoundLedger, bindProject } from '../core/project.js';
import { compareBranch } from '../core/compare.js';
import { assertCurrentLedger } from '../core/schema.js';
import { doctor } from '../core/store.js';
import { errorEnvelope } from '../mcp/errors.js';
import { PanelAuth } from './auth.js';
import { panelReviews } from './review.js';
import { panelDecisionApply } from './decide.js';
import { panelRevertApply, panelRevertPreview } from './preview.js';
import { panelStateFromLedger } from './state.js';
import {
  panelParticipation, panelAutoGrant, panelAutoRevoke, panelDecisionCancel, panelDecisionCreate, panelDecisionCustom, panelTask,
} from './writes.js';

const HOST = '127.0.0.1';
const SESSION_COOKIE = 'agent_beat_session';
const LOOPBACK = new Set([HOST, '::1', '::ffff:127.0.0.1']);
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
});

class PanelHttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function expectedHost(req) {
  return `${HOST}:${req.socket.localPort}`;
}

function expectedOrigin(req) {
  return `http://${expectedHost(req)}`;
}

function cookieValue(req, name) {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string' || !raw) return null;
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return null;
}

function sessionCookie(sessionId, ttlMs) {
  const seconds = Math.max(1, Math.ceil(ttlMs / 1000));
  return `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}`;
}

function escapeJsonForHtml(value) {
  return value
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function send(req, res, status, headers, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '', 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    'Content-Length': payload.length,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(payload);
}

function sendJson(req, res, status, payload, extra = {}) {
  const body = escapeJsonForHtml(JSON.stringify(payload));
  send(req, res, status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extra,
  }, body);
}

function sendError(req, res, status, code, message, extra = {}) {
  sendJson(req, res, status, { ok: false, error: { code, message } }, extra);
}

function sendCoreError(req, res, error, revision) {
  sendJson(req, res, 503, errorEnvelope(error, revision));
}

const WRITE_CONFLICT_CODES = new Set([
  'REVISION_CONFLICT', 'PLAN_CHANGED', 'REQUEST_CHANGED', 'REQUEST_EXPIRED', 'PENDING_DECISIONS',
  'ARTIFACT_DRIFT', 'ARTIFACT_REQUIRED', 'EVIDENCE_STALE', 'DEPENDENCY_CHANGED', 'DRAFT_CONFLICT',
  'GIT_CHANGED', 'GIT_CONFLICT', 'GIT_UNAVAILABLE', 'NOT_REVERSIBLE', 'CHECK_FAILED', 'OUTPUT_MISMATCH',
]);

function writeErrorStatus(code) {
  if (code === 'INVALID_INPUT') return 400;
  if (WRITE_CONFLICT_CODES.has(code)) return 409;
  return 422;
}

async function readJsonObject(req, limit = 4096) {
  const type = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!type.startsWith('application/json')) {
    throw new PanelHttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new PanelHttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PanelHttpError(400, 'BAD_REQUEST', 'Request body must be valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PanelHttpError(400, 'BAD_REQUEST', 'Request body must be a JSON object.');
  }
  return value;
}

async function readAssets() {
  const [html, js, css, composer] = await Promise.all([
    readFile(new URL('./live.html', import.meta.url)),
    readFile(new URL('./app.js', import.meta.url)),
    readFile(new URL('./app.css', import.meta.url)),
    readFile(new URL('./composer.js', import.meta.url)),
  ]);
  return new Map([
    ['/', { type: 'text/html; charset=utf-8', body: html }],
    ['/app.js', { type: 'text/javascript; charset=utf-8', body: js }],
    ['/composer.js', { type: 'text/javascript; charset=utf-8', body: composer }],
    ['/app.css', { type: 'text/css; charset=utf-8', body: css }],
  ]);
}

async function assertLoopbackAndHost(req, port) {
  if (!LOOPBACK.has(req.socket.remoteAddress)) {
    throw new PanelHttpError(403, 'FORBIDDEN', 'The panel only accepts loopback clients.');
  }
  if (req.headers.host !== `${HOST}:${port}`) {
    throw new PanelHttpError(403, 'FORBIDDEN', 'The Host header is not allowed.');
  }
}

function requireSameOrigin(req) {
  if (req.headers.origin !== expectedOrigin(req)) {
    throw new PanelHttpError(403, 'FORBIDDEN', 'The Origin header is not allowed.');
  }
}

function requireSession(req, res, auth) {
  const sessionId = cookieValue(req, SESSION_COOKIE);
  if (!sessionId) throw new PanelHttpError(401, 'AUTH_REQUIRED', 'Open the one-time link printed by the panel process.');
  if (!auth.authenticate(sessionId)) throw new PanelHttpError(401, 'SESSION_INVALID', 'The panel session is missing, expired or rotated.');
  return sessionId;
}

export async function startPanel({
  root, scopeId = 'default', launchTokenTtlMs = 10 * 60_000, sessionTtlMs = 30 * 60_000, now = Date.now,
} = {}) {
  const binding = await bindProject(root);
  const ledger = await loadBoundLedger(binding);
  assertCurrentLedger(ledger);
  if (!ledger.scopes.some(scope => scope.id === scopeId)) {
    fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  }
  const auth = new PanelAuth({ launchTokenTtlMs, sessionTtlMs, now });
  const assets = await readAssets();
  const reviews = panelReviews(binding.root, scopeId, now);

  const server = createServer((req, res) => {
    void handle(req, res);
  });

  async function handle(req, res) {
    try {
      await route(req, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof PanelHttpError) {
        sendError(req, res, error.status, error.code, error.message,
          error.code === 'METHOD_NOT_ALLOWED' ? { Allow: 'GET, HEAD, POST' } : {});
      } else if (error instanceof AgentBeatError) {
        sendJson(req, res, error.code === 'INVALID_INPUT' ? 400 : 503, errorEnvelope(error));
      } else {
        sendError(req, res, 500, 'INTERNAL_ERROR', 'The panel request failed.');
      }
    }
  }

  async function route(req, res) {
    const port = req.socket.localPort;
    await assertLoopbackAndHost(req, port);
    const pathname = req.url;
    const method = req.method;
    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/favicon.ico') {
        send(req, res, 204, {}, '');
        return;
      }
      const asset = assets.get(pathname);
      if (!asset) throw new PanelHttpError(404, 'NOT_FOUND', 'Not found.');
      send(req, res, 200, { 'Content-Type': asset.type }, asset.body);
      return;
    }
    if (method !== 'POST') {
      throw new PanelHttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    requireSameOrigin(req);
    if (pathname === '/api/session') {
      const body = await readJsonObject(req, 4096);
      if (typeof body.token !== 'string' || !body.token) {
        throw new PanelHttpError(400, 'BAD_REQUEST', 'A launch token is required.');
      }
      const sessionId = auth.redeem(body.token);
      if (!sessionId) throw new PanelHttpError(401, 'INVALID_TOKEN', 'The launch token is invalid, used or expired.');
      sendJson(req, res, 200, { ok: true }, {
        'Set-Cookie': sessionCookie(sessionId, auth.sessionTtlMs),
      });
      return;
    }
    if (pathname === '/api/session/rotate') {
      const sessionId = requireSession(req, res, auth);
      await readJsonObject(req, 1024);
      const next = auth.rotate(sessionId);
      if (!next) throw new PanelHttpError(401, 'SESSION_INVALID', 'The panel session is missing, expired or rotated.');
      sendJson(req, res, 200, { ok: true }, {
        'Set-Cookie': sessionCookie(next, auth.sessionTtlMs),
      });
      return;
    }
    if (pathname === '/api/state') {
      requireSession(req, res, auth);
      await readJsonObject(req, 1024);
      let current;
      try {
        current = await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        const state = await panelStateFromLedger(binding.root, current, { scopeId });
        sendJson(req, res, 200, { ok: true, ...state });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error, current.revision);
          return;
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/compare') {
      requireSession(req, res, auth);
      const { id, expectedRevision, route } = await readJsonObject(req, 4096);
      const ledger = await loadBoundLedger(binding);
      try {
        const comparison = await compareBranch(binding.root, ledger, { id, scopeId, expectedRevision, route });
        sendJson(req, res, 200, { ok: true, comparison });
      } catch (error) {
        if (!(error instanceof AgentBeatError)) throw error;
        sendJson(req, res, writeErrorStatus(error.code), errorEnvelope(error, ledger.revision));
      }
      return;
    }
    if (pathname === '/api/revert-preview') {
      requireSession(req, res, auth);
      const input = await readJsonObject(req, 4096);
      let current;
      try {
        current = await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        const preview = await panelRevertPreview(binding.root, input);
        sendJson(req, res, 200, { ok: true, preview });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          const status = error.code === 'INVALID_INPUT' ? 400
            : error.code === 'REVISION_CONFLICT' ? 409 : 422;
          sendJson(req, res, status, errorEnvelope(error, current.revision));
          return;
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/revert-apply') {
      requireSession(req, res, auth);
      const input = await readJsonObject(req, 4096);
      let current;
      try {
        current = await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        const result = await panelRevertApply(binding.root, input);
        sendJson(req, res, 200, { ok: true, ...result });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendJson(req, res, writeErrorStatus(error.code), errorEnvelope(error, current.revision));
          return;
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/decision-apply') {
      requireSession(req, res, auth);
      const input = await readJsonObject(req, 4096);
      let current;
      try {
        current = await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        const result = await panelDecisionApply(binding.root, input, { scopeId, expectedHash: current.integrity.ledgerHash });
        sendJson(req, res, 200, { ok: true, ...result });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendJson(req, res, writeErrorStatus(error.code), errorEnvelope(error, current.revision));
          return;
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/review' || pathname === '/api/confirm' || pathname === '/api/task' ||
        pathname === '/api/decision-create' || pathname === '/api/decision-custom' ||
        pathname === '/api/decision-cancel' || pathname === '/api/auto-grant' ||
        pathname === '/api/auto-revoke' || pathname === '/api/participation') {
      const session = requireSession(req, res, auth);
      const limits = {
        '/api/review': 65536,
        '/api/confirm': 4096,
        '/api/task': 4096,
        '/api/decision-create': 65536,
        '/api/decision-custom': 32768,
        '/api/decision-cancel': 4096,
        '/api/auto-grant': 16384,
        '/api/auto-revoke': 4096,
        '/api/participation': 4096,
      };
      const input = await readJsonObject(req, limits[pathname]);
      let current;
      try {
        current = await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        let result;
        if (pathname === '/api/review') {
          result = await reviews.preview(session, current, input);
        } else if (pathname === '/api/confirm') {
          result = await reviews.confirm(session, current, input);
        } else if (pathname === '/api/task') {
          result = await panelTask(binding.root, input, { scopeId, expectedHash: current.integrity.ledgerHash });
        } else if (pathname === '/api/participation') {
          result = await panelParticipation(binding.root, input, { scopeId, expectedHash: current.integrity.ledgerHash });
        } else if (pathname === '/api/decision-create') {
          result = await panelDecisionCreate(binding.root, input, { scopeId, expectedHash: current.integrity.ledgerHash });
        } else if (pathname === '/api/decision-custom') {
          result = await panelDecisionCustom(binding.root, input, { expectedHash: current.integrity.ledgerHash });
        } else if (pathname === '/api/decision-cancel') {
          result = await panelDecisionCancel(binding.root, input, { expectedHash: current.integrity.ledgerHash });
        } else if (pathname === '/api/auto-grant') {
          result = await panelAutoGrant(binding.root, input, { scopeId });
        } else {
          result = await panelAutoRevoke(binding.root, input, { scopeId });
        }
        sendJson(req, res, 200, { ok: true, ...result });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendJson(req, res, writeErrorStatus(error.code), errorEnvelope(error, current.revision));
          return;
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/health') {
      requireSession(req, res, auth);
      await readJsonObject(req, 1024);
      try {
        await loadBoundLedger(binding);
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendCoreError(req, res, error);
          return;
        }
        throw error;
      }
      try {
        const result = await doctor(binding.root);
        sendJson(req, res, 200, {
          ok: true,
          healthy: result.ok,
          checks: result.checks.map(({ name, ok }) => ({ name, ok })),
        });
      } catch (error) {
        if (error instanceof AgentBeatError) {
          sendJson(req, res, 422, errorEnvelope(error));
          return;
        }
        throw error;
      }
      return;
    }
    throw new PanelHttpError(404, 'NOT_FOUND', 'Not found.');
  }

  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    else socket.destroy();
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, HOST, resolve);
    });
  } catch (error) {
    await new Promise(resolve => server.close(() => resolve()));
    throw error;
  }
  const address = server.address();
  const origin = `http://${HOST}:${address.port}`;
  const launchUrl = `${origin}/#token=${auth.token}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };
  return {
    port: address.port, host: HOST, origin, launchUrl, close,
    projectName: binding.projectName, scopeId,
  };
}
