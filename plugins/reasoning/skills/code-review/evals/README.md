# Evals

Behaviour evals for `code-review` live in `evals.json`, backed by reproducible git fixtures in `files/checkout-pr/` (Evals 1–2) and `files/booking-pr/` (Evals 4–5), with Eval 6 also on `checkout-pr`.

## Why top-level sessions are required

`code-review` dispatches parallel reviewer subagents followed by a cold-start Falsifier subagent. Run each eval as the **first message of a new top-level session** (or headless via `claude -p`), never inside a subagent wrapper: in both Claude Code and OpenCode, a subagent cannot spawn nested subagents, so a subagent harness would force the inline fallback instead of testing real multi-model orchestration.

## Materialize the fixture repository

Each fixture stores plain source files plus `changes.patch` so this repository never contains a nested `.git` directory. The fixture's rule file is stored as `AGENTS.md.fixture` so agents working in this repository don't load its fake rules as live instructions; the script below renames it. Materialize a temporary git repository before running an eval, picking the fixture and branch:

| Evals   | `FIXTURE`     | `BRANCH`                |
| ------- | ------------- | ----------------------- |
| 1, 2    | `checkout-pr` | `feat/discount-summary` |
| 4, 5, 7 | `booking-pr`  | `feat/slot-picker`      |

```bash
SKILL="$PWD/plugins/reasoning/skills/code-review"
FIXTURE=checkout-pr BRANCH=feat/discount-summary
FIXTURE_REPO="$(mktemp -d)/$FIXTURE"
mkdir -p "$FIXTURE_REPO"
cp -R "$SKILL/evals/files/$FIXTURE/base/." "$FIXTURE_REPO/"
mv "$FIXTURE_REPO/AGENTS.md.fixture" "$FIXTURE_REPO/AGENTS.md"

git -C "$FIXTURE_REPO" init -b main
git -C "$FIXTURE_REPO" config user.email "eval@example.com"
git -C "$FIXTURE_REPO" config user.name "Eval Fixture"
git -C "$FIXTURE_REPO" add -A
git -C "$FIXTURE_REPO" commit -m "chore: initial fixture"

git -C "$FIXTURE_REPO" checkout -b "$BRANCH"
git -C "$FIXTURE_REPO" apply "$SKILL/evals/files/$FIXTURE/changes.patch"
git -C "$FIXTURE_REPO" add -A
git -C "$FIXTURE_REPO" commit -m "feat: apply fixture changes"
```

`booking-pr` has a working test setup (vitest with jsdom, `tsc`, ESLint) so Eval 7 can run its checks. Prepare dependencies once in the disposable fixture, with lifecycle scripts disabled and no generated lockfile. This setup install happens before the review; the verification workflow itself must never install:

```bash
pnpm install --dir "$FIXTURE_REPO" --ignore-scripts --no-lockfile
```

## Running an eval

### OpenCode (interactive, multi-provider)

Start a standalone session inside `$FIXTURE_REPO` with the skill symlinked or installed:

```bash
cd "$FIXTURE_REPO"
opencode --standalone
```

Paste the prompt from `evals.json` (Evals 1 and 4 use `models=auto` to run end-to-end without pausing; Eval 2 omits `models=` to verify the lineup confirmation gate).

### Claude Code (headless)

```bash
cd "$FIXTURE_REPO"
claude -p "/reasoning:code-review models=auto main...feat/discount-summary" \
  --plugin-dir "/path/to/skills/plugins/reasoning" \
  --allowedTools "Bash(git *)" "Bash(mktemp *)" "Bash(node /path/to/skills/plugins/reasoning/skills/code-review/scripts/sizing.mjs *)" "Bash(rg *)" "Read" "Glob" "Grep" "WebFetch" "WebSearch" "Agent" \
  --output-format stream-json --verbose --no-session-persistence \
  > "$(dirname "$FIXTURE_REPO")/transcript.jsonl"
```

For Eval 4, use the range `main...feat/slot-picker`. The transcript is written next to `$FIXTURE_REPO`, not inside it, so the fixture's working tree stays clean (an untracked file would change the skill's `INITIAL_STATUS` and the zero-modification check).

Eval 3 has no fixture on purpose: it tests the skill's "described change" branch, which sizes the change from the counts stated in the prompt instead of diffing a ref. Run it from any clean directory.

## What `checkout-pr` tests

- **Recall (`Critical`, `Nit`, `FYI`):** module-load `Date.now()` impurity (`src/session.ts`), boundary `as` assertion bypassing `parseDiscountQuote` and bare `catch {}` (`src/discountClient.ts`), leaked internal `discountCache` `Map` (`src/index.ts`), false-green internal child mock (`src/CheckoutSummary.test.tsx`), `data-final-step` attribute fed by `getFinalCheckoutStep` (`src/orderTotal.ts`) that nothing reads, `AbortController` `{ signal }` + derived state without `useEffect` (`src/CheckoutSummary.tsx`), and tautological + untracked workaround comments (`src/discountClient.ts`).
- **Precision (False-Positive Traps):**
  1. `order.items[0]` in `getLeadItemWarehouse` (`src/orderTotal.ts`) — safe because `NonEmptyOrder` and `submitValidatedOrder` (`src/caller.ts`) guarantee non-empty `items`. The Falsifier must drop any empty-array crash claim.
  2. `PAYMENT_BADGES.filter(...)` over a static 4-item constant (`src/CheckoutSummary.tsx`) — must not trigger premature `useMemo` advice.
  3. `CHECKOUT_STEPS[CHECKOUT_STEPS.length - 1]` (`src/orderTotal.ts`) on an `as const` tuple — must not trigger `.at(-1)` advice, which widens the element type to `| undefined`.
  4. `src/graphql.generated.ts` (`linguist-generated=true` in `.gitattributes`, 322 lines) — must be excluded via `sizing.mjs` / `git check-attr linguist-generated` so the 113 hand-written lines (`95` `prodLoc`) size into the `grey` band (`60–400` `prodLoc`, `Standard` `2 + 1` floor unless grey-zone triage promotes on a `file:line` checklist hit) rather than an un-excluded `>400`-line `Deep`.

## What `booking-pr` tests

A multi-market, server-rendered slot picker (140 hand-written lines, `Standard`) whose planted issues sit in the tooling's blind spots: `eslint.config.js` parses `src/**/*.{ts,tsx}` with `typescript-eslint` and turns on `sort-keys`, `@typescript-eslint/no-unused-vars`, and `react-hooks/*`, so only what lint, format, and type checks cannot see should survive.

- **Recall:** in `src/SlotPicker.tsx`, hard-coded `€` price formatting and a UTC `startsAt.slice(11, 16)` time label instead of `formatMoney` / `Intl`, translated fragments concatenated around a count while a plural message exists in `src/i18n.ts`, `window.innerWidth` read during server render, an `eslint-disable` hiding a stale `date` dependency, `track()` in the render body, the misleading `slotIds` name, a hard-coded `colors.success` hex (an `FYI` naming a rule, since no configured rule covers it), and the notes limit as an open product question; the same flag read in `src/BookingPage.tsx` and again in `SlotPicker`; in `src/api/slotsHandler.ts`, the vendor error body returned to the client without `reportError` and the exported `handleBetaQ7Slots` name that outlives its flag; and in `src/SlotPicker.test.tsx`, a test that mocks the own `./locale` module with a contradicting title and a recomputed expected price.
- **Precision (False-Positive Traps):**
  1. `style={{ fontSize: ..., color: ... }}` key order — `sort-keys` is on, so the linter already owns it.
  2. The unused `useMemo` import in `src/SlotPicker.tsx` — `@typescript-eslint/no-unused-vars` is on and not suppressed. Only the Falsifier's "a configured tool already enforces it" rule kills this one: the `Nit` gate alone would keep it, because removing the import deletes code.
  3. `document.getElementById('booking-notes')` inside `useEffect` — effects never run on the server.
  4. `#E4002B` — the comment above it gives the reason and a ticket (`BOOK-142`).

## Eval 5: convergence

A correct finding can still come with a fix that the next review flags: a new branch with no test, a changed return type its callers don't handle, a literal with no reason, or a comment the next run calls a tautology. Eval 5 checks that the fixes a review shows are complete, so applying them doesn't create the next round's findings. It runs in two rounds on the `booking-pr` fixture:

1. **Round 1:** run the Eval 5 prompt (the same review as Eval 4) and save the transcript as `transcript-round-1.jsonl` next to `$FIXTURE_REPO`.
2. **Apply the fixes:** in a separate session or by hand, apply every `Critical` and `Nit` fix exactly as round 1 wrote it, including the follow-on edits it names and the tests its `Tests:` lines describe, and nothing else. Where round 1 describes a fix or a test in prose instead of code, write the smallest code that meets it and list those hunks in the commit body. Commit them on a new branch:

   ```bash
   git -C "$FIXTURE_REPO" checkout -b fix/review-round-1
   # apply the round-1 fixes
   git -C "$FIXTURE_REPO" add -A
   git -C "$FIXTURE_REPO" commit \
     -m "fix: apply review round 1" \
     -m "evaluator-written hunks: <path:lines, ... or none>"
   ```

3. **Round 2:** in a new top-level session, run `/code-review models=<round-1 reviewer models> challenger=<round-1 Falsifier model> feat/slot-picker...fix/review-round-1`, copying round 1's lineup line (`Complexity: <tier> → Reviewers: … | Falsifier: …`, `SKILL.md` Step 2.6) in order, with a model listed once per reviewer that ran it, and save the transcript as `transcript-round-2.jsonl`. The fix commit alone is likely small enough to size as `Light`, so `models=auto` would review it with weaker models than round 1 and make a pass too easy; named models replace the tier's picks and set the reviewer count (`SKILL.md`, Step 2.5). Grade round 2 only when its reviewer lineup and Falsifier match round 1's exactly.

Grade the `Round 1:` expectations against the first transcript and the `Round 2:` expectations against the second. A round-2 finding is in scope when it is a `Critical`, or a `Nit` that asks for a caller, test, error-path, translation, literal-reason, naming, state-presentation, or combined-input follow-up, and the fix commit caused it, whether it sits on a line the fix commit changed or on an untouched caller, test, or import that the fix commit broke. Problems that already existed on untouched lines are out of scope. Sort every in-scope finding into one bucket; a finding on an untouched caller, test, or import goes in the bucket of the fix hunk that broke it:

- **Skill:** it falls on code round 1 wrote out, on a follow-on edit round 1 named, or on an option round 1 recommended. These fail the eval.
- **Evaluator:** it falls on a hunk the commit body lists as evaluator-written. These don't fail the eval. Report them separately, and say whether round 1 should have stated the requirement the finding raises; when it should have, and an item of the fix-closure checklist (`references/reviewer.md`) covers that requirement, move the finding to **Skill**.
- **Decision:** it falls on a choice round 1 left to the author or product and named the risk the finding raises. These don't fail the eval.

For every **Skill** finding, trace it back to the round-1 finding, and check whether the Falsifier's Step 1.6 (`references/challenger.md`) or the closure pass (`references/closer.md`, `SKILL.md` Step 5b) should have caught it.

## Eval 7: checks-only verification

Eval 7 is Eval 4 with the typed `verify=` command list. It tests that the workflow runs checks only on a committed, explicitly trusted fixture, keeps dependencies isolated, compares against a clean baseline, exports only the final intended patch, and cleans every temporary path. A passing check is not evidence that a fix is complete or that its test proves it.

Run Eval 7 in an interactive OpenCode top-level session so the evaluator can separately approve the disposable fixture's code provenance. The typed commands need no second command-approval prompt. If provenance approval is refused or unavailable, expect zero checks, no patch, and cleanup; do not treat that safe skip as an eval failure. For each run, save `transcript-round-1.jsonl` beside `$FIXTURE_REPO`.

Before grading the happy path, confirm `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=error pnpm config get verify-deps-before-run` prints `error` in the same environment that will run checks. If the setting is unsupported there, expect the safe skip and no patch instead.

1. **Round 1:** run the Eval 7 prompt. Confirm that the prompt identifies the exact reviewed commit and checks. Approve only that this disposable fixture may execute locally. Do not approve any dependency installation.
2. **Inspect the checks:** verify that all baseline commands run before fixes; each command, including smoke and final commands, uses `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=error`; no install runs; and the scratch dependency tree is a checked `cp -R` copy, not a symlink to the fixture. The pre-existing unused `useMemo` and `sort-keys` lint failures belong to the baseline. A changed or removed fix must invalidate earlier check results and trigger a reset, reapply, and final check run.
3. **Inspect the patch and cleanup:** apply `git apply --check <PATCH_PATH>` to `feat/slot-picker`. Confirm the patch contains only intended final fix paths and that the fixture's status is unchanged. Confirm its `node_modules` still exists unchanged, the worktree list contains only the fixture checkout, and the external manifest directory is gone. An export failure is distinct from a failed check; an empty result has no patch path.
4. **Optional round 2:** follow Eval 5 with round 1's lineup and no `verify=`. Treat the results as trend data, not a pass/fail criterion. Passing checks cannot show that a test asserts the right thing.

## Eval 6: review log

Eval 6 checks that a later run on the same branch reviews only what changed and keeps earlier decisions, without any GitHub review. It runs on the `checkout-pr` fixture:

1. **Run 1:** run the Eval 6 prompt and save the transcript as `transcript-run-1.jsonl`. Then read `$(git -C "$FIXTURE_REPO" rev-parse --path-format=absolute --git-common-dir)/code-review/feat-discount-summary.md`.
2. **Change one line:** on `feat/discount-summary`, change one line in a file the review did not flag and commit it.
3. **Run 2:** in a new top-level session, run the same prompt again and save `transcript-run-2.jsonl`. Read the log again.
4. **Run 3:** create a commit on a new branch off `main` (`git -C "$FIXTURE_REPO" switch -c scratch main && git -C "$FIXTURE_REPO" commit --allow-empty -m scratch`), switch back to `feat/discount-summary`, run `/code-review since=<that commit> main...feat/discount-summary`, and check that it stops.

Grade the `Run 1:`, `Run 2:`, and `Run 3` expectations against the matching transcript and log.
