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

const script = join(import.meta.dirname, "..", "scripts", "threads.mjs");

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
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pr-comments-")));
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
	return { code: result.status, stdout: result.stdout, stderr: result.stderr, calls };
}

// The -f/-F fields of one gh call, without the query text.
function fields(call) {
	const result = {};
	for (let i = 0; i < call.length; i += 1) {
		if (call[i] !== "-f" && call[i] !== "-F") continue;
		const [key, ...value] = call[i + 1].split("=");
		if (key !== "query") result[key] = value.join("=");
	}
	return result;
}

const actor = (login, type = "User") => ({ login, type });

function comment(id, login, { type = "User", pending = false } = {}) {
	return {
		id,
		author: actor(login, type),
		body: `body of ${id}`,
		createdAt: "2027-01-01T00:00:00Z",
		url: `https://github.com/acme/app/pull/7#discussion_${id}`,
		pullRequestReview: { state: pending ? "PENDING" : "COMMENTED" },
	};
}

function thread(
	id,
	comments,
	{ resolved = false, outdated = false, total = comments.length } = {},
) {
	return {
		id,
		isResolved: resolved,
		isOutdated: outdated,
		path: "src/app.ts",
		line: outdated ? null : 12,
		startLine: null,
		originalLine: 12,
		subjectType: "LINE",
		comments: { totalCount: total, nodes: comments },
	};
}

const page = (nodes, next = null) => ({
	pageInfo: { hasNextPage: Boolean(next), endCursor: next },
	nodes,
});

function response(connections) {
	return {
		stdout: {
			data: {
				repository: {
					pullRequest: {
						id: "PR_node",
						url: "https://github.com/acme/app/pull/7",
						title: "Add export",
						state: "OPEN",
						isDraft: false,
						headRefName: "feature",
						headRefOid: "abc123",
						baseRefName: "main",
						author: { login: "dev" },
						...connections,
					},
				},
			},
		},
	};
}

const review = (id, state, body, author = actor("reviewer-bot", "Bot")) => ({
	id,
	author,
	state,
	body,
	submittedAt: "2027-01-01T00:00:00Z",
	url: `https://github.com/acme/app/pull/7#pullrequestreview-${id}`,
	commit: { oid: "abc123" },
});

const issueComment = (id) => ({
	id,
	author: actor("dev"),
	body: "ping",
	createdAt: "2027-01-01T00:00:00Z",
	url: `https://github.com/acme/app/pull/7#issuecomment-${id}`,
});

const firstPage = response({
	reviewThreads: page([
		thread("T1", [
			comment("C1", "reviewer-bot", { type: "Bot" }),
			comment("C2", "dev", { pending: true }),
		]),
		thread("T2", [comment("C3", "human")], { outdated: true }),
		thread("T3", [comment("C4", "human")], { resolved: true, total: 150 }),
	]),
	reviews: page([
		review("R1", "COMMENTED", "Overview"),
		review("R2", "COMMENTED", ""),
		review("R3", "APPROVED", ""),
	]),
	comments: page([issueComment("I1")]),
});

test("one gh call groups threads by state and keeps review bodies", () => {
	const root = sandbox([firstPage]);
	const out = join(root, "threads.json");
	const { code, stderr, stdout, calls } = run(root, [
		"--pr",
		"https://github.com/acme/app/pull/7",
		"--out",
		out,
	]);
	assert.equal(code, 0, stderr);

	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0].slice(0, 2), ["api", "graphql"]);
	assert.ok(!calls[0].includes("--hostname"));
	assert.deepEqual(fields(calls[0]), {
		owner: "acme",
		name: "app",
		number: "7",
		threads: "true",
		reviews: "true",
		comments: "true",
	});

	const data = JSON.parse(readFileSync(out, "utf8"));
	assert.deepEqual(
		[data.unresolved, data.outdated, data.resolved].map((list) => list.map((t) => t.id)),
		[["T1"], ["T2"], ["T3"]],
	);
	const [t1] = data.unresolved;
	assert.equal(t1.author, "reviewer-bot");
	assert.equal(t1.bot, true);
	assert.deepEqual(
		t1.comments.map((c) => c.pending),
		[false, true],
	);
	assert.equal(data.resolved[0].truncated, true);
	assert.deepEqual(
		data.reviews.map((r) => r.id),
		["R1", "R3"],
	);
	assert.equal(data.comments[0].id, "I1");
	assert.equal(data.pr.headRefOid, "abc123");
	assert.equal(data.pr.id, "PR_node");
	assert.equal(data.new, undefined);

	const summary = JSON.parse(stdout);
	assert.deepEqual(summary.counts, {
		unresolved: 1,
		outdated: 1,
		resolved: 1,
		reviews: 2,
		comments: 1,
	});
	assert.equal(summary.out, out);
});

test("later pages fetch only the connections that have more", () => {
	const root = sandbox([
		response({
			reviewThreads: page([thread("T1", [comment("C1", "a")])], "CURSOR1"),
			reviews: page([]),
			comments: page([]),
		}),
		response({ reviewThreads: page([thread("T2", [comment("C2", "b")])]) }),
	]);
	const out = join(root, "threads.json");
	const { code, stderr, calls } = run(root, ["--pr", "acme/app#7", "--out", out]);
	assert.equal(code, 0, stderr);
	assert.equal(calls.length, 2);
	assert.deepEqual(fields(calls[1]), {
		owner: "acme",
		name: "app",
		number: "7",
		threads: "true",
		threadsAfter: "CURSOR1",
		reviews: "false",
		comments: "false",
	});
	assert.deepEqual(
		JSON.parse(readFileSync(out, "utf8")).unresolved.map((t) => t.id),
		["T1", "T2"],
	);
});

test("--previous lists new threads, replies, reviews and comments", () => {
	const root = sandbox([firstPage]);
	const previous = join(root, "before.json");
	writeFileSync(
		previous,
		JSON.stringify({
			unresolved: [{ id: "T1", comments: [{ id: "C1" }] }],
			outdated: [{ id: "T2", comments: [{ id: "C3" }] }],
			resolved: [],
			reviews: [{ id: "R1" }],
			comments: [],
		}),
	);
	const out = join(root, "after.json");
	const { code, stderr, stdout } = run(root, [
		"--pr",
		"acme/app#7",
		"--out",
		out,
		"--previous",
		previous,
	]);
	assert.equal(code, 0, stderr);
	const summary = JSON.parse(stdout);
	assert.deepEqual(
		summary.new.map((item) => [item.kind, item.threadId ?? item.id, item.author]),
		[
			["reply", "T1", "dev"],
			["thread", "T3", "human"],
			["review", "R3", "reviewer-bot"],
			["comment", "I1", "dev"],
		],
	);
	assert.equal(summary.counts.new, 4);
});

test("an enterprise URL passes its host to gh", () => {
	const root = sandbox([firstPage]);
	const { code, stderr, calls } = run(root, [
		"--pr",
		"https://git.example.com/acme/app/pull/7",
		"--out",
		join(root, "threads.json"),
	]);
	assert.equal(code, 0, stderr);
	const at = calls[0].indexOf("--hostname");
	assert.equal(calls[0][at + 1], "git.example.com");
});

test("a bad PR reference exits 2 before calling gh", () => {
	const root = sandbox([]);
	const { code, stderr, calls } = run(root, ["--pr", "seven", "--out", join(root, "threads.json")]);
	assert.equal(code, 2);
	assert.match(stderr, /--pr must be/);
	assert.equal(calls.length, 0);
});

test("a gh failure exits 2 with gh's message", () => {
	const root = sandbox([{ code: 1, stderr: "Could not resolve to a Repository" }]);
	const out = join(root, "threads.json");
	const { code, stderr } = run(root, ["--pr", "acme/app#7", "--out", out]);
	assert.equal(code, 2);
	assert.match(stderr, /Could not resolve to a Repository/);
	assert.equal(existsSync(out), false);
});
