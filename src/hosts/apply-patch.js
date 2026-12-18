// Shared parser for the Codex-style apply_patch text used by host adapters.
// It follows DSH 0.3's grammar for the parts that determine targets: optional
// literal heredoc wrapper, Begin/End markers, ordered operations, header
// placement and the Move-to line, hunk-state constraints. Keep the matching
// hunk bodies with these headers so observation cannot parse a different path.
const BEGIN = '*** Begin Patch';
const END = '*** End Patch';
const EOF_MARK = '*** End of File';
const ADD_FILE = '*** Add File: ';
const UPDATE_FILE = '*** Update File: ';
const DELETE_FILE = '*** Delete File: ';
const MOVE_TO = '*** Move to: ';

function invalid() {
  return { ok: false, code: 'INVALID_INPUT', paths: [], operations: [] };
}

function trimEnd(value) {
  return value.trimEnd();
}

/**
 * Parse a patch into unique paths and structured gate operations.
 * Operations use the gate's action vocabulary: create/write/delete/move.
 * @param {unknown} patch
 * @returns {{ok:boolean,code:string|null,paths:string[],operations:object[],bodies?:object[]}}
 */
export function parseApplyPatch(patch) {
  if (typeof patch !== 'string') return invalid();
  const text = patch.trim();
  if (!text) return invalid();
  let lines = text.split(/\r?\n/);
  if (lines.length >= 4 && ['<<EOF', "<<'EOF'", '<<"EOF"'].includes(lines[0]) &&
      lines[lines.length - 1].endsWith('EOF')) {
    lines = lines.slice(1, -1);
  }
  if (lines.length < 2 || lines[0].trim() !== BEGIN || lines[lines.length - 1].trim() !== END) {
    return invalid();
  }

  const operations = [];
  let ended = false;

  const ensureUpdate = () => {
    const operation = operations.at(-1);
    if (operation?.kind !== 'update') return true;
    return operation.hunks.length > 0 && operation.hunks.every(hunk => hunk.hasContent);
  };

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    const isLast = index === lines.length - 1;
    const operation = operations.at(-1);
    const header = operation?.kind === 'update' && !isLast ? trimEnd(line) : line.trim();
    if (ended) {
      if (!isLast && line.trim() !== '') return invalid();
      continue;
    }
    if (header === END) {
      if (!ensureUpdate()) return invalid();
      ended = true;
      continue;
    }
    if (header.startsWith(ADD_FILE)) {
      if (!ensureUpdate()) return invalid();
      const path = header.slice(ADD_FILE.length);
      if (!path.trim() || path.includes('\0')) return invalid();
      operations.push({ kind: 'add', path, added: [] });
      continue;
    }
    if (header.startsWith(UPDATE_FILE)) {
      if (!ensureUpdate()) return invalid();
      const path = header.slice(UPDATE_FILE.length);
      if (!path.trim() || path.includes('\0')) return invalid();
      operations.push({ kind: 'update', path, hunks: [], moveTo: null });
      continue;
    }
    if (header.startsWith(DELETE_FILE)) {
      if (!ensureUpdate()) return invalid();
      const path = header.slice(DELETE_FILE.length);
      if (!path.trim() || path.includes('\0')) return invalid();
      operations.push({ kind: 'delete', path });
      continue;
    }

    if (operation?.kind === 'add') {
      if (line.startsWith('+')) {
        operation.added.push(line.slice(1));
        continue;
      }
      return invalid();
    }
    if (operation?.kind === 'update') {
      const updateText = trimEnd(line);
      if (operation.hunks.length === 0 && operation.moveTo === null && updateText.startsWith(MOVE_TO)) {
        const path = updateText.slice(MOVE_TO.length);
        if (!path.trim() || path.includes('\0')) return invalid();
        operation.moveTo = path;
        continue;
      }
      if (updateText === '@@' || updateText.startsWith('@@ ')) {
        const previous = operation.hunks.at(-1);
        if (previous && !previous.hasContent) return invalid();
        operation.hunks.push({ hasContent: false, anchor: updateText.slice(3), before: [], after: [] });
        continue;
      }
      if (updateText === EOF_MARK) {
        const previous = operation.hunks.at(-1);
        if (previous && !previous.hasContent) return invalid();
        if (previous) previous.eof = true;
        continue;
      }
      const prefix = line[0];
      if (line !== '' && prefix !== ' ' && prefix !== '+' && prefix !== '-') return invalid();
      const previous = operation.hunks.at(-1);
      const hunk = previous ?? { hasContent: false, before: [], after: [] };
      if (!previous) operation.hunks.push(hunk);
      if (prefix !== '+') hunk.before.push(line.slice(1));
      if (prefix !== '-') hunk.after.push(line.slice(1));
      hunk.hasContent = true;
      continue;
    }
    // Delete operations and anything outside an operation reject stray body lines.
    return invalid();
  }
  if (!ended || !ensureUpdate()) return invalid();

  const paths = [];
  const structured = [];
  const seen = new Set();
  const addPath = (value) => {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return false;
    if (!seen.has(value)) {
      seen.add(value);
      paths.push(value);
    }
    return true;
  };
  for (const operation of operations) {
    if (operation.kind === 'update') {
      if (!addPath(operation.path)) return invalid();
      if (operation.moveTo !== null) {
        if (!addPath(operation.moveTo)) return invalid();
        structured.push({ action: 'move', path: operation.path, to: operation.moveTo });
      } else {
        structured.push({ action: 'write', path: operation.path });
      }
    } else if (operation.kind === 'add') {
      if (!addPath(operation.path)) return invalid();
      structured.push({ action: 'create', path: operation.path });
    } else {
      if (!addPath(operation.path)) return invalid();
      structured.push({ action: 'delete', path: operation.path });
    }
  }
  if (!paths.length) return invalid();
  return { ok: true, code: null, paths, operations: structured, bodies: operations };
}

/**
 * Backward-compatible target-only view used by the Codex adapter.
 * @param {unknown} patch
 */
export function parseApplyPatchTargets(patch) {
  const parsed = parseApplyPatch(patch);
  return parsed.ok
    ? { ok: true, code: null, paths: parsed.paths }
    : { ok: false, code: 'INVALID_INPUT', paths: [] };
}
