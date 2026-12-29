---
title: Heartbeat
description: The shape of cambium's state.json, written at the end of every tick.
sidebar:
  order: 5
---

Written at the end of every tick to `paths.heartbeat` (default `~/.oakgreen/cambium/state.json`), whole and renamed into place. canopy and `oakgreen doctor` read it.

- `version` changes only on an incompatible change. Current: `1`.
- Times are ISO 8601 UTC strings. Durations are milliseconds.
- `graphs`, `costFlagUsd`, `starts`, `repos[].cost`, `repos[].watch`, `repos[].stalls`, `repos[].rateLimit`, `repos[].stall`, `repos[].read`, `repos[].blocked`, `counts.blocked`, `gc` and `devices` were added within version 1; older heartbeats lack them. `engine` was dropped when the graphs became cambium's only engine; older heartbeats may still carry it.

## Top level

| Field     | Type   | Meaning                                                                 |
| --------- | ------ | ----------------------------------------------------------------------- |
| `version` | number | `1`.                                                                    |
| `host`    | string | `config.host`.                                                          |
| `pid`     | number | Daemon pid.                                                             |
| `mode`    | string | `running` \| `paused` \| `draining`.                                    |
| `daemon`  | object | `{ startedAt, tickSeconds }`; `startedAt` is `null` outside the daemon. |
| `tick`    | object | `{ n, startedAt, finishedAt, durationMs, nextAt }`. `n` counts ticks since start; `nextAt` = `finishedAt` + `tickSeconds`. |
| `steps`   | array  | `{ name, ok, ms, error }` in order: read, reconcile, watch, sweep, adopt, host, schedule, decide, release, workflows, stalls, upkeep, then gc, briefs and devices. Paused: read, host, briefs and devices only. Draining: no schedule. |
| `counts`  | object | Summed over repos read this tick (below).                               |
| `caps`    | object | `{ task, dispatch }`.                                                   |
| `starts`  | object | Whether the host has room for new workers ([below](#starts)).           |
| `devices` | object | Booted simulators and emulators, and who waits for one ([below](#devices)). |
| `repos`   | array  | Per repo: `{ slug, ok, error, read, counts, base, watch, stalls, rateLimit, cost, stall, blocked }`; `read` is `{ kind: "probe", why: null }` when every probe request answered 304 and the last snapshot was reused, `{ kind: "full", why }` otherwise, `why` being `first`, `config`, `due` (every [`fullReadEvery`](/reference/cambium/configuration/#top-level) ticks), `pending` (an open PR's checks are settling), `changed` (a probe request answered 200), `probe-failed` (a probe request failed) or `always` (no probe), and `null` when the repo was not read; `counts` is `null` when the read failed or was paused; `rateLimit` is `{ cost, remaining, resetAt }`, the GraphQL budget after the last full read, with `cost` that of a full read (reads pause until `resetAt` once fewer than five reads' worth is left); `base` is red-base state; `watch` is one `{ workflow, branch, state, run, issue, checkedAt, error }` per [watched workflow](/reference/cambium/configuration/#watched-workflows), `state` being `green`, `red` or `unknown`; `stalls` is one `{ number, url, title, branch, base, armedAt, since, minutes, reason }` per [stalled](/reference/cambium/graphs/#stalled-merges) PR that is not an agent's; `cost` is below; `stall` is the [stall fallback](/reference/cambium/graphs/#stall)'s last check, `{ checkedAt, starved, loops, labeled, labelMissing }`: `starved` is `null` or `{ since, parked, lastMergeAt }`, `loops` lists each cycle or chain found as `{ key, kind, members, end }` (`kind` `cycle` or `human`), `labeled` the issues it put the `stall` label on, and `labelMissing` is `true` while the repo lacks that label. |
| `workers` | array  | Tracked workers (below).                                                |
| `events`  | array  | Last 100 log lines, oldest first: `{ at, level, msg, repo?, issue? }`; `level` is `info` \| `warn` \| `error`. |
| `graphs`  | array  | Every graph cambium defines, as `describeGraph()` returns it.           |
| `costFlagUsd` | number | `config.costFlagUsd`.                                               |
| `gc`      | object | The last worktree sweep, `null` before the first: `{ at, lowDisk, kept }`. `kept` lists `{ repo, worktree, reason, bytes }`; `bytes` is an upper bound from `du`, `null` until measured. |

## `counts`

| Field      | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| `intake`   | Open issues labelled `q:intake`.                                  |
| `task`     | Open issues labelled `q:task`.                                    |
| `human`    | Open issues labelled `q:human`.                                   |
| `promote`  | Open `q:promote`, plus closed issues awaiting promotion.          |
| `running`  | Open issues labelled `running`.                                   |
| `review`   | Open `agent/*` PRs.                                               |
| `blocked`  | Open issues held by an open "blocked by" issue; in no other count. `repos[].blocked` lists them: `{ number, blockers }`. |
| `workers`  | Tracked worker processes on this host (top level only).           |

## `starts`

| Field     | Meaning                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `perTick` | `config.starts.perTick`.                                                                               |
| `held`    | The [limits](/reference/cambium/configuration/#starts) keeping every worker from starting: `{ limit, value, threshold, message }`. Empty when the host has room. |
| `host`    | The readings: `{ freeDiskGb, freeMemoryPercent, swapPercent, loadPerCpu, errors }`. One that could not be taken is `null`, with its reason in `errors`. `null` when the host was not read. |

## `devices`

Booted iOS simulators and Android emulators. `null` when the step did not finish.

| Field     | Meaning                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `perHost`, `perJob` | The [limits](/reference/cambium/configuration/#devices); `null` when off.                    |
| `booted`  | `{ platform, id, name, job, ended }` each. `job` is `{ repo, issue }`, or `null` for a device no job owns. `ended`: the job is over and the device is being shut down. |
| `waiting` | Jobs waiting for a slot, next first: `{ repo, issue, name, since }`.                                   |
| `error`   | Why `booted` may be incomplete, else `null`.                                                           |

## `repos[].cost`

`{ issues, days }`. Both are empty when nothing has cost anything.

`issues`: open issues in `q:intake`, `q:task` or `q:human`, or labelled `running`, whose marker has a [cost](/reference/cambium/labels-and-state/#cost). Most expensive first.

| Field                   | Meaning                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `number`, `title`, `url`| The issue.                                                                      |
| `labels`                | Its labels.                                                                     |
| `cost`                  | The marker's `cost`: `total`, `triage`, `task`, `rescue`, `lastLog`.            |
| `flagged`               | Task-phase `usd` over `costFlagUsd` and no merged PR closes it: a session candidate. |

`days`: the repo's spend per UTC day over the last 14 days, oldest first; days with no spend are left out. Each is `{ day, triage, task, rescue, total }` in US dollars. It comes from the SQLite ledger, so a lost database starts it again.

## `workers[]`

| Field          | Meaning                                                        |
| -------------- | -------------------------------------------------------------- |
| `repo`         | `owner/name`.                                                  |
| `issue`        | Issue number.                                                  |
| `phase`        | `task`, `dispatch`, `rescue`.                                  |
| `pid`, `alive` | Process and whether it is alive.                               |
| `attempt`      | Attempt number.                                                |
| `branch`       | Agent branch.                                                  |
| `worktree`     | Absolute worktree path.                                        |
| `startedAt`    | Start time.                                                    |
| `elapsedMs`    | Time since start.                                              |
| `wallClockMs`  | Wall-clock cap, plus the time spent waiting for a device slot. |
| `killedReason` | Set once killed, until the transition is written.              |
| `logs`         | `{ stdout, stderr }` paths.                                    |

## `graphs[]`

```jsonc
{
  "name": "task",
  "version": 2,
  "about": "Turns a q:task issue into a published PR; …",
  "entry": { "queue": "q:task", "node": "start-worker" },
  "nodes": [{ "name": "worker-running", "kind": "wait", "queue": "q:task", "running": true, "about": "…" }],
  "edges": [{ "from": "start-worker", "to": "worker-running", "when": "started" }]
}
```

`to: null` ends the graph. `when` is the condition's function name, `null` for the fallback edge.

## Queue view (`queues.json`)

Written every tick, after the other steps and before the heartbeat, to `paths.queues` (default `~/.oakgreen/cambium/queues.json`), whole and renamed into place. It is canopy's board and its Inbox reading pane, built from the snapshot cambium read that tick. canopy reads GitHub for neither. Its write is the `queues` step.

| Field         | Meaning                                                                            |
| ------------- | ---------------------------------------------------------------------------------- |
| `version`     | `1`. canopy reads no other.                                                        |
| `writtenAt`   | When it was written.                                                               |
| `tickSeconds` | `config.tickSeconds`.                                                              |
| `repos`       | Per repo: `{ slug, ok, error, fetchedAt, columns, prs, stranded, details }`.       |

- `columns`: `{ intake, waiting, task, running, human, promote }`, placed as in [canopy](/reference/canopy/#queue-placement). Each item is `{ repo, number, title, url, createdAt, updatedAt, labels, why, priority }`; a `waiting` item adds `wait: { kind, reason, until, blockers }`, and one whose PR waits for a person's approval adds `approval: true`. `promote` includes closed issues awaiting promotion, each with `closedAt`.
- `prs`: open `agent/*` PRs: `{ repo, number, title, url, branch, head, draft, checks, tally, inMergeQueue, autoMerge, queue, mergeState, additions, deletions, files, closes, createdAt, updatedAt }`.
- `stranded`: open issues in no queue whose `agent/*` PR, among the 50 most recently closed unmerged, has no open replacement. Each adds `pr: { number, title, url, branch, closedAt }`.
- `details`: every issue on the board outside `promote`, and each stranded issue the snapshot holds: `{ repo, number, title, url, state, author, body, createdAt, updatedAt, labels, status, comments, earlier }`. `status` is cambium's state comment; `comments` the newest 10 others, oldest first, each `{ author, body, createdAt, updatedAt, url }`; `earlier` how many others are left out.
- A repo not read this tick (a failed or paused read) keeps its last board, with `ok: false`, the `error`, and the `fetchedAt` of that board.

canopy treats the file as stale once `writtenAt` is more than 3 × `tickSeconds` old, and says so beside the last board.

## Snapshots (`snapshots.json`)

Written every tick, after the queue view and before the heartbeat, to `paths.snapshots` (default `~/.oakgreen/cambium/snapshots.json`), whole and renamed into place. It holds each repo's full snapshot, as the tick left it. `cambium run … --follow` reads it while the daemon is live. Its write is the `snapshots` step.

| Field         | Meaning                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| `version`     | `1`. A follower reads no other.                                         |
| `writtenAt`   | When it was written.                                                    |
| `tickSeconds` | `config.tickSeconds`.                                                   |
| `repos`       | Per repo: `{ slug, ok, error, fetchedAt, snapshot }`.                   |

- `fetchedAt`: when the tick that read the snapshot started.
- `snapshot`: the snapshot cambium read, with `issues` as an array.
- `details`: every issue on the board outside `promote`, and each stranded issue the snapshot holds: `{ repo, number, title, url, state, author, body, createdAt, updatedAt, labels, status, comments, earlier }`. `status` is cambium's state comment; `comments` the newest 10 others, oldest first, each `{ author, body, createdAt, updatedAt, url }`; `earlier` how many others are left out.
- A repo not read this tick has `ok: false`, the `error`, and `snapshot: null`. An old snapshot is never kept.

## `cambium status --json`

Returns `{ "mode", "heartbeat" }`. The mode comes from the SQLite database, so it is available while the daemon is down. Exit 1 when the heartbeat is missing or older than 3 ticks.
