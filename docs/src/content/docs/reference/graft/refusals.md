---
title: graft refusals
description: Every refusal graft can give, what it means, and what clears it.
sidebar:
  order: 3
---

Every refusal happens before anything reaches GitHub. Each ends with the command that clears it. Headings are the refusal's first line.

## Publish and merge

| Refusal | Meaning | Cleared by |
| --- | --- | --- |
| `no --paths and no --all` | The publish named no paths. The refusal lists every dirty path. | `--paths` with the intended paths, or `--all`. |
| `N paths are protected` | CODEOWNERS, `protected.extra` or self-protection covers these paths. Includes paths the pre-commit hook staged. | Dropping them from `--paths`, or a `protected` grant. The PR still needs code-owner review. With `agentMerges: false`, CODEOWNERS alone never causes this. |
| `<branch> is a branch pull requests land on` | [`agentMerges` is `false`](/reference/graft/configuration/#agents-that-never-merge), and the publish or merge would put a commit straight on that branch. | Publishing to a new branch and opening a PR. No grant lifts it. |
| `cannot be written by the App at all` | A `protected.impossible` path, by default `.github/workflows/**`. | Nothing. A human applies the change. |
| `this worktree is behind <base>, and publishing would revert N files` | Displacement: the worktree's base is older than the branch. | Rebasing onto `origin/<base>` (recipe in the message), or `--allow-displacement` when reverting is intended. |
| `validation ran against a different origin/<branch>` | The branch head, or the base for a new branch, moved after `graft validate`. | `graft advance <branch>`, then `graft validate` again; or `--stale-base-ok`. |
| `validation ran on a worktree that does not contain origin/<branch>` | The worktree was already behind when `graft validate` ran. | The same. |
| `validation ran on a worktree that does not contain the commit being merged in` | `graft validate` last ran before the merge. | `graft validate`; or `--stale-base-ok`. |
| `N paths are not something a publish carries` | A `payload.neverPublish` match, or a path growing by more than `payload.ceilingBytes`. | Removing the path, or `--allow-large <paths>`. |
| `the <hook> hook exited N` | A repository git hook failed. | Fixing the cause; or `--no-verify` with a `no-verify` grant. |
| `the <hook> hook is required by .graft.json but is not an executable file` | A `hooks.required` hook is missing or not executable. | Fixing `hooks.path` or the file mode. |
| `refusing to run: this project's .graft.json requires graft >= X` | `minVersion` is newer than the installed graft. | Updating graft. |
| `refusing to advance: N paths changed on the branch AND in this worktree` | Uncommitted edits collide with new commits on the branch. | `git merge --no-commit <sha>`, resolve, `git add`, `graft merge <branch>`. |
| `refusing to merge: HEAD's first parent is X, but the branch head on GitHub is Y` | The merge was made on a stale worktree. | `git merge --abort`, `graft advance`, redo the merge, `graft merge`. |
| `refusing to merge: N unmerged paths in the index` | Conflicts remain. | Resolving and `git add`-ing each named path. |
| `worktree NOT advanced: a merge in progress (of X) is not on the branch` | The worktree is mid-merge with something the branch lacks. | `graft merge <branch>`, or `git merge --abort`. |

A retry after a lost response finds the content already on the branch: `nothing to publish: … already has this content — no commit made`. Nothing is written; an open PR is reused; the worktree advances.

## `graft pr merge` refusals

The policy is read from GitHub, on the base branch, never from the worktree. `agentMerges` is also read from the default branch and from `forest.json`. A `merge` grant lifts these locally, except the `agentMerges`, approval and draft rules; GitHub's rulesets still apply.

| Refusal | Meaning | Cleared by |
| --- | --- | --- |
| agents never merge in this repository | `agentMerges` is `false` in the file the refusal names: the policy on a branch, or this machine's `forest.json`. | Nothing. A person merges the PR on GitHub. |
| base not in `mergeableBases` | Agents may not merge into this base. "has no graft policy yet": the base has no `.graft.json`, so only the default branch is mergeable. | A human merge, or a protected change to `mergeableBases`. |
| touches protected paths | No code-owner approval GitHub would count. The refusal's "No code-owner approval clears it: …" names what is missing. | An individual `@login` owner of every protected path approving on GitHub. Team-owned and `protected.extra` paths are never cleared this way. |
| a person must approve | An open issue the PR closes is labelled `needs:approval`, and no person with write access has approved this head. | A GitHub review, canopy's **Approve**, or `cambium answer`. No grant lifts it. |
| cannot read whether it needs a person's approval | GitHub did not answer, so the merge is refused. | Running it again. |
| is a draft | A draft is never merged. | `graft pr ready <n>`, or **Ready for review** on GitHub. |
| base is red | `requiredCheck` is failing on the base. | A PR that contains the broken head and passes: `graft pr update`, wait for green, merge. |
| the policy on the base does not parse | The base's `.graft.json` is broken. | A protected fix to `.graft.json`. |

Code-owner approval counts on the current head, or on an earlier commit when the base's ruleset keeps stale approvals (`dismiss_stale_reviews_on_push: false`, graft's default). No owner may be requesting changes.

## Raw merge refusals

`graft api`, `graft graphql` and the `guard-pr-writes` hook refuse a merge that does not go through `graft pr merge`. With `agentMerges: false` the message says that a person merges.

## `graft issue` refusals

| Refusal | Meaning |
| --- | --- |
| `--body` | Inline bodies are refused; use `--body-file`. |
| body changed since it was read | `issue edit`'s etag is stale. A fresh `issue read` gives a new one. |
| label '…' does not exist | Added labels must already exist on the repository. |
| did not assign … | GitHub dropped the login: no repository access, or the login is the App itself. |
| … is unreadable | `issue read` failed with the named status: 404 wrong number or repository, 403 permission. |

## Forgejo refusals

| Refusal | Meaning | Cleared by |
| --- | --- | --- |
| `not supported on Forgejo` | The command needs GitHub. Nothing was checked or changed. | Nothing. Use Forgejo's own pages. |
| `a host graft is not set up for` | `origin` is neither on github.com nor on a Forgejo host you signed in to. | `graft forgejo login <host>` |
| `Forgejo's API cannot carry N paths exactly` | A symlink, a new or renamed executable file, a mode change, a submodule, a Git LFS file, or a file and a directory swapping places. Nothing was committed. | Leaving those paths out with `--paths`, or a person pushing them. |
| `the branch moved, or this is not its worktree` | The branch has commits this worktree does not. | `graft advance <branch>`, then publish again. |
| `the fork … does not have <sha>` | The fork's base branch is behind and cannot be fast-forwarded. Nothing was committed. | Making the fork's base branch match upstream, or deleting the fork. |
| `the publish is NOT what this worktree holds` | The commit's tree or parent is not the intended one. No PR was opened. The message says where the commit is. | Looking at the branch, then `graft advance` and publishing again. |
| `refused to refresh the sign-in` | The sign-in was revoked or has lapsed. | `graft forgejo login <host>` |
| `missing or wrong state` | The redirect does not belong to the sign-in that is waiting. Nothing was saved. | Running the login again and using its URL. |

## GitHub errors

| Error | Meaning |
| --- | --- |
| 403 not accessible by integration | The App lacks that permission by design (workflows, administration, secrets). |
| 404 | Wrong repository, or the App is not installed there. |
| 422 on `git/refs/heads` | The branch moved mid-publish. Nothing changed. |

## Retries

graft waits out GitHub's 403/429 rate-limit refusals, doubling each wait and reporting it on stderr. Only content-addressed writes (`POST /git/blobs`, `POST /git/trees`) are retried on a 5xx or a dropped connection. Reads (`GET`) are retried on a dropped connection. Commit creation and ref updates never are. A request that fails before GitHub answers is reported with its method, path and error code, for example `GET /repos/o/r/git/commits/abc: fetch failed (UND_ERR_SOCKET: other side closed)`.
