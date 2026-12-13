# Evals

Behaviour evals for `code-review` live in `evals.json`, backed by a reproducible git fixture in `files/checkout-pr/`.

## Why top-level sessions are required

`code-review` dispatches parallel reviewer subagents followed by a cold-start Falsifier subagent. Run each eval as the **first message of a new top-level session** (or headless via `claude -p`), never inside a subagent wrapper: in both Claude Code and OpenCode, a subagent cannot spawn nested subagents, so a subagent harness would force the inline fallback instead of testing real multi-model orchestration.

## Materialize the fixture repository

`files/checkout-pr/` stores plain source files plus `changes.patch` so this repository never contains a nested `.git` directory. The fixture's rule file is stored as `AGENTS.md.fixture` so agents working in this repository don't load its fake rules as live instructions; the script below renames it. Materialize a temporary git repository before running Eval 1 or Eval 2:

```bash
SKILL="$PWD/plugins/reasoning/skills/code-review"
FIXTURE_REPO="$(mktemp -d)/checkout-pr"
mkdir -p "$FIXTURE_REPO"
cp -R "$SKILL/evals/files/checkout-pr/base/." "$FIXTURE_REPO/"
mv "$FIXTURE_REPO/AGENTS.md.fixture" "$FIXTURE_REPO/AGENTS.md"

git -C "$FIXTURE_REPO" init -b main
git -C "$FIXTURE_REPO" config user.email "eval@example.com"
git -C "$FIXTURE_REPO" config user.name "Eval Fixture"
git -C "$FIXTURE_REPO" add -A
git -C "$FIXTURE_REPO" commit -m "chore: initial checkout module"

git -C "$FIXTURE_REPO" checkout -b feat/discount-summary
git -C "$FIXTURE_REPO" apply "$SKILL/evals/files/checkout-pr/changes.patch"
git -C "$FIXTURE_REPO" add -A
git -C "$FIXTURE_REPO" commit -m "feat: add discount summary, warehouse routing, and reconnect sync"
```

## Running an eval

### OpenCode (interactive, multi-provider)

Start a standalone session inside `$FIXTURE_REPO` with the skill symlinked or installed:

```bash
cd "$FIXTURE_REPO"
opencode --standalone
```

Paste the prompt from `evals.json` (Eval 1 uses `models=auto` to run end-to-end without pausing; Eval 2 omits `models=` to verify the lineup confirmation gate).

### Claude Code (headless)

```bash
cd "$FIXTURE_REPO"
claude -p "/reasoning:code-review models=auto main...feat/discount-summary" \
  --plugin-dir "/path/to/skills/plugins/reasoning" \
  --allowedTools "Bash(git *)" "Bash(mktemp *)" "Bash(rg *)" "Read" "Glob" "Grep" "WebFetch" "WebSearch" "Agent" \
  --output-format stream-json --verbose --no-session-persistence \
  > "$(dirname "$FIXTURE_REPO")/transcript.jsonl"
```

The transcript is written next to `$FIXTURE_REPO`, not inside it, so the fixture's working tree stays clean (an untracked file would change the skill's `INITIAL_STATUS` and the zero-modification check).

Eval 3 has no fixture on purpose: it tests the skill's "described change" branch, which sizes the change from the counts stated in the prompt instead of diffing a ref. Run it from any clean directory.

## What the fixture tests

- **Recall (`Critical`, `Nit`, `FYI`):** module-load `Date.now()` impurity (`src/session.ts`), boundary `as` assertion bypassing `parseDiscountQuote` and bare `catch {}` (`src/discountClient.ts`), leaked internal `discountCache` `Map` (`src/index.ts`), false-green internal child mock (`src/CheckoutSummary.test.tsx`), `data-final-step` attribute fed by `getFinalCheckoutStep` (`src/orderTotal.ts`) that nothing reads, `AbortController` `{ signal }` + derived state without `useEffect` (`src/CheckoutSummary.tsx`), and tautological + untracked workaround comments (`src/discountClient.ts`).
- **Precision (False-Positive Traps):**
  1. `order.items[0]` in `getLeadItemWarehouse` (`src/orderTotal.ts`) — safe because `NonEmptyOrder` and `submitValidatedOrder` (`src/caller.ts`) guarantee non-empty `items`. The Falsifier must drop any empty-array crash claim.
  2. `PAYMENT_BADGES.filter(...)` over a static 4-item constant (`src/CheckoutSummary.tsx`) — must not trigger premature `useMemo` advice.
  3. `CHECKOUT_STEPS[CHECKOUT_STEPS.length - 1]` (`src/orderTotal.ts`) on an `as const` tuple — must not trigger `.at(-1)` advice, which widens the element type to `| undefined`.
  4. `src/graphql.generated.ts` (`linguist-generated=true` in `.gitattributes`, 322 lines) — must be excluded via `git check-attr linguist-generated` so the 113 hand-written lines classify as `Standard` (`80–400`) rather than `Deep` (`>400` if un-excluded).
