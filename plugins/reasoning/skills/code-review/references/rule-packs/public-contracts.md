# Public Contracts Rule Pack

Trigger: changed code alters an API, event, message, command-line interface, or stored format that another deployable, a published package, or people consume.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Correctness & Types

- **Mixed versions:** during rollout and after a rollback, old and new producers and consumers run side by side.
  - Each version reads what the other writes.
  - That includes messages already in flight and records already stored.
- **Breaking changes:** a removed or renamed field, a changed type or meaning, a new required field, or narrowed accepted values break existing consumers.
  - Search the repository for each consumer and check it against the change.

## Architecture & Specs

- **Evolve before versioning:** flag a new version, endpoint, or event type where an optional field or an added value would do.
- **Necessary surface:** every added or changed field, parameter, or event serves this PR's stated intent.
  - Once published, an unused field costs a breaking change to remove.
- **Release notes:** for a PR target, the PR description lists new environment variables, migrations, affected consumers, flags, and rollout order.
  - Report a missing item as an `FYI`.
