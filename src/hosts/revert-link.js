// A host journal is a recovery hint. The ledger owns the file transaction.
export function committedRevert(ledger, record) {
  const original = ledger.decisions.find(d => d.id === record.decisionId);
  const fork = ledger.decisions.find(d => d.id === record.forkDecisionId);
  if (!original || !fork || original.status !== 'superseded' ||
      fork.forkedFrom !== original.id || fork.scopeId !== original.scopeId) return null;
  return ledger.transactions.find(tx => tx.action === 'revert' && tx.status === 'committed' &&
    tx.id === original.revertedBy && tx.forkId === fork.id && tx.planHash === record.planHash &&
    tx.decisionIds.at(-1) === original.id && tx.revision === record.baseRevision + 1 &&
    (record.revision == null || tx.revision === record.revision) &&
    (record.transactionId == null || tx.id === record.transactionId)) ?? null;
}

export function activeRevert(ledger, record) {
  const fork = ledger.decisions.find(d => d.id === record.forkDecisionId);
  return fork && !['cancelled', 'superseded'].includes(fork.status) ? committedRevert(ledger, record) : null;
}
