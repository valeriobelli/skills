// Applies a review's proposed fixes inside a scratch worktree, for the code-review skill's verify step.
// Usage: node verify.mjs apply --work <dir> --fixes <file> [--except <fix id>]
//        node verify.mjs reset --work <dir> --fixes <file>
//        node verify.mjs patch --work <dir> --out <git common dir>/code-review/<name>.patch
// --fixes defaults to <dir>/.code-review-fixes.json; the file sits inside the scratch worktree so removing
// the worktree removes it, and no fix may edit it.
// Input: {"fixes":[{"id":"1","edits":[{"file":"src/a.ts","before":"old text","after":"new text"}]}]}
//   An edit replaces the one occurrence of `before` with `after`. `before: ""` creates the file.
// Every run first restores each file any fix touches to its HEAD content (or removes it when HEAD lacks it),
// then applies the fixes in order, so runs are repeatable. A fix applies whole or not at all.
// Output: JSON {"applied":[ids],"skipped":[ids],"failed":[{"id","file","reason"}]} on stdout.
// `patch` stages every change except node_modules and the fixes file in the scratch worktree's own index and
// writes `git diff --cached --binary` to --out, which must sit in the code-review directory of the git common dir.
// Exit codes: 0 ok (check "failed"), 2 invalid arguments, input, or git failure. No dependencies.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const MAX_BUFFER = 64 * 1024 * 1024;
const FIXES_FILE = ".code-review-fixes.json";
const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules"]);

const fail = (message) => {
	process.stderr.write(`verify.mjs: ${message}\n`);
	process.exit(2);
};

const git = (work, args) =>
	execFileSync("git", ["-C", work, "-c", "core.hooksPath=/dev/null", ...args], {
		maxBuffer: MAX_BUFFER,
		stdio: ["ignore", "pipe", "pipe"],
	});

const headContent = (work, file) => {
	try {
		return git(work, ["show", `HEAD:${file}`]).toString("utf8");
	} catch {
		// Not at HEAD: a fix creates this file.
	}
};

// Rejects paths that leave the worktree, enter git metadata, or reach linked dependencies.
const checkPath = (work, file) => {
	if (typeof file !== "string" || file === "" || isAbsolute(file)) return "path must be relative";
	const segments = file.split(/[\\/]/);
	if (segments.includes("..")) return "path must stay inside the worktree";
	if (file === FIXES_FILE) return "path is the fixes file";
	if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment)))
		return "path is in .git or node_modules";
	let existing = resolve(work, file);
	while (!existsSync(existing)) existing = dirname(existing);
	const rel = relative(work, realpathSync(existing));
	if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel))
		return "path resolves outside the worktree";
};

const readInput = (path) => {
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		fail(`fixes file is not readable JSON: ${error.message}`);
	}
	if (!parsed || !Array.isArray(parsed.fixes)) fail('input needs a "fixes" array');
	const ids = new Set();
	for (const fix of parsed.fixes) {
		if (!fix || typeof fix.id !== "string" || fix.id === "") fail("every fix needs a string id");
		if (ids.has(fix.id)) fail(`duplicate fix id ${fix.id}`);
		ids.add(fix.id);
		if (!Array.isArray(fix.edits) || fix.edits.length === 0)
			fail(`fix ${fix.id} needs at least one edit`);
		for (const edit of fix.edits) {
			if (!edit || typeof edit.before !== "string" || typeof edit.after !== "string") {
				fail(`fix ${fix.id} has an edit without string "before" and "after"`);
			}
		}
	}
	return parsed.fixes;
};

const applyEdit = (contents, edit) => {
	const current = contents.get(edit.file);
	if (edit.before === "") {
		if (current !== undefined) return "file already exists";
		contents.set(edit.file, edit.after);
		return;
	}
	if (current === undefined) return "file does not exist";
	const first = current.indexOf(edit.before);
	if (first === -1) return "before text not found";
	if (current.indexOf(edit.before, first + 1) !== -1) return "before text is not unique";
	contents.set(
		edit.file,
		current.slice(0, first) + edit.after + current.slice(first + edit.before.length),
	);
};

const writePatch = (work, out) => {
	if (!out) fail("patch needs --out");
	const commonDir = realpathSync(
		git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).toString("utf8").trim(),
	);
	const target = resolve(out);
	const parent = dirname(dirname(target));
	const inCodeReviewDir =
		basename(dirname(target)) === "code-review" &&
		existsSync(parent) &&
		realpathSync(parent) === commonDir;
	if (!inCodeReviewDir || !target.endsWith(".patch")) {
		fail(`--out must be a .patch file directly inside ${resolve(commonDir, "code-review")}`);
	}
	// Naming an ignored path in a pathspec makes `git add` fail, so stage everything, then unstage these two.
	git(work, ["add", "-A"]);
	git(work, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", "node_modules", FIXES_FILE]);
	const patch = git(work, ["diff", "--cached", "--binary"]);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, patch);
	process.stdout.write(`${JSON.stringify({ bytes: patch.length, patch: target }, null, "\t")}\n`);
};

const main = () => {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			except: { type: "string" },
			fixes: { type: "string" },
			out: { type: "string" },
			work: { type: "string" },
		},
	});
	const [command] = positionals;
	if (!["apply", "patch", "reset"].includes(command))
		fail(
			"usage: verify.mjs apply|reset|patch --work <dir> [--fixes <file>] [--except <id>] [--out <file>]",
		);
	if (!values.work || !existsSync(values.work)) fail("--work must be an existing directory");
	const work = realpathSync(values.work);
	try {
		git(work, ["rev-parse", "--verify", "HEAD"]);
	} catch {
		fail("--work is not a git worktree with a HEAD commit");
	}

	if (command === "patch") {
		writePatch(work, values.out);
		return;
	}

	const fixes = readInput(values.fixes ?? resolve(work, FIXES_FILE));
	const result = { applied: [], failed: [], skipped: [] };
	const touched = new Set();
	const rejected = new Map();
	for (const fix of fixes) {
		for (const edit of fix.edits) {
			const problem = checkPath(work, edit.file);
			if (problem)
				rejected.set(fix.id, rejected.get(fix.id) ?? { file: edit.file, reason: problem });
			else touched.add(edit.file);
		}
	}

	const contents = new Map();
	for (const file of touched) contents.set(file, headContent(work, file));

	if (command === "apply") {
		for (const fix of fixes) {
			if (fix.id === values.except) {
				result.skipped.push(fix.id);
				continue;
			}
			if (rejected.has(fix.id)) {
				result.failed.push({ id: fix.id, ...rejected.get(fix.id) });
				continue;
			}
			const draft = new Map(contents);
			const problem = fix.edits
				.map((edit) => ({ edit, reason: applyEdit(draft, edit) }))
				.find((step) => step.reason);
			if (problem) {
				result.failed.push({ file: problem.edit.file, id: fix.id, reason: problem.reason });
				continue;
			}
			for (const [file, content] of draft) contents.set(file, content);
			result.applied.push(fix.id);
		}
	}

	for (const [file, content] of contents) {
		const target = resolve(work, file);
		if (content === undefined) {
			rmSync(target, { force: true });
		} else {
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, content);
		}
	}

	process.stdout.write(`${JSON.stringify(result, null, "\t")}\n`);
};

main();
