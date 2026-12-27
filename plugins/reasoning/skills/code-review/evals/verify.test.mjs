import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const script = join(import.meta.dirname, "..", "scripts", "verify.mjs");

// Clear repo-scoped GIT_* vars set when tests run inside a git pre-commit hook.
const cleanGitEnv = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const tempRoots = [];
after(() => {
	for (const root of tempRoots) rmSync(root, { force: true, recursive: true });
});

function makeRepo(files) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "code-review-verify-")));
	tempRoots.push(dir);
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

function run(work, command, fixes, extra = []) {
	writeFileSync(
		join(work, ".code-review-fixes.json"),
		typeof fixes === "string" ? fixes : JSON.stringify({ fixes }),
	);
	const result = spawnSync("node", [script, command, "--work", work, ...extra], {
		encoding: "utf8",
		env: cleanGitEnv,
	});
	return {
		code: result.status,
		json: result.status === 0 ? JSON.parse(result.stdout) : undefined,
		stderr: result.stderr,
	};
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
	assert.deepEqual(json, { applied: ["1", "2"], failed: [], skipped: [] });
	assert.equal(read(work, "src/a.ts"), "const a = 10\nconst b = 20\n");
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

test("leaves out the excepted fix and restores its file to HEAD", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n", "src/b.ts": "const b = 2\n" });
	const fixes = [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "const b = 20", before: "const b = 2", file: "src/b.ts" }], id: "2" },
	];
	run(work, "apply", fixes);

	const { json } = run(work, "apply", fixes, ["--except", "1"]);

	assert.deepEqual(json, { applied: ["2"], failed: [], skipped: ["1"] });
	assert.equal(read(work, "src/a.ts"), "const a = 1\n");
	assert.equal(read(work, "src/b.ts"), "const b = 20\n");
});

test("creates a new file and removes it again on reset", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });
	const fixes = [
		{ edits: [{ after: "test('a', () => {})\n", before: "", file: "src/a.test.ts" }], id: "1" },
	];

	const applied = run(work, "apply", fixes);
	assert.deepEqual(applied.json.applied, ["1"]);
	assert.equal(read(work, "src/a.test.ts"), "test('a', () => {})\n");

	const reset = run(work, "reset", fixes);
	assert.deepEqual(reset.json, { applied: [], failed: [], skipped: [] });
	assert.equal(existsSync(join(work, "src/a.test.ts")), false);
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
		skipped: [],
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

	const { json } = run(work, "apply", [
		createAt("../escape.ts"),
		createAt("/tmp/abs.ts"),
		createAt(".git/config2"),
		createAt("node_modules/pkg/index.js"),
		createAt("linked/new.js"),
	]);

	assert.deepEqual(
		json.failed.map(({ id, reason }) => [id, reason]),
		[
			["../escape.ts", "path must stay inside the worktree"],
			["/tmp/abs.ts", "path must be relative"],
			[".git/config2", "path is in .git or node_modules"],
			["node_modules/pkg/index.js", "path is in .git or node_modules"],
			["linked/new.js", "path resolves outside the worktree"],
		],
	);
	assert.equal(existsSync(join(outside, "new.js")), false);
});

test("exits 2 on invalid input", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });

	assert.equal(run(work, "apply", "not json").code, 2);
	assert.equal(run(work, "apply", [{ edits: [], id: "1" }]).code, 2);
	assert.equal(
		run(work, "apply", [{ edits: [{ before: "a", file: "src/a.ts" }], id: "1" }]).code,
		2,
	);
	assert.equal(run(work, "remove", []).code, 2);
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

test("writes a patch with new files to the code-review directory, leaving out the fixes file and node_modules", () => {
	const work = makeRepo({ ".gitignore": "", "src/a.ts": "const a = 1\n" });
	symlinkSync(tmpdir(), join(work, "node_modules"));
	run(work, "apply", [
		{ edits: [{ after: "const a = 10", before: "const a = 1", file: "src/a.ts" }], id: "1" },
		{ edits: [{ after: "test('a', () => {})\n", before: "", file: "src/a.test.ts" }], id: "2" },
	]);
	const out = join(work, ".git", "code-review", "feat-x.patch");

	const result = spawnSync("node", [script, "patch", "--work", work, "--out", out], {
		encoding: "utf8",
		env: cleanGitEnv,
	});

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

	const result = spawnSync("node", [script, "patch", "--work", work, "--out", out], {
		encoding: "utf8",
		env: cleanGitEnv,
	});

	assert.equal(result.status, 0, result.stderr);
	assert.match(readFileSync(out, "utf8"), /\+const a = 10/);
	assert.doesNotMatch(readFileSync(out, "utf8"), /code-review-fixes|node_modules/);
});

test("refuses a patch path outside the code-review directory", () => {
	const work = makeRepo({ "src/a.ts": "const a = 1\n" });

	for (const out of [
		join(work, "x.patch"),
		join(work, ".git", "code-review", "x.txt"),
		join(work, ".git", "hooks", "x.patch"),
	]) {
		const result = spawnSync("node", [script, "patch", "--work", work, "--out", out], {
			encoding: "utf8",
			env: cleanGitEnv,
		});
		assert.equal(result.status, 2, out);
	}
});
