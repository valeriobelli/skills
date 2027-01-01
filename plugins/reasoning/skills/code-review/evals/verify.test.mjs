import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const script = join(import.meta.dirname, "..", "scripts", "verify.mjs");
const fixesFile = ".code-review-fixes.json";
const manifests = new Map();

// Clear repo-scoped GIT_* vars set when tests run inside a git pre-commit hook.
const cleanGitEnv = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const tempRoots = [];
after(() => {
	for (const root of tempRoots) rmSync(root, { force: true, recursive: true });
});

function makeRepo(files) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-")));
	const dir = join(root, "work");
	mkdirSync(dir);
	tempRoots.push(root);
	manifests.set(dir, join(root, "fixes.json"));
	const git = (args) =>
		execFileSync("git", ["-C", dir, "-c", "core.hooksPath=/dev/null", ...args], {
			env: cleanGitEnv,
		});
	git(["init", "-q", "-b", "main"]);
	git(["config", "user.email", "eval@example.com"]);
	git(["config", "user.name", "Eval"]);
	for (const [file, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(join(dir, file), content);
	}
	git(["add", "-A"]);
	git(["commit", "-qm", "base"]);
	return dir;
}

function run(work, command, fixes, extra = [], options = {}) {
	const fixesPath = options.fixesPath ?? manifests.get(work);
	writeFileSync(fixesPath, typeof fixes === "string" ? fixes : JSON.stringify({ fixes }));
	const result = spawnSync(
		"node",
		[script, command, "--work", work, "--fixes", fixesPath, ...extra],
		{
			encoding: "utf8",
			env: options.env ?? cleanGitEnv,
		},
	);
	return {
		code: result.status,
		json: result.status === 0 ? JSON.parse(result.stdout) : undefined,
		stderr: result.stderr,
	};
}

function exportPatch(work, out, options = {}) {
	return spawnSync(
		"node",
		[
			script,
			"patch",
			"--work",
			work,
			"--fixes",
			options.fixesPath ?? manifests.get(work),
			"--out",
			out,
		],
		{ encoding: "utf8", env: options.env ?? cleanGitEnv },
	);
}

const read = (work, file) => readFileSync(join(work, file), "utf8");

const createAt = (file) => ({ edits: [{ after: "x", before: "", file }], id: file });

test("applies every fix in order and reports them", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\nconst b = 2\n" });
	const { code, json } = run(work, "apply", [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "const b = 20", before: "const b = 2", file: "src/a.ts" }], id: "2" },
	]);

	assert.equal(code, 0);
	assert.deepEqual(json, { applied: ["1", "2"], failed: [] });
	assert.equal(read(work, "src/a.ts"), "const a = 10\nconst b = 20\n");
});

test("normalizes equivalent paths before applying fixes", () => {
	const work = makeRepo({ "src/a.ts": "one two\n" });
	const { code, json } = run(work, "apply", [
		{ edits: [{ after: "One", before: "one", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "Two", before: "two", file: "./src/a.ts" }], id: "2" },
	]);

	assert.equal(code, 0);
	assert.deepEqual(json, { applied: ["1", "2"], failed: [] });
	assert.equal(read(work, "src/a.ts"), "One Two\n");
});

test("restores HEAD content before applying, so a second run gives the same result", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const fixes = [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
	];

	run(work, "apply", fixes);
	const { json } = run(work, "apply", fixes);

	assert.deepEqual(json.applied, ["1"]);
	assert.equal(read(work, "src/a.ts"), "const a = 10\n");
});

test("fails a fix whole when one of its edits does not match", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n", "src/b.ts": "const b = 2\n" });
	const { json } = run(work, "apply", [
		{
			edits: [
				{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" },
				{ after: "const b = 20", before: "const b = 3", file: "src/b.ts" },
			],
			id: "1",
		},
	]);

	assert.deepEqual(json, {
		applied: [],
		failed: [{ file: "src/b.ts", id: "1", reason: "before text not found" }],
	});
	assert.equal(read(work, "src/a.ts"), "const a = 1\n");
});

test("fails an edit whose before text appears more than once", () => {
	const work = makeRepo({ "src/a.ts": "x()\nx()\n" });
	const { json } = run(work, "apply", [
		{ edits: [{ after: "y()", before: "x()", file: "src/a.ts" }], id: "1" },
	]);

	assert.deepEqual(json.failed, [
		{ file: "src/a.ts", id: "1", reason: "before text is not unique" },
	]);
});

test("refuses to create a file that already exists", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const { json } = run(work, "apply", [
		{ edits: [{ after: "new", before: "", file: "src/a.ts" }], id: "1" },
	]);

	assert.deepEqual(json.failed, [{ file: "src/a.ts", id: "1", reason: "file already exists" }]);
	assert.equal(read(work, "src/a.ts"), "const a = 1\n");
});

test("refuses paths outside the worktree, in .git, or in node_modules", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-deps-")));
	tempRoots.push(outside);
	writeFileSync(join(outside, "dep.js"), "module.exports = 1\n");
	symlinkSync(outside, join(work, "linked"));
	mkdirSync(join(work, "packages/a/node_modules"), { recursive: true });
	symlinkSync(join(work, "packages/a/node_modules"), join(work, "linked-deps"));

	const { json } = run(work, "apply", [
		createAt("../escape.ts"),
		createAt("/tmp/abs.ts"),
		createAt(".git/config2"),
		createAt("node_modules/pkg/index.js"),
		createAt("linked/new.js"),
		createAt("linked-deps/pkg/new.js"),
	]);

	assert.deepEqual(
		json.failed.map(({ id, reason }) => [id, reason]),
		[
			["../escape.ts", "path must stay inside the worktree"],
			["/tmp/abs.ts", "path must be relative"],
			[".git/config2", "path is in .git or node_modules"],
			["node_modules/pkg/index.js", "path is in .git or node_modules"],
			["linked/new.js", "path contains a symlink"],
			["linked-deps/pkg/new.js", "path contains a symlink"],
		],
	);
	assert.equal(existsSync(join(outside, "new.js")), false);
});

test("refuses empty, directory-only, and reserved path aliases", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const { json } = run(work, "apply", [
		{ ...createAt(""), id: "empty" },
		{ ...createAt("."), id: "dot" },
		{ ...createAt("src/"), id: "directory" },
		{ ...createAt("missing/."), id: "directory-dot" },
		{ ...createAt("src/../escape.ts"), id: "traversal" },
		{ ...createAt("./.code-review-fixes.json"), id: "fixes" },
		{ ...createAt("Src/NoDe_MoDuLeS/pkg.ts"), id: "dependencies" },
	]);

	assert.deepEqual(
		json.failed.map(({ id, reason }) => [id, reason]),
		[
			["empty", "path must be relative"],
			["dot", "path must name a file inside the worktree"],
			["directory", "path must name a file inside the worktree"],
			["directory-dot", "path must name a file inside the worktree"],
			["traversal", "path must stay inside the worktree"],
			["fixes", "path is the fixes file"],
			["dependencies", "path is in .git or node_modules"],
		],
	);
});

test("refuses a tracked dangling symlink before creating its target", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-dangling-")));
	tempRoots.push(outside);
	symlinkSync(join(outside, "missing"), join(work, "linked"));
	execFileSync("git", ["-C", work, "-c", "core.hooksPath=/dev/null", "add", "linked"], {
		env: cleanGitEnv,
	});
	execFileSync(
		"git",
		["-C", work, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "add dangling link"],
		{ env: cleanGitEnv },
	);

	const result = run(work, "apply", [createAt("linked/new.js")]);

	assert.equal(result.code, 0);
	assert.deepEqual(result.json.failed, [
		{ file: "linked/new.js", id: "linked/new.js", reason: "path contains a symlink" },
	]);
	assert.equal(existsSync(join(outside, "missing")), false);
});

test("rejects conflicting file and directory destinations before writing", () => {
	const fixes = [
		[
			{
				edits: [
					{ after: "file\n", before: "", file: "src/x" },
					{ after: "child\n", before: "", file: "src/x/y.ts" },
				],
				id: "1",
			},
		],
		[
			{ edits: [{ after: "file\n", before: "", file: "src/x" }], id: "1" },
			{ edits: [{ after: "child\n", before: "", file: "src/x/y.ts" }], id: "2" },
		],
		[
			{ edits: [{ after: "child\n", before: "", file: "src/x/y.ts" }], id: "1" },
			{ edits: [{ after: "file\n", before: "", file: "src/x" }], id: "2" },
		],
		[
			{ edits: [{ after: "file\n", before: "", file: "src/x" }], id: "1" },
			{ edits: [{ after: "sibling\n", before: "", file: "src/x-" }], id: "2" },
			{ edits: [{ after: "child\n", before: "", file: "src/x/y.ts" }], id: "3" },
		],
	];

	for (const manifest of fixes) {
		const work = makeRepo({ "src/a.ts": "const a = 1\n" });
		const result = run(work, "apply", manifest);

		assert.equal(result.code, 2);
		assert.equal(existsSync(join(work, "src/x")), false);
	}
});

test("exits 2 on invalid input", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });

	assert.equal(run(work, "apply", "not json").code, 2);
	assert.equal(run(work, "apply", [{ edits: [], id: "1" }]).code, 2);
	assert.equal(
		run(work, "apply", [{ edits: [{ before: "a", file: "src/a.ts" }], id: "1" }]).code,
		2,
	);
	for (const result of [
		run(work, "apply", [], ["--unknown"]),
		run(work, "apply", [], ["--fixes"]),
	]) {
		assert.equal(result.code, 2);
		assert.match(result.stderr, /^verify\.mjs:/);
		assert.doesNotMatch(result.stderr, /\n\s+at /);
	}
	assert.equal(run(work, "remove", []).code, 2);
	const missingManifest = spawnSync("node", [script, "apply", "--work", work], {
		encoding: "utf8",
		env: cleanGitEnv,
	});
	assert.equal(missingManifest.status, 2);
	assert.match(missingManifest.stderr, /--fixes is required/);
});

test("does not treat a failed oversized HEAD read as a missing file", () => {
	const large = "x".repeat(64 * 1024 * 1024 + 1);
	const work = makeRepo({ "large.txt": large, "src/a.ts": "one\n" });
	const result = run(work, "apply", [
		{ edits: [{ after: "replacement\n", before: "", file: "large.txt" }], id: "large" },
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "small" },
	]);

	assert.equal(result.code, 2);
	assert.equal(readFileSync(join(work, "large.txt"), "utf8").length, large.length);
	assert.equal(read(work, "src/a.ts"), "one\n");
});

test("ignores ambient Git variables when the target is a linked worktree", () => {
	const work = makeRepo({ "src/a.ts": "one\n" });
	const scratch = join(dirname(work), "linked-worktree");
	tempRoots.push(scratch);
	execFileSync(
		"git",
		["-C", work, "-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", scratch, "HEAD"],
		{ env: cleanGitEnv },
	);
	const env = {
		...cleanGitEnv,
		GIT_DIR: join(work, ".git"),
		GIT_INDEX_FILE: join(work, ".git", "index"),
		GIT_WORK_TREE: work,
	};
	const applied = run(
		scratch,
		"apply",
		[{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" }],
		[],
		{ env, fixesPath: join(dirname(scratch), "linked-fixes.json") },
	);
	const fixesPath = join(dirname(scratch), "linked-fixes.json");
	const patchPath = join(work, ".git", "code-review", "linked.patch");
	const patched = spawnSync(
		"node",
		[script, "patch", "--work", scratch, "--fixes", fixesPath, "--out", patchPath],
		{ encoding: "utf8", env },
	);

	assert.equal(applied.code, 0, applied.stderr);
	assert.equal(patched.status, 0, patched.stderr);
	assert.match(readFileSync(patchPath, "utf8"), /\+One/);
	assert.equal(read(work, "src/a.ts"), "one\n");
	assert.equal(
		execFileSync("git", ["-C", work, "diff", "--cached", "--", "src/a.ts"], {
			encoding: "utf8",
			env: cleanGitEnv,
		}),
		"",
	);
	assert.equal(
		execFileSync("git", ["-C", scratch, "diff", "--cached"], {
			encoding: "utf8",
			env: cleanGitEnv,
		}),
		"",
	);
});

test("refuses an edit to the fixes file itself", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const { json } = run(work, "apply", [
		{ edits: [{ after: "x", before: "{", file: ".code-review-fixes.json" }], id: "1" },
	]);

	assert.deepEqual(json.failed, [
		{ file: ".code-review-fixes.json", id: "1", reason: "path is the fixes file" },
	]);
});

test("uses the external manifest without following the checkout's fixes-file symlink", () => {
	const work = makeRepo({ "src/a.ts": "one\n" });
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-manifest-")));
	tempRoots.push(outside);
	const target = join(outside, "written.json");
	symlinkSync(target, join(work, fixesFile));

	const result = run(work, "apply", [
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" },
	]);

	assert.equal(result.code, 0, result.stderr);
	assert.deepEqual(result.json, { applied: ["1"], failed: [] });
	assert.equal(lstatSync(join(work, fixesFile)).isSymbolicLink(), true);
	assert.equal(existsSync(target), false);
	const patch = exportPatch(work, join(work, ".git", "code-review", "external-manifest.patch"));
	assert.equal(patch.status, 0, patch.stderr);
	assert.equal(lstatSync(join(work, fixesFile)).isSymbolicLink(), true);
	assert.equal(existsSync(target), false);
});

test("refuses a fixes manifest inside the worktree", () => {
	const work = makeRepo({ "src/a.ts": "one\n" });
	const fixesPath = join(work, "local-fixes.json");
	const result = run(
		work,
		"apply",
		[{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" }],
		[],
		{ fixesPath },
	);

	assert.equal(result.code, 2);
	assert.match(result.stderr, /--fixes must be outside the worktree/);
	assert.equal(read(work, "src/a.ts"), "one\n");
});

test("rejects symlinked patch directories and files without changing their targets", () => {
	const work = makeRepo({ "src/a.ts": "one\n" });
	run(work, "apply", [{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" }]);
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-patch-")));
	tempRoots.push(outside);
	const codeReview = join(work, ".git", "code-review");
	symlinkSync(outside, codeReview);

	const throughDirectory = spawnSync(
		"node",
		[
			script,
			"patch",
			"--work",
			work,
			"--fixes",
			manifests.get(work),
			"--out",
			join(codeReview, "directory.patch"),
		],
		{ encoding: "utf8", env: cleanGitEnv },
	);
	assert.equal(throughDirectory.status, 2);
	assert.equal(existsSync(join(outside, "directory.patch")), false);

	rmSync(codeReview);
	symlinkSync(join(outside, "missing-directory"), codeReview);
	const danglingDirectory = exportPatch(work, join(codeReview, "dangling-directory.patch"));
	assert.equal(danglingDirectory.status, 2);
	assert.equal(existsSync(join(outside, "missing-directory")), false);

	rmSync(codeReview);
	mkdirSync(codeReview);
	const previous = join(outside, "previous.patch");
	writeFileSync(previous, "previous");
	const patchFile = join(codeReview, "file.patch");
	symlinkSync(previous, patchFile);
	const throughFile = spawnSync(
		"node",
		[script, "patch", "--work", work, "--fixes", manifests.get(work), "--out", patchFile],
		{ encoding: "utf8", env: cleanGitEnv },
	);

	assert.equal(throughFile.status, 2);
	assert.equal(lstatSync(patchFile).isSymbolicLink(), true);
	assert.equal(readFileSync(previous, "utf8"), "previous");

	const danglingFile = join(codeReview, "dangling.patch");
	symlinkSync(join(outside, "missing.patch"), danglingFile);
	const throughDanglingFile = exportPatch(work, danglingFile);
	assert.equal(throughDanglingFile.status, 2);
	assert.equal(existsSync(join(outside, "missing.patch")), false);
});

test("exports only final manifest files with literal pathspecs", () => {
	const work = makeRepo({
		".gitignore": "ignored.test\n",
		"src/[a].ts": "literal\n",
		"src/a.ts": "one\n",
	});
	const applied = run(work, "apply", [
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "test('a')\n", before: "", file: "ignored.test" }], id: "2" },
		{ edits: [{ after: "Literal\n", before: "literal\n", file: "src/[a].ts" }], id: "3" },
	]);
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-nested-deps-")));
	tempRoots.push(outside);
	writeFileSync(join(outside, "pkg.js"), "module.exports = 1\n");
	mkdirSync(join(work, "packages/a"), { recursive: true });
	symlinkSync(outside, join(work, "packages/a/node_modules"));
	writeFileSync(join(work, "result.xml"), "<result />\n");
	writeFileSync(join(work, "src/unrelated.txt"), "unrelated\n");
	execFileSync("git", ["-C", work, "-c", "core.hooksPath=/dev/null", "add", "src/unrelated.txt"], {
		env: cleanGitEnv,
	});
	const out = join(work, ".git", "code-review", "scoped.patch");
	const result = exportPatch(work, out);

	assert.equal(applied.code, 0, applied.stderr);
	assert.equal(result.status, 0, result.stderr);
	const patch = readFileSync(out, "utf8");
	assert.match(patch, /diff --git a\/src\/a\.ts b\/src\/a\.ts/);
	assert.match(patch, /diff --git a\/src\/\[a\]\.ts b\/src\/\[a\]\.ts/);
	assert.match(patch, /diff --git a\/ignored\.test b\/ignored\.test/);
	assert.doesNotMatch(patch, /result\.xml|node_modules|unrelated/);
	assert.equal(
		execFileSync("git", ["-C", work, "diff", "--cached", "--name-only"], {
			encoding: "utf8",
			env: cleanGitEnv,
		}),
		"src/unrelated.txt\n",
	);

	const clean = makeRepo({
		".gitignore": "ignored.test\n",
		"src/[a].ts": "literal\n",
		"src/a.ts": "one\n",
	});
	execFileSync("git", ["-C", clean, "apply", "--check", out], { env: cleanGitEnv });
});

test("refuses to export a failed or subsequently modified manifest file", () => {
	const work = makeRepo({ "src/a.ts": "one\n" });
	const applied = run(work, "apply", [
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" },
	]);
	const out = join(work, ".git", "code-review", "checked.patch");
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, "previous");
	writeFileSync(join(work, "src/a.ts"), "Two\n");
	const changed = exportPatch(work, out);

	assert.equal(applied.code, 0, applied.stderr);
	assert.equal(changed.status, 2);
	assert.match(changed.stderr, /src\/a\.ts/);
	assert.equal(readFileSync(out, "utf8"), "previous");

	const failedWork = makeRepo({ "src/a.ts": "one\n" });
	run(failedWork, "apply", [
		{ edits: [{ after: "One\n", before: "missing\n", file: "src/a.ts" }], id: "1" },
	]);
	const failedOut = join(failedWork, ".git", "code-review", "failed.patch");
	const failed = exportPatch(failedWork, failedOut);

	assert.equal(failed.status, 2);
	assert.match(failed.stderr, /before text not found/);
	assert.equal(existsSync(failedOut), false);
});

test("returns no patch for an empty or net-zero result without replacing prior output", () => {
	const emptyWork = makeRepo({ "src/a.ts": "one\n" });
	const emptyOut = join(emptyWork, ".git", "code-review", "empty.patch");
	writeFileSync(manifests.get(emptyWork), JSON.stringify({ fixes: [] }));
	const empty = exportPatch(emptyWork, emptyOut);

	assert.equal(empty.status, 0, empty.stderr);
	assert.deepEqual(JSON.parse(empty.stdout), { bytes: 0, patch: null });
	assert.equal(existsSync(emptyOut), false);

	const netZeroWork = makeRepo({ "src/a.ts": "one\n" });
	const applied = run(netZeroWork, "apply", [
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "one\n", before: "One\n", file: "src/a.ts" }], id: "2" },
	]);
	const netZeroOut = join(netZeroWork, ".git", "code-review", "net-zero.patch");
	mkdirSync(dirname(netZeroOut), { recursive: true });
	writeFileSync(netZeroOut, "previous");
	const netZero = exportPatch(netZeroWork, netZeroOut);

	assert.equal(applied.code, 0, applied.stderr);
	assert.equal(netZero.status, 0, netZero.stderr);
	assert.deepEqual(JSON.parse(netZero.stdout), { bytes: 0, patch: null });
	assert.equal(readFileSync(netZeroOut, "utf8"), "previous");
});

test("writes a patch with new files to the code-review directory, leaving out the fixes file and node_modules", () => {
	const work = makeRepo({ ".gitignore": "", "src/a.ts": "const a = 1\n" });
	symlinkSync(tmpdir(), join(work, "node_modules"));
	run(work, "apply", [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "test('a', () => {})\n", before: "", file: "src/a.test.ts" }], id: "2" },
	]);
	const out = join(work, ".git", "code-review", "feat-x.patch");

	const result = spawnSync(
		"node",
		[script, "patch", "--work", work, "--fixes", manifests.get(work), "--out", out],
		{ encoding: "utf8", env: cleanGitEnv },
	);

	assert.equal(result.status, 0, result.stderr);
	const patch = readFileSync(out, "utf8");
	assert.match(patch, /\+const a = 10/);
	assert.match(patch, /b\/src\/a\.test\.ts/);
	assert.doesNotMatch(patch, /code-review-fixes|node_modules/);
});

test("writes the patch when the repository ignores node_modules", () => {
	const work = makeRepo({ ".gitignore": "node_modules\n", "src/a.ts": "const a = 1\n" });
	symlinkSync(tmpdir(), join(work, "node_modules"));
	run(work, "apply", [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
	]);
	const out = join(work, ".git", "code-review", "feat-x.patch");

	const result = spawnSync(
		"node",
		[script, "patch", "--work", work, "--fixes", manifests.get(work), "--out", out],
		{ encoding: "utf8", env: cleanGitEnv },
	);

	assert.equal(result.status, 0, result.stderr);
	assert.match(readFileSync(out, "utf8"), /\+const a = 10/);
	assert.doesNotMatch(readFileSync(out, "utf8"), /code-review-fixes|node_modules/);
});

test("refuses a patch path outside the code-review directory", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	writeFileSync(manifests.get(work), JSON.stringify({ fixes: [] }));

	for (const out of [
		join(work, "x.patch"),
		join(work, ".git", "code-review", "x.txt"),
		join(work, ".git", "hooks", "x.patch"),
	]) {
		const result = spawnSync(
			"node",
			[script, "patch", "--work", work, "--fixes", manifests.get(work), "--out", out],
			{ encoding: "utf8", env: cleanGitEnv },
		);
		assert.equal(result.status, 2, out);
	}
});

test("removes a file an earlier run created when the revised fixes file drops that fix", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const created = run(work, "apply", [
		{ edits: [{ after: "test('a', () => {})\n", before: "", file: "src/a.test.ts" }], id: "1" },
	]);
	assert.deepEqual(created.json.applied, ["1"]);
	assert.equal(read(work, "src/a.test.ts"), "test('a', () => {})\n");

	const { json } = run(work, "apply", [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "2" },
	]);

	assert.deepEqual(json, { applied: ["2"], failed: [] });
	assert.equal(existsSync(join(work, "src/a.test.ts")), false);
	assert.equal(existsSync(join(work, fixesFile)), false);
	assert.equal(existsSync(manifests.get(work)), true);
});

test("removes ignored files from a previous apply before applying the revised manifest", () => {
	const work = makeRepo({ ".gitignore": "src/ignored.test\n", "src/a.ts": "one\n" });
	run(work, "apply", [
		{ edits: [{ after: "test('old')\n", before: "", file: "src/ignored.test" }], id: "1" },
	]);
	const revised = run(work, "apply", [
		{ edits: [{ after: "One\n", before: "one\n", file: "src/a.ts" }], id: "2" },
	]);

	assert.equal(revised.code, 0, revised.stderr);
	assert.equal(existsSync(join(work, "src/ignored.test")), false);
	assert.equal(read(work, "src/a.ts"), "One\n");
});

test("preserves executable mode when applying and resetting a file", () => {
	const work = makeRepo({ "script.sh": "echo old\n" });
	chmodSync(join(work, "script.sh"), 0o755);
	execFileSync("git", ["-C", work, "-c", "core.hooksPath=/dev/null", "add", "script.sh"], {
		env: cleanGitEnv,
	});
	execFileSync(
		"git",
		["-C", work, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "make script executable"],
		{ env: cleanGitEnv },
	);
	const applied = run(work, "apply", [
		{ edits: [{ after: "echo new\n", before: "echo old\n", file: "script.sh" }], id: "1" },
	]);

	assert.equal(applied.code, 0, applied.stderr);
	assert.equal(statSync(join(work, "script.sh")).mode & 0o777, 0o755);
	const reset = run(work, "apply", []);
	assert.equal(reset.code, 0, reset.stderr);
	assert.equal(statSync(join(work, "script.sh")).mode & 0o777, 0o755);
});
