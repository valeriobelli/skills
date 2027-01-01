// Gathers the review threads, review bodies and top-level comments of a GitHub pull request
// with one `gh api graphql` call; it makes more calls only past 100 threads, reviews or comments.
// Usage: node threads.mjs --pr <url | owner/repo#number> --out <file.json> [--previous <file.json>]
// Writes the full data to --out and a short JSON summary to stdout. With --previous (an
// earlier --out file), the output lists what is new since then.
// Exit codes: 0 ok, 2 bad arguments or a gh failure. No dependencies.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

// A credential prompt that nobody answers must not hang the agent.
const GH_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024;
// Connection name in the query -> prefix of its GraphQL variables.
const CONNECTIONS = { reviewThreads: "threads", reviews: "reviews", comments: "comments" };

const QUERY = `query($owner: String!, $name: String!, $number: Int!,
  $threads: Boolean!, $threadsAfter: String,
  $reviews: Boolean!, $reviewsAfter: String,
  $comments: Boolean!, $commentsAfter: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id url title state isDraft headRefName headRefOid baseRefName
      author { login }
      reviewThreads(first: 100, after: $threadsAfter) @include(if: $threads) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line startLine originalLine subjectType
          comments(first: 100) {
            totalCount
            nodes { id author { login type: __typename } body createdAt url pullRequestReview { state } }
          }
        }
      }
      reviews(first: 100, after: $reviewsAfter) @include(if: $reviews) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { login type: __typename } state body submittedAt url commit { oid } }
      }
      comments(first: 100, after: $commentsAfter) @include(if: $comments) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { login type: __typename } body createdAt url }
      }
    }
  }
}`;

function fail(message) {
	process.stderr.write(`threads.mjs: ${message}\n`);
	process.exit(2);
}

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
		return fail(`gh api graphql failed: ${String(error.stderr || error.message).trim()}`);
	}
}

function parsePr(value) {
	const url = /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(value);
	if (url) return { host: url[1], owner: url[2], name: url[3], number: url[4] };
	const short = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(value);
	if (short) return { host: null, owner: short[1], name: short[2], number: short[3] };
	return fail("--pr must be a pull request URL or <owner>/<repo>#<number>");
}

function fetchAll(ref) {
	const lists = { reviewThreads: [], reviews: [], comments: [] };
	const cursors = {};
	const pending = new Set(Object.keys(CONNECTIONS));
	let pr;
	while (pending.size > 0) {
		const args = [
			"api",
			"graphql",
			...(ref.host && ref.host !== "github.com" ? ["--hostname", ref.host] : []),
			"-f",
			`query=${QUERY}`,
			"-f",
			`owner=${ref.owner}`,
			"-f",
			`name=${ref.name}`,
			"-F",
			`number=${ref.number}`,
		];
		for (const [connection, prefix] of Object.entries(CONNECTIONS)) {
			args.push("-F", `${prefix}=${pending.has(connection)}`);
			if (pending.has(connection) && cursors[connection]) {
				args.push("-f", `${prefix}After=${cursors[connection]}`);
			}
		}
		pr = JSON.parse(gh(args)).data?.repository?.pullRequest;
		if (!pr) fail(`pull request ${ref.owner}/${ref.name}#${ref.number} not found`);
		// Deleting the current entry while iterating a Set is safe.
		for (const connection of pending) {
			lists[connection].push(...pr[connection].nodes);
			if (pr[connection].pageInfo.hasNextPage)
				cursors[connection] = pr[connection].pageInfo.endCursor;
			else pending.delete(connection);
		}
	}
	return { pr, ...lists };
}

const login = (actor) => actor?.login ?? "ghost";
const isBot = (actor) => actor?.type === "Bot";

function shapeThread(thread) {
	const comments = thread.comments.nodes.map((comment) => ({
		id: comment.id,
		author: login(comment.author),
		bot: isBot(comment.author),
		body: comment.body,
		createdAt: comment.createdAt,
		url: comment.url,
		pending: comment.pullRequestReview?.state === "PENDING",
	}));
	return {
		id: thread.id,
		path: thread.path,
		line: thread.line,
		startLine: thread.startLine,
		originalLine: thread.originalLine,
		subjectType: thread.subjectType,
		isResolved: thread.isResolved,
		isOutdated: thread.isOutdated,
		url: comments[0]?.url ?? null,
		author: login(thread.comments.nodes[0]?.author),
		bot: isBot(thread.comments.nodes[0]?.author),
		truncated: thread.comments.totalCount > comments.length,
		comments,
	};
}

function seenIds(previous) {
	const ids = new Set();
	for (const key of ["unresolved", "outdated", "resolved"]) {
		for (const thread of Array.isArray(previous?.[key]) ? previous[key] : []) {
			ids.add(thread.id);
			for (const comment of thread.comments ?? []) ids.add(comment.id);
		}
	}
	for (const key of ["reviews", "comments"]) {
		for (const item of Array.isArray(previous?.[key]) ? previous[key] : []) ids.add(item.id);
	}
	return ids;
}

function findNew(output, seen) {
	const found = [];
	for (const thread of [...output.unresolved, ...output.outdated, ...output.resolved]) {
		const where = {
			threadId: thread.id,
			path: thread.path,
			line: thread.line ?? thread.originalLine,
		};
		if (!seen.has(thread.id)) {
			found.push({
				kind: "thread",
				...where,
				author: thread.author,
				bot: thread.bot,
				url: thread.url,
			});
			continue;
		}
		for (const comment of thread.comments) {
			if (seen.has(comment.id)) continue;
			found.push({
				kind: "reply",
				...where,
				author: comment.author,
				bot: comment.bot,
				url: comment.url,
			});
		}
	}
	for (const [kind, items] of [
		["review", output.reviews],
		["comment", output.comments],
	]) {
		for (const item of items) {
			if (!seen.has(item.id))
				found.push({ kind, id: item.id, author: item.author, bot: item.bot, url: item.url });
		}
	}
	return found;
}

function main() {
	let values;
	try {
		({ values } = parseArgs({
			options: { pr: { type: "string" }, out: { type: "string" }, previous: { type: "string" } },
			strict: true,
		}));
	} catch (error) {
		fail(error.message);
	}
	if (!values.pr || !values.out) {
		fail(
			"usage: threads.mjs --pr <url | owner/repo#number> --out <file.json> [--previous <file.json>]",
		);
	}
	const ref = parsePr(values.pr);
	// Read --previous before calling gh, so a bad path fails without a credential prompt.
	let previous = null;
	if (values.previous) {
		try {
			previous = JSON.parse(readFileSync(values.previous, "utf8"));
		} catch (error) {
			fail(`cannot read --previous: ${error.message}`);
		}
	}

	const raw = fetchAll(ref);
	const threads = raw.reviewThreads.map(shapeThread);
	const output = {
		pr: {
			id: raw.pr.id,
			url: raw.pr.url,
			number: Number(ref.number),
			title: raw.pr.title,
			state: raw.pr.state,
			isDraft: raw.pr.isDraft,
			author: raw.pr.author?.login ?? "ghost",
			headRefName: raw.pr.headRefName,
			headRefOid: raw.pr.headRefOid,
			baseRefName: raw.pr.baseRefName,
		},
		fetchedAt: new Date().toISOString(),
		counts: null,
		unresolved: threads.filter((thread) => !thread.isResolved && !thread.isOutdated),
		outdated: threads.filter((thread) => !thread.isResolved && thread.isOutdated),
		resolved: threads.filter((thread) => thread.isResolved),
		// A COMMENTED review with no body only wraps line comments, which the threads already hold.
		reviews: raw.reviews
			.filter((review) => review.body.trim() || review.state !== "COMMENTED")
			.map((review) => ({
				id: review.id,
				author: login(review.author),
				bot: isBot(review.author),
				state: review.state,
				body: review.body,
				submittedAt: review.submittedAt,
				url: review.url,
				commit: review.commit?.oid ?? null,
			})),
		comments: raw.comments.map((comment) => ({
			id: comment.id,
			author: login(comment.author),
			bot: isBot(comment.author),
			body: comment.body,
			createdAt: comment.createdAt,
			url: comment.url,
		})),
	};
	if (previous) output.new = findNew(output, seenIds(previous));
	output.counts = {
		unresolved: output.unresolved.length,
		outdated: output.outdated.length,
		resolved: output.resolved.length,
		reviews: output.reviews.length,
		comments: output.comments.length,
		...(previous && { new: output.new.length }),
	};

	const out = resolve(values.out);
	writeFileSync(out, `${JSON.stringify(output, null, 2)}\n`);
	const summary = {
		out,
		url: output.pr.url,
		headRefOid: output.pr.headRefOid,
		counts: output.counts,
	};
	if (previous) summary.new = output.new;
	process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

main();
