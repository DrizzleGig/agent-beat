// Host-neutral conversation rollback contract and deterministic simulator.
//
// A host adapter declares which conversation rollback operations it can do:
//   - fork-at-anchor:     new conversation from a message boundary; original intact
//   - rewind-at-anchor:   rewrite the current conversation to an earlier boundary
//   - fork-latest:        copy the current end of a conversation (not an old point)
//   - continue-brief:     universal fallback; open a new conversation with a brief
//
// This module models the *expected* host behaviour. It never calls a real host
// API. DSH's production adapter is separate (src/hosts/dsh/branch-action.js);
// the other profiles are documented capabilities awaiting real-host pilots.
import { fail } from '../core/errors.js';

export const CONVERSATION_ROLLBACK_MODES = Object.freeze({
  FORK_AT_ANCHOR: 'fork-at-anchor',
  REWIND_AT_ANCHOR: 'rewind-at-anchor',
  FORK_LATEST: 'fork-latest',
  CONTINUE_BRIEF: 'continue-brief',
});

const M = CONVERSATION_ROLLBACK_MODES;
const MODES = new Set(Object.values(M));

export const CONVERSATION_HOSTS = Object.freeze([
  Object.freeze({
    id: 'dsh', name: 'DeepSeek Harness', supports: Object.freeze([M.FORK_AT_ANCHOR]),
    surfaces: Object.freeze({
      desktop: Object.freeze([M.FORK_AT_ANCHOR]),
      web: Object.freeze([M.FORK_AT_ANCHOR]),
      headless: Object.freeze([]),
    }),
    maturity: 'implemented-isolated',
    note: 'sessionController.fork at a tool/call eventSeq; original session retained',
  }),
  Object.freeze({
    id: 'claude-code', name: 'Claude Code',
    supports: Object.freeze([M.FORK_AT_ANCHOR, M.REWIND_AT_ANCHOR, M.FORK_LATEST]),
    surfaces: Object.freeze({
      cli: Object.freeze([M.REWIND_AT_ANCHOR, M.FORK_LATEST]),
      vscode: Object.freeze([M.FORK_AT_ANCHOR, M.REWIND_AT_ANCHOR]),
    }),
    maturity: 'documented',
    note: '/rewind menu (conversation and/or code) and VS Code per-message fork; /branch and --fork-session copy to a new session',
  }),
  Object.freeze({
    id: 'codex-cli', name: 'OpenAI Codex CLI', supports: Object.freeze([M.FORK_LATEST]),
    surfaces: Object.freeze({ cli: Object.freeze([M.FORK_LATEST]) }),
    maturity: 'documented',
    note: '/fork and codex fork copy the current/saved session; no documented earlier-point rewind',
  }),
  Object.freeze({
    id: 'gemini-cli', name: 'Gemini CLI', supports: Object.freeze([M.REWIND_AT_ANCHOR]),
    surfaces: Object.freeze({ cli: Object.freeze([M.REWIND_AT_ANCHOR]) }),
    maturity: 'documented',
    note: '/rewind can revert conversation and/or code in place; docs say Gemini CLI was replaced by Antigravity CLI',
  }),
  Object.freeze({
    id: 'antigravity', name: 'Google Antigravity',
    supports: Object.freeze([M.FORK_AT_ANCHOR, M.REWIND_AT_ANCHOR, M.FORK_LATEST]),
    surfaces: Object.freeze({
      app: Object.freeze([M.FORK_AT_ANCHOR]),
      cli: Object.freeze([M.REWIND_AT_ANCHOR, M.FORK_LATEST]),
    }),
    maturity: 'documented',
    note: 'App forks from a completed turn; CLI /fork is latest-only and /rewind is in place',
  }),
  Object.freeze({
    id: 'kiro', name: 'Kiro', supports: Object.freeze([M.FORK_AT_ANCHOR]),
    surfaces: Object.freeze({
      ide: Object.freeze([M.FORK_AT_ANCHOR]),
      cli: Object.freeze([M.FORK_AT_ANCHOR]),
    }),
    versionGates: Object.freeze({
      ide: Object.freeze({ [M.FORK_AT_ANCHOR]: '1.4.215' }),
    }),
    maturity: 'documented',
    note: 'Fork conversation from an earlier turn (IDE) or /rewind (CLI); checkpoints restore files',
  }),
  Object.freeze({
    id: 'opencode', name: 'OpenCode', supports: Object.freeze([M.REWIND_AT_ANCHOR, M.FORK_LATEST]),
    surfaces: Object.freeze({ cli: Object.freeze([M.REWIND_AT_ANCHOR, M.FORK_LATEST]) }),
    maturity: 'documented',
    note: '/undo and earlier-message Revert restore conversation (and snapshotted files) in place; CLI 1.19.6 run --fork/--session was isolated/mock verified as fork-latest',
  }),
  Object.freeze({
    id: 'cline', name: 'Cline', supports: Object.freeze([M.REWIND_AT_ANCHOR]),
    maturity: 'documented',
    note: 'Restore Task Only / Restore Files & Task delete later messages in place',
  }),
  Object.freeze({
    id: 'roo-code', name: 'Roo Code', supports: Object.freeze([M.REWIND_AT_ANCHOR]),
    maturity: 'documented',
    note: 'Restore Files & Task reverts files and removes later messages in place',
  }),
  Object.freeze({
    id: 'cursor', name: 'Cursor', supports: Object.freeze([]), maturity: 'documented-files-only',
    note: 'checkpoints restore files only and do not remove conversation messages',
  }),
  Object.freeze({
    id: 'windsurf', name: 'Windsurf Cascade', supports: Object.freeze([]),
    maturity: 'documented-legacy-files-only',
    note: 'legacy Cascade revert restores code at a step; no conversation rewind; JetBrains plugin deprecated',
  }),
  Object.freeze({
    id: 'github-copilot', name: 'GitHub Copilot', supports: Object.freeze([]),
    maturity: 'documented-surface-dependent',
    note: 'checkpoint may mean compaction summary, file restore point or fork point depending on client/surface',
  }),
  Object.freeze({
    id: 'continue', name: 'Continue', supports: Object.freeze([]), maturity: 'docs-not-found',
    note: 'no checkpoint/fork operation found in sampled official chat documentation',
  }),
  Object.freeze({
    id: 'aider', name: 'Aider', supports: Object.freeze([]), maturity: 'documented-no-conversation-rewind',
    note: '/undo undoes the last aider git commit; /reset clears the chat; no point-in-time conversation branch',
  }),
  Object.freeze({
    id: 'doubao', name: '豆包', supports: Object.freeze([]), maturity: 'docs-not-found',
    note: 'no public conversation fork/checkpoint API found in sampled official sources',
  }),
]);

const HOSTS_BY_ID = new Map(CONVERSATION_HOSTS.map(host => [host.id, host]));

export function listConversationHosts() {
  return CONVERSATION_HOSTS.map(host => ({
    ...host,
    supports: [...host.supports],
  }));
}

export function getConversationHost(id) {
  const host = HOSTS_BY_ID.get(id);
  if (!host) {
    fail('UNSUPPORTED_CONVERSATION_HOST', `对话回退矩阵中没有宿主：${String(id)}`);
  }
  return host;
}

/**
 * Resolve capabilities for an explicit UI/CLI surface. Omitting `surface`
 * returns the union declared by the host. An explicitly named unknown surface
 * fails closed for hosts with a surface map; hosts without one use their
 * host-level supports with scope `host-default`.
 */
export function parseHostVersion(text) {
  if (typeof text !== 'string') return null;
  const match = /v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?/.exec(text.trim());
  return match ? match[0].replace(/^v/i, '') : null;
}

export function compareHostVersions(left, right) {
  const a = parseHostVersion(String(left));
  const b = parseHostVersion(String(right));
  if (!a || !b) fail('INVALID_INPUT', '需要可比较的宿主版本号');
  const pa = a.match(/^(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
  const pb = b.match(/^(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

function resolveRequestedHostVersion(hostId, { surface = null, hostVersion = null, hostProbe = null } = {}) {
  if (hostVersion !== null && hostVersion !== undefined) {
    const parsed = parseHostVersion(String(hostVersion));
    if (!parsed) fail('INVALID_INPUT', 'hostVersion 不是可解析的版本号');
    return { hostVersion: parsed, hostVersionSource: 'hostVersion' };
  }
  if (hostProbe === null || hostProbe === undefined) {
    return { hostVersion: null, hostVersionSource: null };
  }
  if (!hostProbe || typeof hostProbe !== 'object' || Array.isArray(hostProbe) || hostProbe.host !== hostId) {
    fail('INVALID_INPUT', 'hostProbe.host 与规划宿主不一致');
  }
  const probeSurface = hostProbe.surface ?? null;
  if (probeSurface !== null && surface !== null && probeSurface !== surface) {
    fail('INVALID_INPUT', 'hostProbe.surface 与规划 surface 不一致');
  }
  if (hostProbe.version === null || hostProbe.version === undefined) {
    return { hostVersion: null, hostVersionSource: 'hostProbe' };
  }
  const parsed = parseHostVersion(String(hostProbe.version));
  if (!parsed) fail('INVALID_INPUT', 'hostProbe.version 不是可解析的版本号');
  return { hostVersion: parsed, hostVersionSource: 'hostProbe' };
}

export function getConversationSurfaceSupport(hostId, {
  surface = null, hostVersion = null, hostProbe = null,
} = {}) {
  const host = getConversationHost(hostId);
  let result;
  if (surface === null || surface === undefined) {
    result = { host: hostId, surface: null, scope: 'union', supports: [...host.supports] };
  } else {
    if (typeof surface !== 'string' || !surface) fail('INVALID_INPUT', 'surface 必须是非空字符串');
    if (host.surfaces) {
      if (!Object.hasOwn(host.surfaces, surface)) {
        fail('UNSUPPORTED_CONVERSATION_SURFACE', `${host.name} 没有登记 surface：${surface}`);
      }
      result = { host: hostId, surface, scope: 'surface', supports: [...host.surfaces[surface]] };
    } else {
      result = { host: hostId, surface, scope: 'host-default', supports: [...host.supports] };
    }
  }
  const gates = surface === null ? null : host.versionGates?.[surface];
  const versionWarnings = [];
  const { hostVersion: parsedVersion, hostVersionSource } =
    resolveRequestedHostVersion(hostId, { surface, hostVersion, hostProbe });
  if (gates && parsedVersion) {
    for (const [mode, required] of Object.entries(gates)) {
      if (result.supports.includes(mode) && compareHostVersions(parsedVersion, required) < 0) {
        result.supports = result.supports.filter(item => item !== mode);
        versionWarnings.push({ code: 'HOST_VERSION_BELOW_MINIMUM', mode, required, actual: parsedVersion });
      }
    }
  }
  // Validate/normalize hostVersion for every host, not only gated ones.
  result.hostVersion = parsedVersion;
  result.hostVersionSource = hostVersionSource;
  result.versionWarnings = versionWarnings;
  return result;
}

function messageIndex(session, messageId) {
  if (!session || typeof session !== 'object') fail('INVALID_INPUT', '需要会话对象');
  if (!Array.isArray(session.messages)) fail('INVALID_INPUT', '会话必须包含 messages 数组');
  if (typeof messageId !== 'string' || !messageId) fail('INVALID_INPUT', '需要 atMessageId');
  const index = session.messages.findIndex(message => message?.id === messageId);
  if (index < 0) fail('CONVERSATION_BOUNDARY_NOT_FOUND', '会话中不存在该消息边界');
  if (session.messages.some((message, i) => i !== index && message?.id === messageId)) {
    fail('CONVERSATION_BOUNDARY_AMBIGUOUS', '会话中存在多个相同的消息编号');
  }
  return index;
}

function assertHost(session, hostId) {
  if (session.host !== undefined && session.host !== hostId) {
    fail('CONVERSATION_HOST_MISMATCH', `会话属于 ${session.host}，不是 ${hostId}`);
  }
}

/**
 * Pure, read-only decision: which conversation rollback mode will be used?
 * `auto` prefers a non-destructive fork, then an in-place rewind, then the
 * universal new-conversation brief. The simulator does not mutate `session`.
 */
export function planConversationRollback(hostId, {
  session, atMessageId, strategy = 'auto', surface = null, hostVersion = null, hostProbe = null,
} = {}) {
  const host = getConversationHost(hostId);
  const surfaceSupport = getConversationSurfaceSupport(hostId, { surface, hostVersion, hostProbe });
  const supports = surfaceSupport.supports;
  assertHost(session, hostId);
  const index = messageIndex(session, atMessageId);
  if (!MODES.has(strategy) && strategy !== 'auto') {
    fail('INVALID_INPUT', `未知对话回退策略：${strategy}`);
  }
  let mode = null;
  let fallbackReason = null;
  if (strategy === 'auto') {
    if (supports.includes(M.FORK_AT_ANCHOR)) mode = M.FORK_AT_ANCHOR;
    else if (supports.includes(M.REWIND_AT_ANCHOR)) mode = M.REWIND_AT_ANCHOR;
    else {
      mode = M.CONTINUE_BRIEF;
      fallbackReason = supports.includes(M.FORK_LATEST)
        ? 'HOST_FORK_IS_LATEST_ONLY'
        : 'HOST_HAS_NO_ANCHORED_CONVERSATION_ROLLBACK';
    }
  } else if (strategy === M.CONTINUE_BRIEF) {
    mode = M.CONTINUE_BRIEF;
  } else if (!supports.includes(strategy)) {
    return {
      ok: false,
      host: hostId,
      hostName: host.name,
      surface: surfaceSupport.surface,
      capabilityScope: surfaceSupport.scope,
      hostVersion: surfaceSupport.hostVersion,
      hostVersionSource: surfaceSupport.hostVersionSource,
      versionWarnings: [...surfaceSupport.versionWarnings],
      requested: strategy,
      supported: false,
      code: 'CONVERSATION_MODE_UNSUPPORTED',
      message: `${host.name} 没有声明 ${strategy} 对话回退能力`,
      boundary: { messageId: atMessageId, messageIndex: index, keepMessages: index + 1 },
    };
  } else if (strategy === M.FORK_LATEST && index !== session.messages.length - 1) {
    return {
      ok: false,
      host: hostId,
      hostName: host.name,
      surface: surfaceSupport.surface,
      capabilityScope: surfaceSupport.scope,
      hostVersion: surfaceSupport.hostVersion,
      hostVersionSource: surfaceSupport.hostVersionSource,
      versionWarnings: [...surfaceSupport.versionWarnings],
      requested: strategy,
      supported: false,
      code: 'CONVERSATION_FORK_LATEST_ONLY',
      message: `${host.name} 只能从会话末尾 fork，不能回到指定历史位置`,
      boundary: { messageId: atMessageId, messageIndex: index, keepMessages: index + 1 },
    };
  } else {
    mode = strategy;
  }
  const boundary = {
    messageId: atMessageId,
    messageIndex: index,
    keepMessages: index + 1,
    totalMessages: session.messages.length,
  };
  return {
    ok: true,
    host: hostId,
    hostName: host.name,
    surface: surfaceSupport.surface,
    capabilityScope: surfaceSupport.scope,
    hostVersion: surfaceSupport.hostVersion,
    hostVersionSource: surfaceSupport.hostVersionSource,
    versionWarnings: [...surfaceSupport.versionWarnings],
    requested: strategy,
    mode,
    supported: true,
    fallback: mode === M.CONTINUE_BRIEF && strategy === 'auto',
    fallbackReason,
    originalPreserved: mode !== M.REWIND_AT_ANCHOR,
    requiresNewConversation: mode !== M.REWIND_AT_ANCHOR,
    boundary,
    warnings: [
      ...surfaceSupport.versionWarnings.map(item => item.code),
      ...(mode === M.CONTINUE_BRIEF && strategy === 'auto'
        ? [fallbackReason, 'NEW_CONVERSATION_WITH_BRIEF'] : []),
    ],
  };
}

function copyMessages(messages, count) {
  return messages.slice(0, count).map(message => ({ ...message }));
}

function copySession(session, messages, suffix) {
  return {
    ...session,
    id: `${session.id}${suffix}`,
    parentSessionId: session.id,
    messages,
  };
}

/**
 * Apply the protocol's simulated effect and return a result. No host process
 * is started and the input `session` is never mutated. `continue-brief`
 * requires a `brief` (callers can pass core.resumeContext's portable object).
 */
export function simulateConversationRollback(hostId, {
  session, atMessageId, strategy = 'auto', brief = null, surface = null, hostVersion = null,
  hostProbe = null,
} = {}) {
  const plan = planConversationRollback(hostId, {
    session, atMessageId, strategy, surface, hostVersion, hostProbe,
  });
  if (!plan.ok) return { ...plan, applied: false };
  if (plan.mode === M.CONTINUE_BRIEF && brief == null) {
    fail('INVALID_INPUT', 'continue-brief 需要一个可移植的续做 brief');
  }
  const index = plan.boundary.messageIndex;
  if (plan.mode === M.FORK_AT_ANCHOR) {
    const child = copySession(session, copyMessages(session.messages, index + 1), '~fork');
    return {
      ...plan, applied: true, originalUnchanged: true, resultSession: child,
      childSessionId: child.id, inheritedMessages: child.messages.length,
    };
  }
  if (plan.mode === M.FORK_LATEST) {
    const child = copySession(session, copyMessages(session.messages, session.messages.length), '~fork');
    return {
      ...plan, applied: true, originalUnchanged: true, resultSession: child,
      childSessionId: child.id, inheritedMessages: child.messages.length,
    };
  }
  if (plan.mode === M.REWIND_AT_ANCHOR) {
    const rewound = {
      ...session,
      id: session.id,
      messages: copyMessages(session.messages, index + 1),
      rewoundAtMessageId: atMessageId,
    };
    return {
      ...plan, applied: true, originalUnchanged: false, resultSession: rewound,
      inheritedMessages: rewound.messages.length,
    };
  }
  const text = typeof brief === 'string' ? brief : JSON.stringify(brief);
  const next = {
    ...session,
    id: `${session.id}~brief`,
    parentSessionId: session.id,
    messages: [{ id: 'continuation-brief', role: 'system', kind: 'continuation-brief', text }],
    continuationBrief: brief,
  };
  return {
    ...plan, applied: true, originalUnchanged: true, resultSession: next,
    inheritedMessages: 0, continuationBrief: brief,
  };
}
