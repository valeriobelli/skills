// Applies a review's proposed fixes inside a scratch worktree, for the code-review skill's verify step.
// Usage: node verify.mjs apply --work <dir> [--except <fix id>] < fixes.json
//        node verify.mjs reset --work <dir> < fixes.json
// Input: {"fixes":[{"id":"1","edits":[{"file":"src/a.ts","before":"old text","after":"new text"}]}]}
//   An edit replaces the one occurrence of `before` with `after`. `before: ""` creates the file.
// Every run first restores each file any fix touches to its HEAD content (or removes it when HEAD lacks it),
// then applies the fixes in order, so runs are repeatable. A fix applies whole or not at all.
// Output: JSON {"applied":[ids],"skipped":[ids],"failed":[{"id","file","reason"}]} on stdout.
// Exit codes: 0 ok (check "failed"), 2 invalid arguments, input, or git failure. No dependencies.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const MAX_BUFFER = 64 * 1024 * 1024;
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
	if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment)))
		return "path is in .git or node_modules";
	let existing = resolve(work, file);
	while (!existsSync(existing)) existing = dirname(existing);
	const rel = relative(work, realpathSync(existing));
	if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel))
		return "path resolves outside the worktree";
};

const readInput = () => {
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(0, "utf8"));
	} catch (error) {
		fail(`stdin is not JSON: ${error.message}`);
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

const main = () => {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: { except: { type: "string" }, work: { type: "string" } },
	});
	const [command] = positionals;
	if (command !== "apply" && command !== "reset")
		fail("usage: verify.mjs apply|reset --work <dir> [--except <id>]");
	if (!values.work || !existsSync(values.work)) fail("--work must be an existing directory");
	const work = realpathSync(values.work);
	try {
		git(work, ["rev-parse", "--verify", "HEAD"]);
	} catch {
		fail("--work is not a git worktree with a HEAD commit");
	}

	const fixes = readInput();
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
