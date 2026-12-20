#!/usr/bin/env node
// Codex PreToolUse hook command for apply_patch. It reads the hook event from
// stdin, checks every patch target against the shared gate, and prints an
// explicit Codex deny decision when the operation is blocked. It never
// approves decisions or prepares/records artifacts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SAFE_MESSAGES } from '../src/core/messages.js';
import { reportVersion } from '../src/version.js';
import { codexPreToolUse, reasonText, safeCode } from '../src/hosts/codex.js';

function deny(reason) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason,
    },
  })}\n`);
}

function usage() {
  process.stderr.write('usage: agent-beat-codex-hook --root <project> [--scope <scope>]\n');
  process.exitCode = 2;
}

let root = null;
let scopeId = 'default';
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--root') {
    root = args[++index] ?? null;
  } else if (arg === '--scope') {
    scopeId = args[++index] ?? null;
  } else {
    root = null;
    break;
  }
}
if (!root || !scopeId) {
  if (!reportVersion(args, import.meta.url)) usage();
} else {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const result = await codexPreToolUse(resolve(root), event, { scopeId });
    if (result?.block) deny(result.reason);
  } catch (error) {
    const code = safeCode(error);
    deny(reasonText(code, SAFE_MESSAGES[code]));
  }
}
