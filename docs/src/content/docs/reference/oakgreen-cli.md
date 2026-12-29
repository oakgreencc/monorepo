---
title: oakgreen CLI
description: Commands, machine layout, services, doctor checks and setup steps of the oakgreen umbrella CLI.
sidebar:
  order: 1
---

`oakgreen` checks a machine and repository, creates what is missing, runs the stack's services, and runs any of the stack's tools. Package: `oakgreen` on npm. Node ≥ 22.13. No third-party dependencies; GitHub access goes through [`graft api`](/reference/graft/cli/).

## Commands

| Command | Behaviour |
| --- | --- |
| `oakgreen <tool> [args...]` | Runs `graft`, `canker`, `deadwood`, `cambium`, `mycelium` or `canopy`. Stdio inherited, the tool's exit code returned. |
| `oakgreen doctor [--json] [--repo o/n] [--config <file>]` | The [doctor checks](#doctor-checks): `✓`/`✗` with a fix per failing line. Exit 1 if a required check fails. `--json` prints `{ ok, checks }`. |
| `oakgreen setup [--dry-run] [--repo o/n] [--config <file>]` | Idempotent bootstrap ([setup steps](#setup-steps)). `--dry-run` prints the plan and writes nothing. |
| `oakgreen services [--json] [service...]` | Each service's launchd agent: installed, loaded, running, pid. |
| `oakgreen start [service...]` | Installs the agent if missing, enables it, starts it. Default: every service except `autoupdate`. |
| `oakgreen stop [service...]` | Disables and unloads each, in reverse order. Stays stopped across logins until `start`. |
| `oakgreen restart [service...]` | A new process for each, on the same agent definition. Default: every installed service. |
| `oakgreen reload [service...]` | Re-reads each agent's plist (environment, program), then starts it. |
| `oakgreen config migrate [--dry-run]` | Moves this machine's old per-service files into `~/.oakgreen` and gives `forest.json` its current shape ([migration](#migration)). `--dry-run` prints the plan and the resulting `forest.json`, and changes nothing. |
| `oakgreen update [--check]` | Installs the latest oakgreen and its tools, runs its `oakgreen config migrate`, restarts running services, then runs `oakgreen doctor`. `--check` only reports. |
| `oakgreen update --auto` | The same, except when nothing is newer or [pending](#update): one timestamped line, no version list, no doctor. The `autoupdate` service runs this. Not with `--check`. |

`--config` is `forest.json`, the stack's config file. Default: `$OAKGREEN_FOREST_CONFIG_PATH`, then `~/.oakgreen/forest.json`.

## Machine layout

| Path | Holds |
| --- | --- |
| `~/.oakgreen/forest.json` | Config: a `projects` map with one entry per repository, then one section per service (`cambium`, `mycelium`, `canopy`, `graft`, `proxy`) for machine-wide settings and defaults, and `telemetry` for where traces go. No secrets. |
| `~/.oakgreen/env` | Secrets, `KEY=value`, mode 600. |
| `~/.oakgreen/<service>/` | The service's state, e.g. `cambium/cambium.db`, `cambium/otel/traces.jsonl`, `mycelium/status.json`. |
| `~/.oakgreen/<service>/logs/` | The service's logs. |
| `~/.oakgreen/graft/apps/<slug>/` | graft's App keys, mode 600. |

- `$OAKGREEN_FOREST_CONFIG_PATH` names another `forest.json` for every service.
- Precedence in every service: flag, then environment variable, then `forest.json`, then default.
- cambium re-reads `forest.json` every tick. canopy, mycelium and the proxy read it at start.
- A service that finds its pre-forest files and no section of its own, or a `forest.json` that still lists repositories the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`), exits non-zero, naming `oakgreen config migrate`.

```json
{
  "projects": {
    "owner/name": {
      "path": "~/src/name",
      "baseBranch": "main",
      "app": "you-agents",
      "cambium": { "merge": "green" },
      "mycelium": { "discordChannels": ["123"], "ascKeyP8": { "env": "NAME_ASC_KEY_P8" } },
      "canopy": { "hidden": false }
    }
  },
  "cambium": { "phases": { "task": { "cap": 2 } } },
  "mycelium": { "discordGuild": "456" },
  "canopy": { "port": 4317 },
  "graft": { "defaultApp": "you-agents", "owners": { "you": "you-agents" } },
  "proxy": { "routes": { "grafana": 3000 } },
  "telemetry": { "endpoint": "http://127.0.0.1:4318", "timeoutMs": 2000, "claudeCode": true }
}
```

### Projects

Each `projects` entry is one repository, keyed by `owner/name`.

| Key | Meaning |
| --- | --- |
| `path` | The local clone. cambium needs it; canopy uses it for session commands. |
| `baseBranch` | The branch work lands on. |
| `app` | The GitHub App that acts for the repository: for graft, over `graft.owners` and `graft.defaultApp`; for cambium, over `cambium.graft.app` and `cambium.worker.graftApp`. |
| `cambium` | Per-repository cambium settings: [cambium configuration](/reference/cambium/configuration/#projects). |
| `mycelium` | Where the repository's intake comes from: [mycelium settings](/reference/mycelium/#settings). |
| `canopy` | `{ "hidden": true }` leaves the repository off the page. |
| `graft` | `{ "agentMerges": false }`: agents never merge here. See [graft configuration](/reference/graft/configuration/#agents-that-never-merge). |

cambium acts on projects with a `path` or a `cambium` subsection, mycelium on those with a `mycelium` subsection, canopy on every one not hidden. A per-project secret is never written in `forest.json`: the project names its key in `~/.oakgreen/env` (`{ "env": "KEY" }`). Any other key in an entry is refused.

### Migration

`oakgreen config migrate` moves these:

| Old | New |
| --- | --- |
| `~/.cambium/config.json` | `forest.json` `cambium`; `paths` under `~/.cambium` follow the state |
| `~/.cambium/*` | `~/.oakgreen/cambium/*` |
| `~/.mycelium/env` | settings to `forest.json` `mycelium`; credentials and anything else to `~/.oakgreen/env` |
| `~/.mycelium/*`, `$XDG_STATE_HOME/mycelium/*` | `~/.oakgreen/mycelium/*` |
| flags in canopy's agent | `forest.json` `canopy` |
| `~/.canopy/*` | `~/.oakgreen/canopy/*` |
| `~/.config/graft/config.json` | `forest.json` `graft` |
| `~/.config/graft/*` | `~/.oakgreen/graft/*` |
| `~/.oakgreen/proxy.json` | `forest.json` `proxy` |
| `~/.oakgreen/logs/*` | `~/.oakgreen/proxy/logs/*` |

- Files move by rename; their contents do not change.
- The otelcol config and agent are rewritten to the new paths. Other agents naming an old path are removed; `oakgreen start` writes them again.
- Then `forest.json` takes its current shape. Each `cambium.repos` entry becomes a project (`path`, `baseBranch`, `app`, and the rest as its `cambium` subsection). `mycelium.repo` names the project that gets mycelium's source settings (channels, app ids, packages, device-log pool); machine-wide settings stay. Each `canopy.repos` entry becomes a project, and every project it did not list gets `"canopy": { "hidden": true }`. `graft.owners` and `graft.defaultApp` stay.
- A mycelium path setting under `~/.mycelium` or `$XDG_STATE_HOME/mycelium` is rewritten to `~/.oakgreen/mycelium`, also in a section an earlier migration wrote.
- Reshaping `forest.json` moves no file, so running services do not stop it.
- A second run changes nothing.
- Exit 1, nothing changed: `forest.json` already has a section it would fold, a destination exists, launchd has a service loaded whose files would move, or a setting cannot be placed (mycelium sources with no `repo`, a project key set twice with different values). The message names it.

### Tool resolution

A tool runs from its installed package's `bin`, resolved from oakgreen's own `node_modules`, with the current Node. If the package is not installed, the bare name is looked up on `PATH`. A tool found in neither exits 127 with the install command.

## Services

launchd user agents, macOS only. Handled in this order:

| Service | Agent label | Runs | Agent written by |
| --- | --- | --- | --- |
| `otelcol` | `com.oakgreencc.otelcol` | Local OpenTelemetry collector | Copied by hand from cambium's `otel/` |
| `cambium` | `com.oakgreencc.cambium` | The scheduler daemon | `cambium install` |
| `mycelium` | `com.oakgreencc.mycelium` | `mycelium run` | `mycelium install` |
| `canopy` | `com.oakgreencc.canopy` | Status page, `http://127.0.0.1:4317/` | `canopy install` |
| `proxy` | `com.oakgreencc.proxy` | `http://<name>.localhost/` on :80 | `oakgreen proxy install` |
| `autoupdate` | `com.oakgreencc.autoupdate` | `oakgreen update --auto` at load, then every 3600 s. Opt-in. | `oakgreen start autoupdate` |

| Command | launchd behaviour |
| --- | --- |
| `start` | Leaves a running service alone. Writes a missing agent through its tool; with no names, a service whose tool refuses (no cambium config, no mycelium source) is skipped with the reason. Then `launchctl enable` and `bootstrap`, or `kickstart` when loaded but idle. |
| `stop` | `launchctl disable`, then `bootout`, waiting for the process to exit. |
| `restart` | `launchctl kill TERM`, then waits for KeepAlive to start a new pid. An installed agent that is not loaded is loaded. cambium finishes its current tick first; its workers keep running and are re-adopted. |
| `reload` | `launchctl bootout`, waits until launchd has released the old process, then `bootstrap` (retried a few times). |

- With no names, every service is handled and an uninstalled one is skipped. A named service that is not installed fails.
- Each command waits up to 3 minutes per process. Exit 1 if any did not come up.
- canopy's agent carries no flags; canopy reads the `canopy` section of `forest.json`.
- `autoupdate` is a periodic job, not a daemon: it counts as up while loaded, with no process between runs. With no names, `start` skips it until it is installed. `restart`, and the restarts in `oakgreen update`, leave it alone; each run is a new process on the installed version.

## Update

- Updates only a global npm install (`<prefix>/lib/node_modules/oakgreen`), into the same prefix. A source checkout or `npm link` is refused with a hint.
- npm: the one next to the running Node, else `npm` on `PATH`. Version: the registry's `latest` dist-tag.
- A tool also installed on its own (`<prefix>/lib/node_modules/@oakgreencc/<tool>`) is upgraded to the version the latest oakgreen depends on, when older. A newer one is left alone. This copy is the one on `PATH` and in the cambium agent.
- `oakgreen update` runs one `npm install --global --prefix <prefix>` with `oakgreen@<latest>` (if newer) and each such `@oakgreencc/<tool>@<version>`, then runs the installed `oakgreen config migrate` so `forest.json` is in the shape the new version reads, then restarts each running service (macOS). A stopped service stays stopped. A migrate that does not finish is reported; the update carries on. Exit 1 if the install or a restart fails.
- An interrupted update resumes on the next `oakgreen update`, with or without `--auto`, even when every version is current. It runs the migrate if that did not succeed, and restarts the services still to do. One stopped in the meantime stays stopped. `--check` leaves pending work alone.
- Pending work is kept in `~/.oakgreen/update/pending.json`, written before the install. Each part is cleared once it succeeds. `oakgreen doctor` reports what is left.
- When oakgreen is current but a standalone tool is behind, only the tool is installed. `--check` lists both.
- Before installing, each exact version the install needs (oakgreen and the tool versions it pins) is looked up on the registry. If one is not served yet, which happens for a few minutes after a release, it looks again after 10, 20, 30, 60, 60 and 60 seconds. Still missing after that: exit 1, nothing installed.
- npm runs with `--prefer-online`. An npm `ETARGET` or `E404` is retried on the same schedule. Other npm errors are not retried.
- Every run except `--check` ends with `oakgreen doctor` from the installed oakgreen, so an update shows the new version's checks. It also runs when oakgreen is up to date. It does not run when the install failed or did not start. A failing doctor check does not change the exit code.
- Every run lists versions: oakgreen (also the proxy service), then graft, canker, deadwood, cambium, mycelium and canopy, each from its standalone copy if there is one, else the one bundled with oakgreen. After an install these are the new versions. otelcol is not listed.

## Doctor checks

| Check | Passes when | Required |
| --- | --- | --- |
| `node` | `process.versions.node` satisfies oakgreen's `engines.node` | yes |
| `pending update` | shown only when an `oakgreen update` did not finish: names the migrate and the services still to restart; fix: `oakgreen update` | yes |
| `graft doctor` | `graft doctor` exits 0 (its last line is shown) | yes |
| `claude on PATH` | a `claude` executable is on `PATH` | yes |
| `forest.json` | the file exists, is a JSON object, and its `cambium` section and `projects` map are valid | yes |
| `env file` | `~/.oakgreen/env` is mode 600, or absent | yes |
| `old paths` | no pre-forest file is left; fix: `oakgreen config migrate` | yes |
| `forest.json shape` | `forest.json` has no `cambium.repos`, `mycelium.repo` or `canopy.repos`; fix: `oakgreen config migrate` | yes |
| `cambium config` | `forest.json` has a `cambium` section | yes |
| `cambium status` | `cambium status --json --config <file>` exits 0 and reports a heartbeat. Not run without a config. | yes |
| `cambium heartbeat` | the heartbeat's `tick.finishedAt` is within 3 × `daemon.tickSeconds` | yes |
| `cambium devices` | [`devices`](/reference/cambium/configuration/#devices) is set, to no more than this machine can take. Passes with neither Xcode nor an Android SDK. | no |
| `cambium task cap` | `phases.task.cap` is set, to no more than this machine can take beside those devices | no |
| `cambium starts and gc` | `starts` and `gc.minFreeDiskGb`, defaults included, suit this machine | no |
| `queue labels <repo>` | every [queue label](/reference/cambium/labels-and-state/) exists on the repository | yes |
| `mycelium <project> <source>` | per project with a `mycelium` subsection, per enabled source: every setting it needs. With no such project, `mycelium <source>` fails for a source the machine-wide settings enable. | yes |
| `canker config` | `canker.json` or a `"canker"` key in `package.json` at the git root | no |
| `deadwood config` | `deadwood.json` or a `"deadwood"` key in `package.json` at the git root | no |
| `label guide` | `docs/agents/triage-labels.md` at the git root names `q:intake` | no |

Repositories checked: `--repo`, else every entry of `forest.json`'s `projects`.

Heartbeat file: `paths.heartbeat`, else `<paths.home>/state.json`, else `~/.oakgreen/cambium/state.json`.

Queue labels checked: `q:intake q:task q:human q:promote running why:budget why:reject why:approve why:triage why:rescue ask:decide ask:verify ask:chore ask:approve ask:session wait:deferred wait:blocked needs:approval red-base rescue stall watch`.

### Host limits

The checks `cambium devices`, `cambium task cap` and `cambium starts and gc` compare `forest.json` with numbers worked out for the machine. They only suggest. The `fix` has the lines to paste into the `cambium` section, and `forest.json` is never changed.

| Counted | As |
| --- | --- |
| The rest of the machine | 8 GB, or half the memory if that is less, plus swap in use while no device is booted |
| One job | 3 GB and 4 CPUs |
| One booted simulator or emulator, with the job that drives it | 6 GB, or what the booted ones measure if that is more |
| Kept free | `starts.minFreeMemoryPercent`, at least 10% |

- With no simulator booted, the output says its cost is an estimate. Doctor never boots one.
- A value is too high when even a quiet machine could not take it. A value below the suggestion passes.
- When a reading fails, the lowest numbers are suggested.
- A 32 GB machine with 12 CPUs gets 2 simulators per host, 1 per job and a task cap of 2.
- With `--json`, each of these checks has `data`: the readings (`machine`), a simulator's cost (`deviceCost`) and the `limits` with their `suggested` values.

## Setup steps

`oakgreen setup` runs these in order. A second run creates nothing.

1. **`forest.json`**: a `cambium` section if there is none, and a `projects` entry for the repository (`--repo`, else the `origin` remote) if it has none, its `path` the current git root. With no repository, none is guessed; setup asks for one. Other sections and entries are kept. An existing `cambium` section is never touched, nor is a `forest.json` that does not parse, has an invalid `cambium` section or `projects` entry, or still has the old shape (run `oakgreen config migrate` first). Also creates an empty `~/.oakgreen/env`, mode 600, if absent.
2. **Queue labels**: each missing one, on each configured repository, through `graft api POST /repos/<repo>/labels`.
3. **Label guide**, when run from a clone of a configured repository: writes `docs/agents/triage-labels.md` if absent, and adds a `### Triage labels` pointer under `## Agent skills` in `CLAUDE.md` (else `AGENTS.md`), once. An existing guide is never rewritten; one that does not name `q:intake` is reported.
4. **Human steps**, printed: create and install the GitHub Apps (`graft setup app`), name the App in `forest.json` (each project's `app`, or `cambium.graft.app`, `cambium.graft.botLogin` and `cambium.worker.graftApp` for every repository), start the services, optionally set up mycelium (a project's `mycelium` subsection, credentials in `~/.oakgreen/env`).
