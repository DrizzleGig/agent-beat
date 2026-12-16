// Build the read-only state served to the live local panel. One validated
// ledger snapshot drives the tree, active facts, obligations, pending
// questions, current output checks and a sanitized recent audit timeline.
// No root, snapshot bytes, receipts, tokens, actor identity or absolute paths
// leave the service.
import { compileLedgerContext } from '../core/compile.js';
import { statusFromLedger } from '../core/decisions.js';
import { fail } from '../core/errors.js';
import { decisionTreeFromLedger } from '../core/graph.js';
import { readLedger } from '../core/ledger.js';
import { SCHEMA_VERSION } from '../core/schema.js';
import { autoView, draftView } from '../core/views.js';

export async function panelStateFromLedger(root, ledger, { scopeId = 'default' } = {}) {
  if (ledger.schemaVersion !== SCHEMA_VERSION) {
    fail('MIGRATION_REQUIRED', '旧格式的 agent-beat 账本只读，请先运行 agent-beat migrate 查看升级预览');
  }
  const scope = ledger.scopes.find(item => item.id === scopeId);
  if (!scope) fail('NO_ACTIVE_SCOPE', `scope 不存在：${scopeId}`);
  const context = await compileLedgerContext(root, ledger, { scopeId });
  const tree = decisionTreeFromLedger(ledger);
  const decisions = new Map(ledger.decisions.map(decision => [decision.id, decision]));
  const nodes = tree.nodes.map(node => {
    const full = decisions.get(node.id);
    return {
      ...node,
      options: node.options.map((option, index) => {
        const detail = full?.options.find(item => item.id === option.id) ?? full?.options[index];
        return {
          ...option,
          costs: [...(detail?.costs ?? [])],
          outcomes: [...(detail?.outcomes ?? [])],
          informationGain: [...(detail?.informationGain ?? [])],
          obligations: (detail?.obligations ?? []).map(item => ({ text: item.text, due: item.due ?? null })),
          statusQuo: detail?.statusQuo === true,
          noChangeReason: detail?.noChangeReason ?? null,
        };
      }),
      draft: draftView(full?.draft),
      evidence: node.evidence.map(item => {
        const evidence = full?.evidence.find(entry => entry.id === item.id);
        return {
          id: item.id,
          uri: item.uri,
          hash: item.hash,
          kind: evidence?.kind ?? null,
          ...(evidence?.quote != null ? { quote: evidence.quote, offset: evidence.offset ?? null } : {}),
        };
      }),
    };
  });
  const status = statusFromLedger(ledger, { scopeId });
  const timeline = ledger.audit.slice(-80).reverse().map(entry => {
    const decision = decisions.get(entry.target);
    return {
      id: entry.id,
      at: entry.at,
      action: entry.action,
      decisionId: decision?.id ?? null,
      title: decision?.title ?? (entry.action === 'init' ? '项目初始化' : null),
    };
  });
  return {
    revision: ledger.revision,
    project: { name: ledger.project.name, domain: ledger.project.domain },
    scope: { id: scope.id, title: scope.title ?? null, status: scope.status },
    context: {
      facts: context.facts,
      obligations: context.obligations,
      pending: context.pending,
      outputs: context.outputs,
    },
    tree: { nodes },
    timeline,
    participation: status.participation,
    auto: autoView(status.auto),
  };
}

export async function buildPanelState(root, options = {}) {
  return panelStateFromLedger(root, await readLedger(root), options);
}
