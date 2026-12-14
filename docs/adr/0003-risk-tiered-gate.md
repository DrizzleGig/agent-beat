# ADR-0003: Risk-tiered gate, not "ask everything"

## Status

Accepted (Phase 0).

## Context

The novel plugin can ask at every story-state change because those changes are sparse and high-value. General work contains many low-risk, reversible choices. Asking for all of them would make the product unusable.

## Decision

Classify each proposed decision by risk and map it to:

- `gate` (critical/high) — block downstream work until resolved;
- `ask` (medium) — surface the choice, but do not hard-block by default;
- `log` (low) — record without interrupting;
- `auto` — reserved for non-decision work.

Phase 0 implements classification and gate evaluation. Host hooks in Phase 1+ enforce the gate.

## Consequences

- The product must be explicit about what is and isn't blocked.
- The policy is configurable, but a model cannot downgrade a critical decision.
- False negatives (missing a decision) are possible; `verify` and user review are the backstop.
