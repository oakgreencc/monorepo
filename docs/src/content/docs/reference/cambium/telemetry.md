---
title: Telemetry
description: cambium's OpenTelemetry spans, metrics, attributes, environment variables and collector files.
sidebar:
  order: 6
---

cambium traces with `service.name=cambium`. Every graph run is traced.

## Settings

forest.json's `telemetry` section, shared by every service:

| Key          | Value                                                         | Default |
| ------------ | ------------------------------------------------------------- | ------- |
| `endpoint`   | OTLP/HTTP collector URL. Sets `OTEL_EXPORTER_OTLP_ENDPOINT`.   | none: off |
| `timeoutMs`  | Export timeout. Sets `OTEL_EXPORTER_OTLP_TIMEOUT`.             | 10000   |
| `claudeCode` | Workers send Claude Code's own spans to `endpoint`.            | `false` |

An `OTEL_*` variable in cambium's environment wins over the section. cambium reads the section at start.

## On and off

| Condition                                                                         | Tracing |
| --------------------------------------------------------------------------------- | ------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` set         | on      |
| `OTEL_SDK_DISABLED=true` or `OTEL_TRACES_EXPORTER=none`                           | off     |
| Neither endpoint set                                                              | off; nothing is imported |

Metrics follow the same rule with `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` and `OTEL_METRICS_EXPORTER`.

With an endpoint but no collector, shutdown can take about 8 s. `timeoutMs: 2000` shortens it.

With tracing off there is no `TRACEPARENT` for workers and markers keep `traceparent: null`.

## Spans and metrics

| Name                     | When                                                                                     | Parent                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `cambium.issue`          | Once per issue, when the marker has no `traceparent`. Ended at once; its traceparent goes into the marker. | mycelium's intake span from the issue body, else none |
| `cambium.node`           | Each step-node run, except an idle one (`pr`'s `assess` with nothing to do).             | Marker's `traceparent`                                         |
| `cambium.wait`           | When a wait ends; start time is the marker's `enteredAt`.                                | Marker's `traceparent`                                         |
| `cambium.wait.not_ready` | Counter, +1 per not-ready poll. Attributes: graph, node, repo.                           |                                                                |
| `cambium.node.idle`      | Counter, +1 per idle step-node run. Attributes: graph, node, repo.                       |                                                                |
| `claude.session`         | From the worker's stream-json log, once it exits.                                        | The start-worker `cambium.node` span                           |
| `claude.tool`            | Each `tool_use` → `tool_result`.                                                         | `claude.session`, or a subagent's Agent tool span              |
| `claude.turn`            | Each assistant message with thinking or text.                                            | `claude.session`, or a subagent's Agent tool span              |
| `claude.task`            | Each background task.                                                                    | The tool that started it                                       |

One trace covers an issue across ticks: intake, triage, each task attempt, CI and close-out. A release-prepare run is its own root; the promotion PR's release-promote turns continue it.

## Attributes

`cambium.node` and `cambium.wait`:

| Attribute               | Value                                              |
| ----------------------- | -------------------------------------------------- |
| `cambium.graph`         | Graph name.                                        |
| `cambium.graph.version` | Graph version.                                     |
| `cambium.node`          | Node name.                                         |
| `cambium.attempt`       | Attempt.                                           |
| `cambium.repo`          | `owner/name`.                                      |
| `cambium.issue.number`  | Issue number (the PR number for release graphs).   |
| `cambium.edge`          | Edge taken.                                        |
| `cambium.outcome`       | Output's `outcome` string, else `ok`; `error` on a throw. |

`claude.session`: `claude.session_id`, `claude.model`, `claude_code.version`, `claude.cost_usd`, `claude.tokens.{input,output,cache_read,cache_creation}`, `claude.turns`, `claude.duration_ms`, `claude.terminal_reason`, `claude.result`, `claude.result.text` (final message, 4000 characters), `claude.context.max_tokens` (largest main-thread prompt), `claude.permission_denials`. No `result` event, or an error result: status ERROR.

`claude.tool`: `claude.tool.name`, `claude.tool.outcome` (`ok` \| `error` \| `unfinished`), `claude.tool.command` (Bash, 200 characters), `claude.tool.target` (other tools: file, search, subagent, skill, URL or query; 200 characters), `claude.tool.error` (an error result's text, 1000 characters). Unpaired: ends at the last timestamp, ERROR.

`claude.turn`: `claude.thinking`, `claude.text` (4000 characters each), `claude.turn.tools`, `claude.tokens.{input,output,cache_read,cache_creation}`.

`claude.task` events carry no timestamp; their times are those of the latest timestamped event.

## Worker environment

Workers receive `TRACEPARENT` set to their start node's span. With `claudeCode: true`, they also get:

| Variable | Value |
| --- | --- |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` |
| `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA` | `1` |
| `OTEL_LOG_USER_PROMPTS` | `1` |
| `OTEL_TRACES_EXPORTER` | `otlp` |
| `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER` | `none` |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `endpoint` |

A key in cambium's `worker.env` overrides any of them.

Resulting spans: `claude_code.interaction` → `claude_code.llm_request`, `claude_code.tool` (→ `.execution`, `.blocked_on_user`). They carry per-request timing and tokens but no cost.

:::caution
Every `claude_code.*` span carries `user.email`, `user.account_uuid`, `user.account_id` and `organization.id`. The shipped collector configs delete them.
:::

A worker's prompt, cambium's brief for the issue, shows in its spans because `OTEL_LOG_USER_PROMPTS` is set. Tool inputs stay redacted unless you set `OTEL_LOG_TOOL_DETAILS` or `OTEL_LOG_TOOL_CONTENT` in `worker.env`; `OTEL_LOG_USER_PROMPTS: "0"` there redacts the prompt again.

## Local collector

cambium's package ships `otel/`:

| File                            | Contents                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `otelcol.yaml`                  | otelcol-contrib config: OTLP/HTTP on `127.0.0.1:4318` → `~/.oakgreen/cambium/otel/{traces,metrics}.jsonl` and Jaeger. Drops `claude_code.tool.blocked_on_user` and `claude_code.tool.execution` spans and Claude Code's account attributes. |
| `otelcol-aws.yaml`              | Same receiver; traces to X-Ray's OTLP endpoint, metrics to Amazon Managed Service for Prometheus (`sigv4auth`). |
| `com.oakgreencc.otelcol.plist`  | launchd agent `com.oakgreencc.otelcol`.                                                                    |

| Path                              | Contents                                       |
| --------------------------------- | ---------------------------------------------- |
| `~/.oakgreen/cambium/otel/traces.jsonl`    | Spans, OTLP/JSON lines; read by canopy.        |
| `~/.oakgreen/cambium/otel/metrics.jsonl`   | Metrics.                                       |
| `~/.oakgreen/cambium/logs/otelcol.log`     | Collector log.                                 |

Jaeger, when run, takes OTLP/gRPC on `14317` and serves its UI on `16686`.
