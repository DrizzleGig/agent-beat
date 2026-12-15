# Decision policy

## Proposal classification

The highest risk wins across the decision kind, any requested increase and the named file targets.

| Input | Initial risk | Action |
|---|---|---|
| Destructive action, sensitive file | Critical | Gate |
| Data, API, operations, auth, migrations, workflows or OpenAPI targets | High | Gate |
| Dependency, architecture, scope, content, other | Medium | Ask |
| Ordinary local file edit | Low | Log |
| Read or ordinary formatting | Low | Auto |

The gate evaluates declared operations only. It cannot infer intent from arbitrary source code or commands. `auto` on a read is separate from authorizing a decision.

## Pending questions and grants

A scope accepts one `proposed`, `asked` or `answered` question at a time. Further proposals return `ONE_AT_A_TIME`. The original `maxQuestionsPerTask` field is reserved for a future task-wide question budget.

Normal proposals go to manual review unless the user has granted a matching automatic choice. See [the CLI rules](../README.md#optional-automatic-decisions). Only the terminal adapter can create a grant through the package interface. The caller may revoke a grant without gaining any new privileges.

## Local gate

- Supply all file targets. Use `--tool move --paths '["old","new"]'` for a move. For a patch, strings denote writes and a structured item can be `{"action":"move","path":"old","to":"new"}` or `{"action":"delete","path":"old"}`. A single blocked target denies the entire group.
- Reads pass after path checks. Blocked internal paths, special names, parent traversal and link indirection return `UNSAFE_PATH`. Unsupported tools, including raw shell commands, return `UNSUPPORTED_TOOL`.
- A pending gate on an overlapping target blocks across scopes. With no named targets, the proposal uses `settings.protectedGlobs`. Supported syntax includes `*`, `?` and recursive `**` path segments. An incomplete custom answer returns `PENDING_STRUCTURED_CHANGES`. An ask-level proposal alone is advisory.
- Delete, move and high-risk operations require separate authorization even when there are no proposals. External actions such as deployment require irreversible-action confirmation.
- A matching high-risk file write requires preparation. A stored decision alone never authorizes a write. Pass `--operation` to `gate --tool write` with the exact prepared scope and full target group. The local verdict is advisory and does not consume an execution receipt.
- A new fork awaits manual review, including when the retired choice was automatic. An earlier grant cannot override a subsequent manual fork for the same file and fact key. Other matching proposals still use the normal eligibility checks.
- Missing, substituted or changed files block a revert. `RECOVERY_REQUIRED` and `PROJECT_QUARANTINED` block ordinary access while a revert is unresolved. See the [recovery guide](phase-1b-report.md).
- Without any tool or path, `gate` summarizes pending decisions in the selected scope. A summary cannot authorize a particular operation.

Every verdict describes the local check. Real enforcement and hook error handling depend on future host integration.
