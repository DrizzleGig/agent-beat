// Explicit operations only. Never infer the effects of arbitrary shell strings.
import { fail } from '../../core/errors.js';
import { pathKey, projectPath, projectPathSync, relativePath, sensitivePath } from '../../core/paths.js';

const readTools = new Set(['read', 'inspect', 'list', 'search']);
const localTools = new Set(['write', 'edit', 'create', 'format', 'patch', 'delete', 'move']);
const irreversible = new Set(['deploy', 'publish', 'send', 'pay', 'push', 'force-push', 'drop']);

export function pathRisk(path) {
  if (sensitivePath(path)) return 'critical';
  if (/(^|\/)(auth|migrations?|\.github\/workflows)(\/|$)|(^|\/)(openapi|swagger)\.(json|ya?ml)$/i.test(path)) return 'high';
  if (/(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml)$/i.test(path)) return 'medium';
  return 'low';
}

export function describeOperation({ tool, path, paths }) {
  if (path != null && paths != null) fail('INVALID_INPUT', 'path 与 paths 只能提供一个');
  const values = paths ?? (path == null ? [] : [path]);
  if (!Array.isArray(values) || values.length > 64) fail('INVALID_INPUT', 'paths 需要最多 64 个目标');
  const action = tool == null ? (values.length ? 'write' : 'summary') : tool;
  const targets = values.map(value => {
    if (typeof value === 'string') return { path: relativePath(value), action: action === 'patch' ? 'write' : action };
    if (action !== 'patch' || !value || !['create', 'write', 'delete', 'move'].includes(value.action)) {
      fail('INVALID_INPUT', '仅 patch 接受结构化增删改或移动目标');
    }
    if (Object.keys(value).some(k => !['action', 'path', 'to'].includes(k)) ||
        (value.action !== 'move' && value.to !== undefined)) fail('INVALID_INPUT', 'patch 目标字段非法');
    const target = { path: relativePath(value.path), action: value.action };
    if (value.action === 'move') target.to = relativePath(value.to);
    return target;
  });
  const all = targets.flatMap(t => t.to ? [t.path, t.to] : [t.path]);
  if (action === 'patch' && new Set(all.map(pathKey)).size !== all.length) {
    fail('INVALID_INPUT', '补丁不能对同一目标声明多个操作，请合并为一次更新');
  }
  if (action === 'move' && all.length !== 2) fail('INVALID_INPUT', '移动需要源路径和目标路径');
  if (tool != null && !readTools.has(action) && !localTools.has(action) && !irreversible.has(action)) {
    return { type: 'unknown', paths: all };
  }
  if (irreversible.has(action)) return { type: 'external', paths: all };
  if (readTools.has(action)) return { type: 'read', paths: all };
  if (localTools.has(action) && !all.length) fail('INVALID_INPUT', '文件操作必须提供全部目标路径');
  return {
    type: action === 'summary' ? 'summary' : 'write',
    format: action === 'format',
    destructive: targets.some(t => t.action === 'delete' || t.action === 'move'),
    creates: targets.filter(t => t.action === 'create').map(t => t.path),
    paths: all,
  };
}

function inspectTarget(operation, path, info) {
  if (!info || operation.type !== 'write') return;
  if (!info.isFile() && !operation.destructive) fail('UNSAFE_PATH', '普通写入仅支持具体文件');
  // Both patch hosts can truncate an existing file when given an Add header.
  if (operation.creates.includes(path)) operation.createConflict = true;
}

export async function inspectOperation(root, input) {
  const operation = describeOperation(input);
  for (const path of operation.paths) {
    const { info } = await projectPath(root, path);
    inspectTarget(operation, path, info);
  }
  return operation;
}

export function inspectOperationSync(root, input) {
  const operation = describeOperation(input);
  for (const path of operation.paths) {
    const { info } = projectPathSync(root, path);
    inspectTarget(operation, path, info);
  }
  return operation;
}
