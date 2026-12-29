---
title: Manage services
description: Start, stop, restart, reload and update the stack's background services.
sidebar:
  order: 12
---

The services are launchd user agents (macOS): `otelcol`, `cambium`, `mycelium` and `canopy`. Each command takes service names; with none, it acts on all of them.

| To | Run |
| --- | --- |
| see what runs | `oakgreen services` |
| start (installing the agent the first time) | `oakgreen start [service…]` |
| stop, and keep it stopped across logins | `oakgreen stop [service…]` |
| get a new process on the same definition | `oakgreen restart [service…]` |
| pick up a changed plist (env, Node path) | `oakgreen reload [service…]` |
| update every tool and restart what runs | `oakgreen update` |
| only check for an update | `oakgreen update --check` |
| update automatically, checking every hour | `oakgreen start autoupdate` |
| stop updating automatically | `oakgreen stop autoupdate` |

Restarting cambium is safe mid-work: it finishes its current tick, and running workers are adopted by the new process.

## Finish an interrupted update

Run `oakgreen update` again. It resumes the config migration and the restarts that were left. `oakgreen doctor` lists them until they are done. With `autoupdate` on, the next hourly run does it.

## Update automatically

`autoupdate` is off until you start it. `oakgreen start` with no names leaves it off.

```sh
oakgreen start autoupdate
```

It checks the registry when it starts and then every hour. When a newer oakgreen or tool is out, or an earlier update did not finish, it runs a full `oakgreen update`. Otherwise it writes one line to its log.

## After editing the cambium config

Most keys apply on the next tick. `host`, `paths`, `logs` and `graft` need `oakgreen restart cambium`; the log says `restart cambium to apply` until you do.

## Pause scheduling

```sh
cambium drain     # finish what runs, start nothing new
cambium pause     # read and heartbeat only; no label moves, no starts
cambium resume
```

## Serve canopy on another port

1. In `~/.oakgreen/forest.json`, set the port in the `canopy` section:

   ```json
   { "canopy": { "port": 4400 } }
   ```

2. `oakgreen restart canopy`.

Any other canopy flag goes in the same section.

## Use a forest.json outside the default path

Set `OAKGREEN_FOREST_CONFIG_PATH` before the agents are written, so they carry it:

```sh
export OAKGREEN_FOREST_CONFIG_PATH=~/path/forest.json
cambium install --config "$OAKGREEN_FOREST_CONFIG_PATH"
oakgreen start
```

## Find the logs

| Service | Log |
| --- | --- |
| cambium | `~/.oakgreen/cambium/logs/cambium.log`, launchd errors in `~/.oakgreen/cambium/logs/cambium.launchd.err.log` |
| cambium workers | `~/.oakgreen/cambium/logs/<owner>__<name>/issue-<n>/` |
| mycelium | `~/.oakgreen/mycelium/logs/mycelium.log` |
| canopy | `~/.oakgreen/canopy/logs/canopy.log` |
| otelcol | `~/.oakgreen/cambium/logs/otelcol.log` |
| proxy | `~/.oakgreen/proxy/logs/proxy.log` |
| autoupdate | `~/.oakgreen/autoupdate/logs/autoupdate.log` |

Every command and flag: [oakgreen CLI](/reference/oakgreen-cli/).
