---
title: cambium configuration
description: The "cambium" section of forest.json, each project's cambium settings, every key and default, and the target repository's "cambium" key.
sidebar:
  order: 2
---

cambium reads `forest.json`: `--config`, else `$OAKGREEN_FOREST_CONFIG_PATH`, else `~/.oakgreen/forest.json`. Its repositories are the entries of the top-level [`projects`](#projects) map; the `cambium` section holds the machine-wide settings and the defaults a project overrides. Secrets never go in `forest.json`; they go in `~/.oakgreen/env`.

cambium exits 1 and names `oakgreen config migrate` when `forest.json` still lists repositories the old way (`cambium.repos`, `mycelium.repo` or `canopy.repos`), or when it has no section while an old `~/.cambium` exists.

The defaults below are the section's contents.

## Defaults

```json
{
  "host": "<os.hostname()>",
  "tickSeconds": 30,
  "stepTimeoutSeconds": 20,
  "fullReadEvery": 4,
  "phases": {
    "task": { "cap": 2, "wallClockMinutes": 60, "maxTurns": 200, "maxAttempts": 3, "maxReworks": 3 },
    "dispatch": {
      "cap": 0,
      "wallClockMinutes": 15,
      "maxTurns": 50,
      "maxAttempts": 3,
      "maxRounds": 3,
      "deferHours": 6,
      "maxDefers": 8
    },
    "rescue": { "cap": 0, "wallClockMinutes": 20, "maxTurns": 80, "maxAttempts": 1 },
    "decide": { "cap": 1, "wallClockMinutes": 20, "maxTurns": 80, "maxAttempts": 3 }
  },
  "decide": { "channel": null, "answerers": {}, "idleHours": 24 },
  "mergeQueueMinutes": 120,
  "mergeStallMinutes": 20,
  "watchEveryMinutes": 5,
  "merge": "none",
  "priorityLabels": ["priority:critical", "priority:high", "priority:medium", "priority:low"],
  "release": { "enabled": false, "time": "06:00", "readEveryMinutes": 5 },
  "reaper": { "everyMinutes": 60, "staleMinutes": 30, "orphanDays": 3 },
  "stall": { "everyMinutes": 15, "starvedHours": 6, "graceMinutes": 60, "overdueMinutes": 60 },
  "intake": { "adopt": true, "ignoreLabels": [] },
  "starts": {
    "perTick": 2,
    "minFreeDiskGb": 10,
    "minFreeMemoryPercent": 10,
    "maxSwapPercent": 50,
    "maxLoadPerCpu": 2
  },
  "devices": { "perHost": null, "perJob": null, "minFreeDiskGb": null },
  "rescue": {
    "everyMinutes": 60,
    "staleHours": 12,
    "graceMinutes": 30,
    "cooldownHours": 24,
    "maxRescues": 2,
    "causeRepo": null
  },
  "paths": {
    "home": "~/.oakgreen/cambium",
    "db": "~/.oakgreen/cambium/cambium.db",
    "heartbeat": "~/.oakgreen/cambium/state.json",
    "queues": "~/.oakgreen/cambium/queues.json",
    "snapshots": "~/.oakgreen/cambium/snapshots.json",
    "logs": "~/.oakgreen/cambium/logs"
  },
  "logs": { "keepPerIssue": 20, "daemonMaxBytes": 10485760 },
  "graft": { "command": "graft", "app": null, "botLogin": null },
  "worker": { "command": "claude", "args": [], "graftApp": null, "fetch": true, "env": {} },
  "update": { "auto": false, "checkMinutes": 360 },
  "gc": { "everyMinutes": 60, "graceMinutes": 60, "staleDays": 14, "minFreeDiskGb": 20 },
  "costFlagUsd": 10
}
```

## Reloading

The daemon re-reads `forest.json` before every tick. Changes to caps, limits, `tickSeconds`, `projects`, `priorityLabels`, `release` and `worker` apply without a restart (logged as `config reloaded: <keys>`).

`host`, `paths`, `logs` and `graft` are fixed at start. A change logs `restart cambium to apply` once.

A file that does not load, or has no project for cambium, keeps the running config and logs one warning until fixed.

## Top level

| Key                  | Default    | Meaning                                                                                                   |
| -------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `host`               | hostname   | Written into `running` leases; Sweep only recovers leases with this host or none.                        |
| `engine`             | none       | Removed. `"graph"` is ignored; any other value (`"legacy"`) fails to load. Every workflow runs on the [graphs](/reference/cambium/graphs/). |
| `tickSeconds`        | `30`       | Interval between ticks.                                                                                   |
| `stepTimeoutSeconds` | `20`       | Bound on each tick step; a step over it is logged and begins nothing further, and the tick moves on.                                  |
| `fullReadEvery`      | `4`        | Ticks. A repo whose probe answers 304 Not Modified throughout reuses its last snapshot; every `fullReadEvery`th tick reads it in full anyway, since check results change no timestamp the probe sees. `1` reads in full every tick, without the probe. See [one tick](/explanation/architecture/#one-tick). |
| `mergeQueueMinutes`  | `120`      | A submitted PR not merged after this long goes to `q:human` (`why:approve`).                              |
| `mergeStallMinutes`  | `20`       | A PR with auto-merge armed and green checks that GitHub still reports `BLOCKED` this long after arming is [stalled](/reference/cambium/graphs/#stalled-merges). An agent PR goes to `q:human` (`why:approve`); any other PR gets one `warn` event and a heartbeat entry. The reason names the blocker where GitHub exposes it: a missing required check, a code-owner review, approvals short of the count required, the rulesets on the base. `0` turns both off. |
| `watchEveryMinutes`  | `5`        | How often each repo's [`watch`](#watched-workflows) workflows are read. `0` turns watching off. |
| `merge`              | `"none"`   | Who merges a Task PR: `"none"` (merge queue, auto-merge or a human) or `"green"` (cambium, once CI is green). Overridable per repo. |
| `priorityLabels`     | four `priority:*` | Scheduling order, first is highest. Unlabelled issues sort after all of them.                     |
| `costFlagUsd`        | `10`       | US dollars. An issue whose task-phase [cost](/reference/cambium/labels-and-state/#cost) is over this, with no merged PR, is flagged in the heartbeat and in canopy's Inbox as a session candidate. `0` turns the flag off. |

## `intake`

| Key                   | Default | Meaning                                                                                                   |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `intake.adopt`        | `true`  | An open issue in no queue gains `q:intake`, so it is triaged without anyone adding the label. Skipped: issues cambium has handled (they have a state comment), issues an agent PR names, and issues labelled `watch`, `red-base`, `rescue` or `stall`. Those are opened with their own queue (a `watch` issue in `q:task` or `q:human`, per [`watch`](#watched-workflows)). |
| `intake.ignoreLabels` | `[]`    | Issues with any of these labels are never adopted, such as tracking or parent issues.                     |

## `starts`

cambium reads the host once per tick. While any limit is crossed, no worker of any phase starts. Running workers carry on, and starts resume on the first tick with room.

| Key                           | Default | Meaning                                                                                                   |
| ----------------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `starts.perTick`              | `2`     | Most workers started in one tick, all phases together. The rest start on later ticks. A whole number, at least 1. |
| `starts.minFreeDiskGb`        | `10`    | Least free disk, in GB, on the fullest volume holding `paths.home` or a project's `path`. Below it, a due self-update waits too. |
| `starts.minFreeMemoryPercent` | `10`    | Least free memory, as a percentage of RAM. Below 100.                                                     |
| `starts.maxSwapPercent`       | `50`    | Most swap in use, as a percentage of RAM.                                                                 |
| `starts.maxLoadPerCpu`        | `2`     | Highest 1-minute load average, divided by the number of CPUs.                                             |

- `0` turns a limit off. It is not allowed for `starts.perTick`.
- `cambium status`, the [heartbeat](/reference/cambium/heartbeat/#starts) and canopy show the limit crossed, the measured value and the threshold.
- A reading that cannot be taken is logged and holds nothing. Memory and swap are read on macOS and Linux only.
- `cambium run` in the foreground and `cambium update` by hand are not held.
- A worker that fails because the host ran out of disk or memory is [not charged an attempt](/reference/cambium/labels-and-state/#requeue).

## `devices`

Limits on booted iOS simulators and Android emulators. All are off by default.

| Key                     | Default | Meaning                                                                                      |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `devices.perHost`       | `null`  | Most devices booted on this host, including ones you boot yourself. A whole number, at least 1. |
| `devices.perJob`        | `null`  | Most devices one job may hold. A whole number, at least 1.                                   |
| `devices.minFreeDiskGb` | `null`  | Free disk, in GB, below which cambium shuts down jobs' devices. Above 0.                     |

- `null` turns a setting off. Any other key is refused.
- Workers take a slot with [`cambium device claim`](/reference/cambium/cli/#device-slots) before they boot a device. With any of these set, their prompt tells them how.
- A device belongs to a job when the job claimed it, or when it is an Android emulator the job started. Every other device counts towards `devices.perHost`, and cambium never shuts it down.
- An iOS simulator that a worker boots without a claim is counted but not shut down: nothing shows which job booted it.
- When a job ends, for whatever reason, its devices are shut down and its slots are freed, also with no limit set. Devices are never deleted.
- When `xcrun simctl`, `adb` or the process list fails, cambium cannot see what is booted. No new slot is given until it works again, and nothing else is held up. A tool that is not installed counts as no devices.

### Low-disk emergency

With `devices.minFreeDiskGb` set, the daemon reads the free disk every 10 seconds, on the same volumes as `starts.minFreeDiskGb`. Below the limit:

1. No worker starts, no slot is given, and devices left by ended jobs are shut down.
2. If the disk is still low at least 20 seconds later, running jobs' devices are shut down too. Each job's log says why, as does its next `cambium device` command.
3. Starts and slots resume on the first reading at or above the limit.

### Choosing values

[`oakgreen doctor`](/reference/oakgreen-cli/#host-limits) suggests all three for the machine it runs on, with the lines to paste. The right values also depend on the app under test, so check them there:

- `perHost`: boot devices one at a time, with the app running, until free memory stops recovering or swap keeps growing. Stay below that count, and leave room for the devices you boot yourself.
- `perJob`: the most devices one test run needs at once. Keep it below `perHost`, or one job can make the others wait.
- `minFreeDiskGb`: see how far free disk drops in half a minute under full load, and stay well above that. Keep it below `starts.minFreeDiskGb`, so new workers are held before running ones lose their devices.

## Projects

cambium acts on every entry of the top-level `projects` map that has a `path` or a `cambium` subsection. The key is the repository, `owner/name`. `path`, `baseBranch` and `app` are shared with the other services; the rest sits in the project's `cambium` subsection.

```json
{
  "projects": {
    "oakgreencc/monorepo": {
      "path": "~/OGCC/monorepo",
      "baseBranch": "main",
      "app": "oakgreen-bot",
      "cambium": { "merge": "green", "requiredCheck": "ci", "watch": ["release.yml"] }
    }
  }
}
```

Shared keys:

| Key          | Default             | Meaning                                                                                   |
| ------------ | ------------------- | ----------------------------------------------------------------------------------------- |
| `path`       | required for cambium | Local clone. Worktrees are added from it; `graft` runs in it.                            |
| `baseBranch` | `"main"`            | Branch Task PRs land on.                                                                  |
| `app`        | see [`graft`, `worker`](#graft-worker) | GitHub App that acts for this repository, for cambium's own `graft` calls and its workers. |

`cambium` subsection (any other key is refused):

| Key             | Default            | Meaning                                                                                       |
| --------------- | ------------------ | --------------------------------------------------------------------------------------------- |
| `requiredCheck` | `"ci"`             | Check whose runs on `baseBranch` decide [red base](/explanation/merging-and-red-base/). `null` turns the gate and repair off. |
| `merge`         | top-level `merge`  | Per-repo override.                                                                            |
| `release`       | see below          | Per-repo release settings.                                                                    |
| `phases`        | `{}`               | Per-repo overrides of `wallClockMinutes` and `maxTurns`, by phase: `{ "task": { "wallClockMinutes": 120 } }`. Other keys are refused. |
| `watch`         | `[]`               | Workflows whose latest run must be green. See [watched workflows](#watched-workflows). |
| `decide`        | top-level `decide` | Per-repo hosted decisions. `answerers` merge over the top level's, per channel. See [`decide`](#decide). |
| `botLogin`      | `graft.botLogin`   | The project App's login, when it differs from the top-level one. Only state markers written by it are trusted. |

`release`: `{ "enabled", "time", "readEveryMinutes", "from", "to", "check", "signal" }`. `enabled`, `time` and `readEveryMinutes` default to the top-level `release`; `from` to `baseBranch`; `to` to `"main"`; `check` to the repo's `requiredCheck`; `signal` to `"merged"`. A release is cut at the newest `from` commit where `check` is green; `null` cuts at the tip. A repo whose `from` equals `to` has no promotion PR.

`signal` decides when a closed issue loses `q:promote`:

- `"merged"`: its PR is no longer ahead of `to`.
- `{ "workflow": "cd.yml" }`: as `"merged"`, and the newest completed run of that workflow on `to` succeeded on a commit that contains the PR's merge commit. A failed newest run, or no successful run that contains the PR yet, keeps the label. Cancelled and skipped runs are passed over. Checked at most every `readEveryMinutes`.

Any other value is refused.

### Watched workflows

Each entry of a project's `cambium.watch` is a workflow file name (`"cd.yml"`), or `{ "workflow", "branch", "issue", "agent" }`. `branch` defaults to the repo's `baseBranch`; `issue` and `agent` default to `true`.

Every `watchEveryMinutes`, cambium reads the newest completed push or schedule run of each workflow on its branch. Cancelled and skipped runs are passed over.

- A failed, timed-out or startup-failed run logs a `warn` event. With `issue: true` it also opens one issue labelled `watch` (without that label if the repo lacks it).
- With `agent: true` the issue is a Task: `q:task` and the second priority label (`priority:high` by default). Its body names the run, the commit, the failed jobs and steps, the last 40 lines of the first failed job's log, and the commits since the last green run. The worker fixes forward or reverts.
- A worker that cannot push the fix (a change under `.github/workflows/**`, a secret, an outage) posts its findings on the issue, starting with the line `<!-- cambium:hand-off -->`, and exits without a PR. The issue goes to `q:human` + `why:budget` at once. So does a watch Task whose `task.maxAttempts` run out.
- With `agent: false` the issue goes straight to `q:human`.
- A later failing run comments on the open issue, whatever its queue.
- The next green run logs an `info` event and closes the issue.
- A read that fails keeps the last verdict.

Verdicts are kept in the store across restarts, and each repo's are in the heartbeat as `repos[].watch`.

```json
"watch": [
  "docs.yml",
  { "workflow": "deploy.yml", "branch": "main", "agent": false },
  { "workflow": "e2e.yml", "branch": "develop", "issue": false }
]
```

## `phases`

| Key                         | Default | Meaning                                                              |
| --------------------------- | ------- | -------------------------------------------------------------------- |
| `task.cap`                  | `2`     | Live Task workers, counted from tracked processes.                   |
| `task.wallClockMinutes`     | `60`    | Worker killed past this. A project may override it (`cambium.phases`). |
| `task.maxTurns`             | `200`   | Passed as `--max-turns`.                                             |
| `task.maxAttempts`          | `3`     | Attempts before `q:human` + `why:budget`.                            |
| `task.maxReworks`           | `3`     | Reworks of one PR before `q:human` + `why:budget`.                   |
| `dispatch.cap`              | `0`     | Triage workers; `0` turns triage off.                                |
| `dispatch.wallClockMinutes` | `15`    |                                                                      |
| `dispatch.maxTurns`         | `50`    |                                                                      |
| `dispatch.maxAttempts`      | `3`     | Failed triage starts before `q:human`.                               |
| `dispatch.maxRounds`        | `3`     |                                                                      |
| `dispatch.deferHours`       | `6`     | Recheck delay when a `defer` verdict gives no `recheckHours`.        |
| `dispatch.maxDefers`        | `8`     | Defers before `q:human` + `why:triage`.                              |
| `rescue.cap`                | `0`     | Rescue workers; `0` turns rescue off.                                |
| `rescue.wallClockMinutes`   | `20`    |                                                                      |
| `rescue.maxTurns`           | `80`    |                                                                      |
| `rescue.maxAttempts`        | `1`     |                                                                      |
| `decide.cap`                | `1`     | Live workers for [hosted decisions](#decide).                        |
| `decide.wallClockMinutes`   | `20`    |                                                                      |
| `decide.maxTurns`           | `80`    |                                                                      |
| `decide.maxAttempts`        | `3`     | Failed runs of one step before it stops retrying; the marker shows the error. |

## `decide`

Hosted decisions: cambium walks a person through a `q:human` issue labelled `ask:decide` and `ask:session` on a channel, without a terminal.

| Key          | Default | Meaning |
| ------------ | ------- | ------- |
| `channel`    | `null`  | `null` (off), `"github"` or `"discord"`. `github`: rounds of questions and the draft are posted as issue comments, and replies are read from comments. `discord`: they are posted to a thread per issue in mycelium's decisions channel, and replies are read from that thread. The decision's marker and its result stay on the GitHub issue. |
| `answerers`  | `{}`    | Per channel, who may answer: `{ "github": ["ana", "james"], "discord": ["ana", "123456789012345678"] }`. GitHub logins; for `discord`, Discord usernames or user IDs. Case-insensitive. The channel in use needs at least one. Anyone else's reply is ignored and noted in the decision's marker. |
| `idleHours`  | `24`    | No reply for this long pauses the decision until the next one. |

```json
"decide": { "channel": "github", "answerers": { "github": ["james"] } }
```

`"discord"` needs mycelium running with its broker on: set `MYCELIUM_DECISIONS_CHANNEL` to the decisions channel's ID, and keep that channel out of `MYCELIUM_DISCORD_CHANNELS`. cambium reaches Discord only through mycelium and needs no Discord token.

```json
"decide": { "channel": "discord", "answerers": { "discord": ["james"] } }
```

## Clocks

| Key                      | Default   | Meaning                                                                         |
| ------------------------ | --------- | ------------------------------------------------------------------------------- |
| `release.enabled`        | `false`   | Run the release step daily. Off, merged or closed promotion PRs still lose `q:promote`. |
| `release.time`           | `"06:00"` | Host-local `HH:MM`.                                                             |
| `release.readEveryMinutes` | `5`     | How often a repo with `from` ≠ `to` reads its promotion state (the comparison, promotion PRs, `q:promote` issues). Between reads the last answer is used and the release graphs wait. A merge into `from` or `to` forces a read on the next tick. `0` reads every tick. |
| `reaper.everyMinutes`    | `60`      | Reaper interval; `0` turns it off.                                              |
| `reaper.staleMinutes`    | `30`      | An untracked agent PR idle this long is examined.                               |
| `reaper.orphanDays`      | `3`       | A PR naming no issue is closed after this long untouched.                       |
| `stall.everyMinutes`     | `15`      | [Stall fallback](/reference/cambium/graphs/#stall) interval; `0` turns it off.  |
| `stall.graceMinutes`     | `60`      | A `wait:blocked` issue is unparked this long after its last blocker closed; a chain into `q:human` is reported once parked this long. |
| `stall.overdueMinutes`   | `60`      | A `wait:deferred` issue is unparked this long past its `deferUntil`.            |
| `stall.starvedHours`     | `6`       | Starved: no merge for this long while only parked issues are queued.            |
| `rescue.everyMinutes`    | `60`      | Stuck-item sweep interval.                                                      |
| `rescue.staleHours`      | `12`      | Age for `stale-task`, `stale-intake` and `pr-stale`.                            |
| `rescue.graceMinutes`    | `30`      | A label change counts only after this long since the marker last moved.         |
| `rescue.cooldownHours`   | `24`      | An item rescued within this is skipped.                                         |
| `rescue.maxRescues`      | `2`       | Rescues per item per week before it goes straight to `q:human` + `why:rescue`.  |
| `rescue.causeRepo`       | `null`    | Repository for root-cause tickets, and where triage's `upstream` verdict files tooling bugs; `null` files root causes in the item's own repo and turns `upstream` off. |
| `update.auto`            | `false`   | Self-update between ticks.                                                      |
| `update.checkMinutes`    | `360`     | Check interval; minimum 5. A due check waits while free disk is below [`starts.minFreeDiskGb`](#starts). |

`retriage` is removed: the stall fallback replaced the daily re-triage. A `retriage` key in an old file is ignored.

### `gc`

| Key                | Default | Meaning                                                                           |
| ------------------ | ------- | --------------------------------------------------------------------------------- |
| `gc.everyMinutes`  | `60`    | Worktree GC interval; `0` turns the timed sweep off (`cambium gc` and `gc.minFreeDiskGb` still work). |
| `gc.graceMinutes`  | `60`    | A worktree touched within this (directory, HEAD, reflog, dirty path) is skipped. |
| `gc.staleDays`     | `14`    | Idle worktrees holding work GitHub lacks are archived after this.                |
| `gc.minFreeDiskGb`     | `20`    | With less free disk than this (GB, on the fullest volume holding `paths.home` or a project's `path`), a sweep starts at once, then every 15 minutes while it stays low; `0` turns this off. |

GC skips the checkout itself, worker worktrees and locked worktrees (a Claude Code session lock counts only while its pid is alive). Verdicts:

| Verdict    | Condition                               | Action                                                                                         |
| ---------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| complete   | `graft status`: GitHub holds all of it  | Removed with its local branch.                                                                 |
| finished   | Issue closed, PR merged, only untracked files left | Archived as for stale, then removed.                                                |
| stale      | Idle `staleDays`, work GitHub lacks     | Archived to `<home>/gc/<owner>__<name>/<dir>-<stamp>/` (`commits.bundle`, `changes.patch`, `untracked/`, `worktree.json`), then removed. |
| kept       | Anything else; also when graft or GitHub gives no answer, the archive fails, or somebody works in the worktree | Left. `cambium status` lists it with its size and reason. |

- Before a removal, orphaned processes working in the worktree are stopped and the repository's `cleanup.beforeRemove` runs.
- A low-disk sweep first deletes the repository's `cleanup.rebuildable` paths from idle worktrees, then considers whole worktrees.
- Sizes come from `du` and are an upper bound: worktrees share files.
- `cambium gc --dry-run` stops no process, runs no command and deletes nothing.

## `paths`, `logs`

| Key                    | Default                  | Meaning                                                 |
| ---------------------- | ------------------------ | ------------------------------------------------------- |
| `paths.home`           | `~/.oakgreen/cambium`             | Setting it moves every default path under it.           |
| `paths.db`             | `<home>/cambium.db`      | SQLite store: workers, mode, the daily cost ledger.     |
| `paths.heartbeat`      | `<home>/state.json`      | [Heartbeat](/reference/cambium/heartbeat/) file.        |
| `paths.queues`         | `<home>/queues.json`     | [Queue view](/reference/cambium/heartbeat/#queue-view-queuesjson) canopy reads. |
| `paths.snapshots`      | `<home>/snapshots.json`  | [Snapshots](/reference/cambium/heartbeat/#snapshots-snapshotsjson) `run --follow` reads. |
| `paths.logs`           | `<home>/logs`            | Daemon and worker logs.                                 |
| `logs.keepPerIssue`    | `20`                     | Worker runs kept per issue.                             |
| `logs.daemonMaxBytes`  | `10485760`               | Daemon log rotation size.                               |

Worker logs: `<paths.logs>/<owner>__<name>/issue-<n>/a<attempt>-<stamp>.{prompt.md,out.log,err.log}`.

Session briefs: `<paths.home>/briefs/<owner>__<name>/issue-<n>.md`, one per open `q:human` issue labelled `why:budget`, or labelled both `ask:decide` and `ask:session`. Each tick rewrites a brief whose content changed and deletes it once the issue leaves `q:human` or closes. A brief holds the issue's title, link, body (first 4,000 characters) and acceptance checks; its attempts, reworks, last failure, failed SHA and history; its agent PRs; the reasons earlier attempts failed; the question, options, recommendation and lens when there is an ask; the repository path; and the verify and publish commands. A brief for an `ask:decide` + `ask:session` issue tells the session to start with `/oakgreen:decide` and names the ask's `lens` (`product` or `technical`, which triage picks for every interactive decide). Token-shaped text is replaced with `[redacted]`. Files are mode `0600`.

## `graft`, `worker`

| Key               | Default    | Meaning                                                                                           |
| ----------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `graft.command`   | `"graft"`  | graft executable.                                                                                 |
| `graft.app`       | `null`     | App cambium acts as (`GRAFT_APP` for its own `graft` calls). A project's `app` wins for its repo. |
| `graft.botLogin`  | `null`     | That App's login. When set, only state markers written by it are trusted. A project's `cambium.botLogin` wins. |
| `worker.command`  | `"claude"` | Worker executable.                                                                                |
| `worker.args`     | `[]`       | Extra arguments appended to the worker command.                                                   |
| `worker.graftApp` | `null`     | App workers act as (`GRAFT_APP` in the worker's environment). Never shared with `graft.app`. A project's `app` wins for its repo. |
| `worker.fetch`    | `true`     |                                                                                                   |
| `worker.env`      | `{}`       | Extra environment for every worker; string values only.                                           |

## Target repository: `"cambium"` key

Read from the root `package.json` of the central checkout (the project's `path`) at each worker start. Every field is optional.

```json
"cambium": {
  "worktree": { "root": ".claude/worktrees", "branch": "agent/{issue}-{slug}" },
  "install": "pnpm install --frozen-lockfile",
  "hydrate": { "dirs": [], "files": [] },
  "prepare": [],
  "cleanup": { "workerEnd": [], "beforeRemove": [], "rebuildable": [] }
}
```

| Key               | Default                           | Meaning                                                                                                     |
| ----------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `worktree.root`   | `.claude/worktrees`               | Worktree directory, relative to the clone.                                                                  |
| `worktree.branch` | `agent/{issue}-{slug}`            | `{issue}` required. `{slug}`: issue title in kebab case, at most 40 characters, cut at a word.              |
| `install`         | `pnpm install --frozen-lockfile`  | Run (`sh -c`) when `node_modules/.pnpm/lock.yaml` differs from `pnpm-lock.yaml`. `false` skips.             |
| `hydrate.dirs`    | `[]`                              | Git-ignored directories copied from the checkout (copy-on-write clone, else byte copy; never a link).       |
| `hydrate.files`   | `[]`                              | Git-ignored files copied likewise. `"hydrate": false` disables.                                             |
| `prepare`         | `[]`                              | Commands run with `sh -c` in the worktree, in order.                                                        |
| `cleanup.workerEnd` | `[]`                            | Commands run when a task worker ends, whatever way it ended.                                                |
| `cleanup.beforeRemove` | `[]`                         | Commands run before a worktree is removed. A retry that replaces its own leftover worktree skips them.      |
| `cleanup.rebuildable` | `[]`                          | Paths deleted from idle worktrees when the disk is low; only what git ignores there. No globs.              |

- Worktree path: `<path>/<root>/<topic>`, topic being the branch less its first segment (`agent/12-fix-the-tick` → `12-fix-the-tick`).
- Created with `git fetch origin <baseBranch>` then `git worktree add --no-track -B <branch> <dir> origin/<baseBranch>`.
- A retry keeps the branch of its first attempt; an existing PR's branch wins over both.
- Prepare order: install-fresh, hydrate, prepare. A failure exits with `cambium: prepare failed: …` and is requeued as `spawn-failed`.
- Unknown keys, wrong types, paths outside the repository or an unparseable `package.json` fail the start (`spawn-failed`).
- Cleanup commands run in order with `sh -c` in the worktree, each for at most 5 minutes. A failing one is logged and stops nothing. Environment: `CAMBIUM_REPO`, `CAMBIUM_ISSUE`, `CAMBIUM_BRANCH`, `CAMBIUM_WORKTREE`, `CAMBIUM_CLEANUP` (`worker-end` or `before-remove`).
- When a worker ends, every process it started is stopped, as are orphaned processes working in its worktree. Processes with a terminal, an editor's, and a live Claude Code session with its children are never signalled. The next attempt waits for the clean-up; the tick does not.
- macOS hides the environment of Apple's own binaries. A leftover one is found only while its working directory is in the worktree.
- Teardown requires `graft status <branch> -C <dir>` to end with `nothing local that GitHub does not have`; otherwise the worktree is kept and the reason logged.
