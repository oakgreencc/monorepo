---

title: canopy
description: canopy's flags, tabs, HTTP endpoints and what it reads from cambium and mycelium.
sidebar:
  order: 6
---

canopy is a local page over cambium's heartbeat and queues, cambium's traces and mycelium's intake sources. It holds no credentials. It reads freely and writes only through five [inbox actions](#actions).

Package: `@oakgreencc/canopy`. Node ≥ 22. canopy makes no GitHub reads of its own: the queues and the issues in the Inbox come from cambium's [queue view](#queue-view). The inbox actions go through `graft`, which must be on `PATH`.

## Commands

| Command                              | Behaviour                                                                                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canopy [flags]`                     | Serves the page in the foreground.                                                                                                                  |
| `canopy install [--dry-run]`         | Writes `~/Library/LaunchAgents/com.oakgreencc.canopy.plist`. Takes no serve flags (exit 2); settings come from `forest.json`. `--dry-run` prints it. Log: `~/.oakgreen/canopy/logs/canopy.log`. |

## Flags

Each flag but `--repo` may instead be set in the `canopy` section of `~/.oakgreen/forest.json` (`port`, `host`, `state`, `queues`, `traces`, `logs`, `intake`, `graft`, `deeplink`, `publicUrl`). The section may also set `login`, your GitHub login for the replies canopy posts. A flag wins over the environment, which wins over `forest.json`. "cambium's" below means the `cambium` section.

The repositories are the entries of `forest.json`'s `projects` map, with or without a `canopy` subsection. A project whose subsection says `"canopy": { "hidden": true }` is left off the page.

canopy exits 2 and names `oakgreen config migrate` when `forest.json` still lists repositories the old way (`canopy.repos`, `cambium.repos`, `mycelium.repo`), or has no `cambium` section while `~/.cambium` or `~/.canopy` is still there.

| Flag                  | Default                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `--port <n>`          | `4317`                                                                                          |
| `--host <addr>`       | `127.0.0.1`                                                                                     |
| `--state <file>`      | cambium's `paths.heartbeat` (or `<paths.home>/state.json`), else `~/.oakgreen/cambium/state.json` |
| `--queues <file>`     | cambium's `paths.queues` (or `<paths.home>/queues.json`), else `~/.oakgreen/cambium/queues.json`  |
| `--traces <file>`     | `<paths.home>/otel/traces.jsonl` from cambium's section, else `~/.oakgreen/cambium/otel/traces.jsonl`   |
| `--logs <dir>`        | `paths.logs` from cambium's section (or `<paths.home>/logs`), else `~/.oakgreen/cambium/logs`           |
| `--intake <file>`     | `$MYCELIUM_STATUS`, else mycelium's `status`, else `~/.oakgreen/mycelium/status.json`                    |
| `--config <file>`     | `forest.json`: `$OAKGREEN_FOREST_CONFIG_PATH`, else `~/.oakgreen/forest.json`                    |
| `--repo <owner/name>` | Repeatable. Else every project not hidden, else the heartbeat's repos.                       |
| `--graft <cmd>`       | `graft`. Used for the inbox actions only.                                                       |
| `--deeplink <url>`    | None. URL behind each command's **Open** button: `{command}` becomes the URL-encoded command, else it is appended. Unset or `''` hides **Open**. |
| `--public-url <url>`  | None. The `https://` address a proxy such as `tailscale serve` puts canopy at, with no path. Its host name is accepted as well as loopback, and a request with a non-loopback `Host` that the proxy did not forward as HTTPS (`X-Forwarded-Proto: https`) gets a `308` redirect to the same path there. canopy can then keep its loopback `--host`. |

## Views

A rail holds three views. The census line sits over all of them. The view is kept in the URL hash.

| View   | Hash                                                     | Shows                                                                                                                                         |
| ------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox  | `#inbox`, `#inbox/<owner>/<name>/<n>`                    | `q:human` items, stranded issues and session candidates, grouped, most urgent first, beside a reading pane with [actions](#actions).          |
| Status | `#status` (`#queue` too)                                 | The verdict; intake, needs you, ready, working, in review, awaiting release; merges per day; CI; backlog age; spend per day; the queue lanes. |
| Debug  | `#health`, `#live`, `#events`, `#graphs`, `#traces`, `#intake` | Health (last tick, oakgreen services, repositories), Live (workers, watches), Events (cambium's event log), Graphs, Traces and Intake. |

### Census

One line over every view, from `/api/state`'s `census`. Hover a number for its definition.

| Figure           | Counts                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| Verdict          | `down` (no fresh heartbeat), `warn` (a step or a GitHub read failed, a recent error, cambium paused, or worker starts held by a [host limit](/reference/cambium/configuration/#starts), which it names), `working`, `waiting` (only you can move it) or `idle`. |
| Needs you        | `q:human` items that are not blocked, stranded issues and session candidates.                                         |
| Working          | Live workers on this host, against cambium's task cap.                                           |
| Ready to work    | `q:intake` (awaiting triage) and `q:task`.                                                       |
| Parked           | `q:intake` with `wait:deferred`, and any queued or submitted issue with an open "blocked by" issue. |
| In review        | Open `agent/*` pull requests.                                                                    |
| Awaiting release | `q:promote`: merged, not yet released.                                                           |
| CI               | cambium's watched workflows: passing of total, or the number failing.                            |

### Inbox groups

Each item sits in the first group it matches. Empty groups are hidden; the sort applies within each group.

| Group               | Labels                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Needs a session     | `why:budget`, `ask:decide` with `ask:session`, or a session candidate (see [Cost](#cost)) |
| Answer in a comment | any other `ask:decide`                                                                    |
| Offline chores      | `ask:verify`, `ask:chore`                                                                 |
| Approvals           | `why:approve`, `ask:approve`                                                              |
| Other               | no `ask:*` label to go by                                                                 |
| PR closed           | stranded issues                                                                           |

Approvals are matched before the other groups.

### Inbox keys

| Key                   | Action                            |
| --------------------- | --------------------------------- |
| `j` / `k`, arrow keys | Move                              |
| `Enter`               | Read                              |
| `r`                   | Jump to the answer box            |
| `⌘`/`Ctrl` `Enter`    | Send the answer                   |
| `o`                   | Open on GitHub                    |
| `Escape`              | Back to the list (narrow screens) |

### Pull requests

The reading pane lists the open `agent/*` pull requests that close the issue, under its title. Each shows its number and title as a link, whether it is open or a draft, and its checks. An issue with none shows no list. Merged pull requests are not listed, because the [queue view](#queue-view) does not carry them. A stranded issue shows its closed pull request instead.

### Interactive session

The reading pane's action box starts with the ask from cambium's state comment, above the answer box. For `ask:decide` it shows the question, the options and the recommendation. For `ask:chore` it shows the steps under **What to do**, and for `ask:verify` the check under **Check this**, each followed by **Mark done**. With no ask in the state comment, it shows one line for the item's group, and cambium's hand-off reason, when there is one, under **cambium's full reason**.

A `q:human` item cambium wrote a session brief for (`<home>/briefs/<owner>__<name>/issue-<n>.md`, currently `why:budget` only) shows **Interactive session** in the reading pane: the command `cd <repo path> && claude "$(cat <brief>)"` a **Copy** button, and, when `--deeplink` is set, an **Open** button that follows it with the command URL-encoded, to start it in your terminal. The repo path is the project's `path` in `forest.json`; without one the command has no `cd`. Items without a brief show nothing.

### Queue placement

| Labels on an open issue                            | Column                       |
| -------------------------------------------------- | ---------------------------- |
| `running` with `q:intake`                          | Triage                       |
| `running` with `q:task`                            | Running                      |
| `q:intake` with `wait:deferred` or `wait:blocked`  | Deferred / Blocked (waiting) |
| Any but `running` or `q:promote`, with an open "blocked by" issue | Deferred / Blocked (waiting) |
| `q:intake`                                         | Intake                       |
| `q:task`                                           | Task                         |
| `q:promote` (open, or closed and not yet promoted) | Promote                      |
| `q:human`                                          | Inbox                        |

A **stranded** issue is open, carries no queue label, and its `agent/*` PR closed unmerged with no open agent PR closing it. Read from the 50 most recently updated closed PRs per repository.

### Intake

Read from mycelium's [status file](/reference/mycelium/#status-file), every project's sources in one table (each named with its project when there are several); filings are counted from its `mycelium.intake` spans. The tab badge counts configured sources and turns amber when one is failing or overdue, or mycelium is not running.

| State          | Meaning                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| polling        | The last pass succeeded and the next is on time.                                                                                     |
| first pass due | Configured; no pass yet.                                                                                                             |
| failing        | The last pass failed. Its error is shown under the row.                                                                              |
| overdue        | The next pass is more than 2 minutes, or one interval, late. When every source is overdue, mycelium is reported as possibly stopped. |
| stopped        | mycelium stopped cleanly.                                                                                                            |

### Repositories

From the heartbeat's [`repos[]`](/reference/cambium/heartbeat/#top-level). One row per repository on the Health tab. Watched workflows are on the Live tab, under [Watches](#watches).

| Column            | Shows                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| last read         | `read`, `read failed` (error on hover) or `paused`.                                                                                                       |
| GraphQL budget    | Points left after the last read and when the budget resets. `spent` with the reset time while paused for budget. `not reported` for a heartbeat without `rateLimit`. |

A paused repository is one whose reads cambium stopped, either until the budget resets or for a while after GitHub server errors in a row. It gets a neutral banner, not a failure banner, saying which and when reads resume, and turns the health dot amber. A failing workflow gets a red banner linking to the run and the `watch` issue, and turns the health dot red. Heartbeats without `watch` or `rateLimit` show no workflows and an unreported budget.

### Services

The Health tab lists the oakgreen services on this machine, as `oakgreen services --json` reports them, re-read at most every 15 seconds. Without the `oakgreen` CLI on canopy's `PATH` the section says why instead.

| State         | Meaning                                                  |
| ------------- | -------------------------------------------------------- |
| running       | Loaded in launchd with a live process.                   |
| scheduled     | A periodic job (autoupdate), loaded.                     |
| not running   | Loaded, but no process; a non-zero last exit is shown.   |
| stopped       | Installed but not loaded.                                |
| not installed | No launchd plist. Optional services read `not set up`.   |

### Watches

The Live tab lists what cambium watches between ticks, one row each: every [watched workflow](/reference/cambium/configuration/#watched-workflows) (`passing`, `failing` or `unknown`; the name links to the newest completed run, `#<n>` to the open `watch` issue) and every PR that is merge-stalled (armed, green and blocked).

### Cost

From the heartbeat's [`repos[].cost`](/reference/cambium/heartbeat/#reposcost).

| Where                                                   | Shows                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox rows, reading pane, lane and Triage/Running cards | What the issue has cost so far; per phase on hover. Red when flagged.                                                                                                                                                                                                                                                                        |
| Status (Spend)                                          | The last 7 UTC days, each a column stacked by phase (triage, task, rescue), summed over repositories.                                                                                                                                                                                                                                        |
| Inbox                                                   | A flagged issue (task spend over cambium's `costFlagUsd`, no merged PR) is a **session candidate**: tagged `flag:cost` (filter "Flag", "over budget"), and listed with kind "session candidate" if it is not already in `q:human` or stranded, and grouped under "Needs a session" (unless it awaits an approval). Its reading pane says so. |

## HTTP endpoints

Only for a loopback `Host` (or the `--host` given, or the `--public-url` host). Every endpoint is `GET`/`HEAD` except `POST /api/action`.

| Endpoint                                           | Returns                                                                                                                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                                            | One self-contained HTML page; polls `/api/state` every 5 s.                                                                                                                            |
| `GET /api/state`                                   | `{ now, pollMs, notes, heartbeat, github, traces, intake, cost, census }`                                                                                                              |
| `GET /api/history?hours=<1-168>`                   | canopy's own timeline: `{ since, recordingSince, samples, ticks, events, asked, merged, workers }`. Default 24 hours. |
| `GET /api/session`                                 | `{ token, login }`: the token actions must carry, new at each start, and your GitHub login.                       |
| `POST /api/action`                                 | One [inbox action](#actions). `{ ok, message, at }`, or `{ ok: false, error }` with a 4xx or 5xx status.           |
| `GET /api/traces`                                  | Trace file fields plus `traces`: the newest 200 runs.                                                                                                                                  |
| `GET /api/traces/<trace id>`                       | `{ summary, spans }`, spans in tree order with `depth`. 404 for an unknown id.                                                                                                         |
| `GET /api/traces/<trace id>/sessions/<session id>` | One worker's session log: prompt, thinking, text and tool calls with results. Read from cambium's worker logs, else Claude Code's transcript. 404 unless the trace names that session. |
| `GET /api/issue/<owner>/<name>/<n>`                | `{ issue, fetchedAt, error }` from cambium's queue view: `fetchedAt` is when cambium read it, `error` why that copy may be old. 404 for an issue the view does not hold or an unwatched repository. |

### `/api/state` fields

| Field       | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `heartbeat` | `{ status, path, message, stale, ageMs, staleAfterMs, data }`. `status`: `ok`, `missing`, `unreadable`, `unknown-version`. `stale` after 3 × `tickSeconds`.                                                                                                                                                                                                                                                                                                                     |
| `github`    | `{ repos, columns: { intake, waiting, task, running, human, promote }, prs, stranded, flagged, fetchedAt, cached, source, problem }`. `source`: `cambium`. `fetchedAt`: the oldest time cambium read a repository. `problem`: why the queue view is missing or old, or `null`. A `human` item with a session brief carries `brief: { path, command }`. Each column and stranded item has `cost`: `{ usd, triage, task, rescue, runs, flagged }`, or `null`. `flagged`: session candidates not in `q:human` or stranded. |
| `traces`    | `{ status, path, message, files, malformed, total, errored, byIssue, progress, recent, flow }`. `status`: `ok`, `missing`, `unreadable`.                                                                                                                                                                                                                                                                                                                                        |
| `intake`    | `{ status, path, message, running, data, activity }`. `status`: `ok`, `missing`, `unreadable`, `unknown-version`. `data.repos` lists the projects; `data.sources[]` is every project's sources, each with `project` and `state` added; `data.notify` joins the projects' notifiers. `activity`: `{ bySource: { <source>: { day, week, lastAt } }, recent }`, or `null` without traces.                                                                                                                                                                                                  |
| `census`    | `{ verdict, needsYou, working, ready, parked, review, release, ci, github, tracing, spend }`: the counts every tab uses. `verdict`: `{ tone, text, detail }`, `tone` one of `down`, `warn`, `working`, `waiting`, `idle`. |
| `cost`      | `{ days, flagUsd }`. `days`: the last 7 UTC days, oldest first, each `{ day, triage, task, rescue, total }` in US dollars. `flagUsd`: the heartbeat's `costFlagUsd`, or `null`.                                                                                                                                                                                                                                                                                                 |

## Inputs

| Input          | Source                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Heartbeat      | cambium's `state.json`, schema [`version: 1`](/reference/cambium/heartbeat/). Any other version is reported, not parsed.                                                              |
| Traces         | The local collector's OTLP/JSON file and rotated backups (`traces-<time>.jsonl`), newest first, while they fit in 64 MB. A file is parsed once per size and mtime; when the live file only grew, only the new bytes are.                               |
| Intake         | mycelium's status file, schema `version: 2`. Any other version is reported, not parsed.                                                                                               |
| Session briefs | `<paths.home>/briefs/` from cambium's section, else `~/.oakgreen/cambium/briefs/`. Checked for each `q:human` item on every `/api/state`.                                                     |
| Queues         | cambium's [queue view](#queue-view), re-read on each `/api/state`.                                                                                                                    |
| Issue pane     | cambium's [queue view](#queue-view): each issue on the board, with its body, cambium's status comment and the newest 10 other comments.                                              |
| History        | `~/.oakgreen/canopy/history.jsonl`, written by canopy itself: 7 days of samples, ticks, events and actions.                                                                           |

## Actions

Each is one `graft` call as the App, for an issue in a watched repository. A request needs a loopback `Origin`, the `--public-url` origin, or none (`*.localhost` names such as `canopy.localhost` from `oakgreen proxy` count as loopback), `content-type: application/json` and the `x-canopy-token` header from `/api/session`. Body: `{ repo, number, kind, text?, pr?, head? }`; `head` is the PR commit the page showed.

| `kind`    | Effect                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `answer`  | Comments `text` with an answer marker naming you, so cambium counts it as your reply.                                                      |
| `done`    | The same, with `text` or `Done.`.                                                                                                          |
| `approve` | `graft pr merge` on `pr`, else the open agent PR that closes the issue. With no PR, an answer saying `Approved.`. On an issue labelled `needs:approval`: `graft pr approve` on `pr` at `head` for you, and cambium merges once CI is green. |
| `requeue` | Removes `q:human` and the issue's `why:*` labels, adds `q:task`.                                                                           |
| `close`   | Closes the issue as not planned, commenting `text` or a default line.                                                                      |

The Inbox sends one action per item at a time. Pressing `⌘`/`Ctrl` `Enter` again while an answer is being sent does nothing, and text you type meanwhile stays in the box. A failed action shows the error and keeps your answer. A sent action dims the item's row until the item leaves the Inbox or cambium asks again.

Your login is the `canopy` section's `login`, else `$GITHUB_USER`, else the first of cambium's `decide.answerers.github`, else `gh api user`, else `$USER`.

## Queue view

cambium writes its board to [`queues.json`](/reference/cambium/heartbeat/#queue-view-queuesjson) every tick, with the body and thread of each issue on it. It is canopy's only source for the queues, the Inbox and its reading pane. canopy never queries GitHub for them.

The header shows "queues read by cambium" and how long ago. The reading pane shows "read by cambium" and how long ago for the issue on screen.

A **cambium's queue view** banner says why when the file:

- is missing, unreadable or another `version`: no board is shown;
- is more than 3 × its `tickSeconds` old (90 s at the default 30 s tick), i.e. cambium is down: the last board is shown, with its age;
- does not list a repository: that repository has no board.

An issue the view does not hold (one off the board, such as a stranded issue cambium has not read) has no reading pane; open it on GitHub.
