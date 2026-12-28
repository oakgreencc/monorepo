---
title: Add a repository to cambium
description: Point the scheduler at another repository and control how its worktrees are prepared.
sidebar:
  order: 4
---

The repository needs graft set up and the App installed on it: see [Set up graft on a repository](/how-to/set-up-graft-on-a-repository/).

1. Create the queue labels on it:

   ```sh
   oakgreen setup --repo owner/name
   ```

   Run it from a clone of that repository to also get the label guide `docs/agents/triage-labels.md`. Commit it.

2. Add the repository to the `projects` map of `~/.oakgreen/forest.json`, keyed by `owner/name`:

   ```json
   "projects": {
     "owner/name": { "path": "~/src/name", "baseBranch": "main" }
   }
   ```

   `path` is a local clone; worktrees are added from it. To have another GitHub App act for it, add `"app": "<slug>"`.

   If the repository has no CI check named `ci` yet, add `"cambium": { "requiredCheck": null }`. Otherwise its base never reads green and the red-base gate never clears. If the check has another name, give that name.

3. Add `.claude/worktrees` to the repository's `.gitignore`.
4. Save the file. The daemon re-reads it before every tick; `projects` changes need no restart.
5. Check on the next tick:

   ```sh
   cambium status
   oakgreen doctor --repo owner/name
   ```

## Change how worktrees are prepared

Workers get a fresh worktree per issue. What runs in it comes from a `"cambium"` key in the target repository's root `package.json`:

```json
"cambium": {
  "install": "pnpm install --frozen-lockfile",
  "hydrate": { "dirs": [".env.d"], "files": [".env"] },
  "prepare": ["pnpm build:deps"]
}
```

- `install` runs when the lockfile changed since the last install. Set `"install": false` to skip it.
- `hydrate` copies git-ignored files and directories from the clone into the worktree.
- `prepare` commands run in order, after both.

## Give disk space back

Build output and simulators outlive the worker that made them. cambium [shuts a job's simulators down](/reference/cambium/configuration/#devices) but does not delete them. List what to clean in the same key:

```json
"cambium": {
  "cleanup": {
    "workerEnd": ["./scripts/delete-simulators.sh"],
    "beforeRemove": [],
    "rebuildable": ["apps/mobile/ios/build", "apps/mobile/ios/Pods"]
  }
}
```

- `workerEnd` commands run when a worker ends, however it ended.
- `beforeRemove` commands run before a worktree is removed. Make them safe to repeat.
- `rebuildable` paths are deleted from idle worktrees when the disk is low. Git must ignore them.

Settings and limits: [cambium configuration](/reference/cambium/configuration/#target-repository-cambium-key).

This key decides which commands run on your machine. Protect `package.json` in CODEOWNERS.

## Change capacity

| To | Set |
| --- | --- |
| run more workers at once | `phases.task.cap` |
| give a worker longer | `phases.task.wallClockMinutes` |
| allow more attempts before `q:human` | `phases.task.maxAttempts` |
| change scheduling order | `priorityLabels` |

All keys and defaults: [cambium configuration](/reference/cambium/configuration/).
