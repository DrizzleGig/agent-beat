// Shared pure projections for the MCP and live-panel views. These are explicit
// field whitelists: never spread caller objects here, because draft/auto text
// is user- or model-supplied and the adapters must not leak private fields.
export const changeView = change => ({
  entity: change.entity,
  key: change.key,
  from: change.from,
  to: change.to,
  evidenceId: change.evidenceId ?? null,
});

export const draftView = draft => (draft == null ? null : {
  origin: draft.origin,
  optionId: draft.optionId ?? null,
  customText: draft.customText ?? null,
  changesOrigin: draft.changesOrigin ?? null,
  changes: (draft.changes ?? []).map(changeView),
});

export const autoView = auto => (auto == null ? null : {
  id: auto.id,
  kind: auto.kind,
  entity: auto.entity,
  key: auto.key,
  paths: [...(auto.paths ?? [])],
  expiresAt: auto.expiresAt,
  remaining: auto.remaining,
});
