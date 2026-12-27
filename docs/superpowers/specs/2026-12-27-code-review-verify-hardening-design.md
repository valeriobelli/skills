# Code-review `verify=` hardening

## Context

PR #18 (`code-review-verify`) now describes `verify=` as a checks-only workflow: it applies review fixes in a scratch worktree, runs the approved checks, and exports a patch. Passing checks is not presented as proof that a fix is complete or that a test proves the fix.

The PR advanced to `0c0a37f` after the earlier review at `2ac43f9`. The newer commit removes fail-to-pass and `--except`, and resets the worktree before each apply. Therefore the old findings about fail-to-pass test removal and an unknown `--except` are superseded; the reset behavior has a regression test. Keep the checks-only direction. Do not reintroduce fix-completeness claims or `--except`.

## Goals

- Close the still-applicable Critical findings and Nits from the review against `0c0a37f`.
- Keep untrusted paths, manifests, Git state, and patch destinations inside the intended boundaries.
- Make the checks-only workflow's command scope, consent, dependency behavior, and cleanup explicit.
- Keep each behavioral change with the tests and documentation needed to maintain it.
- Push regular commits to `origin/code-review-verify`; do not force-push.

## Non-goals

- Restore fail-to-pass verification or claim that passing checks proves a fix complete.
- Add deletion or rename operations to the fix edit format in this change. Preserve the FYI that those operations remain unsupported.
- Post review findings to GitHub or submit a review.

## Design

### 1. Helper safety (`verify.mjs` and `verify.test.mjs`)

- Normalize validated worktree-relative paths once. Reject absolute, empty, traversal, reserved, and ambiguous paths; reject symlink components, including dangling links, and unsafe patch destinations.
- Keep the latest reset-before-apply behavior. Preflight file/directory conflicts and make a failed materialization fatal so no subsequent check or patch can be reported from a partial tree.
- Sanitize Git subprocess environment and disable filesystem-monitor behavior so caller Git variables cannot redirect repository or index operations.
- Generate a patch from only the final intended files using an isolated index and literal pathspecs. Do not stage unrelated worktree output. Preserve ignored intended files explicitly or fail with a diagnostic.
- Publish only non-empty patches to a validated `code-review` directory, without following an existing symlink; report empty output distinctly and preserve any previous patch if publication fails.
- Route CLI, Git, and file failures through the documented exit contract.

### 2. Workflow and Eval 7 (`SKILL.md`, `references/verifier.md`, `evals/evals.json`, `evals/README.md`)

- Store the fixes manifest in a private temporary directory outside the checkout and pass it explicitly to the helper. Clean it up on all exit paths.
- Define safe `{files}` expansion and baseline scope, including new files, empty lists, filenames with shell metacharacters, and changed scopes after revisions.
- Skip verification for uncommitted targets. Require explicit approval for third-party or unresolved local provenance. Resolve the OpenCode typed-command versus base-declared-command approval conflict and fail closed when approval is unavailable.
- Prevent automatic dependency installation. Do not use writable symlinks to the original dependency tree; use an isolated copy when feasible, otherwise report checks as not run.
- Check cleanup of every temporary worktree and manifest directory. Align the Eval 7 prompt and expectations with checks-only semantics.

### 3. Fixture type safety (`booking-pr` fixture)

- Remove only `vitest/globals` from the fixture's TypeScript `types`; retain the jest-dom types and explicit Vitest imports.
- Confirm that fixture typechecking rejects unimported Vitest globals while existing imported tests and matcher types still pass.

## Commit and validation plan

After the design-spec commit, make three implementation commits in this order:

1. Helper path/apply/patch safety and its unit tests.
2. Workflow, approval, dependency, cleanup, and Eval 7 changes.
3. Fixture TypeScript global-types correction and its check.

Run focused tests during each change. Run `make validate` on the combined final tree before the implementation commits. Push the three implementation commits to `origin/code-review-verify` with a regular push after validation. If validation or the push fails, report the exact failure and do not force-push.

## Acceptance checks

- Existing `verify.test.mjs` and `sizing.test.mjs` pass, including regressions for every changed helper behavior.
- Eval 7 expectations match the checks-only workflow and cover its consent, setup, and cleanup gates.
- The fixture typecheck and tests pass with explicit Vitest imports.
- `make validate` passes on the final combined tree.
- The final branch contains the design commit followed by the three thematic implementation commits, and the remote branch is updated without force.
