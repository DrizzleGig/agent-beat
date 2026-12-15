// Local CLI capability probe for the host conversation matrix.
// It reads only --version/--help text and never starts an interactive session,
// signs in, uses credentials, or calls a model. Output is evidence, not proof
// that every interactive slash command works.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHostVersion } from './conversation-rollback.js';

export function parseClaudeCliObservations({ versionText = '', helpText = '' } = {}) {
  const version = parseHostVersion(versionText);
  const help = String(helpText);
  const forkLatest = /(?:^|\s)--fork-session(?:\s|,|$)/m.test(help);
  return {
    host: 'claude-code', surface: 'cli', version,
    observed: {
      forkLatest,
      resume: /(?:^|\s)--resume(?:\s|,|$)/m.test(help),
      forkSession: forkLatest,
      continue: /(?:^|\s)--continue(?:\s|,|$)/m.test(help),
    },
    observedModes: forkLatest ? ['fork-latest'] : [],
    notes: [
      '--help only; slash /rewind and VS Code Fork session from here are documented separately',
      'this probe does not make an interactive or model call',
    ],
  };
}

export function parseCodexCliObservations({ versionText = '', helpText = '' } = {}) {
  const version = parseHostVersion(versionText);
  const help = String(helpText);
  return {
    host: 'codex-cli', surface: 'cli', version,
    observed: {
      forkCommand: /^\s*fork\s+/m.test(help),
      resumeCommand: /^\s*resume\s+/m.test(help),
    },
    observedModes: /^\s*fork\s+/m.test(help) ? ['fork-latest'] : [],
    notes: ['--help only; no earlier-point rewind is documented in the sampled CLI reference'],
  };
}

export function parseOpenCodeCliObservations({ versionText = '', helpText = '' } = {}) {
  const version = parseHostVersion(versionText);
  const help = String(helpText);
  const fork = /(?:^|\s)--fork(?:\s|,|$)/m.test(help);
  const session = /(?:^|\s)(?:-s,\s*)?--session(?:\s|,|$)/m.test(help);
  const json = /(?:^|\s)--format(?:\s|,|$)/m.test(help) && /\bjson\b/.test(help);
  return {
    host: 'opencode', surface: 'cli', version,
    observed: { fork, session, json },
    observedModes: fork && session ? ['fork-latest'] : [],
    notes: [
      'opencode run --help only; fork helps branch the continuing session to a new one',
      'earlier-message Revert is documented as in-place, not a CLI flag verified here',
      'this probe does not make an interactive or model call',
    ],
  };
}

export function parseGeminiCliObservations({ versionText = '', helpText = '' } = {}) {
  const version = parseHostVersion(versionText);
  const help = String(helpText);
  const observed = {
    resume: /(?:^|\s)--resume(?:\s|,|$)/m.test(help),
    sessionFile: /(?:^|\s)--session-file(?:\s|,|$)/m.test(help),
    sessionId: /(?:^|\s)--session-id(?:\s|,|$)/m.test(help),
    listSessions: /(?:^|\s)--list-sessions(?:\s|,|$)/m.test(help),
    fork: /(?:^|\s)--fork(?:\s|,|$)/m.test(help),
    rewind: /(?:^|\s)--rewind(?:\s|,|$)/m.test(help),
  };
  return {
    host: 'gemini-cli', surface: 'cli', version, observed,
    observedModes: observed.fork ? ['fork-latest'] : [],
    notes: [
      '--help only; /rewind/checkpointing are interactive commands',
      'sampled CLI exposes resume/session-file/session-id/list-sessions but no fork or rewind flag',
      'this probe does not make a model call',
    ],
  };
}

function runText(command, args, { cwd, env } = {}) {
  const useShell = process.platform === 'win32' && !/\.[A-Za-z0-9]+$/.test(command);
  const result = spawnSync(command, args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 30000, windowsHide: true,
    shell: useShell, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message) : null,
  };
}

export function probeLocalConversationHosts({ cwd = process.cwd(), env = process.env } = {}) {
  const probes = [];
  const unavailable = [];
  try {
    const claudeBin = env.CLAUDE_BIN || 'claude';
    const version = runText(claudeBin, ['--version'], { cwd, env });
    const help = runText(claudeBin, ['--help'], { cwd, env });
    if (version.status === 0 && help.status === 0) {
      probes.push(parseClaudeCliObservations({ versionText: version.stdout, helpText: help.stdout }));
    } else {
      unavailable.push({ host: 'claude-code', reason: 'CLI_PROBE_FAILED', stderr: version.stderr.slice(-200) });
    }
  } catch (error) {
    unavailable.push({ host: 'claude-code', reason: String(error?.message ?? error) });
  }
  try {
    const codexEnv = env.CODEX_BIN;
    if (codexEnv && existsSync(codexEnv)) {
      const version = codexEnv.endsWith('.js')
        ? runText(process.execPath, [codexEnv, '--version'], { cwd, env })
        : runText(codexEnv, ['--version'], { cwd, env });
      const help = codexEnv.endsWith('.js')
        ? runText(process.execPath, [codexEnv, '--help'], { cwd, env })
        : runText(codexEnv, ['--help'], { cwd, env });
      if (version.status === 0 && help.status === 0) {
        probes.push(parseCodexCliObservations({ versionText: version.stdout, helpText: help.stdout }));
      } else {
        unavailable.push({ host: 'codex-cli', reason: 'CLI_PROBE_FAILED' });
      }
    } else {
      unavailable.push({ host: 'codex-cli', reason: 'CODEX_BIN_NOT_SET (supply the local CLI path)' });
    }
  } catch (error) {
    unavailable.push({ host: 'codex-cli', reason: String(error?.message ?? error) });
  }
  try {
    const opencodeBin = env.OPENCODE_BIN || 'opencode';
    const version = runText(opencodeBin, ['--version'], { cwd, env });
    const help = runText(opencodeBin, ['run', '--help'], { cwd, env });
    if (version.status === 0 && help.status === 0) {
      probes.push(parseOpenCodeCliObservations({
        versionText: version.stdout || version.stderr,
        helpText: help.stdout || help.stderr,
      }));
    } else {
      unavailable.push({ host: 'opencode', reason: 'CLI_PROBE_FAILED' });
    }
  } catch (error) {
    unavailable.push({ host: 'opencode', reason: String(error?.message ?? error) });
  }
  try {
    const geminiEnv = env.GEMINI_BIN;
    if (geminiEnv && existsSync(geminiEnv)) {
      const isJs = /\.[cm]?js$/i.test(geminiEnv);
      const version = isJs
        ? runText(process.execPath, [geminiEnv, '--version'], { cwd, env })
        : runText(geminiEnv, ['--version'], { cwd, env });
      const help = isJs
        ? runText(process.execPath, [geminiEnv, '--help'], { cwd, env })
        : runText(geminiEnv, ['--help'], { cwd, env });
      if (version.status === 0 && help.status === 0) {
        probes.push(parseGeminiCliObservations({
          versionText: version.stdout || version.stderr,
          helpText: help.stdout || help.stderr,
        }));
      } else {
        unavailable.push({ host: 'gemini-cli', reason: 'CLI_PROBE_FAILED' });
      }
    } else {
      unavailable.push({ host: 'gemini-cli', reason: 'GEMINI_BIN_NOT_SET (supply the local CLI entry path)' });
    }
  } catch (error) {
    unavailable.push({ host: 'gemini-cli', reason: String(error?.message ?? error) });
  }
  try {
    const dshDir = env.DSH_INSTALL_DIR;
    const pkg = dshDir ? JSON.parse(readFileSync(join(dshDir, 'package.json'), 'utf8')) : null;
    if (pkg) probes.push({
      host: 'dsh', surface: null, version: parseHostVersion(String(pkg.version ?? pkg.name)),
      observed: { packageVersion: pkg.version ?? null },
      observedModes: ['fork-at-anchor'],
      notes: ['version read from the installed DSH package; plugin API is exercised by verify-dsh-*'],
    });
    else unavailable.push({ host: 'dsh', reason: 'DSH_INSTALL_DIR_NOT_SET' });
  } catch (error) {
    unavailable.push({ host: 'dsh', reason: String(error?.message ?? error) });
  }
  return { ok: true, probes, unavailable };
}
