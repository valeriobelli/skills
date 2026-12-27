// Applies a review's proposed fixes inside a scratch worktree, for the code-review skill's verify step.
// Usage: node verify.mjs apply --work <dir> --fixes <absolute file>
//        node verify.mjs patch --work <dir> --fixes <absolute file> --out <git common dir>/code-review/<name>.patch
// The fixes manifest must be a regular file outside the worktree. No fix may edit the reserved in-tree name.
// Input: {"fixes":[{"id":"1","edits":[{"file":"src/a.ts","before":"old text","after":"new text"}]}]}
//   An edit replaces the one occurrence of `before` with `after`. `before: ""` creates the file.
// Every run resets the scratch worktree to HEAD, then applies fixes in order, so a revised manifest starts clean.
// A fix applies whole or not at all. Never point --work at a checkout with work to keep.
// Output: JSON {"applied":[ids],"failed":[{"id","file","reason"}]} on stdout.
// `patch` verifies the manifest against the worktree, stages only its literal file paths in a private index,
// and atomically writes a non-empty patch to --out inside the git common dir's code-review directory.
// Exit codes: 0 ok (check "failed"), 2 invalid arguments, input, or git failure. No dependencies.

import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const MAX_BUFFER = 64 * 1024 * 1024;
const FIXES_FILE = ".code-review-fixes.json";
const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules"]);

const fail = (message) => {
	throw new Error(message);
};

const CLEAN_GIT_ENV = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const git = (work, args, env = {}) =>
	execFileSync(
		"git",
		[
			"-C",
			work,
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"core.fsmonitor=false",
			"-c",
			"core.quotepath=false",
			...args,
		],
		{
			env: { ...CLEAN_GIT_ENV, ...env },
			maxBuffer: MAX_BUFFER,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

const headContent = (work, file) => {
	const treeEntries = git(work, ["ls-tree", "-r", "-z", "HEAD", "--", `:(literal)${file}`])
		.toString("utf8")
		.split("\0")
		.filter(Boolean);
	const entry = treeEntries.find((item) => item.slice(item.indexOf("\t") + 1) === file);
	if (!entry) {
		if (treeEntries.some((item) => item.slice(item.indexOf("\t") + 1).startsWith(`${file}/`)))
			fail(`path is a directory at HEAD: ${file}`);
		return;
	}
	const [mode, type] = entry.slice(0, entry.indexOf("\t")).split(" ");
	if (type !== "blob" || !["100644", "100755"].includes(mode))
		fail(`cannot edit non-regular file at HEAD: ${file}`);
	return git(work, ["show", `HEAD:${file}`]).toString("utf8");
};

// Rejects paths that leave the worktree, enter git metadata, or reach linked dependencies.
const checkPath = (work, file) => {
	if (typeof file !== "string" || file === "") return { reason: "path must be relative" };
	const normalized = file.replaceAll("\\", "/");
	if (isAbsolute(normalized) || /^[a-z]:/i.test(normalized))
		return { reason: "path must be relative" };
	const segments = normalized.split("/");
	if (segments.some((segment) => segment === ".."))
		return { reason: "path must stay inside the worktree" };
	if (segments.some((segment) => segment === ""))
		return { reason: "path must name a file inside the worktree" };
	if (segments.at(-1) === ".") return { reason: "path must name a file inside the worktree" };
	const path = segments.filter((segment) => segment !== ".").join("/");
	if (!path) return { reason: "path must name a file inside the worktree" };
	if (path.toLowerCase() === FIXES_FILE) return { reason: "path is the fixes file" };
	if (path.split("/").some((segment) => FORBIDDEN_SEGMENTS.has(segment.toLowerCase())))
		return { reason: "path is in .git or node_modules" };
	let current = work;
	const parts = path.split("/");
	for (const [index, segment] of parts.entries()) {
		current = resolve(current, segment);
		let stat;
		try {
			stat = lstatSync(current);
		} catch (error) {
			if (error.code === "ENOENT") break;
			if (error.code === "ENOTDIR") return { reason: "path parent is not a directory" };
			throw error;
		}
		if (stat.isSymbolicLink()) return { reason: "path contains a symlink" };
		if (index < parts.length - 1 && !stat.isDirectory())
			return { reason: "path parent is not a directory" };
		if (index === parts.length - 1 && stat.isDirectory()) return { reason: "path is a directory" };
	}
	return { path };
};

const readInput = (path) => {
	if (!isAbsolute(path)) fail("--fixes must be an absolute path");
	let stat;
	try {
		stat = lstatSync(path);
	} catch (error) {
		fail(`fixes file is not readable: ${error.message}`);
	}
	if (!stat.isFile()) fail("--fixes must be a regular file");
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

const isUnder = (root, path) => {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const checkFixesPath = (work, path) => {
	if (typeof path !== "string" || path === "") fail("--fixes is required");
	if (!isAbsolute(path)) fail("--fixes must be an absolute path");
	const fixesPath = resolve(path);
	if (isUnder(work, fixesPath)) fail("--fixes must be outside the worktree");
	try {
		if (isUnder(work, realpathSync(fixesPath))) fail("--fixes must be outside the worktree");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return fixesPath;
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

const checkDestinationConflicts = (contents) => {
	const files = [...contents.entries()]
		.filter(([, content]) => content !== undefined)
		.map(([file]) => file);
	const destinations = new Set(files);
	for (const file of files) {
		const parts = file.split("/");
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join("/");
			if (destinations.has(parent))
				fail(`conflicting file and directory destinations: ${parent} and ${file}`);
		}
	}
};

const writePatch = (work, out, fixes) => {
	if (!out) fail("patch needs --out");
	const commonDir = realpathSync(
		git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).toString("utf8").trim(),
	);
	const target = resolve(out);
	const codeReviewDir = resolve(commonDir, "code-review");
	if (dirname(target) !== codeReviewDir || !target.endsWith(".patch")) {
		fail(`--out must be a .patch file directly inside ${resolve(commonDir, "code-review")}`);
	}
	const checkOutputPath = () => {
		let directory;
		try {
			directory = lstatSync(codeReviewDir);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (directory && (directory.isSymbolicLink() || !directory.isDirectory()))
			fail("code-review output directory must be a real directory");
		let output;
		try {
			output = lstatSync(target);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (output?.isSymbolicLink()) fail("--out must not be a symlink");
		if (output && !output.isFile()) fail("--out must be a regular file");
	};
	checkOutputPath();

	const expected = new Map();
	for (const fix of fixes) {
		for (const edit of fix.edits) {
			const checked = checkPath(work, edit.file);
			if (checked.reason) fail(`fix ${fix.id}: ${checked.reason}`);
			edit.file = checked.path;
			if (!expected.has(edit.file)) expected.set(edit.file, headContent(work, edit.file));
		}
	}
	for (const fix of fixes) {
		const draft = new Map(expected);
		const problem = fix.edits
			.map((edit) => ({ edit, reason: applyEdit(draft, edit) }))
			.find((step) => step.reason);
		if (problem) fail(`fix ${fix.id} on ${problem.edit.file}: ${problem.reason}`);
		for (const [file, content] of draft) expected.set(file, content);
	}
	checkDestinationConflicts(expected);
	const files = [...expected.keys()].toSorted();
	for (const file of files) {
		const actualPath = resolve(work, file);
		let actual;
		try {
			const stat = lstatSync(actualPath);
			if (stat.isSymbolicLink() || !stat.isFile())
				fail(`applied file is not a regular file: ${file}`);
			actual = readFileSync(actualPath, "utf8");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (actual !== expected.get(file)) fail(`applied file does not match fixes: ${file}`);
	}

	const indexDir = mkdtempSync(join(tmpdir(), "code-review-verify-index-"));
	const indexPath = join(indexDir, "index");
	const env = { GIT_INDEX_FILE: indexPath };
	let temporaryOutput;
	try {
		git(work, ["read-tree", "HEAD"], env);
		if (files.length > 0) {
			git(work, ["--literal-pathspecs", "add", "-f", "-A", "--", ...files], env);
		}
		const patch = git(
			work,
			[
				"diff",
				"--cached",
				"--binary",
				"--no-ext-diff",
				"--no-textconv",
				"--no-color",
				"--src-prefix=a/",
				"--dst-prefix=b/",
			],
			env,
		);
		if (patch.length === 0) {
			process.stdout.write(`${JSON.stringify({ bytes: 0, patch: null }, null, "\t")}\n`);
			return;
		}

		if (!existsSync(codeReviewDir)) mkdirSync(codeReviewDir, { mode: 0o700 });
		checkOutputPath();
		temporaryOutput = join(codeReviewDir, `.${basename(target)}.${randomUUID()}.tmp`);
		writeFileSync(temporaryOutput, patch, { flag: "wx", mode: 0o600 });
		renameSync(temporaryOutput, target);
		process.stdout.write(`${JSON.stringify({ bytes: patch.length, patch: target }, null, "\t")}\n`);
	} finally {
		if (temporaryOutput) rmSync(temporaryOutput, { force: true });
		rmSync(indexDir, { force: true, recursive: true });
	}
};

const main = () => {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			fixes: { type: "string" },
			out: { type: "string" },
			work: { type: "string" },
		},
	});
	const [command] = positionals;
	if (command !== "apply" && command !== "patch")
		fail("usage: verify.mjs apply|patch --work <dir> --fixes <file> [--out <file>]");
	if (!values.work || !existsSync(values.work)) fail("--work must be an existing directory");
	const work = realpathSync(values.work);
	try {
		git(work, ["rev-parse", "--verify", "HEAD"]);
	} catch {
		fail("--work is not a git worktree with a HEAD commit");
	}

	const fixesPath = checkFixesPath(work, values.fixes);
	const fixes = readInput(fixesPath);
	if (command === "patch") {
		writePatch(work, values.out, fixes);
		return;
	}

	const result = { applied: [], failed: [] };
	const touched = new Set();
	const rejected = new Map();
	for (const fix of fixes) {
		for (const edit of fix.edits) {
			const checked = checkPath(work, edit.file);
			if (checked.reason)
				rejected.set(fix.id, rejected.get(fix.id) ?? { file: edit.file, reason: checked.reason });
			else {
				edit.file = checked.path;
				touched.add(edit.file);
			}
		}
	}

	git(work, ["reset", "-q", "--hard", "HEAD"]);
	git(work, ["clean", "-fdqx", "-e", "node_modules", "-e", FIXES_FILE]);
	const contents = new Map();
	for (const file of touched) contents.set(file, headContent(work, file));

	for (const fix of fixes) {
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

	checkDestinationConflicts(contents);

	for (const [file, content] of contents) {
		if (content === undefined) continue;
		const target = resolve(work, file);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}

	process.stdout.write(`${JSON.stringify(result, null, "\t")}\n`);
};

try {
	main();
} catch (error) {
	const stderr = error?.stderr?.toString?.().trim();
	const message = stderr || error?.message || String(error);
	process.stderr.write(`verify.mjs: ${message.split(/\r?\n/)[0]}\n`);
	process.exitCode = 2;
}
