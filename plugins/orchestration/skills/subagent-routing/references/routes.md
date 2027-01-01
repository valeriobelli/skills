# Routing file

The routing file tells the skill which models it may use for each tier in OpenCode, including models on other providers. Claude Code talks to one provider at a time and does not use it.

The user owns this file. Write it only during setup, and only after they approve the content.

## Location

`$XDG_CONFIG_HOME/subagent-routing/routes.json`, by default `~/.config/subagent-routing/routes.json`. The `SUBAGENT_ROUTING_CONFIG_DIR` variable, when set, names the directory that holds `routes.json`.

It is outside the skill folder so that a skill update never replaces it.

## Format

```json
{
  "version": 1,
  "tiers": {
    "small": [
      "claude-agent/haiku",
      "openrouter/anthropic/claude-haiku-5.5",
      "opencode/claude-haiku-5.5"
    ],
    "mid": ["claude-agent/sonnet"],
    "large": ["github-copilot/gpt-6.1-sol"]
  },
  "sameProviderOnly": ["~/projects/client"],
  "restrict": [{ "prefix": "~/projects/work", "providers": ["claude-agent", "openrouter"] }],
  "publicOnly": ["opencode"]
}
```

| Field                      | Meaning                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `version`                  | `1`. Optional.                                                                                                                                                                                                                       |
| `tiers`                    | Required. The only tier names are `small`, `mid` and `large`. Each is a list of model references.                                                                                                                                    |
| `tiers.small`, `tiers.mid` | Targets, in order of preference. Each reference is `provider/model`, with an optional `#variant` such as `#low`.                                                                                                                     |
| `tiers.large`              | Never a target. It lists models that count as large when one of them is the session model. Without it, a session on a model outside the Claude family has an unknown tier, and the skill leaves every subagent on the session model. |
| `sameProviderOnly`         | Optional. Path prefixes. In a project under one of them, only references on the session's provider are candidates. `~` is the home directory.                                                                                        |
| `restrict`                 | Optional. A list of `{ "prefix": "<path>", "providers": ["<provider>", ...] }` entries. In a project under `prefix`, only references on a listed provider are candidates.                                                            |
| `publicOnly`               | Optional. Provider IDs. A listed provider is a candidate only when the project's repository is public on GitHub.                                                                                                                     |

Rules the script enforces:

- A prefix, in `sameProviderOnly` or in a `restrict` entry, must be an absolute path, or `~`, or start with `~/`.
- A reference must have the form `provider/model`, with no spaces.
- A provider ID is the part of a reference before the `/`. It has no `/`, `#` or spaces.
- A `restrict` entry has the keys `prefix` and `providers` and no others. `providers` is not empty.
- The only keys are `version`, `tiers`, `sameProviderOnly`, `restrict` and `publicOnly`, and the only tier names are `small`, `mid` and `large`. A misspelled name is an error, not something to ignore.
- If anything breaks these rules, the whole file is rejected. `context` then prints `"routesStatus": "invalid"`, the reason in `routesProblem`, and no candidates, and routing stays on the session's provider. A file that is only partly understood is never used, because a dropped restriction would send code to a provider the user excluded.

The script cannot detect every mistake. A prefix for a folder that does not exist never matches, and when a key appears twice the last one wins. Write each prefix the way `pwd` prints the folder.

For a routing decision, do not read this file yourself. The `context` command reads it and prints `candidates`, with the references that the rules exclude already removed.

## How the rules combine

A reference is a candidate only when no rule excludes its provider.

- `sameProviderOnly`: in a project under a prefix, every provider except the session's is excluded. Without `--provider`, every provider is excluded.
- `restrict`: in a project under a prefix, every provider that is not in the entry's list is excluded. When several entries match, a provider must be in every list.
- `publicOnly`: a listed provider is excluded unless the repository is public.

`restrict` and `publicOnly` make no exception for the session's provider. The subagent can still inherit the session model.

A prefix matches when the working directory is under it. In a git repository, it also matches when the main checkout is under it, so a worktree in another folder is covered. A separate clone is not covered: list every folder that holds one.

## The public check

The script checks only when a `publicOnly` provider would otherwise be a candidate.

1. It reads the `origin` remote. It knows these forms: `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo` and `https://github.com/owner/repo`.
2. It sends one request without credentials to `https://api.github.com/repos/<owner>/<repo>`, with a timeout of 3 seconds. Only the owner and the repository name leave the machine.
3. The repository is public only when GitHub answers `200` with `"private": false`.

Every other result counts as not public: no `origin`, a host other than `github.com`, an SSH host alias such as `git@github-work:owner/repo`, a `404` (GitHub also answers `404` for a private repository), a rate limit, a timeout, or no network. Without credentials, GitHub allows 60 requests per hour from one address.

The check trusts `origin`. A checkout whose `origin` is a public repository counts as public, also when it holds files that were never pushed.

## What `context` prints about the rules

- `restricted` is `true` when the project is under a `sameProviderOnly` prefix. The other rules do not change it. Their effect shows in `candidates`.
- `hasRestrictions` is `true` when the file has any rule: a `sameProviderOnly` prefix, a `restrict` entry or a `publicOnly` provider.

When `routesStatus` is `ok`, three more fields explain `candidates`. Use them when the user asks why a model was not used.

- `matchedPrefixes`: the `sameProviderOnly` and `restrict` prefixes that match this project, as written in the file.
- `publicRepo`: the result of the public check, `true` or `false`. It is `null` when the script did not check.
- `excludedProviders`: each provider in `tiers` that the rules excluded, with the names of those rules. For example, `{ "opencode": ["publicOnly"] }`.

## Setup

Run this only when the user asks ("set up subagent routing"). Do not offer it unprompted.

In Claude Code there is nothing to set up: say so and stop. The steps below are for OpenCode.

1. Read the model catalogue with the model lookup tool. List the providers that are available, with the session's provider first.
2. Ask which providers may receive code from the user's projects. Ask one question.
3. Ask whether some folders may use only some of those providers. For each folder, ask which providers it may use, and take the answer as a `restrict` entry. If a folder must stay on whatever provider the session runs on, take it as a `sameProviderOnly` prefix instead. Ask for every folder that holds a clone of such a project. A worktree is found through its main checkout.
4. Ask whether any of those providers may receive code only from repositories that are public on GitHub. Take the answer as `publicOnly`. Say that the script asks the GitHub API, and that a repository it cannot confirm as public counts as private.
5. Propose the file. For each tier, list references only from the providers the user named, taken from the catalogue. Put the session's provider first. Let the user decide which models outside the Claude family belong to which tier; do not rank them yourself.
6. If a reference you propose has a price of zero, say so. Free models often log prompts or train on them.
7. Show the proposed file. Write it only after the user approves.
8. Run `context --provider <session provider>` again. If `routesStatus` is not `ok`, show `routesProblem` and fix the file with the user. If the current project is under a folder the user named, confirm that `matchedPrefixes` lists it.
9. Recommend this rule in the global OpenCode configuration, `~/.config/opencode/opencode.json(c)`: `{ "action": "external_directory", "resource": "*", "effect": "ask" }`. By default OpenCode lets a subagent read outside the project with no prompt, also when nobody told it to. The skill cannot see that read, so core rule 4 cannot stop it. The rule makes OpenCode ask first, for every agent. Show the edit and write it only after the user approves. Put it before any `external_directory` rule that the user already has, so that their own rules still win.

Never add a provider the user did not name.

## Changing it

When the user asks to change the routing, show the current file, propose the edit, and write it after approval. Run `context --provider <session provider>` again afterwards, because the candidates have changed.

A new rule, or a provider removed from `tiers`, does not change agents that are already pinned, and the tool can use a pinned agent without loading this skill. After adding a `sameProviderOnly` prefix or a `restrict` entry, read the pinned agents in that project and in the global folder. If one names a model on a provider that the rule excludes, tell the user and offer to remove its `model` line. After adding a `publicOnly` provider, or removing a provider, read the pinned agents in the current project and in the global folder. If one names a model on that provider, tell the user and offer to remove its `model` line.
