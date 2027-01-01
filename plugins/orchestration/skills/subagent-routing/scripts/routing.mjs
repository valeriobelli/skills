// Ledger and routing-file helper for the subagent-routing skill.
// Run it with node: `node routing.mjs <command>`.
// Commands: context, record, mark. Output is JSON on stdout.
// Exit codes: 0 ok, 2 bad arguments or an internal error. No dependencies.

import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const CHARTER_MAX = 200;
const CHARTERS_KEPT = 5;
const MIN_BATCHES = 3;
const MIN_DAYS = 2;
const MODEL_MAX = 200;
const TIERS = ["small", "mid", "inherit"];
const TOOLS = ["claude-code", "opencode"];
const STATUSES = ["promoted", "declined"];
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// A Claude Code model alias such as "haiku".
const ALIAS = /^[a-z0-9][a-z0-9.-]*$/;
// A UTC timestamp as written by Date.prototype.toISOString.
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T.*Z$/;
// "provider/model" with an optional "#variant"; the provider ends at the first "/".
// No whitespace or control characters anywhere.
const REFERENCE = /^[^/#\s\p{Cc}]+\/[^#\s\p{Cc}]+(#[^\s\p{Cc}]+)?$/u;
// The provider part of a reference.
const PROVIDER = /^[^/#\s\p{Cc}]+$/u;
const ROUTES_KEYS = new Set(["version", "tiers", "sameProviderOnly", "restrict", "publicOnly"]);
const RESTRICT_KEYS = new Set(["prefix", "providers"]);
const GITHUB_TIMEOUT_MS = 3000;
// "large" is never a target; it only tells the agent which session models are large.
const ROUTES_TIERS = new Set(["small", "mid", "large"]);
const NAME_MAX = 40;

const env = process.env;

function fail(message) {
	process.stderr.write(`routing: ${message}\n`);
	process.exit(2);
}

// A relative directory would be resolved against the working directory, which
// would let a repository supply its own routing file or ledger.
function absolute(dir, what) {
	if (!isAbsolute(dir)) fail(`the ${what} directory is not an absolute path; is HOME set?`);
	return dir;
}

function routesPath() {
	const dir =
		env.SUBAGENT_ROUTING_CONFIG_DIR ||
		join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "subagent-routing");
	return join(absolute(dir, "config"), "routes.json");
}

function ledgerPath() {
	const dir =
		env.SUBAGENT_ROUTING_STATE_DIR ||
		join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "subagent-routing");
	return join(absolute(dir, "state"), "ledger.jsonl");
}

function print(value) {
	process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

// The native variant also resolves letter case on case-insensitive filesystems.
function realPath(path) {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

// Leaves the path alone when there is no usable home directory, so that the
// caller sees a path that is not absolute.
function expandHome(path) {
	const home = homedir();
	const startsAtHome = path === "~" || path.startsWith("~/");
	return startsAtHome && isAbsolute(home) ? join(home, path.slice(1)) : path;
}

function isUnder(root, path) {
	const rest = relative(root, path);
	return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
}

// Names from the file are shortened before they are echoed to the agent.
function short(name) {
	return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX)}...` : name;
}

// Returns the reason a routing file cannot be used, or null when it is valid.
// Strict on purpose: a file that is only partly understood must not be used,
// because a restriction that is silently dropped (a misspelled key, a relative
// path) sends code to a provider the user excluded.
function routesProblem(routes) {
	if (!isPlainObject(routes)) return "the file must hold a JSON object";
	const unknown = Object.keys(routes).find((key) => !ROUTES_KEYS.has(key));
	if (unknown !== undefined) return `unknown key "${short(unknown)}"`;
	if (routes.version !== undefined && routes.version !== 1) return '"version" must be 1';
	if (!isPlainObject(routes.tiers)) return '"tiers" must be an object';
	for (const [tier, references] of Object.entries(routes.tiers)) {
		if (!ROUTES_TIERS.has(tier)) return `unknown tier "${short(tier)}"`;
		const valid =
			Array.isArray(references) &&
			references.every((reference) => typeof reference === "string" && REFERENCE.test(reference));
		if (!valid) return `tier "${short(tier)}" must be a list of provider/model references`;
	}
	const prefixes = routes.sameProviderOnly;
	if (
		prefixes !== undefined &&
		!(Array.isArray(prefixes) && prefixes.every((prefix) => isPrefix(prefix)))
	) {
		return '"sameProviderOnly" must be a list of absolute paths or paths that start with ~/';
	}
	const rules = routes.restrict;
	if (rules !== undefined && !Array.isArray(rules)) return '"restrict" must be a list';
	for (const rule of rules ?? []) {
		if (!isPlainObject(rule)) return '"restrict" entries must be objects';
		const unknownKey = Object.keys(rule).find((key) => !RESTRICT_KEYS.has(key));
		if (unknownKey !== undefined) return `unknown key "${short(unknownKey)}" in "restrict"`;
		if (!isPrefix(rule.prefix)) {
			return 'a "restrict" prefix must be an absolute path or a path that starts with ~/';
		}
		if (!isProviderList(rule.providers) || rule.providers.length === 0) {
			return '"restrict" providers must be a non-empty list of provider IDs';
		}
	}
	if (routes.publicOnly !== undefined && !isProviderList(routes.publicOnly)) {
		return '"publicOnly" must be a list of provider IDs';
	}
	return null;
}

function isPrefix(value) {
	return typeof value === "string" && isAbsolute(expandHome(value));
}

function isProviderList(value) {
	return (
		Array.isArray(value) &&
		value.every((provider) => typeof provider === "string" && PROVIDER.test(provider))
	);
}

function invalid(problem) {
	return { status: "invalid", problem, routes: null };
}

// Returns { status: "ok" | "missing" | "invalid", problem, routes }.
function readRoutes() {
	let text;
	try {
		text = readFileSync(routesPath(), "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return { status: "missing", problem: null, routes: null };
		return invalid(`the file cannot be read (${error.code})`);
	}
	let routes;
	try {
		routes = JSON.parse(text);
	} catch {
		return invalid("the file is not valid JSON");
	}
	const problem = routesProblem(routes);
	return problem ? invalid(problem) : { status: "ok", problem: null, routes };
}

function providerOf(reference) {
	return reference.split("/")[0];
}

// Returns trimmed stdout, or throws when git is missing or the command fails.
function runGit(args, cwd) {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
}

// The directories a prefix is matched against: the working directory and, in a
// git repository, the main checkout, because a worktree can live in another folder.
function projectPaths(cwd, git) {
	const paths = [realPath(cwd)];
	try {
		const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
		// A bare repository has no checkout; its own directory stands in for one.
		const main = basename(common) === ".git" ? dirname(common) : common;
		if (isAbsolute(main)) paths.push(realPath(main));
	} catch {
		// Not a repository, or no git: the working directory alone decides.
	}
	return paths;
}

// "owner/repo" from a GitHub remote in scp-like, ssh:// or https form, or null.
export function githubRepo(remote) {
	let host;
	let path;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) {
		try {
			({ hostname: host, pathname: path } = new URL(remote));
		} catch {
			return null;
		}
	} else {
		[, host, path] = /^(?:[^@/]+@)?([^/:]+):(.*)$/.exec(remote) ?? [];
	}
	if (host?.toLowerCase() !== "github.com") return null;
	const match = /^\/?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(path);
	if (!match || match[2] === "." || match[2] === "..") return null;
	return `${match[1]}/${match[2]}`;
}

// True only when GitHub says the origin repository is public. Every failure
// (no remote, not GitHub, an error status, a rate limit, a timeout) is false.
async function isPublicRepo(cwd, { git, fetch }) {
	let repo;
	try {
		repo = githubRepo(git(["remote", "get-url", "origin"], cwd));
	} catch {
		return false;
	}
	if (!repo) return false;
	try {
		const response = await fetch(`https://api.github.com/repos/${repo}`, {
			headers: { accept: "application/vnd.github+json", "user-agent": "subagent-routing" },
			signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
		});
		if (response.status !== 200) return false;
		const body = await response.json();
		return isPlainObject(body) && body.private === false;
	} catch {
		return false;
	}
}

// Applies every rule of a valid routing file to the project in `cwd`. A
// reference is a candidate only when no rule excludes its provider. With no
// session provider, sameProviderOnly excludes every provider: it fails closed.
export async function decide({ routes, cwd, provider, git = runGit, fetch = globalThis.fetch }) {
	const sameProviderOnly = routes.sameProviderOnly ?? [];
	const restrict = routes.restrict ?? [];
	const publicOnly = new Set(routes.publicOnly ?? []);
	const paths =
		sameProviderOnly.length + restrict.length > 0 ? projectPaths(cwd, git) : [realPath(cwd)];
	const under = (prefix) => paths.some((path) => isUnder(realPath(expandHome(prefix)), path));
	const sameProvider = sameProviderOnly.filter((prefix) => under(prefix));
	const restricting = restrict.filter((rule) => under(rule.prefix));
	const pathReasons = (name) =>
		[
			sameProvider.length > 0 && name !== provider && "sameProviderOnly",
			restricting.some((rule) => !rule.providers.includes(name)) && "restrict",
		].filter(Boolean);

	const providers = new Set(
		Object.values(routes.tiers)
			.flat()
			.map((reference) => providerOf(reference)),
	);
	// GitHub is asked only when a public-only provider would otherwise be a candidate.
	const mustCheck = [...providers].some(
		(name) => publicOnly.has(name) && pathReasons(name).length === 0,
	);
	const publicRepo = mustCheck ? await isPublicRepo(cwd, { git, fetch }) : null;
	const excluded = new Map();
	for (const name of providers) {
		const reasons = pathReasons(name);
		if (publicRepo === false && publicOnly.has(name)) reasons.push("publicOnly");
		if (reasons.length > 0) excluded.set(name, reasons);
	}

	return {
		// Only sameProviderOnly makes a project restricted; the other rules show in candidates.
		restricted: sameProvider.length > 0,
		hasRestrictions: sameProviderOnly.length + restrict.length + publicOnly.size > 0,
		matchedPrefixes: {
			sameProviderOnly: sameProvider,
			restrict: restricting.map((rule) => rule.prefix),
		},
		publicRepo,
		excludedProviders: Object.fromEntries(excluded),
		candidates: Object.fromEntries(
			Object.entries(routes.tiers).map(([tier, references]) => [
				tier,
				references.filter((reference) => !excluded.has(providerOf(reference))),
			]),
		),
	};
}

function readLedger() {
	let text;
	try {
		text = readFileSync(ledgerPath(), "utf8");
	} catch {
		return [];
	}
	return text
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => {
			try {
				return [JSON.parse(line)];
			} catch {
				return [];
			}
		})
		.filter((entry) => isPlainObject(entry));
}

// The ledger holds project paths, so it is readable by its owner only.
function append(entry) {
	const path = ledgerPath();
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	// The mode below applies only to a new file, so a ledger that was copied or
	// restored keeps its own. Remove the access of other users before writing.
	try {
		chmodSync(path, statSync(path).mode & 0o700);
	} catch {
		// No ledger yet.
	}
	let existing = "";
	try {
		existing = readFileSync(path, "utf8");
	} catch {
		// No ledger yet.
	}
	// A ledger that lost its final newline would get this entry glued onto its
	// last line, and neither entry could be read back.
	const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
	appendFileSync(path, `${separator}${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function summarize(entries) {
	const shapes = new Map();
	for (const entry of entries) {
		if (typeof entry.shape !== "string") continue;
		const shape = shapes.get(entry.shape) ?? {
			shape: entry.shape,
			row: null,
			batches: 0,
			days: new Set(),
			projects: new Set(),
			status: null,
			charters: [],
		};
		if (entry.type === "batch") {
			shape.batches += 1;
			if (typeof entry.row === "string") shape.row = entry.row;
			if (typeof entry.ts === "string" && UTC_TIMESTAMP.test(entry.ts)) {
				shape.days.add(entry.ts.slice(0, 10));
			}
			if (typeof entry.project === "string") shape.projects.add(entry.project);
			if (
				typeof entry.charter === "string" &&
				entry.charter &&
				!shape.charters.includes(entry.charter)
			) {
				shape.charters.push(entry.charter);
			}
		}
		// Any status string turns promotion off, including one that a newer
		// version of this script may add. The last one wins.
		if (entry.type === "status" && typeof entry.status === "string") shape.status = entry.status;
		shapes.set(entry.shape, shape);
	}
	return [...shapes.values()].map((shape) => ({
		shape: shape.shape,
		row: shape.row,
		batches: shape.batches,
		days: shape.days.size,
		projects: [...shape.projects],
		status: shape.status,
		charters: shape.charters.slice(-CHARTERS_KEPT),
		// A shape named after its row is the catch-all for one-off delegations.
		// Its batches have nothing in common, so there is no agent to pin.
		promote:
			shape.batches >= MIN_BATCHES &&
			shape.days.size >= MIN_DAYS &&
			shape.status === null &&
			shape.shape !== shape.row,
	}));
}

async function context(args) {
	const { values } = parseArgs({ args, options: { provider: { type: "string" } } });
	const { status, problem, routes } = readRoutes();
	// With an invalid routing file the restriction is unknown, not absent.
	const unknown = status === "invalid" ? null : false;
	const decision = routes
		? await decide({ routes, cwd: process.cwd(), provider: values.provider })
		: { restricted: unknown, hasRestrictions: unknown, candidates: null };
	print({
		routesStatus: status,
		routesProblem: problem,
		...decision,
		shapes: summarize(readLedger()),
	});
}

// Reads one shape's summary back from the ledger.
function findShape(name) {
	return summarize(readLedger()).find((shape) => shape.shape === name);
}

function record(args) {
	const { values } = parseArgs({
		args,
		options: {
			row: { type: "string" },
			shape: { type: "string" },
			tier: { type: "string" },
			model: { type: "string" },
			count: { type: "string", default: "1" },
			charter: { type: "string", default: "" },
			tool: { type: "string" },
		},
	});
	if (!values.row || !KEBAB.test(values.row)) fail("--row must be a kebab-case rubric row");
	if (!values.shape || !KEBAB.test(values.shape)) fail("--shape must be kebab-case");
	if (!TIERS.includes(values.tier)) fail(`--tier must be one of ${TIERS.join(", ")}`);
	if (!TOOLS.includes(values.tool)) fail(`--tool must be one of ${TOOLS.join(", ")}`);
	if (!/^[1-9]\d{0,3}$/.test(values.count)) fail("--count must be a whole number from 1 to 9999");
	const inherit = values.tier === "inherit";
	if (!inherit) {
		const pattern = values.tool === "opencode" ? REFERENCE : ALIAS;
		const valid = values.model && values.model.length <= MODEL_MAX && pattern.test(values.model);
		if (!valid) {
			fail("--model must be a provider/model reference (opencode) or a model alias (claude-code)");
		}
	}
	// Cut by code point, so that a character outside the basic plane is never split.
	const charter = [...values.charter.replaceAll(/\s+/g, " ").trim()]
		.slice(0, CHARTER_MAX)
		.join("")
		.trimEnd();

	append({
		type: "batch",
		ts: new Date().toISOString(),
		project: process.cwd(),
		tool: values.tool,
		row: values.row,
		shape: values.shape,
		tier: values.tier,
		model: inherit ? null : values.model,
		count: Number(values.count),
		charter,
	});

	const shape = findShape(values.shape);
	if (!shape) fail("the batch was written, but the ledger cannot be read back");
	print({ recorded: true, promote: shape.promote, shape });
}

// A later mark replaces an earlier one. There is no way to clear a status.
function mark(args) {
	const { values } = parseArgs({
		args,
		options: { shape: { type: "string" }, status: { type: "string" } },
	});
	if (!values.shape || !KEBAB.test(values.shape)) fail("--shape must be kebab-case");
	if (!STATUSES.includes(values.status)) fail(`--status must be one of ${STATUSES.join(", ")}`);
	// A shape name that was never recorded is a mistake: marking it would leave
	// the real shape proposing and add a shape that cannot be removed.
	if (!findShape(values.shape)?.batches) {
		fail(`--shape ${values.shape} has no recorded batches, or the ledger cannot be read`);
	}

	append({
		type: "status",
		ts: new Date().toISOString(),
		shape: values.shape,
		status: values.status,
	});

	print({ marked: true, shape: findShape(values.shape) });
}

// The tests import this file; only a run as `node routing.mjs` starts a command.
if (realPath(process.argv[1] ?? "") === realPath(import.meta.filename)) {
	const commands = { context, record, mark };
	const [command, ...rest] = process.argv.slice(2);
	if (!Object.hasOwn(commands, command)) fail("usage: routing.mjs <context|record|mark> [options]");
	try {
		await commands[command](rest);
	} catch (error) {
		fail(error.message);
	}
}
