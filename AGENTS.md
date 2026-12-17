# Agent guide

This repo is a **source of agent skills**, not an application.

- Canonical skills live in `skills/<name>/SKILL.md` and follow the [Agent Skills open standard](https://agentskills.io) (`name` + `description` required frontmatter).
- Do **not** duplicate skills into per-tool directories — installers (`npx skills`, `gh skill`) and the Claude marketplace (`.claude-plugin/marketplace.json`) project the canonical tree into each tool's layout.
- To add a skill, copy `templates/skill-template/` and register it in a `marketplace.json` bundle. See [CONTRIBUTING.md](CONTRIBUTING.md).
- Run `make install` once per clone to install the lefthook hooks: `pre-commit` formats and lints staged files, `commit-msg` runs commitlint, and `pre-push` runs `make validate` (format check, lint, script unit tests, `claude plugin validate .` and `npx skills add . --list`).
- Write commit subjects as a capitalized imperative sentence of at most 72 characters ("Add code-review skill"), with no `type(scope):` prefix; `commitlint.config.mjs` enforces this.
