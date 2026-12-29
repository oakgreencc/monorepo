---
title: graft CLI
description: Every graft verb, its flags and its exit codes.
sidebar:
  order: 1
---

Package: `@oakgreencc/graft`. Node ≥ 22, no dependencies. The legacy command name `agit` runs the same binary.

## Common flags

| Flag | Meaning |
| --- | --- |
| `-C <dir>` | Run as if in `<dir>`. |
| `--repo <owner/repo>` | Target repository. Default: the `origin` remote. |
| `--help` | The verb's usage line. |

## Write path

Every write is a commit GitHub creates, signed and shown as **Verified** as the App.

### `graft publish`

```
graft publish <branch> <message> (--paths a,b | --all) [--base <b>] [--pr <title>]
  [--pr-body <text> | --pr-body-file <f>] [--draft] [--closes 82,196] [--no-advance]
  [--no-verify] [--allow-large a,b] [--allow-displacement] [--stale-base-ok]
```

Lands the worktree's changes to the named paths as one commit on `<branch>`.

| Flag | Meaning |
| --- | --- |
| `--paths a,b` | Paths the commit carries. |
| `--all` | Every dirty path, untracked included. |
| `--base <b>` | Branch to create `<branch>` from and open the PR against. Default: `baseBranch`, else the repository's default branch. Must be in `mergeableBases` when the publish creates the branch or opens the PR; a maintainer grant with the `merge` scope lifts this. Any branch with [`agentMerges: false`](/reference/graft/configuration/#agents-that-never-merge). |
| `--pr <title>` | Open a PR with this title. |
| `--pr-body`, `--pr-body-file` | PR body, inline or from a file. |
| `--draft` | Open the PR as a draft. For an open PR, use `graft pr draft`. |
| `--closes <n,…>` | Issues the PR closes. |
| `--no-advance` | Leave the worktree's HEAD where it is after publishing. |
| `--no-verify` | Skip the repository's git hooks. Needs a `no-verify` grant. |
| `--allow-large <paths>` | Exempt these paths from the payload gate. |
| `--allow-displacement` | Publish even though it reverts changes on the branch. |
| `--stale-base-ok` | Publish even when the worktree `graft validate` ran on lacked the commit this publish builds on. |

Git hooks run, in order, at the equivalent moments: `pre-commit`, `prepare-commit-msg`, `commit-msg`, `pre-push`. With `agentMerges: false`, the output lists the code owners who must review, with their paths, and a publish straight onto a branch PRs land on is refused. Output ends with `commit: … [Verified]`, a `pr:` URL when `--pr` was given, and the [`graft status`](#graft-status) verdict.

### `graft merge`

```
graft merge <branch> [--message <text>] [--base <b>] [--allow-large a,b] [--no-advance]
  [--no-verify] [--stale-base-ok]
```

Publishes the worktree's local merge (`git merge --no-commit`, resolved, `git add`) as a two-parent commit. No local commit needed; a merge committed locally publishes the same way. `--message` overrides `MERGE_MSG`.

### `graft advance`

```
graft advance <branch>
```

Moves HEAD onto the branch head on GitHub without discarding uncommitted work.

### `graft pr`

```
graft pr merge <n> [--method merge|squash|rebase] [--auto]
graft pr update|ready|draft|approval|disarm <n>
graft pr approve <n> --as <login> --head <sha>
```

| Verb | Behaviour |
| --- | --- |
| `pr merge` | Merges the PR if the [merge policy](/reference/graft/refusals/#graft-pr-merge-refusals) allows. Always refused with `agentMerges: false`. `--auto` arms auto-merge; a PR that is already mergeable is merged at once. After a merge, run inside the PR's own worktree, it runs `graft worktree done` there. A failure there is reported and does not fail the merge. |
| `pr update` | Brings the PR up to date with its base. |
| `pr ready`, `pr draft` | Marks the PR ready for review, or turns it into a draft. A draft is never merged. |
| `pr approval` | Prints, as JSON, whether an issue labelled `needs:approval` holds the PR, and whether a person has approved its head: `{ held, issues, head, approved, by, at, changesRequested, why }`. |
| `pr approve` | Records `<login>`'s approval of commit `<sha>` as a comment on the issues holding the PR. canopy and `cambium answer` run it for you. Refused for a login without write access, for a PR with new work since `<sha>`, and in a cambium worker. |
| `pr disarm` | Turns auto-merge off. |

`pr merge --auto` never arms a PR held by `needs:approval`. Once approved, it merges the approved commit if GitHub calls the PR clean, or adds it to the base's merge queue; otherwise it is refused, to be run again when CI is green.

### `graft issue`

```
graft issue read <n>
graft issue create --title <t> --body-file <f> [--labels a,b] [--blocked-by m,owner/repo#m]
graft issue comment <n> --body-file <f>
graft issue close <n> --body-file <f> [--reason completed|not_planned|duplicate]
graft issue edit <n> --body-file <f> --etag <etag>
graft issue assign <n> --login <login>
graft issue label <n> [--add a,b] [--remove c,d]
graft issue block <n> --by <m | owner/repo#m>
graft issue unblock <n> --by <m | owner/repo#m>
```

| Action | Behaviour |
| --- | --- |
| `read` | The issue and all its comments (oldest first) as JSON, with the `etag` that `edit` needs. `blockedBy` and `blocking` list its issue dependencies as `owner/repo#n`. Exit 1 with nothing on stdout if unreadable. |
| `create` | Opens an issue. Added labels must exist. `--blocked-by` marks it blocked by each issue named; they are looked up first, so a wrong number creates nothing. |
| `comment` | Comments on an issue or PR. |
| `close` | Comments, then closes. |
| `edit` | Replaces the body. Refused if the body changed since the read that produced `--etag`. |
| `assign` | Assigns a login. |
| `label` | Adds and removes labels. Added labels must exist. |
| `block` | Marks issue `n` blocked by issue `m` (a GitHub issue dependency). `owner/repo#m` names an issue in another repo. Already blocked by it is not an error. |
| `unblock` | Removes the blocked-by link. Not blocked by it is not an error. |

Bodies come only from files. `--body-file -` reads stdin. An inline `--body` is refused.

## Read path

| Verb | Usage | Behaviour |
| --- | --- | --- |
| `graft api` | `graft api <METHOD> <path> [--body <json> \| --body-file <f>] [--header <k:v>]… [--include] [--paginate] [--raw] [--out <f>]` | Any REST call as the App. JSON pretty-printed; text bodies printed as-is. `--raw`, `--paginate` and `--out` are mutually exclusive output modes. `--header` sends a request header (repeatable; not `Authorization`). `--include` prints `HTTP <status>`, the `etag` and rate-limit headers and a blank line before the body; not with `--paginate` or `--out`. With your own `If-None-Match`, a 304 exits 0 with an empty body. A `GET` or `HEAD` that gets a 500, 502, 503 or 504, or loses its connection, is retried up to 4 times (waits of 1, 2, 4 and 8s), each retry noted on stderr; other methods are not retried. |
| `graft graphql` | `graft graphql '<query>' [--vars <json> \| --vars-file <f>]` | A GraphQL query as the App. A document with no `mutation` that gets a 500, 502, 503 or 504, or loses its connection, is retried up to 4 times (waits of 1, 2, 4 and 8s), each retry noted on stderr. A mutation is never retried: it may have written before it failed. |
| `graft jobs` | `graft jobs <run-id \| run URL> [--logs <dir>] [--all]` | A workflow run's jobs; `--logs` saves job logs. |
| `graft ci wait` | `graft ci wait <sha\|ref> [--check <name>] [--timeout <s>] [--interval <s>]` | One check's verdict. Default check: `requiredCheck`. |
| `graft status` | `graft status [<branch>] [--base <b>]` | What the worktree holds that GitHub does not: uncommitted paths, and local commits no branch on GitHub contains. Read through the API, no fetch. |
| `graft worktree done` | `graft worktree done [<branch>]` | If GitHub holds everything, rewinds the branch to the commit the worktree was created on and fast-forwards the main checkout's base branch. Otherwise prints what is local only, exits 1, changes nothing. `graft pr merge` runs it after merging, when run inside the PR's own worktree (its HEAD is the PR head). |
| `graft credential get` | — | git credential helper; git runs it. |

### `graft ci wait` exit codes

| Exit | Verdict |
| --- | --- |
| 0 | green |
| 1 | red |
| 2 | unknowable: newest run cancelled, skipped or neutral; timed out; or check runs unreadable three times in a row. The JSON's `reason` says which. |

No `--check` and no `requiredCheck` is a usage error.

### `graft status` verdict

The last line is `nothing local that GitHub does not have` when GitHub holds everything in the worktree.

## Gates and grants

| Verb | Usage | Behaviour |
| --- | --- | --- |
| `graft validate` | `graft validate [--base <b>] [-- <command…>]` | Runs `validate.command` (or the given command) and records the base and the commit it was green on, for this worktree only. `graft publish` ignores and deletes a record made in another worktree. |
| `graft protected` | `graft protected [paths…] [--changed] [--ref <ref>]` | What CODEOWNERS and `.graft.json` protect, and why. Says when agents never merge here, so CODEOWNERS paths need no grant. |
| `graft maintainer` | see below | Scoped, session-bound grants. |

```
graft maintainer status
graft maintainer grant "<reason, more than one word>" [--scope protected,no-verify,merge] [--hours N] [--session <id>]
graft maintainer revoke [--session <id>]
```

| Scope | Lifts |
| --- | --- |
| `protected` (default) | Editing and publishing protected paths. The PR still needs code-owner review. |
| `no-verify` | Publishing without the repository's git hooks. |
| `merge` | `graft pr merge` past the local merge policy (base, protected paths, red base), and `graft publish` onto a base outside `mergeableBases`. Lifts nothing with `agentMerges: false`. |

A grant binds one session: the one it is typed into, or `--session`. Default expiry 4 hours, maximum 24. A grant run by the agent itself is refused. Grants and their log live in `<git-common-dir>/graft/`.

## Setup

| Verb | Usage | Behaviour |
| --- | --- | --- |
| `graft setup` | `graft setup [--yes]` | The App, if this repository's owner has none, then the project. |
| `graft setup app` | `graft setup app [--owner <user> \| --org <org>] [--name <app-name>] [--projects] [--no-wait] [--yes]` | Creates the GitHub App through the manifest flow, stores its key, opens the install page. Default name `<owner>-agents`. `--projects` adds organisation Projects write. |
| `graft setup app --manual` | `graft setup app --manual [--app-id <id>] [--key <pem>]` | Registers an existing App. |
| `graft setup project` | see below | Writes `.graft.json`, CODEOWNERS and `.claude/settings.json`; creates or extends the base branch ruleset. |
| `graft doctor` | `graft doctor` | Checks the machine and repository. Names the bases agents may merge into, or the file that says agents never merge. `✗` is broken; `!` works with less protection than it appears. A hook missing from `.claude/settings.json` is a `!`: run `graft setup project` to add it. In a Claude Code desktop session, also warns when the current worktree is not bootstrapped. Also flags session state inherited from another checkout, lapsed grant files, and a missing `.claude/skills` the main checkout has. |
| `graft hook` | `graft hook <guard-credentials\|guard-protected\|check-protected\|guard-pr-writes\|sync-worktree\|finish-worktree\|warn-worktree\|session-check\|bootstrap-worktree>` | Claude Code hook entry points. Read the event JSON on stdin. `graft hook <name> --help` (or `-h`) prints what the hook is for, the event it expects and what it may change, and runs nothing. With stdin on a terminal a hook refuses to run; with empty stdin it does nothing. |

`graft setup project` wires each hook into `.claude/settings.json`:

| Hook | Event | Behaviour |
| --- | --- | --- |
| `guard-credentials` | PreToolUse `Bash` | Denies commands that would use a human's credentials. |
| `guard-pr-writes` | PreToolUse `Bash` | Denies merges that do not go through `graft pr merge`. |
| `guard-protected` | PreToolUse `Bash`, `Write\|Edit\|MultiEdit\|NotebookEdit` | Denies writes to protected paths without a grant. With `agentMerges: false`, a path only CODEOWNERS protects needs none. |
| `check-protected` | PostToolUse `Bash` | After each Bash call, runs `git status` and blocks on the same paths left changed without a grant, however they were written (an interpreter heredoc, a script). The block names each path and tells the agent to revert it or get a grant. It never reverts anything itself. |
| `sync-worktree` | PostToolUse `EnterWorktree` | Bootstraps a new worktree: records the commit it starts on, fast-forwards it to the base branch, then runs `worktreeSetup`. |
| `finish-worktree` | PreToolUse `ExitWorktree` | CLI sessions. Runs `graft worktree done` before a `remove`, and denies the remove when the worktree holds work GitHub does not have. |
| `warn-worktree` | Stop | Claude desktop sessions only (`CLAUDE_CODE_ENTRYPOINT=claude-desktop`). The desktop app never calls `ExitWorktree`: it deletes the worktree when it archives the session. At the end of each turn this hook asks GitHub whether the worktree holds unpublished commits or uncommitted paths, and shows a warning naming them. It changes nothing and never blocks. It is silent in the main checkout, when GitHub holds everything, and when the check fails or takes longer than 8 seconds. |
| `session-check` | SessionStart | Warns when raw `git` in the session is not bound to the App. |
| `bootstrap-worktree` | SessionStart | Claude desktop sessions only. Does what `sync-worktree` does for the worktree the desktop app creates without `EnterWorktree`. |

```
graft setup project [--config-in <.graft.json | package.json>] [--base <branch>]
  [--validate "<command>"] [--required-check <name>] [--mergeable <a,b | none>]
  [--codeowner <@handle>] [--hooks-path <dir>] [--app-branches <prefix | none>]
  [--auto-merge | --no-auto-merge] [--no-claude] [--no-doctor] [--yes]
```

Without a terminal (a `!` command in Claude Code), setup behaves as if `--yes` were given: every question takes its default.

## Forgejo

```
graft forgejo login <host> [--port <port>]
```

Signs in to a Forgejo host through its OAuth2 application (authorization code with PKCE). Listens on `127.0.0.1` for the redirect, and accepts the redirected URL pasted into the terminal. `--port` fixes the redirect port; the default is any free one. macOS only. Setup: [Use graft with Forgejo](/how-to/use-graft-with-forgejo/).

In a checkout whose `origin` is on a host you signed in to:

| Verb | On Forgejo |
| --- | --- |
| `graft publish` | Publishes to the repository if the user can push to it, else to the user's fork, which it creates if there is none. Opens the PR against the `origin` repository. A fork's base branch that is behind is fast-forwarded. `--draft` puts `WIP:` before the title. The signature is not checked. |
| `graft advance` | Works, from the fork if the branch is there. |
| `graft api` | `GET` and `HEAD` only. Paths are under the host's `/api/v1`: `/repos/<owner>/<repo>/pulls/<n>` for a PR's state, `/repos/<owner>/<repo>/pulls/<n>/reviews` for its reviews. |
| `graft ci wait` | Reads commit statuses. `error` counts as red, `warning` as unknowable. Takes a full commit SHA or a branch. |
| `graft validate`, `graft protected`, `graft maintainer` | Work as on GitHub. |
| `graft doctor` | Checks the sign-in. Says that commit signing, code owner approval and branch rules are not checked. |
| `graft merge`, `graft pr`, `graft issue`, `graft graphql`, `graft jobs`, `graft status`, `graft worktree done`, `graft setup` | Refused: not supported on Forgejo. |

`--repo` and `repo` in `.graft.json` name a repository on the same host there.

## Worktree bootstrap

A linked worktree is bootstrapped once. Whichever hook runs first writes `<git-dir>/graft-bootstrapped`; the other then does nothing. The main checkout is never bootstrapped.

A worktree that cannot fast-forward is left as it is, with a warning. One exception: in a desktop session, a worktree whose commits are all on `origin` already is moved onto the base. Desktop bases its worktree on `origin/HEAD` and ignores `worktree.baseRef`, so in a `develop` → `main` flow it starts on `main`.

Desktop names the branch `claude/<slug>`. `graft publish` takes the branch to publish to, and `graft status` and `graft worktree done` work on any local branch name.

See also: [configuration](/reference/graft/configuration/), [refusals](/reference/graft/refusals/), [GitHub App and rulesets](/reference/graft/github-app/).
