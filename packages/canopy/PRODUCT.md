# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: a solo maintainer running cambium against their own repos. canopy sits in an open browser tab beside their work; they glance at it between tasks rather than sitting in it. Secondary, by virtue of npm publication: strangers who install the oakgreen stack and run canopy on their own machine with no other guidance than the page and its README.

## Product Purpose

canopy is the window onto an autonomous loop. cambium runs headless Claude workers off GitHub label queues; canopy shows, on one local page, whether that loop is alive and what it is doing. Three jobs carry equal weight, and none may be buried to serve another:

- **Health:** mode, last tick and its staleness, step results, workers against their caps and wall-clock limits.
- **What needs me:** `q:human` items and their `why:*` reasons, and issues stranded when their agent PR closed unmerged.
- **Flow:** work moving `q:intake` → `q:task` → `running` → `q:promote`, beside the open `agent/*` PRs and their checks.

Success is a glance that answers "is it healthy, does anything need me, is work moving" without reading.

## Positioning

The only view that joins cambium's local heartbeat file with the GitHub queue labels cambium writes. It holds no credentials (its five inbox actions are written through `graft`; it reads no GitHub itself), binds loopback only, and imports nothing of cambium's: the heartbeat's documented `version: 1` shape is the whole contract.

## Operating Context

- Started with `canopy`, served at `http://127.0.0.1:4317/`; the page polls `/api/state` every 5 s; the queues and issues come from cambium's queue view, never from GitHub directly.
- Heartbeat states the page must express: `ok`, `missing`, `unreadable`, `unknown-version`, and `stale` (last tick older than 3 × `tickSeconds`).
- cambium's per-repo reads can fail independently; a failed read keeps the last good board next to its error.
- Multiple repos may be watched at once (`--repo`, repeatable).
- Vocabulary is cambium's: queue labels `q:intake`, `q:task`, `running`, `q:human`, `q:promote`; annotations `why:*`, `priority:*`; branches `agent/*`.

## Capabilities and Constraints

- **Zero runtime dependencies, one self-contained page:** inline CSS and JS, no build step, no external requests (no web fonts, CDNs, or images fetched from elsewhere). Node ≥ 22.
- **Light and dark follow the OS** via `prefers-color-scheme`; no in-page theme toggle.
- **Public OSS:** published to npm as `@oakgreencc/canopy`, AGPL-3.0-only. The page must make sense to someone who has never seen cambium's internals.
- Reads are `GET`/`HEAD`, only for a loopback `Host`, to defeat DNS rebinding.
- **Decided: inbox actions.** canopy reads freely and writes only through five inbox actions: answer, done, approve, requeue and close, each one `graft` call as the App. They are a loopback `POST /api/action` that must carry a token canopy makes at each start (handed to the page by `/api/session`), a JSON body and a loopback (`*.localhost` included) or absent `Origin`. Anything beyond those five is still out of scope.

## Brand Commitments

Part of the oakgreen stack, whose packages carry tree names (graft, cambium, mycelium, canopy, canker, deadwood). The name `canopy` is fixed, and the tree ring is its mark, worn on the rail and taking the health colour in the favicon. canopy has its own visual world, the tracking board (`DESIGN.md` beside this file): a cool clinical ground, a teal shell, and an acuity scale that marks only urgency.

## Evidence on Hand

- Test fixtures for every heartbeat state and queue grouping in `test/`.
- No screenshots, users, testimonials, or adoption numbers exist; do not invent them.

## Product Principles

1. **Glanceable first.** The tab is seen in peripheral vision; state must read before text does.
2. **Truth over comfort.** Stale, missing, or failed data is shown plainly with its reason, never smoothed over or hidden behind a last-good value without saying so.
3. **Three jobs, equal footing.** The rail holds them: **Inbox** (what needs me, each item resolvable in place), **Status** (is work moving: the loop as a wall display) and **Debug** (when something went off the rails: Health, Live, Events, Graphs, Traces, Intake). The census line and the 24-hour timeline sit over all three, so each job stays glanceable from any view. Every number has one definition, shared by the whole page.
4. **Self-contained and local.** Nothing leaves the machine; nothing outside the page is required to render it.
5. **Speak cambium's language.** Labels and states use the stack's real terms so the page, the CLI, and GitHub agree.
