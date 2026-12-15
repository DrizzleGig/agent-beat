// Runs under DSH's Electron Node (ELECTRON_RUN_AS_NODE=1): compares the shared
// agent-beat patch target parser with the installed DSH fs-patch parser.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseApplyPatch } from '../src/hosts/apply-patch.js';

if (!process.env.DSH_INSTALL_DIR) {
  process.stderr.write('DSH_INSTALL_DIR is required for the official parser comparison.\n');
  process.exit(2);
}
const requireFromDsh = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const resolved = requireFromDsh.resolve('@deepseek-ai/dsh-fs-patch');
const officialModule = await import(pathToFileURL(resolved).href);
if (typeof officialModule.parsePatch !== 'function') {
  process.stderr.write('installed @deepseek-ai/dsh-fs-patch has no parsePatch export\n');
  process.exit(2);
}

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const cases = [
  {
    name: 'add/update/move/delete targets',
    text: patch(
      '*** Add File: added.txt', '+hello',
      '*** Update File: old.txt', '@@', '-old', '+new',
      '*** Update File: moved.txt', '*** Move to: destination.txt', '@@', '-a', '+b',
      '*** Delete File: gone.txt',
    ),
  },
  {
    name: 'heredoc wrapper',
    text: ["<<'EOF'", '*** Begin Patch', '*** Add File: wrapped.txt', '+yes', '*** End Patch', 'EOF'].join('\n'),
  },
  {
    name: 'leading-space header lookalike is update hunk content',
    text: patch('*** Update File: a.txt', ' *** Add File: not-a-file.txt', '+new'),
  },
  {
    name: 'update without a hunk is invalid',
    text: patch('*** Update File: a.txt'),
  },
  {
    name: 'header-like add content',
    text: patch('*** Add File: a.txt', '+*** Add File: b.txt', '+x'),
  },
  {
    name: 'move after a hunk is invalid for official grammar',
    text: patch('*** Update File: a.txt', '@@', '-old', '+new', '*** Move to: b.txt'),
  },
  {
    name: 'not a patch',
    text: 'not a patch',
  },
];

function normalizeOfficial(operations) {
  return operations.map(operation => {
    if (operation.kind === 'add') return { action: 'create', path: operation.path };
    if (operation.kind === 'delete') return { action: 'delete', path: operation.path };
    if (operation.kind === 'update' && operation.moveTo !== undefined) {
      return { action: 'move', path: operation.path, to: operation.moveTo };
    }
    return { action: 'write', path: operation.path };
  });
}

const results = [];
for (const item of cases) {
  let official;
  try {
    official = { ok: true, operations: normalizeOfficial(officialModule.parsePatch(item.text)) };
  } catch (error) {
    official = { ok: false, error: `${error?.name}: ${error?.message}` };
  }
  const oursRaw = parseApplyPatch(item.text);
  const ours = oursRaw.ok
    ? { ok: true, operations: oursRaw.operations }
    : { ok: false, error: oursRaw.code ?? 'INVALID_INPUT' };
  const same = official.ok === ours.ok &&
    (!official.ok || JSON.stringify(official.operations) === JSON.stringify(ours.operations));
  results.push({ name: item.name, same, official, ours });
}
const ok = results.every(item => item.same);
process.stdout.write(`${JSON.stringify({ ok, results }, null, 2)}\n`);
if (!ok) process.exitCode = 1;
