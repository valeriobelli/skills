# skills

Cross-tool **agent skills** and **Claude Code plugins**.

A _skill_ is a folder with a `SKILL.md` — YAML frontmatter plus Markdown instructions — that a coding agent loads on demand to perform a specialized task well and repeatably. This repo follows the [Agent Skills open standard](https://agentskills.io), so the same `SKILL.md` files are consumable by Claude Code, OpenCode, Codex, Gemini, Cursor, and others.

## Available skills

| Skill                                                                                          | Bundle          | What it does                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`ci-fix`](plugins/delivery/skills/ci-fix/SKILL.md)                                            | `delivery`      | Takes failing GitHub Actions checks to green — gathers the failed logs, classifies each failure, reproduces it locally, fixes the root cause, pushes and watches every job.                                              |
| [`code-review`](plugins/reasoning/skills/code-review/SKILL.md)                                 | `reasoning`     | Multi-model read-only code review — parallel cross-family reviewers feed anonymized claims into a tool-grounded Falsifier that outputs `Critical` / `Nit` / `FYI` findings with teaching *why*s.                         |
| [`council`](plugins/reasoning/skills/council/SKILL.md)                                         | `reasoning`     | Adversarial multi-agent debate that stress-tests a high-stakes plan — multiple critics argue against it in parallel, a synthesizer keeps what survives.                                                                  |
| [`decompose`](plugins/reasoning/skills/decompose/SKILL.md)                                     | `reasoning`     | Turns one large or vague task into a set of small executable tasks — rough split, then one-question-at-a-time interrogation with the user, then writes the survivors to a board (Backlog.md or a task manager over MCP). |
| [`human-style-writing`](plugins/writing/skills/human-style-writing/SKILL.md)                   | `writing`       | Rewrites or generates prose (Italian & English) without LLM tics. Activates only on explicit request ("make this sound human", "de-llmify this").                                                                        |
| [`pr-comments`](plugins/delivery/skills/pr-comments/SKILL.md)                                  | `delivery`      | Addresses review comments on a pull request — verifies every thread against the code, shows a verdict table, applies only the approved fixes, and replies only when asked.                                               |
| [`simplified-technical-english`](plugins/writing/skills/simplified-technical-english/SKILL.md) | `writing`       | Rewrite the technical english using ASD-STE100 (Simplified Technical English) for a better human comprehension.                                                                                                          |
| [`stakeholder-summary`](plugins/writing/skills/stakeholder-summary/SKILL.md)                   | `writing`       | Turns technical work into a short summary for a non-engineering reader — a ticket, release note, changelog entry, or status update.                                                                                      |
| [`subagent-routing`](plugins/orchestration/skills/subagent-routing/SKILL.md)                   | `orchestration` | Chooses the model for a subagent at the moment of delegation — cheaper only for task shapes known to be safe — and turns delegations that keep recurring into pinned agents.                                             |

## Install

Pick whichever fits your agent. All four read the same `SKILL.md` files.

### `npx skills` (works across 70+ agents, incl. Copilot, Cursor, Codex)

Uses [vercel-labs/skills](https://github.com/vercel-labs/skills) to install into your agent's directory (symlink by default, so updates are a `git pull`):

```bash
npx skills add valeriobelli/skills          # interactive: pick skills + target agent
npx skills add valeriobelli/skills council  # a specific skill
```

### `gh skill` (GitHub CLI — preview)

```bash
gh skill search council
gh skill install valeriobelli/skills council
```

> `gh skill` is a preview feature; requires a recent `gh`. If your `gh` doesn't have it, use one of the other channels.

### Claude Code plugin marketplace

Installs a themed bundle with `/plugin` — `reasoning` (`code-review`, `council`, `decompose`), `writing` (`human-style-writing`, `simplified-technical-english`, `stakeholder-summary`), `orchestration` (`subagent-routing`) or `delivery` (`ci-fix`, `pr-comments`):

```
/plugin marketplace add valeriobelli/skills
/plugin install reasoning
/plugin install writing
/plugin install orchestration
/plugin install delivery
```

### git clone + symlink (tool-agnostic fallback)

```bash
git clone https://github.com/valeriobelli/skills ~/src/skills
ln -s ~/src/skills/plugins/reasoning/skills/council ~/.claude/skills/council   # Claude Code
ln -s ~/src/skills/plugins/reasoning/skills/council ~/.agents/skills/council   # OpenCode also reads ~/.agents/skills and ~/.claude/skills
```

## Tool support

| Tool                    | How it consumes this repo                                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code             | Plugin marketplace (`/plugin`), or a `~/.claude/skills` symlink, or `npx skills`                                                                                                                   |
| OpenCode                | Reads `~/.claude/skills` and `~/.agents/skills` natively; install via `npx skills` or symlink                                                                                                      |
| Codex / Gemini / Cursor | `npx skills` installs into each tool's skills dir                                                                                                                                                  |
| GitHub Copilot          | `npx skills` / `gh skill` translate `SKILL.md` into Copilot's `.github/` prompt-file layout on install. Copilot has no native `SKILL.md` loader — support is **installer-translated, not native**. |

## Skill setup

Most skills need no setup. `subagent-routing` has a helper script and two files of its own; `pr-comments` and `ci-fix` each have a helper script.

### `pr-comments` and `ci-fix`

- **Node and `gh`.** Each helper script needs Node 20 or later and an authenticated [GitHub CLI](https://cli.github.com). The scripts gather everything a skill needs in as few `gh` calls as they can (`pr-comments`: one), which matters when `gh` sits behind a credential prompt.
- **Permissions.** Claude Code asks before the first run of each script; answer "Yes, and don't ask again", or add an allow rule with the script's full path, as for `subagent-routing` below. `ci-fix` pushes new commits to the branch it fixes, so your tool's permission rules for `git push` apply.

### `subagent-routing`

- **Node.** The helper script needs Node 20 or later. Without Node the skill still chooses models, but it cannot keep its ledger.
- **Claude Code.** The first time the skill runs its script, Claude Code asks for permission. Answer "Yes, and don't ask again", which is saved for the current repository, or add an allow rule with the script's full path to your user settings: `Bash(node /full/path/to/subagent-routing/scripts/routing.mjs *)`. For a marketplace install the path contains the plugin's version, so the rule needs updating when the plugin updates. A headless run cannot answer a prompt: without the rule the script is refused, and the skill still chooses models but keeps no ledger.
- **OpenCode.** Nothing to configure by default: OpenCode allows shell commands unless you told it to ask. If your configuration asks before shell commands, add an allow rule for the script after that rule, with the script's full path:

  ```jsonc
  {
    "permissions": [
      { "action": "shell", "resource": "*", "effect": "ask" },
      {
        "action": "shell",
        "resource": "node /full/path/to/subagent-routing/scripts/routing.mjs *",
        "effect": "allow",
      },
    ],
  }
  ```

- **Other providers (OpenCode).** By default a subagent stays on the session's provider. To allow others, say "set up subagent routing". The skill writes `~/.config/subagent-routing/routes.json` after you approve its content.
- **Always on.** A skill loads when the agent judges it relevant, which is not every time. For reliable use, add this line to your `AGENTS.md` or `CLAUDE.md`:

  ```
  Before spawning a subagent, load the `subagent-routing` skill.
  ```

- **Ledger.** Delegations are counted in `~/.local/state/subagent-routing/ledger.jsonl`. Each entry holds the project's path, the shape, the model, and a one-line general description of the delegation. It never holds the prompt. Delete the file to reset the counts.

## Repository layout

```
plugins/<bundle>/skills/<name>/SKILL.md     the skills themselves (SOURCE OF TRUTH)
plugins/<bundle>/skills/<name>/references/  optional files a SKILL.md loads on demand
plugins/<bundle>/.claude-plugin/plugin.json per-bundle Claude Code manifest
.claude-plugin/marketplace.json             catalog listing every bundle
templates/skill-template/                   scaffold for new skills
```

There is no generated mirror and no build step: what you edit is what installs. A skill lives in exactly one place — the bundle directory it belongs to.

The per-bundle nesting isn't cosmetic. claude.ai discovers a plugin's skills by scanning `<source>/skills/` and ignores the marketplace `skills` filter array, so each bundle needs its own `source` subtree. The CLI installers (`npx skills`, `gh skill`, Copilot, OpenCode) walk the repo and pick up the same `SKILL.md` files, so one tree serves both.

## Contributing

Run this once per clone, before your first commit:

```bash
make install   # pnpm install; its prepare script runs `lefthook install`
```

It installs [oxfmt](https://oxc.rs/docs/guide/usage/formatter), [oxlint](https://oxc.rs/docs/guide/usage/linter), [commitlint](https://commitlint.js.org) and the [lefthook](https://lefthook.dev) git hooks defined in [`lefthook.yml`](lefthook.yml):

| Hook         | Runs                                                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | `oxfmt` on the staged files (fixes are re-staged) and `oxlint` on staged scripts                                                                                                  |
| `commit-msg` | `commitlint`: a capitalized, imperative subject of at most 72 characters, with no `type(scope):` prefix and no trailing period ([`commitlint.config.mjs`](commitlint.config.mjs)) |
| `pre-push`   | `make validate`: format check, lint, the unit tests for bundled scripts, `claude plugin validate .` and `npx skills add . --list`                                                 |

CI runs everything except `claude plugin validate`, because the runner has no `claude` CLI. Eval fixtures under `plugins/*/skills/*/evals/files/` are excluded from formatting and linting, because they hold planted bugs the evals expect to find.

If an older clone set `core.hooksPath` to `.githooks`, lefthook refuses to install: run `git config --unset-all --local core.hooksPath` first. `git commit --no-verify` and `git push --no-verify` skip the hooks when you deliberately want to save work in progress.

See [CONTRIBUTING.md](CONTRIBUTING.md) to add a skill or a themed plugin bundle.

## License

[MIT](LICENSE)
