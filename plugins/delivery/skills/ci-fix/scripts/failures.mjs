// Gathers the failing GitHub Actions jobs of a pull request or a run: failed steps, failed-log
// excerpts, and the latest status of the same workflows on the default branch.
// Usage: node failures.mjs (--pr <url | owner/repo#number> | --run <run URL>) --out <dir>
// gh calls: with --pr, one plus one per failing run; with --run, three.
// Writes <dir>/summary.json and <dir>/run-<id>.log (the full failed log) and prints a short
// JSON summary to stdout.
// Exit codes: 0 ok (failing checks are data, not errors), 2 bad arguments or a gh failure.
// No dependencies.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";

// A credential prompt that nobody answers must not hang the agent.
const GH_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 256 * 1024 * 1024;
const EXCERPT_LINES = 60;
const FAILED = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

const LATEST = `fragment Latest on Commit {
  oid
  checkSuites(first: 50) {
    nodes { status conclusion workflowRun { url workflow { databaseId name } } }
  }
}`;

const DETAILED = `fragment Detailed on Commit {
  oid
  checkSuites(first: 30) {
    nodes {
      status conclusion app { name }
      workflowRun { databaseId url event workflow { databaseId name } }
      checkRuns(first: 100, filterBy: { checkType: LATEST }) {
        nodes { name status conclusion detailsUrl steps(first: 50) { nodes { name conclusion } } }
      }
    }
  }
}`;

const PR_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name target { ...Latest } }
    pullRequest(number: $number) {
      url headRefName
      commits(last: 1) { nodes { commit { ...Detailed } } }
    }
  }
}
${LATEST}
${DETAILED}`;

const DEFAULT_BRANCH_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { defaultBranchRef { name target { ...Latest } } }
}
${LATEST}`;

const RUN_FIELDS =
	"databaseId,url,event,status,conclusion,headBranch,headSha,workflowName,workflowDatabaseId,jobs";

function fail(message) {
	process.stderr.write(`failures.mjs: ${message}\n`);
	process.exit(2);
}

// Throws on a gh error so a caller can keep going; exits on a timeout.
function gh(args) {
	try {
		return execFileSync("gh", args, {
			encoding: "utf8",
			maxBuffer: MAX_BUFFER,
			timeout: GH_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch (error) {
		if (error.code === "ETIMEDOUT") {
			fail(
				`gh did not answer within ${GH_TIMEOUT_MS / 1000} s; it may be waiting for a credential approval. Ask the user before you run it again.`,
			);
		}
		if (error.code === "ENOENT") fail("gh is not installed or not on PATH");
		throw new Error(
			`gh ${args.slice(0, 2).join(" ")} failed: ${String(error.stderr || error.message).trim()}`,
			{ cause: error },
		);
	}
}

function parseRef(value, kind) {
	const pattern =
		kind === "pr"
			? /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/
			: /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)(?:[/?#].*)?$/;
	const url = pattern.exec(value);
	if (url) return { host: url[1], owner: url[2], name: url[3], id: url[4] };
	const short = kind === "pr" ? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(value) : null;
	if (short) return { host: null, owner: short[1], name: short[2], id: short[3] };
	return fail(
		kind === "pr"
			? "--pr must be a pull request URL or <owner>/<repo>#<number>"
			: "--run must be a run URL such as https://github.com/<owner>/<repo>/actions/runs/<id>",
	);
}

const customHost = (ref) => Boolean(ref.host) && ref.host !== "github.com";
const repoArg = (ref) => `${customHost(ref) ? `${ref.host}/` : ""}${ref.owner}/${ref.name}`;
const lower = (value) => (value ? String(value).toLowerCase() : null);

function graphql(ref, query, variables) {
	const args = ["api", "graphql"];
	if (customHost(ref)) args.push("--hostname", ref.host);
	args.push("-f", `query=${query}`, "-f", `owner=${ref.owner}`, "-f", `name=${ref.name}`);
	for (const [key, value] of Object.entries(variables)) args.push("-F", `${key}=${value}`);
	return JSON.parse(gh(args)).data;
}

function job({ name, status, conclusion, url, steps }) {
	return {
		name,
		status: lower(status),
		conclusion: lower(conclusion),
		url,
		failedSteps: (steps ?? [])
			.filter((step) => FAILED.has(lower(step.conclusion)))
			.map((step) => step.name),
	};
}

function fromSuite(suite) {
	const run = suite.workflowRun;
	return {
		runId: run?.databaseId ?? null,
		url: run?.url ?? null,
		app: suite.app?.name ?? null,
		workflow: run ? { id: run.workflow.databaseId, name: run.workflow.name } : null,
		event: run?.event ?? null,
		completed: suite.status === "COMPLETED",
		jobs: suite.checkRuns.nodes.map((check) =>
			job({ ...check, url: check.detailsUrl, steps: check.steps?.nodes }),
		),
	};
}

function fromRunView(view) {
	return {
		runId: view.databaseId,
		url: view.url,
		app: "GitHub Actions",
		workflow: { id: view.workflowDatabaseId, name: view.workflowName },
		event: view.event,
		completed: view.status === "completed",
		jobs: view.jobs.map((item) => job(item)),
	};
}

function latestOnDefaultBranch(repository) {
	const ref = repository?.defaultBranchRef;
	if (!ref) return null;
	return {
		name: ref.name,
		sha: ref.target?.oid ?? null,
		workflows: (ref.target?.checkSuites?.nodes ?? [])
			.filter((suite) => suite.workflowRun)
			.map((suite) => ({
				id: suite.workflowRun.workflow.databaseId,
				name: suite.workflowRun.workflow.name,
				status: lower(suite.status),
				conclusion: lower(suite.conclusion),
				url: suite.workflowRun.url,
			})),
	};
}

function categorize(runs) {
	const failing = [];
	const cancelled = [];
	const pending = [];
	let passed = 0;
	for (const run of runs) {
		const label = run.workflow?.name ?? run.app;
		const failedJobs = [];
		for (const item of run.jobs) {
			if (item.status !== "completed") {
				pending.push({ workflow: label, job: item.name, status: item.status, url: item.url });
			} else if (FAILED.has(item.conclusion)) failedJobs.push(item);
			else if (item.conclusion === "cancelled") {
				cancelled.push({ workflow: label, job: item.name, url: item.url });
			} else passed += 1;
		}
		if (failedJobs.length > 0) failing.push({ ...run, jobs: failedJobs });
	}
	return { failing, cancelled, pending, passed };
}

// `gh run view --log-failed` prefixes each line with "<job>\t<step>\t<timestamp> ".
function excerpts(log) {
	const groups = new Map();
	for (const line of log.split(/\r?\n/)) {
		const [jobName, step, ...rest] = line.split("\t");
		if (rest.length === 0) continue;
		const key = `${jobName}\t${step}`;
		if (!groups.has(key)) groups.set(key, { job: jobName, step, lines: [] });
		groups.get(key).lines.push(stripVTControlCharacters(rest.join("\t").replace(TIMESTAMP, "")));
	}
	return [...groups.values()].map(({ job: jobName, step, lines }) => ({
		job: jobName,
		step,
		totalLines: lines.length,
		excerpt: lines.slice(-EXCERPT_LINES).join("\n"),
	}));
}

function main() {
	let values;
	try {
		({ values } = parseArgs({
			options: { pr: { type: "string" }, run: { type: "string" }, out: { type: "string" } },
			strict: true,
		}));
	} catch (error) {
		fail(error.message);
	}
	if (!values.out || Boolean(values.pr) === Boolean(values.run)) {
		fail("usage: failures.mjs (--pr <url | owner/repo#number> | --run <run URL>) --out <dir>");
	}
	const ref = values.pr ? parseRef(values.pr, "pr") : parseRef(values.run, "run");
	const outDir = resolve(values.out);
	mkdirSync(outDir, { recursive: true });

	let target;
	let runs;
	let defaultBranch;
	try {
		if (values.pr) {
			const repository = graphql(ref, PR_QUERY, { number: ref.id })?.repository;
			const pr = repository?.pullRequest;
			if (!pr) fail(`pull request ${ref.owner}/${ref.name}#${ref.id} not found`);
			const commit = pr.commits.nodes[0]?.commit;
			target = { pr: pr.url, run: null, headBranch: pr.headRefName, headSha: commit?.oid ?? null };
			runs = (commit?.checkSuites.nodes ?? []).map((suite) => fromSuite(suite));
			defaultBranch = latestOnDefaultBranch(repository);
		} else {
			const view = JSON.parse(
				gh(["run", "view", ref.id, "-R", repoArg(ref), "--json", RUN_FIELDS]),
			);
			target = { pr: null, run: view.url, headBranch: view.headBranch, headSha: view.headSha };
			runs = [fromRunView(view)];
			defaultBranch = latestOnDefaultBranch(graphql(ref, DEFAULT_BRANCH_QUERY, {})?.repository);
		}
	} catch (error) {
		fail(error.message);
	}

	const { failing, cancelled, pending, passed } = categorize(runs);
	for (const run of failing) {
		run.onDefaultBranch = defaultBranch?.workflows.find((w) => w.id === run.workflow?.id) ?? null;
		run.logFile = null;
		run.logError = null;
		run.logExcerpts = [];
		if (run.runId && run.completed) {
			try {
				const log = gh(["run", "view", String(run.runId), "-R", repoArg(ref), "--log-failed"]);
				run.logFile = join(outDir, `run-${run.runId}.log`);
				writeFileSync(run.logFile, log);
				run.logExcerpts = excerpts(log);
			} catch (error) {
				run.logError = error.message;
			}
		} else if (run.runId) {
			run.logError = "the run is still in progress; its logs are available when it completes";
		} else {
			run.logError = "not a GitHub Actions run: open the job url for its output";
		}
	}

	const summary = {
		target,
		fetchedAt: new Date().toISOString(),
		defaultBranch,
		failing,
		cancelled,
		pending,
		passed,
	};
	const summaryFile = join(outDir, "summary.json");
	writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
	process.stdout.write(
		`${JSON.stringify(
			{
				summary: summaryFile,
				headSha: target.headSha,
				failing: failing.map((run) => ({
					workflow: run.workflow?.name ?? run.app,
					runId: run.runId,
					onDefaultBranch: run.onDefaultBranch?.conclusion ?? run.onDefaultBranch?.status ?? null,
					jobs: run.jobs.map(
						(item) => `${item.name}: ${item.failedSteps.join(", ") || item.conclusion}`,
					),
					logFile: run.logFile,
					logError: run.logError,
				})),
				cancelled: cancelled.length,
				pending: pending.length,
				passed,
			},
			null,
			2,
		)}\n`,
	);
}

main();
