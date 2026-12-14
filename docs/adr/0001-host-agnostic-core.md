# ADR-0001: Host-agnostic core, thin adapters

## Status

Accepted (Phase 0).

## Context

The target hosts (DSH, Claude Code, Codex, Gemini CLI, Doubao) have different manifests, hooks, and UI surfaces, but the decision/ledger semantics are the same.

## Decision

Implement the decision state machine, ledger, policy, gate, and transaction in a pure Node core with **no host imports**. Each host gets a thin adapter that only translates manifest/hook/question/panel protocols.

## Consequences

- The core is testable without any host.
- A bug fix in the state machine reaches every host.
- Adapters must stay thin; no business logic may leak into them.
- Host-specific UI is separate from the core and cannot be reused as-is.
