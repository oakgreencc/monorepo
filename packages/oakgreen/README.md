# oakgreen

One command for the stack: `oakgreen doctor` checks a machine and repository, `oakgreen setup` creates what is missing, `oakgreen start`/`stop`/`restart`/`reload` run its services, and `oakgreen <tool>` runs any of the stack's tools.

Zero third-party dependencies, Node ≥ 22.13 (cambium needs `node:sqlite`). GitHub access goes through [`graft api`](../graft).

## Usage

```sh
npm install -g oakgreen
oakgreen setup --repo owner/name    # labels, label guide, cambium config skeleton, then the human steps
oakgreen doctor                     # one checklist, exit 1 if a required check fails
oakgreen graft status               # any tool, args passed through
oakgreen start                       # install (first time) and start every service that is configured
oakgreen services                    # are otelcol, cambium, mycelium, canopy and proxy running?
oakgreen restart                     # new processes, e.g. after npm updates
oakgreen stop mycelium               # stopped until the next start, across logins too
oakgreen update                      # latest oakgreen and its tools, then restart what runs
oakgreen start autoupdate            # opt in: every hour, oakgreen update when a newer version exists
```

| Command                                                     | What                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `oakgreen <tool> [args...]`                                 | Run `graft`, `canker`, `deadwood`, `cambium`, `mycelium` or `canopy`; stdio inherited, its exit code returned.                 |
| `oakgreen doctor [--json] [--repo o/n] [--config <file>]`   | The checklist below, `✓`/`✗` with a fix per failing line; `--json` prints `{ ok, checks }`.                                    |
| `oakgreen setup [--dry-run] [--repo o/n] [--config <file>]` | Idempotent bootstrap; `--dry-run` prints what it would do and writes nothing.                                                  |
| `oakgreen services [--json] [service...]`                   | The stack's launchd agents: installed, loaded, running, pid. See [Services](#services).                                        |
| `oakgreen start [service...]`                               | Install the agent if missing (its tool's `install`), enable it, start it. Default: every service but `autoupdate`.             |
| `oakgreen stop [service...]`                                | Disable and unload each, in reverse order; it stays stopped across logins until `start`.                                       |
| `oakgreen restart [service...]`                             | A new process for each (all installed ones by default), on the same agent definition.                                          |
| `oakgreen reload [service...]`                              | Re-read each agent's plist too (its env, its program), then start it.                                                          |
| `oakgreen update [--check]`                                 | Install the latest oakgreen and its tools, restart running services, run doctor. See [Update](#update).                        |
| `oakgreen update --auto`                                    | The same, but one line and no doctor when nothing is newer or pending. The `autoupdate` service runs it hourly.                |
| `oakgreen config migrate [--dry-run]`                       | Move old per-service files into `~/.oakgreen`; give `forest.json` its `projects` shape. See [Machine layout](#machine-layout). |
| `oakgreen proxy [--port n]`                                 | Serve `http://<name>.localhost/` for the stack's web UIs. See [Proxy](#proxy).                                                 |
| `oakgreen proxy install [--port n] [--dry-run]`             | Write the proxy's launchd agent (`oakgreen start` does this the first time).                                                   |

A tool runs from its installed package's `bin` (resolved from `oakgreen`'s own `node_modules`) with the current Node; if the package is not installed, the bare name is looked up on `PATH`. A tool found in neither exits 127 with the install command.

`--config` is `forest.json`, the stack's config file; the default is `$OAKGREEN_FOREST_CONFIG_PATH`, then `~/.oakgreen/forest.json`.

## Machine layout

Everything the stack keeps on a machine lives under `~/.oakgreen`:

| Path                 | Holds                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `forest.json`        | Config: a `projects` map (one entry per repo), one section per service, and `telemetry`. No secrets.  |
| `env`                | Secrets, `KEY=value` lines, mode 0600: mycelium's credentials, `OTEL_*` headers and the like.         |
| `<service>/`         | That service's state, e.g. `cambium/cambium.db`, `cambium/otel/traces.jsonl`, `mycelium/status.json`. |
| `<service>/logs/`    | Its logs.                                                                                             |
| `graft/apps/<slug>/` | graft's App keys (0600, directory 0700).                                                              |

`$OAKGREEN_FOREST_CONFIG_PATH` points every service at another `forest.json`. In every service a flag beats an environment variable, which beats `forest.json`, which beats the default. cambium re-reads `forest.json` every tick; canopy, mycelium and the proxy read it at start (`oakgreen restart <service>`).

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
  "cambium": { "engine": "graph", "tickSeconds": 30 },
  "mycelium": { "discordGuild": "789", "backfillHours": 24 },
  "canopy": { "port": 4317 },
  "graft": { "defaultApp": "you-agents", "owners": { "you": "you-agents" } },
  "proxy": { "routes": { "grafana": 3000 } },
  "telemetry": { "endpoint": "http://127.0.0.1:4318", "timeoutMs": 2000, "claudeCode": true }
}
```

`telemetry` is shared: `endpoint` is the OTLP/HTTP collector cambium and mycelium send spans to (none: tracing off), `timeoutMs` the export timeout, `claudeCode` whether cambium's workers send Claude Code's own spans too. An `OTEL_*` environment variable wins over it. graft's `forest.mjs` reads it (`telemetryOf`, `withTelemetryEnv`, `claudeCodeEnv`).

- **`projects`**, keyed by `owner/name`: each repo's shared facts (`path`, its local clone; `baseBranch`; `app`, the GitHub App that acts for it) and one subsection per service. cambium, canopy, graft and mycelium all read `path`, `baseBranch` and `app` from here; no service section repeats a slug.
- A project with no `<service>` subsection is still in scope for a service that needs nothing per project (canopy shows it; cambium works it when it has a `path`). mycelium serves only the projects with a `mycelium` subsection.
- **Service sections** hold machine-wide settings and the defaults a project subsection overrides.
- **Secrets** stay in `env`. A project names its own key: `"ascKeyP8": { "env": "NAME_ASC_KEY_P8" }`. With none named, the machine-wide key (`MYCELIUM_ASC_KEY_P8`) is used. A named key that is not set is an error naming the project and the key; a literal credential in `forest.json` is refused.
- The schema (types, validation, `projectsFor(service)`) has one home, `@oakgreencc/graft/forest`, which cambium, canopy, mycelium and oakgreen import.

Before this layout each service kept its own files (`~/.cambium/config.json` and state, `~/.mycelium/env` and state, `~/.canopy`, `~/.config/graft`, `~/.oakgreen/proxy.json`, `$XDG_STATE_HOME/mycelium`). No service reads them; one that finds them and no section of its own in `forest.json` exits non-zero naming `oakgreen config migrate`. Likewise every service refuses a `forest.json` that still lists repos the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`), naming the same command.

`oakgreen config migrate` moves a machine over:

- Folds each old config file into its `forest.json` section (cambium's `paths` under `~/.cambium` follow the state; canopy's sections come from the flags in its old agent). From `~/.mycelium/env`, settings go to `forest.json` and everything else (credentials, `OTEL_*`) to `env`.
- Moves state and logs, by rename, into `~/.oakgreen/<service>/`; graft's App keys end 0600 in directories 0700.
- Rewrites the otelcol config and agent to the new paths, and removes the other agents that name an old path, for `oakgreen start` to write afresh.
- Reshapes `forest.json` into the `projects` map: each cambium `repos[]` entry becomes `projects[slug]` (`path`, `baseBranch`, `app`, the rest its `cambium` subsection); mycelium's `repo` and its source settings (`discordChannels`, `ascAppId`, `playPackage`, …) move to `projects[repo].mycelium`, its machine-wide settings stay; each of canopy's `repos` becomes a project, and a project it did not list gets `canopy: { "hidden": true }`. graft's `owners` and `defaultApp` stay as they are.
- Rewrites a mycelium path setting (`state`, `status`, `brokerDb`, a project's `playKeyPath`) under `~/.mycelium` or `$XDG_STATE_HOME/mycelium` to `~/.oakgreen/mycelium`, also in a section migrated before.
- Changes nothing, exit 1, when forest.json already has a section it would fold, a destination exists, a project key it would set already holds another value, mycelium sources name no repo to move to, or launchd has a service loaded whose files would move (`oakgreen stop <service>` first). Reshaping `forest.json` alone moves no file, so it runs with the services up.
- `--dry-run` prints the plan, then the `forest.json` it would write, and changes nothing.
- Running it again changes nothing. `oakgreen update` runs the installed version's `oakgreen config migrate` after installing, before it restarts the services.

## Services

The long-running parts of the stack are launchd user agents (macOS only for now), handled in this order:

| Service      | Agent                       | What                                                                                 |
| ------------ | --------------------------- | ------------------------------------------------------------------------------------ |
| `otelcol`    | `com.oakgreencc.otelcol`    | The local OpenTelemetry collector (cambium's `otel/`), whose trace file canopy reads |
| `cambium`    | `com.oakgreencc.cambium`    | The scheduler daemon (`cambium install` writes the agent)                            |
| `mycelium`   | `com.oakgreencc.mycelium`   | The intake connectors, `mycelium run` (`mycelium install` writes the agent)          |
| `canopy`     | `com.oakgreencc.canopy`     | The status page on `http://127.0.0.1:4317/` (`canopy install` writes the agent)      |
| `proxy`      | `com.oakgreencc.proxy`      | `http://<name>.localhost/` on :80, see [Proxy](#proxy) (`oakgreen proxy install`)    |
| `autoupdate` | `com.oakgreencc.autoupdate` | Opt-in: `oakgreen update --auto` at load and every hour, see [Update](#update)       |

- **`start`** leaves a running service alone. A missing agent is written by its tool (`cambium install`, `mycelium install`, `canopy install`; otelcol has none, see cambium's [Tracing](../cambium/README.md#tracing)); with no names, one its tool refuses (no cambium config, no mycelium source) is skipped with the reason. Then `launchctl enable` and `bootstrap`, or `kickstart` when it is loaded but idle.
- **`stop`** is `launchctl disable` then `bootout`, waiting for the process to exit. Disabled, launchd will not start it at login; `start`, `restart` and `reload` all enable it again.
- **`restart`** sends SIGTERM (`launchctl kill TERM`) and waits for KeepAlive to bring up a new pid. cambium finishes its current tick first; its workers keep running and are re-adopted. Use it after `npm i -g` of a new version (or let `cambium update` do both, see cambium's [Self-update](../cambium/README.md#self-update)). An installed agent that is not loaded is loaded.
- **canopy** reads its settings (a port, the paths) from the `canopy` section of `forest.json`, and its repos from the `projects` map; its agent carries none. After editing them, `oakgreen restart canopy`.
- **`reload`** is for a changed plist (an added `OTEL_*` variable, a new Node path): `launchctl bootout`, then it **waits until launchd has let go of the old process** before `launchctl bootstrap` (retried a few times). Bootstrapping while cambium is still finishing a tick is what fails with `Bootstrap failed: 5: Input/output error`.
- With no names, every service is handled and one that is not installed is skipped; a named one that is not installed fails. Each waits up to 3 minutes for its process; exit 1 if any did not come up.
- canopy is not a service here: it runs in the foreground (`canopy`, or `pnpm start` in the monorepo).

## Proxy

`oakgreen proxy` is a reverse proxy on port 80 that gives each web UI a name instead of a port:

| URL                        | Goes to           |
| -------------------------- | ----------------- |
| `http://canopy.localhost/` | `127.0.0.1:4317`  |
| `http://jaeger.localhost/` | `127.0.0.1:16686` |
| `http://localhost/`        | a list of routes  |

- **No DNS setup.** `*.localhost` is reserved for loopback (RFC 6761) and browsers resolve it themselves, so there is no `/etc/hosts` entry or sudo; browsers also treat it as a secure context. (`.local` is mDNS's, `.lan` is unreserved and answered by routers.) Safari may need a hosts entry.
- **More routes** go in the `proxy` section of `forest.json`, merged over the defaults; `null` removes one. Restart the proxy after editing (`oakgreen restart proxy`).

  ```json
  { "proxy": { "routes": { "grafana": 3000, "jaeger": null } } }
  ```

- **Loopback only.** macOS lets an unprivileged process bind a port below 1024 only on the wildcard address, so it listens on `::` (IPv4 and IPv6) and destroys every connection that does not come from loopback before reading it. A request is answered only when its `Host` is `localhost` or `<name>.localhost`, so a page elsewhere cannot reach it through DNS rebinding.
- **Upstreams** see `Host: 127.0.0.1:<port>` (canopy refuses other Hosts) and `X-Forwarded-Host: <name>.localhost`. WebSocket and other `Upgrade` requests are passed through.
- A route whose service is down answers 502 naming the port; an unknown name, 404. Port 80 already taken: the proxy exits 1 saying so (`--port 8080` serves `http://canopy.localhost:8080/` instead; `oakgreen proxy install --port 8080` to keep it).
- Logs: `~/.oakgreen/proxy/logs/proxy.log`.

## Update

oakgreen depends on every tool, so updating it updates the stack. It updates itself only when it is a **global npm install** (`<prefix>/lib/node_modules/oakgreen`), into that same prefix, so `PATH` and the launchd agents' paths stay valid; a source checkout or `npm link` is refused with a hint. npm is the one next to the running Node, else `npm` on `PATH`; the version is the registry's `latest` dist-tag.

- **`oakgreen update --check`** only reports: up to date, or `a → b available`.
- **`oakgreen update`** runs `npm install --global --prefix <prefix> oakgreen@<latest>`, then the installed `oakgreen config migrate` (so `forest.json` has the shape the new services read; a migrate that does not finish is reported, and the update goes on), then (macOS) restarts each service that is running, as `oakgreen restart` does; a stopped one stays stopped. Exit 1 if the install or a restart fails.
- An interrupted update resumes on the next `oakgreen update` (also `--auto`), even when every version is current: the migrate if it did not succeed, and the restarts still to do. The work is saved in `~/.oakgreen/update/pending.json` before the install and each part cleared once it succeeds; a service stopped in the meantime stays stopped, `--check` leaves it alone, and `oakgreen doctor` reports what is left.
- If the registry does not serve a version the install needs yet (a release can take a few minutes to reach it), `oakgreen update` waits and looks again for about four minutes, then gives up with nothing installed. npm runs with `--prefer-online`; an npm `ETARGET` is retried the same way.
- Every `oakgreen update` (not `--check`) ends with the installed oakgreen's `oakgreen doctor`, so you see config the new version wants changed. Its result does not change the exit code.
- Every run lists versions (`versions:`): oakgreen (also the proxy service), then graft, canker, deadwood, cambium, mycelium and canopy, each from its standalone global copy if there is one, else the copy bundled with oakgreen. After an install these are the new versions. otelcol is not an oakgreen package and is not listed.
- **Self-update** is off by default. `oakgreen start autoupdate` writes and loads `com.oakgreencc.autoupdate`, a launchd job (`StartInterval` 3600, no KeepAlive) that runs `oakgreen update --auto` at load and then hourly; `oakgreen stop autoupdate` turns it off. `--auto` prints one timestamped line when nothing is newer or pending (no version list, no doctor), and otherwise is a full `oakgreen update`. Each run is a new process on the installed code, so `restart` and the restarts inside `oakgreen update` skip it. `oakgreen start` with no names never installs it. Log: `~/.oakgreen/autoupdate/logs/autoupdate.log`.
- cambium's own `cambium update` / `update.auto` cover a separately installed `@oakgreencc/cambium`.
- Each release of oakgreen pins every tool to an exact version, so an update installs one tested set.

## Doctor

| Check                      | Passes when                                                                                                                                                                                                                                 | Required |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `node`                     | `process.versions.node` satisfies this package's `engines.node`                                                                                                                                                                             | yes      |
| `pending update`           | shown only when an `oakgreen update` did not finish: names the migrate and the services still to restart; fix: `oakgreen update`                                                                                                            | yes      |
| `graft doctor`             | `graft doctor` exits 0 (its last line is shown)                                                                                                                                                                                             | yes      |
| `claude on PATH`           | a `claude` executable is on `PATH`                                                                                                                                                                                                          | yes      |
| `forest.json`              | `forest.json` exists and is a JSON object                                                                                                                                                                                                   | yes      |
| `env file`                 | `~/.oakgreen/env` is mode 0600, or absent                                                                                                                                                                                                   | yes      |
| `old paths`                | none of the pre-forest files is left (`~/.cambium`, `~/.mycelium`, `~/.canopy`, `~/.config/graft`, `~/.oakgreen/proxy.json`, …); fix: `oakgreen config migrate`                                                                             | yes      |
| `forest.json shape`        | `forest.json` lists repos in one `projects` map, not the old way (`cambium.repos`, `mycelium.repo`, `canopy.repos`); fix: `oakgreen config migrate`                                                                                         | yes      |
| `cambium config`           | `forest.json` has a `cambium` section                                                                                                                                                                                                       | yes      |
| `cambium status`           | `cambium status --json --config <file>` exits 0 and reports a heartbeat; not run without a config, since it would create its database                                                                                                       | yes      |
| `cambium heartbeat`        | the heartbeat's `tick.finishedAt` is within 3 × `daemon.tickSeconds` (file: `paths.heartbeat`, else `<paths.home>/state.json`, else `~/.oakgreen/cambium/state.json`)                                                                       | yes      |
| `cambium devices`          | `cambium.devices` is set, to no more than this machine can take. Passes on a machine with neither Xcode nor an Android SDK                                                                                                                  | no       |
| `cambium task cap`         | `cambium.phases.task.cap` is set, to no more than this machine can take beside those devices                                                                                                                                                | no       |
| `cambium starts and gc`    | `cambium.starts` and `cambium.gc.minFreeDiskGb`, defaults included, suit this machine                                                                                                                                                       | no       |
| `queue labels <repo>`      | `q:intake q:task q:human q:promote running why:budget why:reject why:approve why:triage why:rescue ask:decide ask:verify ask:chore ask:approve ask:session wait:deferred wait:blocked needs:approval red-base rescue stall watch` all exist | yes      |
| `mycelium <repo> <source>` | per project with a `mycelium` subsection, per enabled source: every setting it needs. With no such project, a source the machine-wide settings enable fails as `mycelium <source>`, needing a project                                       | yes      |
| `canker config`            | `canker.json` or `package.json` `"canker"` at the git root of the current directory                                                                                                                                                         | no       |
| `deadwood config`          | `deadwood.json` or `package.json` `"deadwood"` at the git root                                                                                                                                                                              | no       |
| `label guide`              | `docs/agents/triage-labels.md` at the git root names `q:intake`                                                                                                                                                                             | no       |

The repositories checked are `--repo`, else every project in `forest.json`'s `projects` map.

### Host limits

The three host-limit checks work out numbers for this machine with cambium's own function (`@oakgreencc/cambium/limits`) and compare them with `forest.json`. They only suggest: doctor writes nothing, boots no device, and an unset limit does not make it fail.

- **Read:** memory, CPU count, free disk, swap in use, and the booted simulators and emulators.
- **Counted:** 8 GB for the rest of the machine (half of the memory if that is less, plus the swap in use while no device is booted), 3 GB and 4 CPUs per job, 6 GB per simulator, and a share of memory kept free (`starts.minFreeMemoryPercent`, at least 10%). Each simulator is counted with the job that drives it. `phases.task.cap` gets the memory the simulators leave.
- **A simulator's cost** is measured when one is booted: the memory in use, RAM and swap, split between its processes and all others by weight. The sum of its processes' footprints is no use, because they count shared memory many times over. A measurement below 6 GB is not trusted, since the app may not be running yet. With none booted the output says that 6 GB is an estimate.
- **Too high** means more than even a quiet machine could take with all its memory given away. A value below the suggestion is fine.
- **A reading that fails** gives the lowest suggestion, and no value is called too high for it.

The `fix` has the lines to paste into the `cambium` section. Each is a whole key with what it already holds, so it replaces the old line. A 32 GB, 12 CPU machine gets `"devices": {"perHost":2,"perJob":1,"minFreeDiskGb":5}` and a task cap of 2. With `--json` each of these checks also has `data`: `{ machine, deviceCost, limits }`, where a limit is `{ name, set, effective, suggested, most, state, why }`.

## Setup

1. Writes a `cambium` section into `forest.json` if it has none (machine-wide settings only), and a `projects` entry for the repo (`--repo`, else the `origin` remote) if it has none: `{ "path": <the current git root>, "baseBranch": "main", "app": null }`. With no repo it guesses none and prints the step to add one. Other sections and projects are kept; an existing `cambium` section, or a `forest.json` that does not parse, is never touched. Creates an empty `~/.oakgreen/env` (0600) for secrets if there is none.
2. Creates each missing queue label on each configured repository with `graft api POST /repos/<repo>/labels`.
3. Run from a clone of a configured repository, writes the **label guide** `docs/agents/triage-labels.md` if absent: how agents file issues (`q:intake` only, blockers as GitHub blocked-by links, no `q:` on a tracking parent), the queue labels, the priority labels from the cambium config, and a mapping from the triage roles other skills use (`needs-triage`, `ready-for-agent`, …). That path is where mattpocock's `to-tickets`, `triage` and `wayfinder` skills look, so they use these labels instead of their defaults. It then adds a `### Triage labels` pointer under `## Agent skills` in `CLAUDE.md` (else `AGENTS.md`), once. An existing guide is never rewritten; one that does not name `q:intake` is reported with a step to replace it. Both files are repo changes for the user to commit.
4. Prints the steps only a human can do: create and install the GitHub Apps (`graft setup app`), name the App in `forest.json` (each project's `app`, or `cambium.graft.app`/`cambium.graft.botLogin`/`cambium.worker.graftApp` for every repo), start the services (`oakgreen start`), and optionally a project's mycelium settings (`projects["owner/name"].mycelium`, credentials in `~/.oakgreen/env`).

Running it again creates nothing.

## Tests

```sh
npm test
```

The GitHub client, command runner, spawner and `PATH` lookup are injected; nothing touches the network, GitHub or `claude`. Services run against a fake launchd that, like the real one, refuses a bootstrap while the old process is still stopping.

## License

AGPL-3.0-only
