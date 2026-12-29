# graft

Formerly **agit**. A machine or repo set up under that name keeps working: `.agit.json`, the `"agit"` key in `package.json`, `AGIT_*` variables, and the `agit` command are all still read. (Its old machine directory, `~/.config/agit`, moves with `oakgreen config migrate`.)

Let a coding agent work a GitHub project **as a GitHub App**, with the local `git` binary kept read-only toward GitHub.

- **Verified commits, not pushes.** `graft publish` builds the tree locally with git, ships only the missing blobs, and has GitHub _create_ the commit through the Git Database API. GitHub signs it: it lands **Verified** as the App — never unsigned, never authored as whichever human `user.name` resolved to. Merges too (`graft merge`).
- **Your git hooks still run.** A publish never runs `git commit` or `git push`, so graft runs `pre-commit`, `prepare-commit-msg`, `commit-msg` and `pre-push` itself, at the equivalent moments, on the exact tree that ships.
- **CODEOWNERS is the manifest.** Whatever CODEOWNERS assigns an owner is _protected_: the agent's editor hooks refuse the edit, `graft publish` refuses the path, and `graft pr merge` refuses the PR until a code owner has approved it on GitHub — all before the work, not at review. With "require Code Owner review" on the base branch, GitHub enforces the same list as a hard boundary.
- **Maintainer mode.** A human lifts part of the protective layer with a scoped (`protected`, `no-verify`, `merge`), session-bound, expiring grant — `! graft maintainer grant "why" --scope protected`. graft stays in the loop; only that gate moves, for that session.
- **Gates that come from incidents.** Scope (`--paths` or `--all`, never an implied sweep), payload (no `*.log`, no path growing by >512 KiB), displacement (a stale worktree silently reverting work), validated base (a green run on a worktree without the commit being built on), version floor.

Zero dependencies, Node ≥ 22.

## Forgejo

`graft forgejo login <host>` signs in to a Forgejo host as a user, through an OAuth2 application (macOS only). In a checkout of a repository there, `graft publish` forks if it has to, creates the commit through the API and opens the PR; `graft api GET` and `graft ci wait` read it. Commits are not Verified, and merging, issues, code owner approval and rulesets are refused as not supported. The token has no scopes: it can do anything its user can, so use a separate bot user. [How to set it up](https://github.com/oakgreencc/monorepo/blob/main/docs/src/content/docs/how-to/use-graft-with-forgejo.md).

## Quick start

```sh
npm install -g @oakgreencc/graft      # the CLI; must be on PATH
npx skills add oakgreencc/monorepo -g # the agent skill (or: /plugin marketplace add oakgreencc/monorepo)
graft setup app                       # in a repo: creates the GitHub App for origin's owner, stores its key
cd your-repo && graft setup project   # .graft.json, CODEOWNERS, .claude/settings.json, base-branch ruleset
graft doctor
```

Then, as the agent:

```sh
graft validate
graft publish agent/fix-login "fix: login redirect" --paths src/auth --pr "Fix login redirect" --closes 42
```

Beyond the write path, the agent's everyday GitHub work has verbs too — JSON on stdout, bodies from files:

```sh
graft ci wait <sha|branch> [--check ci]            # exit 0 green, 1 red, 2 unknowable
graft issue read 42                                # with its comments, and the body etag `issue edit` needs
graft issue create --title "…" --body-file b.md [--labels bug]
graft issue comment 42 --body-file c.md            # `--body-file -` reads stdin
graft issue close 42 --body-file c.md [--reason not_planned]
graft issue edit 42 --body-file b.md --etag <etag>
graft issue assign 42 --login alice
graft issue label 42 --add bug --remove triage
graft issue block 43 --by 42                       # 43 is blocked by 42 (owner/repo#42 cross-repo); `unblock` removes it
graft api GET /repos/o/r/git/ref/heads/main --include --header 'If-None-Match: <etag>'
```

`graft help` lists every verb.

In a Claude Code cloud environment there is no key file: set `GRAFT_APP_ID` and `GRAFT_PRIVATE_KEY` (the PEM, base64-encoded on one line) as environment variables, and start the setup script from [examples/claude-code-cloud-setup.sh](examples/claude-code-cloud-setup.sh). The cloud session's `origin` is a git proxy on loopback (`http://…@127.0.0.1:<port>/git/<owner>/<repo>`); graft reads the repository from it.

Full walkthrough: [skills/graft/references/setup.md](skills/graft/references/setup.md). GitHub-side configuration: [docs/github-setup.md](docs/github-setup.md).

## Pieces

|                                           |                                                                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `bin/graft.mjs`                           | the CLI; `graft help`                                                                                                                          |
| `skills/graft/`                           | the agent skill (also installable as a Claude Code plugin from this repo)                                                                      |
| `src/publish/`                            | the primitive: tree build, blob shipping, signed commit, fast-forward ref, safe advance                                                        |
| `src/gates/`                              | scope, payload, displacement, validated base, version                                                                                          |
| `src/git-hooks.mjs`                       | runs the repository's git hooks during a publish                                                                                               |
| `src/codeowners.mjs`, `src/protected.mjs` | CODEOWNERS parsed with GitHub's semantics → the protection policy                                                                              |
| `src/maintainer.mjs`                      | scoped, session-bound grants in `.git/graft/`                                                                                                  |
| `src/github/`                             | the App client; issue reads/writes (`graft issue`); check verdicts (`graft ci wait`)                                                           |
| `src/hooks/`                              | Claude Code hooks: credential guard, protected-path guard, PR-write guard, worktree sync and desktop bootstrap                                 |
| `src/status.mjs`, `src/worktree.mjs`      | `graft status`, and `graft worktree done`: rewind a merged worktree so ExitWorktree passes (`graft pr merge` runs it in the PR's own worktree) |
| `src/forest.mjs`                          | `@oakgreencc/graft/forest`: the one `forest.json` loader the other tools import                                                                |
| `src/setup/`                              | `graft setup` (App manifest flow, project bootstrap) and `graft doctor`                                                                        |

Design notes: [docs/design.md](docs/design.md). The one invariant everything rests on: [docs/verified-commits.md](docs/verified-commits.md).

Releases are cut automatically from `main`: [docs/releasing.md](docs/releasing.md).

## Configuration

`.graft.json` at the repo root (tracked, and itself protected). Every field optional:

```json
{
  "baseBranch": "develop",
  "mergeableBases": ["develop"],
  "requiredCheck": "ci",
  "validate": { "command": "npm run ci" },
  "worktreeSetup": "node scripts/hydrate-worktree.mjs",
  "hooks": { "path": ".githooks", "required": ["pre-push"] },
  "protected": { "owners": ["@you"], "extra": [], "impossible": [".github/workflows/**"] },
  "payload": { "ceilingBytes": 524288, "neverPublish": ["*.log"] },
  "minVersion": "0.1.0"
}
```

`"agentMerges": false` is for repositories where people merge everything. `graft pr merge` is always refused, and so is a publish straight onto a branch PRs land on; no grant lifts either. In exchange, paths only CODEOWNERS protects need no grant to edit or publish (the publish prints who must review), and a PR may target any base. `protected.extra`, `protected.impossible` and the files that define the protection stay gated. It counts once committed on the base branch. A machine can set it for a repo without a `.graft.json`, as `projects["owner/name"].graft.agentMerges` in forest.json; `false` in either place wins.

`worktreeSetup` runs once per new linked worktree, after graft puts it on the base: from the `EnterWorktree` hook (`graft hook sync-worktree`), or at session start in Claude Code desktop, which makes its worktree without `EnterWorktree` (`graft hook bootstrap-worktree`, active only when `CLAUDE_CODE_ENTRYPOINT=claude-desktop`). A marker in the worktree's git dir (`graft-bootstrapped`) makes the second path a no-op. See [src/bootstrap.mjs](src/bootstrap.mjs).

Or put the same object under an `"graft"` key in the root `package.json`; `graft setup project` asks which (`--config-in`). One place only: both present is refused.

graft protects that key, not the whole file: an edit, publish or merge that changes `"graft"` needs a grant, while a dependency bump stays ordinary. GitHub cannot enforce a key, so `graft doctor` warns unless CODEOWNERS also owns `/package.json`; own it, or use `.graft.json`, when you want GitHub's review as the hard boundary.

Defaults and the reasoning behind each: [src/config.mjs](src/config.mjs). Machine identity (which App acts for which repo) lives in `~/.oakgreen/forest.json` (`$OAKGREEN_FOREST_CONFIG_PATH` names another file), never the repo; App keys live in `$GRAFT_HOME/apps/<slug>/` (default `~/.oakgreen/graft`), mode 0600. The App for `owner/name` is the first of: `$GRAFT_APP`, the repo policy's `app`, forest.json's `projects["owner/name"].app`, the `graft` section's `owners[owner]`, then its `defaultApp`; so a repo not listed in `projects` keeps working by owner.

```json
{
  "projects": { "you/app": { "path": "~/src/app", "app": "you-app-agents" } },
  "graft": { "defaultApp": "you-agents", "owners": { "you": "you-agents" } }
}
```

A machine still holding `~/.config/graft` with no `graft` section is refused, and so is a forest.json that lists repos the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`); both name `oakgreen config migrate`.

`src/forest.mjs`, exported as `@oakgreencc/graft/forest`, is the one home of forest.json's schema for the whole stack: paths, reading and writing, the `projects` map's validation, `projectsFor(service)`, `{ "env": "KEY" }` secret refs, and the old-shape and pre-forest refusals. cambium, canopy, mycelium and oakgreen import it; graft has no dependencies, so it costs them nothing.

REST reads go through an ETag cache in `~/.oakgreen/graft/cache/http/` ([src/github/http-cache.mjs](src/github/http-cache.mjs)): a repeated GET sends `If-None-Match`, and a 304 is served from the cache without spending rate limit. `GRAFT_HTTP_CACHE=0` turns it off. `graft api --header 'k: v'` (repeatable) sends a request header; `Authorization` is refused, since graft sends the token. `--include` prints the status line (`HTTP 200`), the `etag` and rate-limit headers, a blank line, then the body; not with `--paginate` or `--out`. A caller that sends its own `If-None-Match` bypasses the cache and gets GitHub's answer as is: a 304 exits 0 with `HTTP 304` under `--include` and an empty body, so a poller can tell "unchanged" from "changed" for free (cambium's probe). A GraphQL answer that is a `RATE_LIMIT` error is thrown as `graphql: rate limited until <reset>: …`, so a poller can wait out the reset.

## Tests

```sh
npm test
```

The publish primitive is tested against a fake GitHub backed by a bare repository, so the tree-sha equality check, merges, and the hook runner are exercised with real git.

## License

AGPL-3.0-only.
