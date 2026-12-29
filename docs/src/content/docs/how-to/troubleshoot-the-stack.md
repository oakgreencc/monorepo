---
title: Troubleshoot the stack
description: Fixes for the failures people hit most often.
sidebar:
  order: 16
---

Start with `oakgreen doctor`. Each failing line names its fix.

## Setup and services

| Symptom | Fix |
| --- | --- |
| `oakgreen: <tool> not found` (exit 127) | `npm install -g oakgreen` brings every tool. |
| `graft doctor` fails on App credentials or installation | The App is not created or not installed on this repository. See [Set up graft on a repository](/how-to/set-up-graft-on-a-repository/). |
| `! labels on <repo>: …` from `oakgreen setup` | The App lacks Issues: write or is not installed there. Run `graft doctor`, then setup again. |
| `cambium status`: `skipped: no usable cambium config` | The config is missing or not valid JSON. Run `oakgreen setup`, or fix the file it names. |
| `cambium heartbeat`: `no heartbeat` right after start | The first tick has not finished. Wait 30 s. Still failing: read `~/.oakgreen/cambium/logs/cambium.launchd.err.log`. |
| A service exits naming `oakgreen config migrate`, or doctor fails `forest.json shape` | `forest.json` still lists repositories the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`). Run `oakgreen config migrate`, then `oakgreen start`. |
| `graft doctor`: `inherited session state in this worktree` | Claude Code desktop copied an old `.claude/` into the worktree. graft ignores it. Delete the paths it names. |
| `graft doctor`: `no .claude/skills in this worktree` | Add a `.claude/skills/` line to `.worktreeinclude` at the repository root. New worktrees then get the project skills. |
| `oakgreen start` skips cambium | No config at the default path. Run `cambium install --config <file>`, then `oakgreen start cambium`. |
| `oakgreen start` skips mycelium | No project in `~/.oakgreen/forest.json` has a `mycelium` subsection with a source. |
| `Bootstrap failed: 5: Input/output error` | Use `oakgreen reload <service>` instead of raw `launchctl`; it waits for the old process to exit. |
| `oakgreen services` shows nothing useful on Linux or Windows | Services are macOS only. graft, canker and deadwood still work. |

## Workers

| Symptom | Fix |
| --- | --- |
| Workers fail with `claude: command not found` | The agent captured `PATH` before Claude Code was installed. Run `cambium install`, then `oakgreen reload cambium`. |
| Every task fails and none go to `q:human` | The base branch is red; cambium waits for it to go green. Look for the issue labelled `red-base`. |
| A repository's tasks never start | Its base reads red because no `ci` check runs on it. Set `"requiredCheck": null`, or the real check name, in its project's `cambium` subsection. |
| `no worker starts: …` in `cambium status` | The host is over a [`starts` limit](/reference/cambium/configuration/#starts). Free the disk, memory or CPU it names, or change the limit. Starts resume on the next tick with room. |
| Jobs keep waiting for a device slot in `cambium status` | The host is at [`devices.perHost`](/reference/cambium/configuration/#devices). Devices marked `not owned by a job` count too, and cambium does not shut them down: shut down the ones you no longer need, or raise the limit. |
| A task is requeued as `spawn-failed` | The worktree's install, hydrate or prepare step failed. The stderr tail is in the issue's state comment and the worker's `err.log`. |
| `q:intake` issues are never triaged | Triage needs `phases.dispatch.cap` above 0. |
| `GraphQL budget spent; reads paused until …` in the heartbeat | The App installation's hourly GraphQL budget ran low, so cambium stops reading that repository until the reset. Workers keep running. |
| `GitHub server errors (N in a row); reads paused until …` in the heartbeat | GitHub answered that repository's reads with a 5xx, or the connection dropped. cambium skips the repository for one tick after the first error, then two, four and so on, up to about 10 minutes. The first read that works ends the pause. Nothing to fix unless it lasts: check [githubstatus.com](https://www.githubstatus.com). |

## Tracing

| Symptom | Fix |
| --- | --- |
| `curl …:4318/v1/traces` is refused | otelcol is not running. Check `oakgreen services otelcol` and `~/.oakgreen/cambium/logs/otelcol.log`; often `otelcol-contrib` is not in `/opt/homebrew/bin` or `/usr/local/bin`. |
| No traces in canopy | `forest.json` has no `telemetry.endpoint`, or cambium has not restarted since it was added. See [Set up tracing](/how-to/set-up-tracing/). |

## graft refusals

Every refusal happens before anything reaches GitHub and ends with the next command to run. What each one means: [graft refusals](/reference/graft/refusals/).
