// Backwards-compatible adapter import; the binding logic is shared with the
// terminal panel and lives in core without any host SDK dependency.
export { bindProject, loadBoundLedger, sameProjectPath } from '../core/project.js';
