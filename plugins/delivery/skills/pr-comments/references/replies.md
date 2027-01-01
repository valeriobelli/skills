# Replies, pending reviews and resolving threads

Read this before the first reply in Step 8. Thread ids, the PR node id and pending reviews all come from the threads file of Step 2.

## Before you post

- Ask where the replies go when the request does not say: posted at once (public) or added to the user's pending review (private until they submit it).
- Cite only commits that are pushed; GitHub links a short SHA only when the commit exists on the remote.
- Write each body to its own file in a fresh temporary directory outside the repository, so backticks and `$` survive the shell.
- Keep each reply to one to three sentences in the user's voice. A false positive states why, with its evidence (a `file:line` or a link); a fixed thread says what changed and cites the SHA.
- Put every `gh` command for one request into one script file in that directory and run it once, so the user approves a single command. If `gh` asks for approval on every call, say how many calls the script makes before you run it.
- In zsh, `path` is tied to `PATH`: never use it as a variable name.

## Reply to a thread, posted at once

```bash
gh api graphql \
  -f query='mutation($thread: ID!, $body: String!) {
    addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id url } }
  }' \
  -f thread=<thread id> -F body=@"$TMP/reply-1.md" \
  --jq '.data.addPullRequestReviewThreadReply.comment.url // empty'
```

A reply counts as posted only when the command prints a URL.

## Replies in the user's pending review

GitHub allows one pending review per user per pull request, and only its author can see it. The threads file lists it under `reviews` with `state: "PENDING"`; its `id` is the review's node id.

- **No pending review yet:** create one. Leaving out `event` keeps it pending:

  ```bash
  gh api graphql \
    -f query='mutation($pr: ID!) { addPullRequestReview(input: {pullRequestId: $pr}) { pullRequestReview { id } } }' \
    -f pr=<pr.id> --jq '.data.addPullRequestReview.pullRequestReview.id'
  ```

- **Add each reply to it** with the reply mutation above plus the review id: declare `$review: ID!`, add `pullRequestReviewId: $review` to the input, and pass `-f review=<review id>`.
- The pending review may already hold the user's own drafts (`pending: true` in the threads file). Add to it and leave those drafts as they are.
- Leave the review pending. Tell the user to open `<pr url>/files`, where they can edit the drafts and submit the review themselves. Submit it only on an explicit request, with the event they name.

## Points outside a thread

A point from a review body or a top-level comment has no thread. Answer it with one top-level comment that quotes the point in a line:

```bash
gh pr comment <pr url> --body-file "$TMP/comment-1.md"
```

## Resolve a thread, only on request

```bash
gh api graphql \
  -f query='mutation($thread: ID!) { resolveReviewThread(input: {threadId: $thread}) { thread { isResolved } } }' \
  -f thread=<thread id> --jq '.data.resolveReviewThread.thread.isResolved'
```

A thread counts as resolved only when the command prints `true`.
