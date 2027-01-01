import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const script = join(import.meta.dirname, "..", "scripts", "failures.mjs");

// Stands in for gh: logs its argv and answers with the next canned response.
const FAKE_GH = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.FAKE_GH_ROOT;
const log = join(root, "calls.jsonl");
const index = existsSync(log) ? readFileSync(log, "utf8").split("\\n").filter(Boolean).length : 0;
appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");
const response = JSON.parse(readFileSync(join(root, "responses.json"), "utf8"))[index];
if (!response) {
	process.stderr.write("unexpected gh call " + index);
	process.exitCode = 99;
} else {
	process.stdout.write(typeof response.stdout === "string" ? response.stdout : JSON.stringify(response.stdout ?? ""));
	process.stderr.write(response.stderr ?? "");
	process.exitCode = response.code ?? 0;
}
`;

const roots = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function sandbox(responses) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "ci-fix-")));
	roots.push(root);
	mkdirSync(join(root, "bin"));
	writeFileSync(join(root, "responses.json"), JSON.stringify(responses));
	writeFileSync(join(root, "fake-gh.mjs"), FAKE_GH);
	const gh = join(root, "bin", "gh");
	writeFileSync(gh, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "fake-gh.mjs")}" "$@"\n`);
	chmodSync(gh, 0o755);
	return root;
}

function run(root, args) {
	const result = spawnSync(process.execPath, [script, ...args], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, FAKE_GH_ROOT: root },
	});
	const log = join(root, "calls.jsonl");
	const calls = existsSync(log)
		? readFileSync(log, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line))
		: [];
	const summaryFile = join(root, "out", "summary.json");
	const summary = existsSync(summaryFile) ? JSON.parse(readFileSync(summaryFile, "utf8")) : null;
	return { code: result.status, stdout: result.stdout, stderr: result.stderr, calls, summary };
}

const RUN_URL = (id) => `https://github.com/acme/app/actions/runs/${id}`;
const JOB_URL = (id, job) => `${RUN_URL(id)}/job/${job}`;

function check(
	name,
	conclusion,
	{ status = "COMPLETED", failedStep = null, runId = 11, jobId = 1 } = {},
) {
	return {
		name,
		status,
		conclusion,
		detailsUrl: JOB_URL(runId, jobId),
		steps: {
			nodes: [
				{ name: "Set up job", conclusion: "SUCCESS" },
				...(failedStep ? [{ name: failedStep, conclusion: "FAILURE" }] : []),
				{ name: "Post checkout", conclusion: failedStep ? "SKIPPED" : "SUCCESS" },
			],
		},
	};
}

function suite(workflow, runId, checks, { status = "COMPLETED", conclusion = "FAILURE" } = {}) {
	return {
		status,
		conclusion,
		app: { name: "GitHub Actions" },
		workflowRun: { databaseId: runId, url: RUN_URL(runId), event: "pull_request", workflow },
		checkRuns: { nodes: checks },
	};
}

const CI = { databaseId: 100, name: "CI" };
const LINT = { databaseId: 200, name: "Lint" };
const E2E = { databaseId: 300, name: "E2E" };

const defaultBranchRef = {
	name: "main",
	target: {
		oid: "main-sha",
		checkSuites: {
			nodes: [
				{
					status: "COMPLETED",
					conclusion: "SUCCESS",
					workflowRun: { url: RUN_URL(1), workflow: CI },
				},
				{ status: "COMPLETED", conclusion: "SUCCESS", workflowRun: null },
			],
		},
	},
};

// 70 lines for one step, so the excerpt keeps only the last 60.
const failedLog = [
	...Array.from(
		{ length: 70 },
		(_, i) =>
			`test (ubuntu)\tRun tests\t2027-01-01T10:00:${String(i % 60).padStart(2, "0")}.1234567Z line ${i}`,
	),
	"test (ubuntu)\tRun tests\t2027-01-01T10:01:00.0000000Z \u001B[31mFAIL\u001B[0m src/a.test.ts\twith a tab",
	"test (ubuntu)\tBuild\t2027-01-01T10:01:01.0000000Z error TS2322",
	"",
].join("\n");

const prResponse = {
	stdout: {
		data: {
			repository: {
				defaultBranchRef,
				pullRequest: {
					url: "https://github.com/acme/app/pull/7",
					headRefName: "feature",
					commits: {
						nodes: [
							{
								commit: {
									oid: "head-sha",
									checkSuites: {
										nodes: [
											suite(CI, 11, [
												check("test (ubuntu)", "FAILURE", { failedStep: "Run tests" }),
												check("test (macos)", "CANCELLED", { jobId: 2 }),
												check("build", "SUCCESS", { jobId: 3 }),
											]),
											suite(LINT, 12, [check("lint", "SUCCESS", { runId: 12 })], {
												conclusion: "SUCCESS",
											}),
											suite(
												E2E,
												13,
												[
													check("e2e (ios)", "FAILURE", { runId: 13, failedStep: "Detox" }),
													check("e2e (android)", null, {
														runId: 13,
														jobId: 4,
														status: "IN_PROGRESS",
													}),
												],
												{ status: "IN_PROGRESS", conclusion: null },
											),
											{
												status: "COMPLETED",
												conclusion: "FAILURE",
												app: { name: "External CI" },
												workflowRun: null,
												checkRuns: {
													nodes: [
														{
															name: "deploy-preview",
															status: "COMPLETED",
															conclusion: "FAILURE",
															detailsUrl: "https://ci.example.com/1",
															steps: { nodes: [] },
														},
													],
												},
											},
											{
												status: "QUEUED",
												conclusion: null,
												app: { name: "Other" },
												workflowRun: null,
												checkRuns: { nodes: [] },
											},
										],
									},
								},
							},
						],
					},
				},
			},
		},
	},
};

test("a PR gathers failing jobs, logs and the default branch in one call plus one per completed failing run", () => {
	const root = sandbox([prResponse, { stdout: failedLog }]);
	const { code, stderr, stdout, calls, summary } = run(root, [
		"--pr",
		"https://github.com/acme/app/pull/7",
		"--out",
		join(root, "out"),
	]);
	assert.equal(code, 0, stderr);

	assert.equal(calls.length, 2);
	assert.deepEqual(calls[0].slice(0, 2), ["api", "graphql"]);
	assert.ok(calls[0].includes("number=7"));
	assert.deepEqual(calls[1], ["run", "view", "11", "-R", "acme/app", "--log-failed"]);

	assert.deepEqual(summary.target, {
		pr: "https://github.com/acme/app/pull/7",
		run: null,
		headBranch: "feature",
		headSha: "head-sha",
	});
	assert.deepEqual(
		summary.failing.map((f) => [
			f.workflow?.name ?? f.app,
			f.jobs.map((j) => [j.name, j.failedSteps]),
		]),
		[
			["CI", [["test (ubuntu)", ["Run tests"]]]],
			["E2E", [["e2e (ios)", ["Detox"]]]],
			["External CI", [["deploy-preview", []]]],
		],
	);

	const [ci, e2e, external] = summary.failing;
	assert.equal(ci.onDefaultBranch.conclusion, "success");
	assert.equal(ci.logFile, join(root, "out", "run-11.log"));
	assert.equal(readFileSync(ci.logFile, "utf8"), failedLog);
	const [tests, build] = ci.logExcerpts;
	assert.equal(tests.step, "Run tests");
	assert.equal(tests.totalLines, 71);
	const lines = tests.excerpt.split("\n");
	assert.equal(lines.length, 60);
	assert.equal(lines[0], "line 11");
	assert.equal(lines.at(-1), "FAIL src/a.test.ts\twith a tab");
	assert.equal(build.excerpt, "error TS2322");

	assert.equal(e2e.onDefaultBranch, null);
	assert.match(e2e.logError, /still in progress/);
	assert.match(external.logError, /not a GitHub Actions run/);

	assert.deepEqual(summary.cancelled, [
		{ workflow: "CI", job: "test (macos)", url: JOB_URL(11, 2) },
	]);
	assert.deepEqual(
		summary.pending.map((p) => [p.workflow, p.job, p.status]),
		[["E2E", "e2e (android)", "in_progress"]],
	);
	assert.equal(summary.passed, 2);
	assert.deepEqual(
		summary.defaultBranch.workflows.map((w) => w.name),
		["CI"],
	);

	const short = JSON.parse(stdout);
	assert.deepEqual(short.failing[0].jobs, ["test (ubuntu): Run tests"]);
	assert.equal(short.failing[0].onDefaultBranch, "success");
});

test("a run URL reads the run, the default branch and the failed log", () => {
	const view = {
		databaseId: 99,
		url: RUN_URL(99),
		event: "push",
		status: "completed",
		conclusion: "failure",
		headBranch: "feature",
		headSha: "run-sha",
		workflowName: "CI",
		workflowDatabaseId: 100,
		jobs: [
			{
				name: "test (ubuntu)",
				status: "completed",
				conclusion: "failure",
				url: JOB_URL(99, 5),
				steps: [
					{ name: "Set up job", conclusion: "success" },
					{ name: "Run tests", conclusion: "failure" },
				],
			},
			{ name: "build", status: "completed", conclusion: "success", url: JOB_URL(99, 6), steps: [] },
		],
	};
	const root = sandbox([
		{ stdout: view },
		{ stdout: { data: { repository: { defaultBranchRef } } } },
		{ stdout: failedLog },
	]);
	const { code, stderr, calls, summary } = run(root, [
		"--run",
		`${RUN_URL(99)}/job/5`,
		"--out",
		join(root, "out"),
	]);
	assert.equal(code, 0, stderr);
	assert.deepEqual(calls[0].slice(0, 5), ["run", "view", "99", "-R", "acme/app"]);
	assert.deepEqual(calls[1].slice(0, 2), ["api", "graphql"]);
	assert.deepEqual(calls[2], ["run", "view", "99", "-R", "acme/app", "--log-failed"]);
	assert.equal(summary.target.headSha, "run-sha");
	assert.deepEqual(summary.failing[0].jobs[0].failedSteps, ["Run tests"]);
	assert.equal(summary.failing[0].onDefaultBranch.conclusion, "success");
	assert.equal(summary.passed, 1);
});

test("a failed log download is recorded and the rest is still written", () => {
	const root = sandbox([prResponse, { code: 1, stderr: "HTTP 410: logs expired" }]);
	const { code, stderr, summary } = run(root, ["--pr", "acme/app#7", "--out", join(root, "out")]);
	assert.equal(code, 0, stderr);
	assert.match(summary.failing[0].logError, /logs expired/);
	assert.equal(summary.failing[0].logFile, null);
});

test("bad arguments exit 2 before calling gh", () => {
	const root = sandbox([]);
	for (const args of [
		["--out", join(root, "out")],
		["--pr", "acme/app#7", "--run", RUN_URL(1), "--out", join(root, "out")],
		["--run", "https://github.com/acme/app/pull/7", "--out", join(root, "out")],
	]) {
		const { code, calls } = run(root, args);
		assert.equal(code, 2, args.join(" "));
		assert.equal(calls.length, 0);
	}
});

test("a failed GraphQL call exits 2 with gh's message", () => {
	const root = sandbox([{ code: 1, stderr: "Could not resolve to a PullRequest" }]);
	const { code, stderr, summary } = run(root, ["--pr", "acme/app#7", "--out", join(root, "out")]);
	assert.equal(code, 2);
	assert.match(stderr, /Could not resolve to a PullRequest/);
	assert.equal(summary, null);
});
