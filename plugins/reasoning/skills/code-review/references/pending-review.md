# Pending-Review Handoff

Add the findings the user picked (e.g. "post 1, 3, 5") to **their pending review** on the GitHub PR. A pending review is visible only to its author in the PR's **Files changed** tab. The user can edit, delete, or add comments there, and then choose Comment / Approve / Request changes themselves. Every later request ("also post 4") lands in the same pending review.

Substitute literal values for `<owner>`, `<repo>`, `<n>`, `<ORIG_DIR>`, `<BASE_SHA>`, and `<REVIEWED_SHA>` (the `headRefOid` from Step 1) in every command. Write comment bodies to files in a fresh `mktemp -d` directory outside the repository, and remove it at the end. In zsh, `path` is tied to `PATH`, so never use it as a shell variable name.

## 1. Prepare the comment text

- **Keep each comment understandable on its own.**
- **Mark drafts:** append `*AI-drafted*` on a separate line after the prose and any code block, including on findings prepared for the review summary.
- Leave existing human-written comments untouched.
- The reviewer can keep the marker or replace the draft with their own wording; selecting a finding is not human verification.
- **Help the reviewer check replies privately.** The reviewer writes and sends replies to the PR author.

See [Oxide RFD 801](https://rfd.shared.oxide.computer/rfd/0801#_llm_authored_review_comments) on why disclosure does not replace verification. This workflow permits marked drafts rather than requiring human-written comments.

- Drop the chat-only parts (the finding number and the `path:line` heading) and keep the severity label and prose.
- Keep a `suggestion` block only when the entire fix replaces a single contiguous range of ≤5 lines and leaves zero unused imports/variables or follow-up edits elsewhere in the file. Otherwise use a language-tagged block.

## 2. Check the PR and anchor each finding

```bash
gh pr view <n> -R <owner>/<repo> --json url,headRefOid,author
gh api user --jq .login
git -C "<ORIG_DIR>" diff "<BASE_SHA>...<REVIEWED_SHA>"
```

- If `headRefOid` differs from `<REVIEWED_SHA>`, tell the user the PR moved since the review. Ask whether to post anyway (GitHub marks comments on changed lines as outdated) or re-review first. Either way, anchor against the reviewed diff above, because the findings' line numbers belong to `<REVIEWED_SHA>`.
- A finding becomes a **line thread** only when its lines sit inside one hunk of that file on the new side: within `[c, c+d-1]` of a `@@ -a,b +c,d @@` header.
  - Use `line` for the last line and `startLine` for the first line of a range.
- A finding in a file the diff changes, but outside its hunks, becomes a **file thread**, because GitHub rejects line comments outside the diff.
- A finding in a file the diff does not touch can't be anchored, so it stays in chat (section 5).
- Never put findings in the body of a pending review: GitHub's review UI doesn't show a body set through the API and overwrites it when the user submits ([community #188646](https://github.com/orgs/community/discussions/188646)).

## 3. Find or create the user's pending review

GitHub allows one pending review per user per PR. Creating a second one fails with `422 User can only have one pending review per pull request`. Look for it first:

```bash
gh api --paginate "repos/<owner>/<repo>/pulls/<n>/reviews" \
  --jq '.[] | select(.state == "PENDING" and .user.login == "<login>") | {id, node_id, commit_id, body}'
```

- **None exists:** create an empty one pinned to the reviewed commit. Omitting `event` keeps it pending:
  ```bash
  gh api --method POST "repos/<owner>/<repo>/pulls/<n>/reviews" -f commit_id=<REVIEWED_SHA> --jq '{id, node_id}'
  ```
- **One exists:** it may hold comments the user wrote, so add to it and leave them untouched.
  - If its `commit_id` differs from `<REVIEWED_SHA>`, tell the user and ask before posting: the thread mutation takes no commit, and GitHub doesn't document which commit new threads anchor to.
  - Skip findings already posted to it (same `path` and `body`):
    ```bash
    gh api --paginate "repos/<owner>/<repo>/pulls/<n>/reviews/<id>/comments" --jq '.[] | {path, line, body}'
    ```

## 4. Add each finding as a thread

Run one mutation per finding with the review's `node_id`. `thread` can come back `null` with no error while `gh api` still exits 0 ([community #182548](https://github.com/orgs/community/discussions/182548)), so read the id back and count a finding as posted only when it is non-empty:

```bash
gh api graphql \
  -f query='mutation($review: ID!, $path: String!, $line: Int!, $body: String!) {
    addPullRequestReviewThread(input: {pullRequestReviewId: $review, path: $path, line: $line, side: RIGHT, body: $body}) { thread { id } }
  }' \
  -f review=<node_id> -f path=<path> -F line=<line> -F body=@"$TMP/comment-1.md" \
  --jq '.data.addPullRequestReviewThread.thread.id // empty'
```

- **Range:** also declare `$start: Int!` in the mutation, add `startLine: $start, startSide: RIGHT` to the input, and pass `-F start=<first line>`.
- **File thread:** drop `$line`, `line`, and `side`, and add `subjectType: FILE` to the input.

## 5. Report back

- Tell the user how many findings went in as line threads and as file threads.
- Name any whose thread id came back empty.
- Link `<url>/files`, where GitHub shows the pending review.
- Remind them it stays visible only to them until they submit it.
- Print each finding in a file outside the diff with its `path:Lx` reference, so they can paste it into the "Finish your review" box.

- Adding findings never submits the review.
- Before submitting, show the final pending comments and review body, or have the reviewer confirm they have read that exact draft on GitHub.
- Ask them to verify the findings and confirm submission with the event they name.
- If the draft changes after confirmation, confirm again.

Pass `body` only when the pending review's `body` is empty; it can carry the marked findings in files outside the diff:

```bash
gh api --method POST "repos/<owner>/<repo>/pulls/<n>/reviews/<id>/events" -f event=<COMMENT|APPROVE|REQUEST_CHANGES> [-F body=@"$TMP/body.md"]
```

GitHub rejects `APPROVE` and `REQUEST_CHANGES` on the user's own PR (compare `author.login` with `<login>`), so offer `COMMENT` there. Deleting the pending review discards the user's own drafts too, so delete it only on an explicit request.
