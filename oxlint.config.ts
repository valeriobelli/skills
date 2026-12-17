import { defineConfig } from "oxlint";

export default defineConfig({
	categories: {
		correctness: "error",
		suspicious: "warn",
	},
	env: {
		node: true,
		es2024: true,
	},
	ignorePatterns: ["plugins/*/skills/*/evals/files/**"],
});
