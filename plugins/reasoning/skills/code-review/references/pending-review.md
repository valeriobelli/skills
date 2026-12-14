# Pending-Review Handoff

Add the findings the user picked (e.g. "post 1, 3, 5") to **their pending review** on the GitHub PR. A pending review is visible only to its author in the PR's **Files changed** tab, so the user can edit, delete, or add comments there and then choose Comment / Approve / Request changes themselves. Every later request ("also post 4") lands in the same pending review.

Substitute literal values for `<owner>`, `<repo>`, `<n>`, and `<REVIEWED_SHA>` (the `headRefOid` from Step 1) in every command. Write request bodies to files in a fresh `mktemp -d` directory outside the repository and remove it at the end.

## 1. Prepare the comment text

- If the `human-style-writing` skill is available, load it and run its verification gate on every outgoing comment and on the review body; otherwise keep the teammate prose from `references/challenger.md`.
- Drop the chat-only parts (the finding number and the `path:line` heading) and keep the severity label and prose.
- Keep a ````suggestion```` block only when the entire fix replaces a single contiguous range of ≤5 lines and leaves zero unused imports/variables or follow-up edits elsewhere in the file; otherwise use a language-tagged block.

## 2. Check the PR and anchor each finding

```bash
gh pr view <n> -R <owner>/<repo> --json url,headRefOid,author
gh api user --jq .login
gh pr diff <n> -R <owner>/<repo>
```

- If `headRefOid` differs from `<REVIEWED_SHA>`, tell the user the PR moved since the review and ask whether to post anyway (GitHub marks comments on changed lines as outdated) or re-review first.
- A finding becomes an **inline comment** only when its lines sit inside one hunk of that file on the new side: within `[c, c+d-1]` of a `@@ -a,b +c,d @@` header. Use `line` for the last line and `start_line` for the first line of a range.
- Every other finding goes into the **review body** as a bullet that starts with its `path:Lx` reference, because GitHub rejects inline comments on lines outside the diff.

## 3. Find the user's pending review

GitHub allows one pending review per user per PR; creating a second one fails with `422 User can only have one pending review per pull request`. Look for it first:

```bash
gh api --paginate "repos/<owner>/<repo>/pulls/<n>/reviews" \
  --jq '.[] | select(.state == "PENDING" and .user.login == "<login>") | {id, node_id, commit_id, body}'
```

### No pending review: create one

Build the payload with `jq` (so quoting and newlines survive) and **omit `event`**, which keeps the review pending:

```json
{
  "commit_id": "<REVIEWED_SHA>",
  "body": "<out-of-diff bullets, or omit the key when there are none>",
  "comments": [
    { "path": "src/a.ts", "line": 18, "side": "RIGHT", "body": "..." },
    { "path": "src/b.ts", "start_line": 4, "start_side": "RIGHT", "line": 7, "side": "RIGHT", "body": "..." }
  ]
}
```

```bash
gh api --method POST "repos/<owner>/<repo>/pulls/<n>/reviews" --input "$TMP/review.json"
```

### A pending review exists: add to it

The review may already hold comments the user wrote. Add to it, and leave everything already in it untouched.

1. Skip findings already posted (same `path` and `body`):
   ```bash
   gh api --paginate "repos/<owner>/<repo>/pulls/<n>/reviews/<id>/comments" --jq '.[] | {path, line, body}'
   ```
2. If the review's `commit_id` differs from `<REVIEWED_SHA>`, say so before posting: new threads anchor to the review's commit, so line numbers can drift.
3. Add each inline finding as a thread (add `startLine: $start, startSide: RIGHT` and `-F start=<first line>` for a range):
   ```bash
   gh api graphql \
     -f query='mutation($review: ID!, $path: String!, $line: Int!, $body: String!) {
       addPullRequestReviewThread(input: {pullRequestReviewId: $review, path: $path, line: $line, side: RIGHT, body: $body}) { thread { id } }
     }' \
     -f review=<node_id> -f path=<path> -F line=<line> -F body=@"$TMP/comment-1.md"
   ```
4. Append out-of-diff findings to the existing body, keeping what is there (the endpoint replaces the whole body):
   ```bash
   gh api --method PUT "repos/<owner>/<repo>/pulls/<n>/reviews/<id>" -F body=@"$TMP/body.md"
   ```

## 4. Report back

Tell the user how many findings went inline and how many into the review body, and link `<url>/files`, where GitHub shows the pending review. Remind them it stays visible only to them until they submit it.

Submit only when the user explicitly asks, with the event they name:

```bash
gh api --method POST "repos/<owner>/<repo>/pulls/<n>/reviews/<id>/events" -f event=<COMMENT|APPROVE|REQUEST_CHANGES> [-F body=@"$TMP/body.md"]
```

GitHub rejects `APPROVE` and `REQUEST_CHANGES` on the user's own PR (compare `author.login` with `<login>`), so offer `COMMENT` there. Deleting the pending review discards the user's own drafts too, so delete it only on an explicit request.
