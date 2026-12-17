.PHONY: install check test validate

# Installs the dev tools; pnpm's prepare script then installs the lefthook git hooks.
install:
	pnpm install

check:
	pnpm run format:check
	pnpm run lint

# Unit tests for helper scripts bundled with skills. Node expands the glob, not the shell.
test:
	node --test "plugins/**/evals/*.test.mjs"

# Full pre-push gate: format, lint, script unit tests, then Claude + skill schema validation.
validate: check test
	claude plugin validate .
	npx skills@1.5.22 add . --list
