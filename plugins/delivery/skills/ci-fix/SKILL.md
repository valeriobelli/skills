---
name: ci-fix
description: Take failing GitHub Actions checks to green with root-cause fixes. Use when CI failed, when given an Actions run or job URL, or when asked to fix the checks of a pull request ("CI failed, fix it", "it failed again", "iterate over the failures of PR 123"). Using it allows pushing new commits to that PR's branch. Do NOT use for a failure seen only locally with no CI run (use a debugging skill) or for review comments (use pr-comments).
---

# ci-fix

Take a failing CI run to a green one: gather the failures, classify them, reproduce them locally, fix the **root cause**, push, and watch every job until it passes.

## Why this exists

CI fixes made by reflex go wrong in the same ways: a guess pushed without reproducing the failure, a green run bought by loosening a check, a flake re-run for the second time, a fix that works only on one machine, and "fixed" claimed before the new run finished. Each step below closes one of those gaps.

## Authorization

Using this skill allows you to push new commits to the branch of the PR or run being fixed, with a plain `git push`. Every other outward action still needs the user's request: pushing to any other branch (a lower PR in a stack included), rebasing, merging, re-running workflows outside this PR, and changing repository settings or required checks. Force-pushing is never part of this skill.

## Root cause, not green at any cost

A fix makes the failing command pass because the cause is gone, on every machine and every version CI uses. These are not fixes, and this skill never ships them:

- skipping, deleting or loosening a test to go green (a test that no longer applies may be deleted, with the reason in the commit message);
- weakening lint, type, security or audit checks, or excluding files from them;
- absolute paths from your machine, or anything else that works only there;
- a workaround pinned to one tool, runner or dependency version instead of the cause;
- committing with `--no-verify` or other hook bypasses.

When only one of these would turn the run green, stop and report the options to the user.

## GitHub access

`gh` may sit behind a credential vault that asks for approval on every call. Use the bundled script to gather data, and one long-running `gh … --watch` call to wait. If a `gh` call waits for approval or times out, stop and tell the user what is waiting; run it again only when they say so. In zsh, quote globs and URLs that contain `?` or `#`.

## Script

`scripts/failures.mjs` in this skill's base directory (`${CLAUDE_SKILL_DIR}/scripts/failures.mjs` in Claude Code, otherwise the base directory your tool reported when it loaded this skill). Node 20 or later.

```
node <skill-dir>/scripts/failures.mjs --pr <url | owner/repo#number> --out <dir>
node <skill-dir>/scripts/failures.mjs --run <run or job URL> --out <dir>
```

`<dir>/summary.json` holds `target` (`headSha`, `headBranch`), `defaultBranch` (the latest status of each workflow on the default branch's head commit), `failing` (per failing run: `workflow`, `runId`, `url`, `onDefaultBranch`, the failed `jobs` with their `failedSteps`, `logFile`, `logError`, and `logExcerpts` with the last 60 lines of each failed step), `cancelled`, `pending`, and the number of `passed` jobs. `<dir>/run-<id>.log` is the full failed log. Stdout is a short summary. Use a new temporary directory outside the repository for each iteration.

## Workflow

### Step 1 — Identify the target

Take the run or job URL, or the PR (URL, `owner/repo#number`, or the current branch via `gh pr view --json url --jq .url`). **Done when** you hold a PR URL or a run URL.

### Step 2 — Gather the failures

Run the script. When nothing is failing or pending, report that CI is green and stop. When `failing` is empty and `pending` is not, wait with `gh pr checks <pr> --watch` (or `gh run watch <id> --exit-status`) in the background, then gather again. Read the excerpts; open the log file when an excerpt ends before the error. **Done when** every failing job has its failed steps and an error line from its log (or a `logError` you have reported), and you know the default branch's status for its workflow.

### Step 3 — Classify every failure

Give each failing job one class, with evidence:

- **regression**: fails here, passes on the default branch, and the failing code or config is touched by this branch's diff;
- **pre-existing**: fails on the default branch too;
- **flaky**: the same job passed on the same commit, or fails on and off on other branches (`gh run list --workflow <workflow id> --limit 20 --json conclusion,headBranch,url`);
- **infrastructure**: the runner, a service, the network, a cache, a registry or a rate limit failed before the code under test ran.

Cancelled jobs are usually a side effect of a failure or of a newer push; classify them only when nothing else failed. For a **pre-existing** failure, tell the user and ask whether to fix it in this PR or separately. **Done when** every failing job has a class, a quoted log line and, for a regression, the commit or file that caused it.

### Step 4 — Reproduce locally

Work at the head of the failing branch: when the current checkout is dirty or on another branch, add a worktree outside it. Read the failing step in `.github/workflows/` and run the same command locally, scoped to the affected project. Read `references/reproduce.md` when the command passes locally, or when it needs a platform, secret or service you lack. Keep the machine usable:

- stop stale dev servers, simulators and emulators first;
- one platform at a time for mobile and end-to-end tests;
- cap a run at about five minutes; send longer runs to the background and keep working.

Infrastructure failures skip this step. **Done when** the local run goes **red** with the same error, or you have recorded why it cannot and what evidence replaces it (for example, the exact log line and the code path it proves).

### Step 5 — Fix the root cause

Fix it in the code or config that caused it, within the rules above. Add or adjust a test when behaviour changes. For an **infrastructure** failure, re-run only the failed jobs once (`gh run rerun <id> --failed`) and go to Step 7. The second time the same failure appears, whether infrastructure or flaky, it gets a root cause and a fix instead of another re-run. **Done when** the local run from Step 4 is green, with the same command.

### Step 6 — Commit and push

New commits on the branch, one concern each, in the repository's commit format (`git log`, commitlint or contributing docs); let the hooks run, and when one fails, fix what it reports. Push with `git push`. Then confirm that CI started: a run for the new `HEAD` SHA must appear (`gh pr checks <pr>`, or `gh run list --commit <sha>`). If none appears within a few minutes, read `references/reproduce.md` ("CI did not start"). **Done when** a run for the pushed SHA exists.

### Step 7 — Watch the new run

Wait with one background `gh pr checks <pr> --watch` (or `gh run watch <id> --exit-status`), then gather again with the script. Every job must pass, matrix entries included. When a job fails, go back to Step 2 with the new run. Count the iterations per failure: after the third on the same failure, stop and report what you found, what you tried and the options. **Done when** every job of the run for the latest pushed SHA is green.

### Step 8 — Remove the diagnostics

Remove everything you added only to hunt the failure: extra logging, debug flags, temporary workflow steps or triggers. Commit, push, and repeat Step 7 for that push. **Done when** the branch diff holds no diagnostics and its latest run is green.

### Step 9 — Report

End with: the PR URL; the URL of the green run; per failure, its class and root cause in one line; the commits (short SHA and subject); and what is left (pre-existing failures, open options, dependents to rebase). Remove any worktree you added in Step 4.

## Stacked PRs

A failure belongs to the PR that introduced it, the lowest one in the stack where it appears, even when it was reported on a PR above it. When that is not the PR being fixed, its branch is another branch: show the fix and ask before pushing it there, then watch that PR's run in Step 7. Tell the user which dependent PRs need a rebase to pick up the fix; rebase them only when asked.

## Reference files

- `references/reproduce.md` — why a CI failure passes locally, reproducing what you cannot run, and what to check when CI does not start.
