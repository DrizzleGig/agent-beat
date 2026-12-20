#!/usr/bin/env node
// Claude Code Write/Edit hook command. The PreToolUse path applies the shared
// agent-beat gate (and with --auto-prepare may prepare one single-target
// committed artifact); the PostToolUse path records or aborts the artifact
// prepared for the same session/tool-use id. It never approves decisions.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SAFE_MESSAGES } from '../src/core/messages.js';
import { reportVersion } from '../src/version.js';
import { claudePostToolUse, claudePreToolUse, reasonText, safeCode } from '../src/hosts/claude.js';

function usage() {
  process.stderr.write('usage: agent-beat-claude-hook --root <project> [--scope <scope>] '
    + '[--phase pre|post|auto] [--auto-prepare]\n');
  process.exitCode = 2;
}

let root = null;
let scopeId = 'default';
let phase = 'auto';
let autoPrepare = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--root') {
    root = args[++index] ?? null;
  } else if (arg === '--scope') {
    scopeId = args[++index] ?? null;
  } else if (arg === '--phase') {
    phase = args[++index] ?? null;
  } else if (arg === '--auto-prepare') {
    autoPrepare = true;
  } else {
    root = null;
    break;
  }
}
if (!root || !scopeId || !['auto', 'pre', 'post'].includes(phase)) {
  if (!reportVersion(args, import.meta.url)) usage();
} else {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const isPost = phase === 'post' || (phase === 'auto' && event?.hook_event_name === 'PostToolUse');
    if (isPost) {
      await claudePostToolUse(resolve(root), event, { scopeId });
    } else {
      const result = await claudePreToolUse(resolve(root), event, { scopeId, autoPrepare });
      if (result?.block) {
        process.stderr.write(`${result.reason}\n`);
        process.exitCode = 2;
      }
    }
  } catch (error) {
    // A PostToolUse observer must not turn a completed write into a failure.
    if (phase !== 'post') {
      const code = safeCode(error);
      process.stderr.write(`${reasonText(code, SAFE_MESSAGES[code])}\n`);
      process.exitCode = 2;
    }
  }
}
