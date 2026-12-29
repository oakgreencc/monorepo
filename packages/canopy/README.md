# canopy

A local page over [cambium](../cambium)'s heartbeat and queues: mode, last tick and its staleness, step results, counts and caps, workers (attempt, elapsed against the wall-clock cap, log paths), recent events, the `q:human` items with their `why:*`, issues stranded when their agent PR closed unmerged, and one swim lane per queue (`q:intake`, `q:task`, `running`, `q:promote`, which also lists closed issues merged but not yet promoted) next to the open `agent/*` PRs and their checks.

The page is a teal rail with three views: **Inbox** (what needs you), **Status** (the loop as a wall display) and **Debug** (the drill-downs: **Health**, **Live**, **Events**, **Graphs**, **Traces**, **Intake**). Over every view sit the **census** and the **timeline**. The census is one line: a verdict sentence (`down`, `warn`, `working`, `waiting` or `idle`, e.g. "Idle — the loop is waiting on you"), then needs you, working against the task cap, ready to work (`q:intake` + `q:task`), parked (`wait:*`), in review (open agent PRs), awaiting release (`q:promote`) and CI (watched workflows). Every number comes from `census` in `src/census.mjs`, the one definition the whole page uses; hover a number for its definition. Under it, a strip says plainly what makes a number less than the whole story (GitHub reads failing or recovered, tracing off, no fresh queue view from cambium). The timeline draws canopy's own record of the last 24 hours (`/api/history`) as lanes: ticks, workers, merges, new asks, GitHub read failures and errors; lanes canopy samples itself are hatched before it started recording. Drag across it to set a window: the Inbox then lists only items that became asks in it. **Status** shows the verdict, the six stages with their last 24 hours, merges per day, CI, backlog age by when each open issue was opened, spend per day, and the queue lanes (Triage, Running, Pull requests over Intake, Task, Promote). The rail's Inbox carries the needs-you count, Status a lamp for the verdict, Debug a mark for health and the last hour's errors; the browser tab title is prefixed with the needs-you count. The view is kept in the URL hash (`#inbox`, `#inbox/<owner>/<name>/<n>`, `#status`, `#health`, `#live`, `#graphs`, `#graphs/<name>`, `#traces`, `#traces/<trace id>`, `#intake`; `#queue` opens Status).

## Inbox

The Inbox is a list beside a reading pane, so an item can be read without opening GitHub.

- **Rows.** Each row is an item on the board: its priority as a coloured leading edge (critical red, high orange, medium yellow, low green, none grey), the title, its `why:*` and lens, how long it has been quiet (since its last activity on GitHub; GitHub doesn't say when an item entered `q:human`), amber after a week and red after four, and its next action as a button.
- **List.** `q:human` items and stranded issues together, each with its `why:*` (or **PR closed**), `priority:*`, repo and age. Sort by **Acuity, then wait** (the default: priority, then the longest quiet first), **Newest**, **Oldest** or **Priority** (`critical`, `high`, `medium`, `low`, then anything else, then none; newest first within each). A decision's lens (`lens:product` or `lens:technical`) shows next to its `why:*`. Filter from the menus on the list's toolbar (**Kind**: `q:human` / `stranded`, **Reason**: each `why:*`, **Lens**: a decision's `product` / `technical`, **Priority**, **Repo**, and **Label** for any other label); chosen tags show under the toolbar, each removable, with the shown count and **Clear**. Tags in one group widen the list (any of them), tags in different groups narrow it (all groups). Only tags that would change the list are offered. Sort and filters are remembered in this browser.
- **Groups.** The list is grouped by what answering takes, from cambium's `why:*` and `ask:*` labels (`groupOf` / `inboxGroups` in `src/inbox.mjs`), in this order: **Needs a session** (`why:budget`, or `ask:decide` with `ask:session`), **Answer in a comment** (any other `ask:decide`), **Offline chores** (`ask:verify`, `ask:chore`), **Approvals** (`why:approve`, `ask:approve`; matched first), **Other** (no ask to go by) and **PR closed** (stranded). The sort holds within each group; empty groups are hidden; `j` / `k` move through the groups in order.
- **Pane.** The selected issue: cambium's state comment (its readable part; the hidden marker is dropped), the description, and the newest 10 other comments, rendered from Markdown in the page. Images become links, since the page loads nothing from elsewhere. Under the title, the open `agent/*` PRs that close the issue, each a link with its state (open or draft) and its checks, from the queue view; merged PRs are not in the view, so they are not listed. A stranded issue says which PR closed and how to send it back. The pane is not redrawn while nothing in it changed, so text can be selected and `<details>` stay open across polls.
- **Decide.** An `ask:decide` item's pane opens with **Decision**: the command that starts or resumes it in claude, `cd <repo> && claude "/oakgreen:decide <owner/repo#n>"`, with **Copy** and **Open** (no `cd` when cambium's config gives no checkout for the repo), its lens, and how far it has got, from the `decide` summary in cambium's queue view (its `cambium:decide` marker): **Not started** (no marker yet), **Live** (the node it is at, the round of questions, who holds it, and the last turn's error if it failed), **Paused** (idle at a wait; a reply or the command resumes it), or **Committed** with the outcome and a link to the answer once there is one (**Abandoned** when it was dropped). From a queue view without the summary, the status shows as unknown. canopy only shows the command: it starts nothing and writes nothing. Items that are no decision look as before.
- **Act.** The pane opens with what resolves the item, for its group: an answer box with **Send answer**, and **Start session**, **Mark done**, **Approve**, **Requeue** or **Close** (see [Actions](#actions)). The row's button is the group's first action. A sent action dims its row until the item leaves the inbox or cambium asks again; a failed one says why, in the pane, and keeps the answer. One action per item is sent at a time, and text typed while an answer is being sent stays in the box.
- **Keys.** `j` / `k` (or the arrow keys in the list) move, `Enter` reads, `r` jumps to the answer box, `⌘`/`Ctrl` `Enter` sends it, `o` opens the item on GitHub, `Escape` goes back to the list on narrow screens, where the list and the pane take turns.
- **Reading.** The selected issue is read, then the next two in the list, so moving down rarely waits; nothing else is fetched. Each is re-read when its `updatedAt` changes or after a minute.

## Debug

- **Health.** The last tick in words: which tick, when it finished, how long it took and when the next is due; a verdict (all steps ok, or how many failed, each with its error); the steps of a second or more; the task slots in use. Every step with its time sits behind **All steps**. Then the oakgreen services on this machine, read from `oakgreen services --json` every 15 seconds (`src/services.mjs`), and each repository's last read and GraphQL budget.
- **Live.** The workers on this host (issue, phase, attempt, pid, wall clock against its cap, branch, logs), then what cambium watches: each watched workflow's newest run and every PR merge-stalled armed, green and blocked.
- **Events.** cambium's event log from the heartbeat, newest first. The tab's badge counts errors, else events.

## Graphs

The **Graphs** tab draws cambium's graphs as the heartbeat describes them (cambium's `graphs`, from `describeGraph`), so canopy needs no copy of them. A cambium too old to publish them gets a note saying so.

- **Drawer.** Every graph with its version, what it is for, its node and wait counts, how many issues still in the loop last stepped through it, and its moves in the last 24 hours. Docked beside the drawing on wide screens (hide it with the button by the title; remembered in this browser), a slide-over drawer on narrow ones.
- **Drawing.** Left to right when it fits, top down when that draws larger. Steps are boxes, waits chamfered; each node shows its queue label (colored like the Queue lanes) and whether it holds `running`. Conditional edges carry the condition's name; a retry runs in a lane under the nodes it loops past; an ending is a short stub into a terminal mark. Edge weight is the last day's traffic; a badge counts the issues, still in the loop, whose newest traced step was that node.
- **Flow.** The last 24 hours of moves through the graph, read from the traces, replay in 24 seconds (a second an hour) as pulses along the edges, with a timeline to pause or jump. Moves traced while you watch run as they land. With no moves (or tracing off) the drawing walks every path an issue can take, and says so. Reduced motion swaps pulses for a brief highlight of the edge.
- **Details.** Hover or focus a node for what it does, the labels an issue resting there carries, its last day (visits, failures, median run or wait, last visit), the issues whose last step was there, and every edge in and out with its condition and traffic. Click (or `Enter`) pins the card; `Escape` lets it go.

## Intake

The **Intake** tab shows mycelium's sources, read from the status file `mycelium run` writes (mycelium's README, [Status file](../mycelium/README.md#status-file); `--intake`, default `$MYCELIUM_STATUS`, else `~/.oakgreen/mycelium/status.json`). canopy never opens mycelium's settings file: the status file names what each source reads, never its credentials.

- **At a glance.** How many sources are configured and how many need a look; mycelium's uptime and pid; what each source filed in the last 24 hours (issues opened and comments, from the `mycelium.intake` spans); the repositories it files into (one per project), with the `q:intake` count awaiting triage; and whether it answers reporters (every project's notify channels, the worst last pass).
- **Configured.** One row per source of each project (named beside the source when there are several): what it reads (channel count, app id, package, stage), its state, interval, last pass (when, what it filed, how long it took), when the next is due, and its filings over 24 hours and 7 days. A failed pass's error is shown under the row. States: **polling**, **first pass due**, **failing** (last pass failed), **overdue** (next pass more than 2 minutes, or one interval, late), **stopped**. When every source is overdue, mycelium is reported as possibly stopped.
- **Not configured.** The other sources, each with the settings it lacks.
- **Recent filings.** The newest 25 `mycelium.intake` spans: when, source, opened / commented / failed, the issue, the trace, and the external id.

No status file (mycelium not running, or older than the status file) gets a note saying so; a status file with any other `version` is reported, not guessed at. Without traces the counts and filings say tracing is off.

## Traces

The **Traces** tab shows cambium's OpenTelemetry spans (see cambium's README, [Tracing](../cambium/README.md#tracing)) without Jaeger: canopy reads the JSON-lines file that cambium's local collector (`packages/cambium/otel/otelcol.yaml`) writes, `~/.oakgreen/cambium/otel/traces.jsonl` by default, plus its rotated backups (`traces-<time>.jsonl`, newest first, up to 64 MB in all).

- **Runs.** One row per trace, newest first: one workflow run of an issue through cambium's graphs (the `cambium.issue` root and every `cambium.node` / `cambium.wait` / `claude.*` span under it, across ticks), or a mycelium intake. Each row shows the issue, graph, the last node to finish and its `cambium.outcome`, start, duration, span and failed-span counts and the summed `claude.cost_usd`.
- **One run** (`#traces/<id>`): a waterfall of its spans, parents above children; waits are grey, failed spans red. Click a span for its attributes, status and events.
- **Sessions.** Above the waterfall, one row per worker session in the run (its `claude.session` spans, one per `claude.session_id`): the cambium node that started it, when, how long, turns, cost and model. Open one for its session log: the prompt, thinking, what it said, and each tool call with its input and result (subagent work indented), long text folded to its first lines. canopy reads cambium's copy of the worker's stdout from `<--logs>/<owner>__<name>/issue-<n>/*.out.log` (the one whose stream names that session) with the `.prompt.md` beside it; once cambium has rotated that away, Claude Code's own transcript, `~/.claude/projects/*/<session id>.jsonl` (`$CLAUDE_CONFIG_DIR/projects` when set). The trace stays as drawn while it is unchanged, so an open log keeps its place across polls.
- **Stranded.** An open issue with no queue label whose `agent/*` PR was closed unmerged (and no open agent PR closes it) has left the Release Queue and cambium won't pick it up again. The Inbox lists it under **PR closed, issue stranded** with the closed PR; it counts toward the inbox badge. Read from the 50 most recently updated closed PRs per repo.
- **Cost.** From the heartbeat's `repos[].cost` (cambium's README, [State on GitHub](../cambium/README.md#state-on-github)): Inbox rows, the reading pane and Queue cards show what the issue has cost so far (per phase on hover; red once flagged), and the Queue band has a figure of the last 7 UTC days' spend, stacked by phase. An issue whose task spend is over cambium's `costFlagUsd` with no merged PR is a **session candidate**: tagged `flag:cost` ("over budget" under **Flag**), listed in the Inbox even outside `q:human`, grouped under **Needs a session** (unless it awaits an approval), and its reading pane says so.
- **Links.** Inbox and Queue items and the Workers table link to the newest trace for their issue.
- **The ask.** The reading pane's action box leads with what cambium's state comment asks (its marker's `ask` at `to-human`, read by `/api/issue` as `issue.ask`): a decision's question, options and recommendation; a chore's steps (**What to do**) or a check (**Check this**), then **Mark done**. With no typed ask it shows one line for the item's group, and the hand-off reason, when there is one, folded under **cambium's full reason**.
- **Interactive session.** A `q:human` item cambium wrote a session brief for (`<paths.home>/briefs/<owner>__<name>/issue-<n>.md`, `<path>` being the project's `path` in forest.json; see cambium's README, [Session briefs](../cambium/README.md#session-briefs)) shows the command `cd <path> && claude "$(cat <brief>)"` in the reading pane with a **Copy** button and, when `--deeplink` is set, an **Open** button (that URL with the command filled in). The server checks for the file on each `/api/state` and adds `brief: { path, command, link }` to the item; items without one show nothing. For an `ask:decide` item (or one with a `decide` summary) it adds `decideCommand` and its `decideLink`, the `/oakgreen:decide` command the pane's **Decision** part shows (see [Inbox](#inbox)).

Nothing is traced until forest.json's `telemetry.endpoint` points cambium at that collector; until then the tab says so. A file is parsed once per size and mtime; when the live file only grew, just the new bytes are parsed (a half-written last line waits for the next read). Backups are added newest first while they fit in the 64 MB, never past it.

Node ≥ 22. canopy makes no GitHub reads of its own: the queues and the Inbox's issues come from cambium's [queue view](#queue-view). It holds no credentials, and writes only through the five inbox actions (see [Actions](#actions)), each one [`graft`](../graft) call (`graft` must be on `PATH`).

## Quick start

```sh
npm install -g @oakgreencc/canopy @oakgreencc/graft
canopy                       # http://127.0.0.1:4317/
```

## As a service

On macOS, canopy can run as a launchd agent beside cambium, so it is always up and restarts with the stack:

```sh
oakgreen start canopy        # writes the agent (canopy install) on first run, then loads it
oakgreen restart canopy      # new process on new code, e.g. after npm i -g
```

With the `proxy` service running too (`oakgreen start` starts it), canopy is also at `http://canopy.localhost/`; see oakgreen's [Proxy](../oakgreen/README.md#proxy).

`canopy install` writes `~/Library/LaunchAgents/com.oakgreencc.canopy.plist` (`--dry-run` prints it instead). It takes no serve flags and refuses any: the agent reads its settings from `forest.json` at start. KeepAlive restarts it whenever it exits; output goes to `~/.oakgreen/canopy/logs/canopy.log`. After changing the `canopy` section, `oakgreen restart canopy`.

## Flags

Each flag but `--repo` may instead be set in the `canopy` section of `~/.oakgreen/forest.json` (`port`, `host`, `state`, `queues`, `traces`, `logs`, `intake`, `graft`, `deeplink`); a flag wins, then the environment, then `forest.json`, then the defaults below. "cambium's" means forest.json's `cambium` section. The repos are forest.json's `projects` map: every project, with a `canopy` subsection or not, except one whose subsection says `"hidden": true`; each project's `path` is its checkout. With no `cambium` section while `~/.cambium` or `~/.canopy` is still there, or with repos listed the old way (`canopy.repos`, `cambium.repos`, `mycelium.repo`), canopy exits 2 naming `oakgreen config migrate`.

```json
{
  "projects": {
    "o/app": { "path": "~/src/app" },
    "o/scratch": { "path": "~/src/scratch", "canopy": { "hidden": true } }
  },
  "canopy": { "port": 4317 }
}
```

| Flag                  | Default                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--port <n>`          | `4317`                                                                                                              |
| `--host <addr>`       | `127.0.0.1`. canopy never binds a public address unless told to.                                                    |
| `--state <file>`      | cambium's `paths.heartbeat` (or `paths.home`/`state.json`), else `~/.oakgreen/cambium/state.json`                   |
| `--queues <file>`     | cambium's `paths.queues` (or `paths.home`/`queues.json`), else `~/.oakgreen/cambium/queues.json`                    |
| `--traces <file>`     | `<paths.home>/otel/traces.jsonl` from cambium's section, else `~/.oakgreen/cambium/otel/traces.jsonl`               |
| `--logs <dir>`        | cambium's `paths.logs` (or `paths.home`/`logs`), else `~/.oakgreen/cambium/logs`                                    |
| `--intake <file>`     | `$MYCELIUM_STATUS`, else mycelium's `status`, else `~/.oakgreen/mycelium/status.json`                               |
| `--config <file>`     | `forest.json`: `$OAKGREEN_FOREST_CONFIG_PATH`, else `~/.oakgreen/forest.json`                                       |
| `--repo <owner/name>` | repeatable; else forest.json's projects (less hidden ones), else the heartbeat's repos                              |
| `--graft <cmd>`       | `graft`; for the inbox actions                                                                                      |
| `--deeplink <url>`    | none; URL behind **Open**: `{command}` becomes the URL-encoded command, else it is appended; unset or `''` hides it |

`--cache` and `canopy.cache` are deprecated and have no effect (canopy no longer reads GitHub); canopy warns on stderr when either is set.

The `canopy` section may also set `login`, your GitHub login, named as the person behind each reply canopy posts for you (see `/api/session` under [What it serves](#what-it-serves)).

## What it serves

- `GET /`: one self-contained HTML page (inline CSS and JS, no external requests, light and dark by `prefers-color-scheme`). It polls `/api/state` every 5 s.
- `GET /api/state`: `{ now, pollMs, notes, heartbeat, github, traces, intake, cost, census }`.
  - `census`: the one count of the loop every part of the page uses (`census` in `src/census.mjs`; `DEFS` there says what each figure counts, in a sentence the page shows on hover): `{ verdict, needsYou, working, ready, parked, review, release, ci, github, tracing, spend }`.
    - `verdict`: `{ tone, text, detail }`, `tone` the first that holds of `down` (no readable heartbeat, or a stale one), `warn` (a step failed in the last tick, no queue view from cambium, a GitHub read of cambium's failed, an error event in the last 15 minutes, cambium is paused or draining, or it holds worker starts because the host is over a `starts` limit, which the detail and a banner name), `working` (a worker running or an issue ready), `waiting` (nothing ready, but items need you: "Idle — the loop is waiting on you"), else `idle`.
    - `needsYou` `{ n, oldestAt }`: the Inbox: `q:human`, stranded and over-budget issues; `oldestAt` the oldest one's creation.
    - `working` `{ n, cap }`: live workers, against cambium's task cap. `ready` `{ n }`: `q:intake` awaiting triage plus `q:task` not yet running. `parked` `{ n }`: the `waiting` column. `review` `{ n }`: open `agent/*` PRs. `release` `{ n, oldestAt }`: the `promote` column, merged and not yet released.
    - `ci` `{ passing, failing, unknown, total }`: cambium's watched workflows. `github` `{ ok, failing, lastErrorAt, lastError }`: the repos whose read failed (a paused read is not a failure) and the newest error. `tracing` `{ on, lastSpanAt }`: on while a `cambium` span landed in the last 24 hours. `spend` `{ today, week }`: US dollars from cambium's ledger.
  - `traces` also carries `lastCambiumAt`: when the newest trace with a `cambium` span ended (epoch ms), or null.
  - `intake`: `{ status, path, message, running, data, activity }`. `status` is `ok`, `missing`, `unreadable` or `unknown-version`; `data` is the status file with a `state` on each source (`ok`, `waiting`, `failing`, `overdue`, `stopped`, `off`) and `ageMs`; `running` is false once mycelium stopped or every source is overdue. `activity` (null without traces): `{ bySource: { <source>: { day, week, lastAt } }, recent }`, `day`/`week` being `{ created, commented, failed }` and `recent` the newest 25 filings `{ at, repo, source, action, issue, externalId, failed, traceId }`. `data.repos` lists the projects; each source carries its `project`.
  - `traces`: `{ status, path, message, files, malformed, total, errored, byIssue, progress, recent, flow }`. `recent` covers traces with a span in the last 24 hours: `{ sinceMs, runs, errored, costUsd, byNode: [{ node, n }] }`, `byNode` counting the last cambium node each reached (`null` for none), most common first. `status` is `ok`, `missing` or `unreadable`; `byIssue` maps `owner/name#n` to that issue's newest trace id, and `progress` maps it to where that run has got: `{ id, graph, node, outcome, costUsd, errors, end, trail }`, `trail` being the last 6 graph nodes it stepped through. `flow` is how work moved through each graph over the same window, from the `cambium.node`/`cambium.wait` spans: `{ sinceMs, graphs: { <graph>: { nodes: { <node>: { visits, errors, medianMs, lastAt } }, edges: [{ from, to, n }], moves: [{ from, to, at, issue, error }], total } }, at: { 'owner/name#n': { graph, node, at, outcome } } }`; `from: null` is an entry, `moves` keeps the newest 600, and `at` is each issue's newest step whenever it was.
  - `heartbeat`: `{ status, path, message, stale, ageMs, staleAfterMs, data }`. `status` is `ok`, `missing`, `unreadable` or `unknown-version`; anything but `ok` has `data: null` and a `message` the page shows. `stale` once the last tick finished more than 3 × `tickSeconds` ago. `data.engine` and `data.graphs` are cambium's, as its heartbeat carries them (`graphs` is `null` from a cambium that predates them).
  - `github`: `{ repos: [{ slug, ok, error, fetchedAt }], columns: { intake, waiting, task, running, human, promote }, prs, fetchedAt, cached, source, problem }`. `source` is `cambium`; `fetchedAt` the oldest time cambium read a repo; `problem` says why the queue view is missing or old (more than 3 ticks), else `null`. Each PR carries its check rollup (`checks`) and `tally` (`{ passed, failed, pending }` over check runs and statuses), `autoMerge`, `inMergeQueue` and `queue` (`{ position, state }`), `mergeState` (GitHub's `mergeStateStatus`), `additions`, `deletions`, `files` and `closes`.

- `GET /api/traces`: the same file fields plus `traces` (the newest 200 runs: `{ id, start, end, durationMs, spans, errors, root, services, repo, issue, graph, node, outcome, costUsd, trail }`, times in epoch ms).
- `GET /api/traces/<trace id>`: `{ summary, spans }`, spans in tree order with a `depth`; 404 for an unknown id.
- `GET /api/traces/<trace id>/sessions/<session id>`: that worker's session log, `{ status: 'ok', source, path, promptPath, sessionId, model, cwd, entries, malformed }` or `{ status: 'missing', message }`. `source` is `cambium` or `claude`; `entries` in order, each `{ kind, at }` plus: `prompt`/`user`/`thinking`/`text` a `text`, `tool` `{ id, name, input, result, error, doneAt }`, `result` `{ subtype, error, costUsd, turns, text }`; `sub` marks subagent work. Text is clipped (20 000 chars, tool input and output 4 000). 404 unless the trace has a `claude.session` span with that id.
- `GET /api/issue/<owner>/<name>/<n>`: `{ issue, fetchedAt, error }` for an issue in a watched repo, `issue` being `{ repo, number, title, url, state, author, body, createdAt, updatedAt, labels, status, comments, earlier }`: `status` is cambium's state comment, `comments` the newest 10 others (oldest first), `earlier` how many others are left to GitHub. From cambium's queue view: `fetchedAt` is when cambium read it, and `error` beside an `issue` says why that copy may be old (cambium's last read failed, or the file is stale). 404 for another repo or an issue the view does not hold.

- `GET /api/history?hours=24` (1 to 168): canopy's own record of the last day, for Status's history bars and merges without traces: `{ since, recordingSince, samples, ticks, events, asked, merged, workers }`. `samples` `[{ at, needsYou, working, ready, parked, release, readOk }]`, taken from the census when a figure changes and at least every 5 minutes; `ticks` `[{ at, n, ok, ms }]`, one per cambium tick; `events` `[{ at, level, message, repo?, issue? }]`, cambium's `warn` and `error` events plus canopy's own actions (`level: 'action'`, or `error` when one failed); `asked` `[{ at, key }]`, when canopy first saw each `owner/name#n` need you; `merged` `[{ at, key }]`, each issue in `promote` by its close; `workers` `[{ key, phase, from, to }]`, each worker's lifetime (`to: null` while it runs). `recordingSince` is the oldest record kept. canopy records while it serves, tab open or not (every 15 s), keeps 7 days in memory and in `~/.oakgreen/canopy/history.jsonl` (one JSON record per line, appended as they come, rewritten without expired records about once an hour, read back at start).
- `GET /api/session`: `{ token, login }`. `token` is made at each start and must come back on every action; `login` is your GitHub login, the `answerer` of your replies: forest.json's `canopy.login`, else `$GITHUB_USER`, else the first of cambium's `decide.answerers.github`, else `gh api user`, else `$USER` (null if none).
- `POST /api/action`: one inbox action, see [Actions](#actions). Body `{ repo, number, kind, text?, pr? }`; answers `{ ok: true, message, at }`, or `{ ok: false, error }` with 400 (a bad body or an unwatched repo), 403 (no or wrong `x-canopy-token`, a foreign `Origin` or `Host`), 405 (not POST), 413, 415 (not `application/json`), 501 (no graft to write with) or 502 (graft refused or failed, with its message).

Reads are `GET`/`HEAD`, and only for a loopback `Host` (or the `--host` given), so another site cannot read the page through DNS rebinding. Any other method gets 405, except `POST /api/action`.

## Actions

canopy reads freely and writes only through these five, each one `graft` call as the App, for an issue in a watched repo:

| `kind`    | What graft does                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `answer`  | Comments `text` (required) with cambium's answer marker naming you (`<!-- cambium:answer {"graph":"canopy","decideAt":"<now>","answerer":"<login>"} -->`), so the App's comment counts as your reply and cambium sends the issue back to triage. On a PR waiting for approval, a plain yes is an `approve`, and anything else goes to a worker.                                                                                                          |
| `done`    | The same, with `text` or `Done.`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `approve` | `graft pr merge <pr>`: the `pr` given, else the open agent PR that closes the issue. With no PR, an answer saying `Approved.` (or `text`). graft's merge policy still applies; a refusal comes back as the error. On an issue labelled `needs:approval`: `graft pr approve <pr> --as <login> --head <the commit the page showed>`, and cambium merges once CI is green; when cambium is not waiting on that approval, the merge (`--auto`) is tried too. |
| `requeue` | `graft issue label`: removes `q:human` and the issue's `why:*` labels, adds `q:task`.                                                                                                                                                                                                                                                                                                                                                                    |
| `close`   | `graft issue close --reason not_planned`, commenting `text` or a line saying it was closed from canopy.                                                                                                                                                                                                                                                                                                                                                  |

A write needs all of: a loopback `Host`, an `Origin` that is loopback or absent (`localhost`, `127.0.0.1`, `::1` or any `*.localhost` name, such as `canopy.localhost` behind `oakgreen proxy`), `content-type: application/json`, and the `x-canopy-token` header equal to the token from `/api/session`, which changes at every start. After an action succeeds, it goes into the history; the change shows from cambium's next tick.

## Contract with cambium and mycelium

canopy reads the heartbeat file as documented in cambium's README (shape `version: 1`) and, for traces, the collector's OTLP/JSON output with the span names and attributes listed there. From cambium it imports only the published entry points `@oakgreencc/cambium/labels`, `/layout`, `/marker` and `/queue-view`, so both place an issue in the same column and find the same files. A heartbeat with any other `version` is reported, not guessed at. mycelium is read the same way: its status file's documented `version: 2` shape is the contract, and canopy does not import mycelium.

Queues come from labels, as cambium writes them: an open issue with `running` is in **Running** (it also carries `q:task`), or in **Triage** when it carries `q:intake` (a triage worker has it); otherwise its `q:*` label places it. A `q:intake` issue triage parked carries `wait:deferred` or `wait:blocked` and goes to `waiting`, not `intake`: the Intake lane lists only issues awaiting triage, and a **Deferred / Blocked** group under it lists the parked ones with the defer reason and when it is due (from cambium's state comment), or the open GitHub `blockedBy` issues. An issue with an open `blockedBy` issue goes there from any queue, `q:human` included, and so does a submitted one, unless it is running: it waits for the blocker, not for you. A worker the heartbeat lists whose issue GitHub does not show as `running` is still shown, flagged. `why:*` and `priority:*` are shown on the item.

## Queue view

The queues and the reading pane's issues come from the queue view cambium writes every tick (`paths.queues`, default `~/.oakgreen/cambium/queues.json`; shape in cambium's README, [Queue view](../cambium/README.md#queue-view-queuesjson)), re-read on each `/api/state` and `/api/issue`. canopy makes no GitHub reads of its own: cambium already reads every repo each tick, so a second reader would only double the GraphQL load. The header says when cambium read the queues, and the reading pane when it read the issue on screen.

When the file is missing, unreadable or of another `version`, there is no board, and a **cambium's queue view** banner says why. When it is older than 3 × its `tickSeconds` (cambium is down), the last board is still shown and the banner says how old. A repo the file does not list has no board. An issue off the board (not in a queue column but Promote, nor stranded in cambium's snapshot) has no copy in the file, so its pane says to open it on GitHub.

## Tests

```sh
npm test
```

Heartbeat parsing (fresh, stale, missing, unreadable, unknown version), queue grouping, the Inbox's sorting, tag filters and groups, the Markdown renderer, reading cambium's queue view (queues and issues, missing, stale, another version), settings resolution, trace parsing (OTLP/JSON values, grouping, summaries, span tree order, rotated files, the budget, the read cache and reading only what the live file gained), the census and its verdict, the history (sampling, dedupe, the file, compaction), the actions (the endpoint's guards, what each sends to graft, the answer marker as cambium reads it, the login), the JSON endpoints and the HTML page, all against fixtures and a fake graft on an ephemeral loopback port; one test serves every tab and the reading pane through the CLI with a `graft` stub that fails `graft graphql`. Nothing touches the network or the real `graft`.

## License

AGPL-3.0-only
