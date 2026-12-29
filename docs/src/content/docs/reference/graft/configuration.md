---
title: graft configuration
description: The .graft.json project policy, its defaults, and where graft keeps machine state.
sidebar:
  order: 2
---

## Location

The project policy is `.graft.json` at the repository root, or the same object under a `"graft"` key in the root `package.json`. Only one may exist; both present is refused. Either is a [protected path](/reference/glossary/#protected-path).

With the `package.json` form, graft protects the `"graft"` key, not the whole file. GitHub cannot enforce a key, so `graft doctor` warns unless CODEOWNERS also owns `/package.json`.

Legacy names are still read: `.agit.json`, the `"agit"` key, `AGIT_*` variables.

The machine settings (which App acts for which repository) live in `~/.oakgreen/forest.json` (`$OAKGREEN_FOREST_CONFIG_PATH` names another file): each `projects` entry's `app`, keyed by `owner/name`, and the `graft` section's `defaultApp` and `owners`, a map of lowercased owner login to App slug. `graft setup app` writes the `graft` section. graft refuses and names `oakgreen config migrate` when `forest.json` still lists repositories the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`), or, without `$GRAFT_HOME`, when there is no `graft` section while `~/.config/graft` is still there.

The App for a repository: `$GRAFT_APP`, then `app` in the repository's policy, then `projects["owner/name"].app`, then `owners[owner]`, then `defaultApp`. A repository not in `projects` resolves as before.

## Fields

Every field is optional.

| Field | Default | Meaning |
| --- | --- | --- |
| `repo` | `null` | `owner/name`. `null`: from the `origin` remote. |
| `baseBranch` | `null` | Where agent PRs land without `--base`. `null`: the repository's default branch. |
| `mergeableBases` | `null` | Bases `graft pr merge` may merge into, and the only bases `graft publish` cuts a new branch from or opens a PR against. `null`: `[baseBranch]`. `[]`: none. |
| `agentMerges` | `true` | `false`: agents open PRs and never merge them. See [Agents that never merge](#agents-that-never-merge). |
| `requiredCheck` | `null` | Check that defines a green base, for `graft pr merge` and `graft ci wait`. `null` turns the red-base rule off. |
| `validate.command` | `null` | Command `graft validate` runs. |
| `worktreeSetup` | `null` | Shell command that sets up a new linked worktree: fixtures, env files, dependencies. Runs once per worktree at its root, after graft puts it on the base, from the EnterWorktree hook or, in Claude Code desktop, the session-start hook. Gets `GRAFT_WORKTREE` and `GRAFT_MAIN_CHECKOUT`. A failure is reported, not retried. `null`: nothing runs. |
| `hooks.path` | `null` | Repo-relative hooks directory. `null`: git's `core.hooksPath`, else `.git/hooks`. |
| `hooks.run` | `["pre-commit", "prepare-commit-msg", "commit-msg", "pre-push"]` | Hooks graft runs during a publish. Absent ones are skipped. |
| `hooks.required` | `[]` | Hooks whose absence refuses a publish. |
| `protected.codeowners` | `true` | Use CODEOWNERS as the list of protected paths. |
| `protected.owners` | `[]` | Only CODEOWNERS lines naming one of these owners count. Empty: any owner. |
| `protected.extra` | `[]` | More protected patterns, CODEOWNERS syntax, enforced locally only. |
| `protected.impossible` | `[".github/workflows/**"]` | Paths the App cannot write; no grant unlocks them. |
| `payload.ceilingBytes` | `524288` | Most one publish may add to a single path. |
| `payload.neverPublish` | `["*.log"]` | Patterns never published, at any size. |
| `minVersion` | `null` | Oldest graft allowed to act on this repository. An older graft refuses every verb, and its session-start hook says so. |
| `app` | `null` | App slug that acts for this repository. `null`: the repository's `projects` entry, then by owner, then default. |

## Example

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

## Agents that never merge

`"agentMerges": false` makes every merge a person's. It can be set in two places:

- In the repository's `.graft.json` (or the `"graft"` key).
- On one machine, in `~/.oakgreen/forest.json`, for a repository without a `.graft.json`:

  ```json
  { "projects": { "owner/name": { "graft": { "agentMerges": false } } } }
  ```

`false` in either place wins. Any value but `true` or `false` is refused.

| | With `agentMerges: false` |
| --- | --- |
| `graft pr merge`, with or without `--auto` | Always refused. No grant lifts it. |
| `graft publish` or `graft merge` straight onto the base branch, the default branch, `--base` or a `mergeableBases` entry | Always refused. No grant lifts it. |
| Paths protected only by CODEOWNERS | Edited and published without a grant. `graft publish` prints who must review which paths. |
| `protected.extra` and [always-protected paths](#always-protected-paths) | Still need a `protected` grant, even when CODEOWNERS also lists them. |
| `protected.impossible` paths | Still refused. |
| Base of a new branch or PR | Any branch. `mergeableBases` does not limit it. |
| Every other publish check | Unchanged. |

The repository's setting counts once it is committed on the base branch. That is the `baseBranch` named by the default branch's policy, else the default branch. While the default branch has no policy, the worktree's `baseBranch` is used. An edit in a worktree or on another branch changes nothing. `graft publish` and the editor hooks read the branch as last fetched. `graft pr merge` reads GitHub, and also refuses when the PR's own base says `false`.

`forest.json` is a guardrail: anything with a shell on the machine can edit it. GitHub's rulesets are the enforcement.

## Always-protected paths

Whatever CODEOWNERS says, these are protected: `.graft.json` (or the `"graft"` key), CODEOWNERS, `.claude/settings.json`.

## State locations

| State | Location | Tracked |
| --- | --- | --- |
| Project policy | `.graft.json` | yes |
| Machine settings (`defaultApp`, `owners`; each project's `app` and `graft.agentMerges`) | `graft` section and `projects` map of `~/.oakgreen/forest.json` | no |
| Protected paths | CODEOWNERS | yes |
| App identity and private key | `$GRAFT_HOME/apps/<slug>/`, default `~/.oakgreen/graft/apps/<slug>/` (mode 0600, directory 0700) | no |
| Forgejo hosts signed in to: URL, client ID, user name; no secret | `$GRAFT_HOME/forgejo/<host>.json` | no |
| Forgejo OAuth client | macOS login keychain: service `graft-forgejo:<host>`, account = client ID, password = client secret, empty for a public client | no |
| Forgejo access and refresh tokens | macOS login keychain: service `graft-forgejo-tokens:<host>` | no |
| Token cache | `~/.oakgreen/graft/cache/` (mode 0600) | no |
| REST answer cache (by ETag) | `~/.oakgreen/graft/cache/http/`; entries unused for 7 days are pruned | no |
| Rulesets written for manual import | `~/.oakgreen/graft/rulesets/<owner>-<repo>-<base>.json` | no |
| Maintainer grants (`maintainer/<session>.json`) and log (`maintainer.log`) | `<git-common-dir>/graft/` | no, shared by a clone's worktrees |
| Validation receipt: the base, the worktree's commit and any merge in progress at the last green `graft validate`. A publish moves it to the commit it made | `<git-dir>/graft/validated-base.json` | no, per worktree |
| Worktree bootstrapped marker | `<git-dir>/graft-bootstrapped` | no, per linked worktree |

## Environment

| Variable | Meaning |
| --- | --- |
| `GRAFT_APP` | App slug to act as, overriding the owner mapping. |
| `GRAFT_APP_ID` | App id. With `GRAFT_PRIVATE_KEY_PATH` or `GRAFT_PRIVATE_KEY`, overrides the App directory and `forest.json`. |
| `GRAFT_PRIVATE_KEY_PATH` | Path to the App's private key PEM. |
| `GRAFT_PRIVATE_KEY` | The App's private key itself: the PEM, the PEM with newlines written as `\n`, or the PEM base64-encoded on one line. For hosts that take secrets only as variables, such as Claude Code cloud environments. |
| `GRAFT_HOME` | Where App keys, Forgejo host records and caches live. Default `~/.oakgreen/graft`. |
| `OAKGREEN_FOREST_CONFIG_PATH` | The `forest.json` holding the machine settings. Default `~/.oakgreen/forest.json`. |
| `GRAFT_HTTP_CACHE` | `0` turns the REST answer cache off. With it on, a repeated GET asks GitHub only whether the answer changed; an unchanged answer is served from the cache and costs no rate limit. |
