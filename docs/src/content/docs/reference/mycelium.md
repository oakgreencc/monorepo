---
title: mycelium
description: mycelium's commands, sources, settings, issue format, fingerprints, notifier and Discord broker.
sidebar:
  order: 5
---

mycelium turns external reports into `q:intake` issues. Each event becomes an **envelope**, is fingerprinted, and either opens one intent issue or comments on the open intent with the same fingerprint.

Package: `@oakgreencc/mycelium`. Node ≥ 22. Dependencies: OpenTelemetry only. GitHub access through `graft api`; `graft` must be on `PATH` and set up for each target repository.

mycelium serves every entry of `forest.json`'s `projects` map that has a `mycelium` subsection; each project's intake files into its own repository (the entry's key). One process, one Discord bot and one guild serve them all.

## Commands

| Command | Behaviour |
| --- | --- |
| `mycelium poll <discord\|asc\|testflight\|play\|vitals\|device-logs> [--dry-run]` | One pass over one source, for every project that configures it. Refused when no project does. |
| `mycelium run [--dry-run]` | Every project's configured sources, each on its own interval, then each project's notifier and the broker. Sources with missing settings are skipped. |
| `mycelium notify [--dry-run]` | One notifier pass per project. |
| `mycelium broker` | One broker pass: post the outbox, read thread replies into the inbox. Needs `MYCELIUM_DECISIONS_CHANNEL`. |
| `mycelium install [--dry-run]` | Writes the launchd agent `com.oakgreencc.mycelium` (`KeepAlive`, `mycelium run`). Refused when no project configures a source. |

`--repo <owner/name>` limits a command to that project; it must be one with a `mycelium` subsection. `--dry-run` prints one JSON line per envelope with the planned action (`create` with title, body and labels, or `comment` with the issue number). No GitHub writes, no cursor moves.

The agent's plist holds only `PATH` (captured at install), `HOME` and an explicit `OAKGREEN_FOREST_CONFIG_PATH`; never settings or credentials. Log: `~/.oakgreen/mycelium/logs/mycelium.log`.

## Sources

All source requests are GETs, plus Google's OAuth token exchange and the Cognito sign-in.

| Source | Reads | Settings | Default interval (s) |
| --- | --- | --- | --- |
| `discord` | Channel messages and forum threads | `MYCELIUM_DISCORD_*` | 60 |
| `asc` | App Store customer reviews | `MYCELIUM_ASC_*` | 900 |
| `testflight` | TestFlight screenshot feedback and crash submissions, with crash logs | `MYCELIUM_ASC_*` | 900 |
| `play` | Google Play reviews (production only; last week only) | `MYCELIUM_PLAY_*` | 1800 |
| `vitals` | Android vitals crash and ANR issues (Play Developer Reporting API) | `MYCELIUM_PLAY_*` | 3600 |
| `device-logs` | SeKtor Device Log API bug reports | `MYCELIUM_DEVICELOG_*` | 300 |

### Required access

| Source | Access |
| --- | --- |
| `discord` | Bot with View Channel and Read Message History. Send Messages (and Send Messages in Threads) with notify on. |
| `asc`, `testflight` | App Store Connect API key with read access to reviews and beta feedback. |
| `play` | Service account with Play Console access to reviews. |
| `vitals` | The same service account with **View app information (read-only)**; Google Play Developer Reporting API enabled on the Cloud project; scope `https://www.googleapis.com/auth/playdeveloperreporting`. |
| `device-logs` | A read-only Cognito user with TOTP MFA. |

### Vitals behaviour

| Event | Result |
| --- | --- |
| New issue | One intent with cause, location, 24-hour counts, app versions and one sample stack trace. |
| 24-hour report count above the highest seen, or app version range changed | A comment. |
| Anything else | Nothing. |
| No reports for 30 days | Dropped from the cursor; a return counts as new. |

## Settings

In `forest.json`, a setting is written in camelCase without the prefix (`discordChannels` for `MYCELIUM_DISCORD_CHANNELS`). A list joins with commas.

Machine-wide settings (marked M) are read from three places, highest first:

1. The environment.
2. `~/.oakgreen/env`: credentials (marked †), `KEY=value` lines, `#` comments, values bare or quoted. Mode 600.
3. The top-level `mycelium` section of `~/.oakgreen/forest.json`.

Project settings (marked P) go in `projects["owner/name"].mycelium`; the project's repository is its key. The `MYCELIUM_<SOURCE>_INTERVAL_S` settings are machine-wide defaults a project may override.

A project's credential is the `MYCELIUM_*` key in `~/.oakgreen/env`, unless the project names another: `"ascKeyP8": { "env": "OTHER_ASC_KEY_P8" }`. A named key that is not set fails, naming the project and the key. The Discord token is machine-wide.

```json
{
  "projects": {
    "owner/name": {
      "mycelium": { "discordChannels": ["123", "forum:456"], "ascAppId": "1234567890", "ascKeyP8": { "env": "OTHER_ASC_KEY_P8" } }
    }
  },
  "mycelium": { "discordGuild": "789", "backfillHours": 24 }
}
```

Refused: a literal credential in `forest.json`, an unknown key, a project setting in the top-level section, and the Discord token or guild in a project. mycelium exits 1 and names `oakgreen config migrate` when `forest.json` still lists repositories the old way (`mycelium.repo`, `cambium.repos`, `canopy.repos`), or has no `mycelium` section while `~/.mycelium` is still there.

| Variable | Meaning |
| --- | --- |
| `MYCELIUM_STATE` M | Cursor file (or `--state`). |
| `MYCELIUM_STATUS` M | Status file, default `~/.oakgreen/mycelium/status.json`. |
| `MYCELIUM_BACKFILL_HOURS` M | First-run window. Default 24. |
| `MYCELIUM_<SOURCE>_INTERVAL_S` M, P | `run` interval per source (`DISCORD`, `ASC`, `TESTFLIGHT`, `PLAY`, `VITALS`, `DEVICELOG`). |
| `MYCELIUM_NOTIFY_INTERVAL_S` M | Notifier interval in `run`. Default 60. |
| `MYCELIUM_DISCORD_TOKEN` † M | Bot token. |
| `MYCELIUM_DISCORD_CHANNELS` P | Comma list of channel ids; `forum:<id>` for a forum channel. |
| `MYCELIUM_DISCORD_GUILD` M | Guild id. Required for forum channels. |
| `MYCELIUM_DISCORD_NOTIFY` P | `true` answers Discord reporters. |
| `MYCELIUM_DECISIONS_CHANNEL` M | Text channel for the broker's threads. Refused if also any project's intake channel. Unset: no broker. |
| `MYCELIUM_BROKER_DB` M | Broker store. Default `~/.oakgreen/mycelium/broker.db`. |
| `MYCELIUM_BROKER_INTERVAL_S` M | Broker interval in `run`. Default 30. |
| `MYCELIUM_ASC_KEY_ID`, `MYCELIUM_ASC_ISSUER_ID` † | App Store Connect API key, shared by `asc` and `testflight`. |
| `MYCELIUM_ASC_KEY_P8` † | The `.p8` PEM, or its base64. |
| `MYCELIUM_ASC_APP_ID` P | The app's numeric App Store Connect id. |
| `MYCELIUM_PLAY_PACKAGE` P | Android package name (`play` and `vitals`). |
| `MYCELIUM_PLAY_KEY_JSON` † / `MYCELIUM_PLAY_KEY_PATH` P | Service-account key, inline or as a path. |
| `MYCELIUM_DEVICELOG_API` P | Device Log API base; `/v3` is added unless present. |
| `MYCELIUM_DEVICELOG_POOL_ID`, `MYCELIUM_DEVICELOG_CLIENT_ID` P | Cognito user pool and app client. |
| `MYCELIUM_DEVICELOG_USER`, `MYCELIUM_DEVICELOG_PASSWORD` † | Log reader sign-in. |
| `MYCELIUM_DEVICELOG_TOTP_SECRET` † | Log reader's base32 TOTP secret. |
| `MYCELIUM_DEVICELOG_STAGE` P | Stage in the identity. Default `prod`. |
| `MYCELIUM_DEVICELOG_CRASHES` P | `true` also files `kind: crash` logs, grouped by signature. |

Tracing uses the standard `OTEL_*` variables; see [telemetry](/reference/cambium/telemetry/).

## Envelope

```js
{ source, externalId, receivedAt, author, title, body, url, meta }
```

## Fingerprint

First 24 hex characters of `sha256("<source>:<identity>")`. Only the identity counts; text, author and time do not.

| Source | Identity |
| --- | --- |
| `discord` | `<channelId>/<rootId>`: the forum thread, the message a reply answers, or the message itself |
| `asc` | `<appId>/<reviewId>` |
| `play` | `<packageName>/<reviewId>`; an edited review keeps its id |
| `testflight` | Feedback: `<appId>/<submissionId>`. Crash: `<appId>/crash/<signature>` |
| `vitals` | `<packageName>/<issueId>` (Google's grouping) |
| `device-logs` | `<stage>/<logId>`; crash: `<stage>/<signature>` |

A crash signature is a hash of the exception type, reason and top three frames, with addresses, offsets, source locations and numbers stripped.

## Intent issue format

| Part | Content |
| --- | --- |
| First line | `<!-- mycelium:fingerprint=<fp> -->`, with `traceparent=…` when tracing is on. Read only from the first line. |
| `## Intake` | Table: source, fingerprint, external id, author, received, url, `meta.*`. |
| `## Report` | The reporter's text in a code fence. |
| Label | `q:intake` |

Deduplication reads every open `q:intake` issue once per pass, not the search index.

## Notifier

Answers reporters where they reported, per project, for sources with a channel turned on. Only `discord` has one (the project's `discordNotify: true`).

| When | Message |
| --- | --- |
| Intent open | `Filed as #N <url>. You'll get one more message here when it closes.` |
| Closed `completed` | **Fixed.** |
| Closed `duplicate`, or `not_planned` with a `duplicate` label | **Closed as a duplicate.** |
| Any other close, or an `invalid` label | **Closed without a fix.** |

An intent closed before acknowledgement gets only the outcome. What was posted is recorded per issue before the cursor moves.

## Broker

mycelium is the stack's one Discord client. Other services queue messages and read replies through a SQLite store (WAL mode) at `$MYCELIUM_BROKER_DB`, else `~/.oakgreen/mycelium/broker.db`.

```js
import { inbox, outbox } from '@oakgreencc/mycelium'
outbox.put({ service, topic, key, body, traceparent }) // { queued }; a repeated service + key is a no-op
inbox.after(service, topic, cursor) // [{ cursor, service, topic, messageId, author, authorId, body, at, traceparent }]
```

| Part | Behaviour |
| --- | --- |
| Topic | `issue:<owner/repo>#<n>`: one public thread in the decisions channel, created on the first post. Other topics are refused. |
| Drain | Queued messages post oldest first, at most 2000 characters, mentions never parsed. A message is posted once, across restarts. A failed post is retried next pass. |
| Deleted thread | The topic is marked gone. It is not read again and gets no new thread. Its unsent messages are logged with `undelivered: true` and kept in the store. Other topics carry on. |
| Receive | A reply by a person lands in the inbox once per service that posted to the topic. Bot messages never do. |
| Intake | The decisions channel is never read as intake. |
| Spans | `mycelium.broker.put`, `.send`, `.receive`, all in the caller's trace (from its `traceparent`). |
| Log | One JSON line per message: `direction` (`out`, `in`), `event`, `service`, `topic`, `key`. A deleted thread logs `event: "gone"` with `topic`, `thread` and `error`. |

The bot needs Create Public Threads and Send Messages in Threads on the decisions channel. See the [README](https://github.com/oakgreencc/monorepo/tree/main/packages/mycelium#broker) for detail.

## State

One cursor per project and source in one file, `$MYCELIUM_STATE`, else `~/.oakgreen/mycelium/state.json`: `{ "projects": { "<owner/name>": { "cursors": { … } } } }`. A file from before projects holds one flat `cursors`; when mycelium serves a single project, they become that project's. The cursor moves after each envelope is filed. With no cursor, a source starts `MYCELIUM_BACKFILL_HOURS` back.

## Status file

`mycelium run` writes `$MYCELIUM_STATUS`, else `~/.oakgreen/mycelium/status.json`, at start, after every pass and at a clean stop. canopy's Intake tab reads it. It holds no credentials. `--dry-run` writes none.

| Field | Shape |
| --- | --- |
| `version` | `2` |
| `pid`, `host` | The process and its host. |
| `startedAt`, `updatedAt`, `stoppedAt` | ISO times; `stoppedAt` is `null` while running. |
| `projects` | One entry per project, keyed by `owner/name`: `{ sources, notify }`. |
| `sources[]` | Every source, configured or not: `{ name, configured, needs, target, intervalMs, last, nextAt }`. `needs`: what an unconfigured source lacks. `target`: what it reads (channel count, app id, package, stage); never a credential. |
| `sources[].last` | `{ at, ms, ok, created, commented, skipped }`, or `{ at, ms, ok: false, error }`; `null` before the first pass. |
| `notify` | The project's notifier: `{ channels, intervalMs, last, nextAt }`, or `null` when no channel is on. |
