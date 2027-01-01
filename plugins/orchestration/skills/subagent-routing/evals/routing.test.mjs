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
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { decide, githubRepo } from "../scripts/routing.mjs";

const script = join(import.meta.dirname, "..", "scripts", "routing.mjs");

const roots = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Each test gets its own state dir, config dir and two sibling project dirs.
function sandbox() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "subagent-routing-")));
	roots.push(root);
	const dirs = {
		root,
		state: join(root, "state"),
		config: join(root, "config"),
		work: join(root, "work"),
		workOther: join(root, "work-other"),
	};
	for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
	return dirs;
}

function run(dirs, args, { cwd = dirs.work, env = {} } = {}) {
	const result = spawnSync(process.execPath, [script, ...args], {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			// No git on the PATH, so the script never runs real git in a test.
			PATH: join(dirs.root, "no-bin"),
			SUBAGENT_ROUTING_STATE_DIR: dirs.state,
			SUBAGENT_ROUTING_CONFIG_DIR: dirs.config,
			...env,
		},
	});
	return {
		code: result.status,
		stderr: result.stderr,
		json: result.status === 0 ? JSON.parse(result.stdout) : null,
	};
}

// Runs a command that must succeed and returns its JSON output.
function ok(dirs, args, options) {
	const { code, stderr, json } = run(dirs, args, options);
	assert.equal(code, 0, stderr);
	return json;
}

function ledgerLines(dirs) {
	try {
		return readFileSync(join(dirs.state, "ledger.jsonl"), "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}

function writeLedger(dirs, entries) {
	writeFileSync(
		join(dirs.state, "ledger.jsonl"),
		entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("\n") +
			"\n",
	);
}

function writeRoutes(dirs, content) {
	writeFileSync(
		join(dirs.config, "routes.json"),
		typeof content === "string" ? content : JSON.stringify(content),
	);
}

function batch(day, overrides = {}) {
	return {
		type: "batch",
		ts: `${day}T10:00:00.000Z`,
		project: "/projects/a",
		tool: "opencode",
		row: "checklist",
		shape: "sql-migration-check",
		tier: "small",
		model: "claude-agent/haiku",
		count: 1,
		charter: "Check a migration against the locking checklist",
		...overrides,
	};
}

const twoProviders = {
	small: ["github-copilot/claude-haiku-5.5", "claude-agent/haiku"],
	mid: ["openrouter/anthropic/claude-sonnet-5.5#high"],
	large: ["claude-agent/opus"],
};

test("context with no files reports a missing routing file and no shapes", () => {
	const dirs = sandbox();
	assert.deepEqual(ok(dirs, ["context"]), {
		routesStatus: "missing",
		routesProblem: null,
		restricted: false,
		hasRestrictions: false,
		candidates: null,
		shapes: [],
	});
});

test("an unknown command exits with code 2", () => {
	const dirs = sandbox();
	assert.equal(run(dirs, ["promote"]).code, 2);
	assert.equal(run(dirs, []).code, 2);
});

test("a config or state directory that is not absolute is refused", () => {
	const dirs = sandbox();
	// Without a home directory the defaults would be relative to the project.
	const noHome = { HOME: "", XDG_CONFIG_HOME: "", XDG_STATE_HOME: "" };
	const config = run(dirs, ["context"], { env: { ...noHome, SUBAGENT_ROUTING_CONFIG_DIR: "" } });
	assert.equal(config.code, 2);
	assert.match(config.stderr, /config directory is not an absolute path/);
	const state = run(dirs, ["context"], { env: { ...noHome, SUBAGENT_ROUTING_STATE_DIR: "state" } });
	assert.equal(state.code, 2);
	assert.match(state.stderr, /state directory is not an absolute path/);
});

test("context lists every shape and skips ledger lines that are not JSON objects", () => {
	const dirs = sandbox();
	writeLedger(dirs, [
		batch("2026-01-05"),
		"{not json",
		"null",
		"42",
		"[]",
		batch("2026-01-06", { row: "locate", shape: "locate", charter: "Find usages" }),
		{ type: "status", ts: "2026-01-07T10:00:00.000Z", shape: "locate", status: "promoted" },
		{ type: "status", ts: "2026-01-07T10:00:00.000Z", shape: "sql-migration-check" },
	]);
	const json = ok(dirs, ["context"]);
	assert.deepEqual(
		json.shapes.map((shape) => [shape.shape, shape.row, shape.batches, shape.status]),
		[
			["sql-migration-check", "checklist", 1, null],
			["locate", "locate", 1, "promoted"],
		],
	);
});

test("context keeps the last five distinct charters of a shape", () => {
	const dirs = sandbox();
	const charters = ["one", "two", "two", "three", "four", "five", "six"];
	writeLedger(
		dirs,
		charters.map((charter) => batch("2026-01-05", { charter })),
	);
	const [shape] = ok(dirs, ["context"]).shapes;
	assert.equal(shape.batches, 7);
	assert.deepEqual(shape.charters, ["two", "three", "four", "five", "six"]);
});

test("an unrestricted project gets every candidate", () => {
	const dirs = sandbox();
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: [dirs.work] });
	const json = ok(dirs, ["context", "--provider", "claude-agent"], { cwd: dirs.workOther });
	assert.equal(json.routesStatus, "ok");
	assert.equal(json.routesProblem, null);
	assert.equal(json.restricted, false);
	// Another project is restricted, although this one is not.
	assert.equal(json.hasRestrictions, true);
	assert.deepEqual(json.candidates, twoProviders);

	writeRoutes(dirs, { tiers: twoProviders });
	assert.equal(ok(dirs, ["context"]).hasRestrictions, false);
});

test("a restricted project only gets candidates on the session provider", () => {
	const dirs = sandbox();
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: [dirs.work] });
	const nested = join(dirs.work, "packages", "api");
	mkdirSync(nested, { recursive: true });
	const json = ok(dirs, ["context", "--provider", "claude-agent"], { cwd: nested });
	assert.equal(json.restricted, true);
	assert.deepEqual(json.candidates, {
		small: ["claude-agent/haiku"],
		mid: [],
		large: ["claude-agent/opus"],
	});
});

test("a restricted project with no provider, or an empty one, gets no candidates", () => {
	const dirs = sandbox();
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: [dirs.work] });
	for (const args of [["context"], ["context", "--provider", ""]]) {
		const json = ok(dirs, args);
		assert.equal(json.restricted, true);
		assert.deepEqual(json.candidates, { small: [], mid: [], large: [] });
	}
});

test("a prefix of / restricts every project", () => {
	const dirs = sandbox();
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: ["/"] });
	assert.equal(ok(dirs, ["context"]).restricted, true);
	assert.equal(ok(dirs, ["context"], { cwd: dirs.workOther }).restricted, true);
});

test("a prefix written with ~ or through a symlink matches the project", () => {
	const dirs = sandbox();
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: ["~/work"] });
	assert.equal(ok(dirs, ["context"], { env: { HOME: dirs.root } }).restricted, true);
	assert.equal(
		ok(dirs, ["context"], { cwd: dirs.workOther, env: { HOME: dirs.root } }).restricted,
		false,
	);

	// With no usable home directory, ~ cannot be resolved, so the file is rejected.
	assert.equal(ok(dirs, ["context"], { env: { HOME: "" } }).routesStatus, "invalid");

	const link = join(dirs.root, "link");
	symlinkSync(dirs.work, link);
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: [link] });
	assert.equal(ok(dirs, ["context"]).restricted, true);
});

test("a prefix in another letter case matches on a case-insensitive filesystem", (t) => {
	const dirs = sandbox();
	const upper = join(dirs.root, "WORK");
	if (!existsSync(upper)) return t.skip("case-sensitive filesystem");
	writeRoutes(dirs, { version: 1, tiers: twoProviders, sameProviderOnly: [upper] });
	assert.equal(ok(dirs, ["context"]).restricted, true);
});

test("a routing file that is not JSON or has no tiers is invalid, with exit code 0", () => {
	const dirs = sandbox();
	for (const content of ["{ not json", { version: 1 }, { tiers: [] }, []]) {
		writeRoutes(dirs, content);
		const json = ok(dirs, ["context", "--provider", "claude-agent"]);
		assert.equal(json.routesStatus, "invalid");
		assert.equal(typeof json.routesProblem, "string");
		assert.equal(json.restricted, null);
		assert.equal(json.hasRestrictions, null);
		assert.equal(json.candidates, null);
	}
});

test("a routing file with a malformed restriction, reference or key is invalid", () => {
	const dirs = sandbox();
	const malformed = [
		{ tiers: twoProviders, SameProviderOnly: [dirs.work] },
		{ tiers: twoProviders, ["k".repeat(500)]: true },
		{ tiers: { ["t".repeat(500)]: "not a list" } },
		{ tiers: twoProviders, sameProviderOnly: null },
		{ tiers: twoProviders, version: 2 },
		{ tiers: twoProviders, sameProviderOnly: dirs.work },
		{ tiers: twoProviders, sameProviderOnly: [42] },
		{ tiers: twoProviders, sameProviderOnly: ["work"] },
		{ tiers: twoProviders, sameProviderOnly: ["$HOME/work"] },
		{ tiers: twoProviders, sameProviderOnly: [""] },
		{ tiers: { small: "claude-agent/haiku" } },
		{ tiers: { small: ["haiku"] } },
		{ tiers: { smal: ["claude-agent/haiku"] } },
		{ tiers: { small: ["claude-agent/hai\u001Bku"] } },
		{ tiers: { small: [42] } },
	];
	for (const content of malformed) {
		writeRoutes(dirs, content);
		const json = ok(dirs, ["context", "--provider", "claude-agent"]);
		assert.equal(json.routesStatus, "invalid", JSON.stringify(content));
		assert.equal(typeof json.routesProblem, "string");
		assert.ok(json.routesProblem.length < 120);
		assert.equal(json.restricted, null);
		assert.equal(json.candidates, null);
	}
});

test("a routing file that cannot be read is invalid, not missing", () => {
	const dirs = sandbox();
	mkdirSync(join(dirs.config, "routes.json"));
	const json = ok(dirs, ["context"]);
	assert.equal(json.routesStatus, "invalid");
	assert.match(json.routesProblem, /cannot be read/);
	assert.equal(json.restricted, null);
});

const threeProviders = {
	small: ["claude-agent/haiku", "opencode/claude-haiku-5.5", "github-copilot/claude-haiku-5.5"],
	mid: ["openrouter/anthropic/claude-sonnet-5.5#high", "opencode/claude-sonnet-5.5"],
	large: ["claude-agent/opus"],
};

// Stand-ins for git and fetch, so that no test runs real git or reaches the network.
function fakeGit({ commonDir, remote } = {}) {
	const calls = [];
	const git = (args) => {
		calls.push(args.join(" "));
		const output = args[0] === "rev-parse" ? commonDir : remote;
		if (output === undefined) throw new Error("fatal: not a git repository");
		return output;
	};
	return Object.assign(git, { calls });
}

// The script catches what fetch throws, so a test checks `urls` to see whether it was called.
function fakeFetch(respond = () => new Response("{}", { status: 500 })) {
	const urls = [];
	const fetch = (url, init) => {
		urls.push(url);
		assert.ok(init.signal instanceof AbortSignal);
		// Like fetch, reject instead of throwing.
		return new Promise((resolve) => {
			resolve(respond());
		});
	};
	return Object.assign(fetch, { urls });
}

function github(status, body) {
	return () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

function timeout() {
	throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

function networkError() {
	throw new TypeError("fetch failed");
}

test("restrict keeps only its providers in a project under its prefix", async () => {
	const dirs = sandbox();
	const routes = {
		tiers: threeProviders,
		restrict: [{ prefix: dirs.work, providers: ["claude-agent", "openrouter"] }],
	};
	const nested = join(dirs.work, "packages", "api");
	mkdirSync(nested, { recursive: true });
	const inside = await decide({ routes, cwd: nested, provider: "claude-agent", git: fakeGit() });
	assert.deepEqual(inside.candidates, {
		small: ["claude-agent/haiku"],
		mid: ["openrouter/anthropic/claude-sonnet-5.5#high"],
		large: ["claude-agent/opus"],
	});
	assert.equal(inside.restricted, false);
	assert.equal(inside.hasRestrictions, true);
	assert.deepEqual(inside.matchedPrefixes, { sameProviderOnly: [], restrict: [dirs.work] });
	assert.deepEqual(inside.excludedProviders, {
		opencode: ["restrict"],
		"github-copilot": ["restrict"],
	});

	const outside = await decide({
		routes,
		cwd: dirs.workOther,
		provider: "claude-agent",
		git: fakeGit(),
	});
	assert.deepEqual(outside.candidates, threeProviders);
	assert.deepEqual(outside.matchedPrefixes, { sameProviderOnly: [], restrict: [] });
	assert.deepEqual(outside.excludedProviders, {});
});

test("several matching restrict entries keep only the providers they share", async () => {
	const dirs = sandbox();
	const routes = {
		tiers: threeProviders,
		restrict: [
			{ prefix: dirs.root, providers: ["claude-agent", "openrouter"] },
			{ prefix: dirs.work, providers: ["openrouter", "opencode"] },
		],
	};
	// The session's provider gets no exception.
	const both = await decide({ routes, cwd: dirs.work, provider: "claude-agent", git: fakeGit() });
	assert.deepEqual(both.candidates, {
		small: [],
		mid: ["openrouter/anthropic/claude-sonnet-5.5#high"],
		large: [],
	});
	assert.deepEqual(both.matchedPrefixes.restrict, [dirs.root, dirs.work]);

	const one = await decide({ routes, cwd: dirs.workOther, git: fakeGit() });
	assert.deepEqual(one.candidates, {
		small: ["claude-agent/haiku"],
		mid: ["openrouter/anthropic/claude-sonnet-5.5#high"],
		large: ["claude-agent/opus"],
	});
});

test("a worktree outside the prefix matches through its main checkout", async () => {
	const dirs = sandbox();
	const worktree = join(dirs.root, "tool", "worktree", "feature");
	mkdirSync(worktree, { recursive: true });
	const routes = {
		tiers: threeProviders,
		sameProviderOnly: [dirs.work],
		restrict: [{ prefix: dirs.work, providers: ["claude-agent", "openrouter"] }],
	};
	const git = fakeGit({ commonDir: join(dirs.work, ".git") });
	const json = await decide({ routes, cwd: worktree, provider: "claude-agent", git });
	assert.deepEqual(git.calls, ["rev-parse --path-format=absolute --git-common-dir"]);
	assert.equal(json.restricted, true);
	assert.deepEqual(json.matchedPrefixes, { sameProviderOnly: [dirs.work], restrict: [dirs.work] });
	assert.deepEqual(json.candidates, {
		small: ["claude-agent/haiku"],
		mid: [],
		large: ["claude-agent/opus"],
	});

	// A bare repository under the prefix counts as the main checkout.
	const bare = fakeGit({ commonDir: join(dirs.work, "repo.git") });
	assert.equal((await decide({ routes, cwd: worktree, git: bare })).restricted, true);

	// A main checkout elsewhere, or no git at all: only the working directory counts.
	const others = [fakeGit({ commonDir: join(dirs.workOther, ".git") }), fakeGit()];
	const unmatched = await Promise.all(
		others.map((other) => decide({ routes, cwd: worktree, provider: "claude-agent", git: other })),
	);
	for (const result of unmatched) {
		assert.equal(result.restricted, false);
		assert.deepEqual(result.candidates, threeProviders);
	}
});

test("a public-only provider stays when GitHub says the repository is public", async () => {
	const dirs = sandbox();
	const routes = { tiers: threeProviders, publicOnly: ["opencode"] };
	const git = fakeGit({ remote: "git@github.com:octo/widgets.git" });
	const fetch = fakeFetch(github(200, { private: false }));
	const json = await decide({ routes, cwd: dirs.work, provider: "claude-agent", git, fetch });
	assert.deepEqual(fetch.urls, ["https://api.github.com/repos/octo/widgets"]);
	assert.equal(json.publicRepo, true);
	assert.equal(json.restricted, false);
	assert.equal(json.hasRestrictions, true);
	assert.deepEqual(json.excludedProviders, {});
	assert.deepEqual(json.candidates, threeProviders);
});

test("a public-only provider is dropped unless GitHub confirms the repository is public", async () => {
	const dirs = sandbox();
	const routes = { tiers: threeProviders, publicOnly: ["opencode"] };
	const git = fakeGit({ remote: "https://github.com/octo/widgets.git" });
	const answers = [
		github(200, { private: true }),
		github(404, { message: "Not Found" }),
		github(403, { message: "API rate limit exceeded" }),
		github(200, "{ not json"),
		github(200, {}),
		timeout,
		networkError,
	];
	await Promise.all(
		answers.map(async (answer) => {
			const fetch = fakeFetch(answer);
			const json = await decide({ routes, cwd: dirs.work, provider: "opencode", git, fetch });
			assert.equal(fetch.urls.length, 1);
			assert.equal(json.publicRepo, false);
			assert.deepEqual(json.excludedProviders, { opencode: ["publicOnly"] });
			assert.deepEqual(json.candidates, {
				small: ["claude-agent/haiku", "github-copilot/claude-haiku-5.5"],
				mid: ["openrouter/anthropic/claude-sonnet-5.5#high"],
				large: ["claude-agent/opus"],
			});
		}),
	);
});

test("a repository with no GitHub origin is not public, and GitHub is not asked", async () => {
	const dirs = sandbox();
	const routes = { tiers: threeProviders, publicOnly: ["opencode"] };
	const remotes = [
		"git@gitlab.com:octo/widgets.git",
		"https://github.example.com/octo/widgets",
		// An SSH host alias hides the host, so it is not recognised.
		"git@github-work:octo/widgets.git",
		undefined,
	];
	await Promise.all(
		remotes.map(async (remote) => {
			const fetch = fakeFetch();
			const json = await decide({ routes, cwd: dirs.work, git: fakeGit({ remote }), fetch });
			assert.deepEqual(fetch.urls, [], String(remote));
			assert.equal(json.publicRepo, false);
			assert.deepEqual(json.excludedProviders, { opencode: ["publicOnly"] });
		}),
	);
});

test("GitHub is asked only when a public-only provider could be a candidate", async () => {
	const dirs = sandbox();
	const remote = "git@github.com:octo/widgets.git";
	const cases = [
		{ tiers: threeProviders, publicOnly: [] },
		{ tiers: threeProviders, publicOnly: ["not-in-tiers"] },
		{
			tiers: threeProviders,
			publicOnly: ["opencode"],
			restrict: [{ prefix: dirs.work, providers: ["claude-agent"] }],
		},
	];
	await Promise.all(
		cases.map(async (routes) => {
			const fetch = fakeFetch();
			const json = await decide({ routes, cwd: dirs.work, git: fakeGit({ remote }), fetch });
			assert.deepEqual(fetch.urls, [], JSON.stringify(routes));
			assert.equal(json.publicRepo, null);
		}),
	);
});

test("a routing file without the new keys behaves as before", async () => {
	const dirs = sandbox();
	const git = fakeGit();
	const fetch = fakeFetch();
	const plain = await decide({ routes: { tiers: twoProviders }, cwd: dirs.work, git, fetch });
	assert.deepEqual(plain.candidates, twoProviders);
	assert.equal(plain.restricted, false);
	assert.equal(plain.hasRestrictions, false);
	assert.equal(plain.publicRepo, null);
	// With no prefix to match, git is not run.
	assert.deepEqual(git.calls, []);

	const routes = { tiers: twoProviders, sameProviderOnly: [dirs.work] };
	const json = await decide({ routes, cwd: dirs.work, provider: "claude-agent", git, fetch });
	assert.equal(json.restricted, true);
	assert.deepEqual(json.candidates, {
		small: ["claude-agent/haiku"],
		mid: [],
		large: ["claude-agent/opus"],
	});
	assert.deepEqual(json.excludedProviders, {
		"github-copilot": ["sameProviderOnly"],
		openrouter: ["sameProviderOnly"],
	});
	assert.deepEqual(fetch.urls, []);
});

test("githubRepo reads owner and repository from GitHub remotes only", () => {
	const remotes = {
		"git@github.com:octo/widgets.git": "octo/widgets",
		"git@github.com:octo/widgets": "octo/widgets",
		"ssh://git@github.com/octo/widgets.git": "octo/widgets",
		"ssh://git@github.com:22/octo/widgets": "octo/widgets",
		"https://github.com/octo/widgets.git": "octo/widgets",
		"https://github.com/octo/widgets/": "octo/widgets",
		"https://user@GitHub.com/octo/my.repo-name_1": "octo/my.repo-name_1",
		"git@gitlab.com:octo/widgets.git": null,
		"git@github-work:octo/widgets.git": null,
		"https://github.com.example.org/octo/widgets": null,
		"https://github.com/octo/widgets/tree/main": null,
		"https://github.com/octo": null,
		"git@github.com:octo/..": null,
		"https://github.com/octo/wid%2Fgets": null,
		"/srv/git/widgets.git": null,
		"../widgets": null,
		"": null,
	};
	for (const [remote, repo] of Object.entries(remotes)) {
		assert.equal(githubRepo(remote), repo, remote);
	}
});

test("context applies restrict and publicOnly from the routing file", () => {
	const dirs = sandbox();
	writeRoutes(dirs, {
		version: 1,
		tiers: threeProviders,
		restrict: [{ prefix: "~/work", providers: ["claude-agent", "openrouter"] }],
		publicOnly: ["opencode"],
	});
	const env = { HOME: dirs.root };
	const work = ok(dirs, ["context", "--provider", "claude-agent"], { env });
	assert.equal(work.routesStatus, "ok");
	assert.equal(work.restricted, false);
	assert.equal(work.hasRestrictions, true);
	assert.deepEqual(work.matchedPrefixes, { sameProviderOnly: [], restrict: ["~/work"] });
	// opencode is already excluded, so GitHub is not asked.
	assert.equal(work.publicRepo, null);
	assert.deepEqual(work.candidates.small, ["claude-agent/haiku"]);

	// The sandbox has no git and no remote, so the project is not public.
	const other = ok(dirs, ["context", "--provider", "claude-agent"], { cwd: dirs.workOther, env });
	assert.equal(other.publicRepo, false);
	assert.deepEqual(other.excludedProviders, { opencode: ["publicOnly"] });
	assert.deepEqual(other.candidates.small, [
		"claude-agent/haiku",
		"github-copilot/claude-haiku-5.5",
	]);
});

test("a routing file with a malformed restrict or publicOnly is invalid", () => {
	const dirs = sandbox();
	const rule = (overrides) => ({ prefix: dirs.work, providers: ["claude-agent"], ...overrides });
	const malformed = [
		{ restrict: {} },
		{ restrict: [dirs.work] },
		{ restrict: [null] },
		{ restrict: [rule({ note: "extra" })] },
		{ restrict: [{ Prefix: dirs.work, providers: ["claude-agent"] }] },
		{ restrict: [rule({ prefix: undefined })] },
		{ restrict: [rule({ prefix: "work" })] },
		{ restrict: [rule({ prefix: "~work" })] },
		{ restrict: [rule({ providers: undefined })] },
		{ restrict: [rule({ providers: [] })] },
		{ restrict: [rule({ providers: "claude-agent" })] },
		{ restrict: [rule({ providers: ["claude-agent/haiku"] })] },
		{ restrict: [rule({ providers: ["claude agent"] })] },
		{ restrict: [rule({ providers: [42] })] },
		{ restrict: [rule(), rule({ providers: [] })] },
		{ publicOnly: "opencode" },
		{ publicOnly: null },
		{ publicOnly: ["opencode/zen"] },
		{ publicOnly: ["opencode#low"] },
		{ publicOnly: [""] },
		{ publicOnly: [42] },
		{ PublicOnly: ["opencode"] },
	];
	for (const content of malformed) {
		writeRoutes(dirs, { tiers: twoProviders, ...content });
		const json = ok(dirs, ["context", "--provider", "claude-agent"]);
		assert.equal(json.routesStatus, "invalid", JSON.stringify(content));
		assert.match(json.routesProblem, /restrict|publicOnly|PublicOnly/);
		assert.ok(json.routesProblem.length < 120);
		assert.equal(json.restricted, null);
		assert.equal(json.hasRestrictions, null);
		assert.equal(json.candidates, null);
		assert.equal(json.publicRepo, undefined);
	}
});

const recordArgs = [
	"record",
	"--row",
	"checklist",
	"--shape",
	"sql-migration-check",
	"--tier",
	"small",
	"--model",
	"claude-agent/haiku",
	"--count",
	"3",
	"--charter",
	"Check a migration against the locking checklist",
	"--tool",
	"opencode",
];

test("record appends one batch entry", () => {
	const dirs = sandbox();
	assert.equal(ok(dirs, recordArgs).recorded, true);
	const lines = ledgerLines(dirs);
	assert.equal(lines.length, 1);
	const entry = JSON.parse(lines[0]);
	assert.equal(entry.type, "batch");
	assert.equal(entry.project, dirs.work);
	assert.equal(entry.row, "checklist");
	assert.equal(entry.shape, "sql-migration-check");
	assert.equal(entry.tier, "small");
	assert.equal(entry.model, "claude-agent/haiku");
	assert.equal(entry.count, 3);
	assert.equal(entry.tool, "opencode");
	assert.match(entry.ts, /^\d{4}-\d{2}-\d{2}T.*Z$/);
});

test("record creates the state directory and keeps one entry per line", () => {
	const dirs = sandbox();
	rmSync(dirs.state, { recursive: true });
	ok(dirs, recordArgs);
	const json = ok(dirs, recordArgs);
	assert.equal(json.shape.batches, 2);
	assert.deepEqual(
		ledgerLines(dirs).map((line) => JSON.parse(line).shape),
		["sql-migration-check", "sql-migration-check"],
	);
	// The ledger holds project paths, so only its owner may read it.
	assert.equal(statSync(dirs.state).mode & 0o777, 0o700);
	assert.equal(statSync(join(dirs.state, "ledger.jsonl")).mode & 0o777, 0o600);
});

test("record removes the access of other users from an existing ledger", () => {
	const dirs = sandbox();
	writeLedger(dirs, [batch("2026-01-05")]);
	chmodSync(join(dirs.state, "ledger.jsonl"), 0o644);
	ok(dirs, recordArgs);
	assert.equal(statSync(join(dirs.state, "ledger.jsonl")).mode & 0o777, 0o600);
});

test("record fails when the batch cannot be read back", (t) => {
	if (process.getuid?.() === 0) return t.skip("root ignores file permissions");
	const dirs = sandbox();
	writeLedger(dirs, [batch("2026-01-05")]);
	chmodSync(join(dirs.state, "ledger.jsonl"), 0o200);
	const { code, stderr } = run(dirs, recordArgs);
	assert.equal(code, 2);
	assert.match(stderr, /cannot be read back/);
});

test("record starts a new line when the ledger has lost its final newline", () => {
	const dirs = sandbox();
	writeFileSync(
		join(dirs.state, "ledger.jsonl"),
		[batch("2026-01-05"), batch("2026-01-06")].map((entry) => JSON.stringify(entry)).join("\n"),
	);
	const json = ok(dirs, recordArgs);
	assert.equal(ledgerLines(dirs).length, 3);
	assert.equal(json.shape.batches, 3);
	assert.equal(json.promote, true);
});

test("record trims, flattens and truncates the charter", () => {
	const dirs = sandbox();
	const long = `  first line\nsecond   line ${"x".repeat(300)}  `;
	ok(dirs, [
		"record",
		"--row",
		"extract",
		"--shape",
		"extract",
		"--tier",
		"inherit",
		"--tool",
		"opencode",
		"--charter",
		long,
	]);
	const base = [
		"record",
		"--row",
		"extract",
		"--shape",
		"extract",
		"--tier",
		"inherit",
		"--tool",
		"opencode",
	];
	// The cut falls after the emoji, which must not be split in two.
	ok(dirs, [...base, "--charter", `${"a".repeat(199)}😀 tail`]);
	// The cut falls on a space, which must not be left at the end.
	ok(dirs, [...base, "--charter", `${"b".repeat(199)} tail`]);
	const [flattened, emoji, spaced] = ledgerLines(dirs).map((line) => JSON.parse(line).charter);
	assert.equal(flattened.length, 200);
	assert.ok(flattened.startsWith("first line second line x"));
	assert.equal(emoji, `${"a".repeat(199)}😀`);
	assert.equal(spaced, "b".repeat(199));
});

test("record stores a null model for an inherited batch", () => {
	const dirs = sandbox();
	ok(dirs, [
		"record",
		"--row",
		"explain",
		"--shape",
		"explain",
		"--tier",
		"inherit",
		"--model",
		"ignored/model",
		"--tool",
		"claude-code",
	]);
	const entry = JSON.parse(ledgerLines(dirs)[0]);
	assert.equal(entry.model, null);
	assert.equal(entry.count, 1);
	assert.equal(entry.charter, "");
});

test("record accepts a model alias for claude-code and a reference for opencode", () => {
	const dirs = sandbox();
	const base = ["record", "--row", "extract", "--shape", "extract", "--tier", "small"];
	ok(dirs, [...base, "--tool", "claude-code", "--model", "haiku"]);
	ok(dirs, [...base, "--tool", "opencode", "--model", "openrouter/anthropic/claude-haiku-5.5#low"]);
	assert.deepEqual(
		ledgerLines(dirs).map((line) => JSON.parse(line).model),
		["haiku", "openrouter/anthropic/claude-haiku-5.5#low"],
	);
});

test("record rejects bad arguments and writes nothing", () => {
	const dirs = sandbox();
	const valid = [
		"--row",
		"extract",
		"--shape",
		"extract",
		"--tier",
		"small",
		"--model",
		"claude-agent/haiku",
		"--tool",
		"opencode",
	];
	// A later occurrence of a flag wins, so each case overrides one valid value.
	const rejected = [
		[["--tier", "large"], /--tier must be one of/],
		[["--shape", "Not Kebab"], /--shape must be kebab-case/],
		[["--row", "Not Kebab"], /--row must be a kebab-case rubric row/],
		[["--tool", "cursor"], /--tool must be one of/],
		[["--count", "0"], /--count must be a whole number/],
		[["--count", "1.5"], /--count must be a whole number/],
		[["--count", "abc"], /--count must be a whole number/],
		[["--model", "haiku"], /--model must be/],
		[["--model", ""], /--model must be/],
		[["--model", "claude-agent/hai\u001Bku"], /--model must be/],
		[["--model", `claude-agent/${"x".repeat(300)}`], /--model must be/],
		[["--tool", "claude-code"], /--model must be/],
	];
	for (const [override, message] of rejected) {
		const { code, stderr } = run(dirs, ["record", ...valid, ...override]);
		assert.equal(code, 2, override.join(" "));
		assert.match(stderr, message);
	}
	const missingRow = run(dirs, ["record", ...valid.slice(2)]);
	assert.equal(missingRow.code, 2);
	assert.match(missingRow.stderr, /--row must be/);
	const missingModel = run(dirs, [
		"record",
		"--row",
		"extract",
		"--shape",
		"extract",
		"--tier",
		"small",
		"--tool",
		"opencode",
	]);
	assert.equal(missingModel.code, 2);
	assert.match(missingModel.stderr, /--model must be/);
	assert.equal(ledgerLines(dirs).length, 0);
});

test("three batches on one day do not meet the threshold", () => {
	const dirs = sandbox();
	const today = new Date().toISOString().slice(0, 10);
	writeLedger(dirs, [batch(today), batch(today)]);
	const json = ok(dirs, recordArgs);
	assert.equal(json.shape.batches, 3);
	assert.equal(json.shape.days, 1);
	assert.equal(json.promote, false);
});

test("three batches on two days meet the threshold", () => {
	const dirs = sandbox();
	writeLedger(dirs, [batch("2026-01-05"), batch("2026-01-05", { project: "/projects/b" })]);
	const json = ok(dirs, recordArgs);
	assert.equal(json.shape.batches, 3);
	assert.equal(json.shape.days, 2);
	assert.equal(json.promote, true);
	assert.deepEqual(json.shape.projects, ["/projects/a", "/projects/b", dirs.work]);
	assert.deepEqual(json.shape.charters, ["Check a migration against the locking checklist"]);
});

test("two batches on two days do not meet the threshold", () => {
	const dirs = sandbox();
	writeLedger(dirs, [batch("2026-01-05")]);
	const json = ok(dirs, recordArgs);
	assert.equal(json.shape.batches, 2);
	assert.equal(json.shape.days, 2);
	assert.equal(json.promote, false);
});

test("a shape named after its row is never proposed", () => {
	const dirs = sandbox();
	const generic = { row: "locate", shape: "locate" };
	writeLedger(dirs, [
		batch("2026-01-05", generic),
		batch("2026-01-06", generic),
		batch("2026-01-07", generic),
	]);
	const json = ok(dirs, [
		"record",
		"--row",
		"locate",
		"--shape",
		"locate",
		"--tier",
		"inherit",
		"--tool",
		"opencode",
	]);
	assert.equal(json.shape.batches, 4);
	assert.equal(json.shape.days, 4);
	assert.equal(json.promote, false);
});

test("a shape with a status is not proposed again", () => {
	// Any status string counts, including one this version does not write.
	for (const status of ["declined", "superseded"]) {
		const dirs = sandbox();
		writeLedger(dirs, [
			batch("2026-01-05"),
			batch("2026-01-06"),
			batch("2026-01-07"),
			{ type: "status", ts: "2026-01-08T10:00:00.000Z", shape: "sql-migration-check", status },
		]);
		const json = ok(dirs, recordArgs);
		assert.equal(json.shape.batches, 4);
		assert.equal(json.shape.status, status);
		assert.equal(json.promote, false);
	}
});

const threeDays = [batch("2026-01-05"), batch("2026-01-06"), batch("2026-01-07")];

test("mark appends a status entry that turns the threshold off", () => {
	const dirs = sandbox();
	writeLedger(dirs, threeDays);
	assert.equal(ok(dirs, ["context"]).shapes[0].promote, true);

	const marked = ok(dirs, ["mark", "--shape", "sql-migration-check", "--status", "declined"]);
	assert.equal(marked.marked, true);
	assert.equal(marked.shape.status, "declined");
	assert.equal(marked.shape.promote, false);

	const lines = ledgerLines(dirs);
	assert.equal(lines.length, 4);
	const { ts, ...entry } = JSON.parse(lines[3]);
	assert.deepEqual(entry, { type: "status", shape: "sql-migration-check", status: "declined" });
	assert.match(ts, /^\d{4}-\d{2}-\d{2}T.*Z$/);

	const json = ok(dirs, recordArgs);
	assert.equal(json.shape.status, "declined");
	assert.equal(json.promote, false);
});

test("a later mark replaces an earlier one", () => {
	const dirs = sandbox();
	writeLedger(dirs, threeDays);
	ok(dirs, ["mark", "--shape", "sql-migration-check", "--status", "declined"]);
	const marked = ok(dirs, ["mark", "--shape", "sql-migration-check", "--status", "promoted"]);
	assert.equal(marked.shape.status, "promoted");
	assert.equal(ledgerLines(dirs).length, 5);
	const [shape] = ok(dirs, ["context"]).shapes;
	assert.equal(shape.status, "promoted");
	assert.equal(shape.promote, false);
});

test("mark rejects bad arguments and writes nothing", () => {
	const dirs = sandbox();
	// The second shape exists in the ledger, but only as a status line.
	const statusOnly = {
		type: "status",
		ts: "2026-01-08T10:00:00.000Z",
		shape: "status-only",
		status: "declined",
	};
	writeLedger(dirs, [...threeDays, statusOnly]);
	const rejected = [
		[["--shape", "status-only", "--status", "promoted"], /has no recorded batches/],
		[["--shape", "sql-migration-check", "--status", "maybe"], /--status must be one of/],
		[["--shape", "sql-migration-check"], /--status must be one of/],
		[["--status", "declined"], /--shape must be kebab-case/],
		[["--shape", "Not Kebab", "--status", "declined"], /--shape must be kebab-case/],
		[["--shape", "sql-migration-chek", "--status", "declined"], /has no recorded batches/],
	];
	for (const [args, message] of rejected) {
		const { code, stderr } = run(dirs, ["mark", ...args]);
		assert.equal(code, 2, args.join(" "));
		assert.match(stderr, message);
	}
	assert.equal(ledgerLines(dirs).length, 4);
});
