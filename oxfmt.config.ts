import { defineConfig } from "oxfmt";

// Indentation comes from .editorconfig, which editors read too.
export default defineConfig({
	ignorePatterns: ["plugins/*/skills/*/evals/files/**"],
});
