import { defineConfig } from "oxlint";

export default defineConfig({
	categories: {
		correctness: "error",
		suspicious: "warn",
		pedantic: "warn",
		perf: "warn",
	},
	env: {
		node: true,
		es2024: true,
	},
	rules: {
		// The `u` flag rejects escapes such as `\-` in character classes, so adding it can break working patterns.
		"eslint/require-unicode-regexp": "off",
		// Helper scripts stay single-file so installers copy them without dependencies.
		"eslint/max-lines": "off",
		"eslint/max-lines-per-function": "off",
		"eslint/max-depth": "off",
		// unicorn/no-negated-condition reports the same lines.
		"eslint/no-negated-condition": "off",
	},
	ignorePatterns: ["plugins/*/skills/*/evals/files/**"],
});
