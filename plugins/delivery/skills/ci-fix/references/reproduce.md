# Reproducing CI failures

Read this when a failing CI command passes locally, when it needs something you cannot run, or when a push starts no CI run.

## The command passes locally

CI and your machine differ somewhere. Check in this order, most common first, and name the difference you found as the root cause:

1. **Install.** CI installs from the lockfile with a frozen install (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`). A local `node_modules` can be stale or hold packages the lockfile lacks. Reinstall cleanly in a fresh worktree.
2. **Tool versions.** Compare the versions CI reads (`.node-version`, `.nvmrc`, `.tool-versions`, `packageManager`, the inputs of `setup-*` actions) with yours. Report a mismatch; make the code work on the version CI uses.
3. **Files only you have.** Ignored or untracked files (a local `.env`, a generated file, a build output) exist locally and not in CI. A fresh worktree shows it at once.
4. **Caches.** A restored CI cache whose key did not change can hold stale output, and so can local tool caches. Compare the cache step's log with the lockfile and config you changed.
5. **The merge commit.** A `pull_request` run tests the branch merged into the base, not the branch head, so a change on the base can be what breaks. Reproduce on the merge: merge the base into a detached worktree, or fetch `pull/<n>/merge`.
6. **Environment.** `CI=true` changes many tools (watch mode off, snapshots that fail instead of being written). Runners use UTC and a plain locale, and fork PRs get no secrets.
7. **Operating system.** Linux runners have case-sensitive file systems and GNU tools (`sed -i`, `date`, `readlink` differ from BSD ones on macOS); Windows runners differ in path separators and line endings.
8. **Resources and order.** Runners have fewer cores and less memory. Parallel or reordered tests expose shared state, races and timing assumptions; run the failing test alone and then with its neighbours in the order of the log.
9. **Affected-project detection.** Tools that run only affected projects compute the set against a base commit, which differs between CI and your machine. Run the failing target directly.

## What you cannot run locally

- **Another platform.** Use the runner's container image when one exists. Otherwise reason from the log and the code, say in the report that the fix is not verified locally, and let the CI run be the test.
- **Secrets and services.** Work from the log; keep secrets out of your machine and out of any diagnostic output.
- **More detail from CI.** Re-run the failed jobs with debug logging (`gh run rerun <id> --failed --debug`), or add temporary logging on the branch and remove it in Step 8.

## CI did not start

- **Triggers.** Read the workflow's `on:` block: event types, `branches` and `paths` filters. A change outside `paths` skips the workflow, and a required check then waits forever.
- **Skip markers.** `[skip ci]` and similar markers in the commit message skip `push` and `pull_request` workflows.
- **Merge conflicts.** `pull_request` workflows do not run while the PR has a merge conflict. Tell the user; resolving it means a merge or rebase they must ask for.
- **Approval.** Runs from first-time contributors on forks wait for a maintainer's approval (`action_required`). Tell the user.
- **Tokens.** Pushes made with a workflow's `GITHUB_TOKEN` start no new workflow runs.
- **Concurrency.** A `concurrency` group can queue the run behind another one or cancel it in favour of a newer one.
- **Disabled workflows.** `gh workflow list --all` shows them.
