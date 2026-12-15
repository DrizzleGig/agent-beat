// Package root: the core API stays available for Node consumers, while the DSH
// loader resolves the package by its real name so the Client manifest and the
// right-sidebar workbench belong to the same bundle entry.
export * from './core/index.js';
export { apply, inject } from './hosts/dsh/index.js';
