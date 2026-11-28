// @ts-check
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brokerConfig, openBroker } from './broker.mjs'
import { settingsHint, withEnvFile } from './envfile.mjs'
import { graftClient } from './github.mjs'
import { createIntake } from './intake.mjs'
import { logPath, plist, plistPath } from './launchd.mjs'
import { createNotifier } from './notify.mjs'
import { BACKFILL_HOURS, channelsFromEnv, SOURCES, pass, runLoop, sourceFromEnv } from './runner.mjs'
import { defaultStatePath, fileState, memoryStore } from './state.mjs'
import { createStatus, defaultStatusPath, targetOf } from './status.mjs'
import { createTracing, NO_TRACING } from './telemetry.mjs'

export const HELP = `mycelium — intake connectors: external events become q:intake intent issues

  mycelium poll <source> [--dry-run]   one pass over one source (${SOURCES.join(', ')}), for every project that
                                       configures it
  mycelium run [--dry-run]             every project's configured sources, each on its own interval, then the
                                       notifiers and the broker
  mycelium notify [--dry-run]          one notifier pass: acknowledge new intents, post outcomes of closed ones
  mycelium broker                      one broker pass: post the outbox to Discord, read thread replies into the inbox
  mycelium install [--dry-run]         write the launchd agent for \`run\` (start it: oakgreen start mycelium)

Flags:
  --dry-run          print envelopes and the issue actions; no writes, no cursor moves
  --repo <o/r>       only this project (one of forest.json's projects with a "mycelium" subsection)
  --state <file>     cursor file (else $MYCELIUM_STATE, else ~/.oakgreen/mycelium/state.json)

Projects are forest.json's "projects" entries with a "mycelium" subsection (~/.oakgreen/forest.json,
$OAKGREEN_FOREST_CONFIG_PATH); each files into its own repo. Machine-wide settings come from the environment, over
~/.oakgreen/env (credentials, KEY=value), over forest.json's "mycelium" section; see the README. Spans export over
OTLP/HTTP when OTEL_EXPORTER_OTLP_ENDPOINT is set; --dry-run never exports.`

/** @type {import('./intake.mjs').GithubClient} */
const offline = {
  openIntents: async () => [],
  createIssue: async () => {
    throw new Error('dry run: no writes')
  },
  comment: async () => {
    throw new Error('dry run: no writes')
  },
}

/** @typedef {{ slug: string | null, env: Record<string, string | undefined> }} Project */

/**
 * @param {string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   projects?: Project[],
 *   fetch?: import('./http.mjs').Fetch,
 *   github?: import('./intake.mjs').GithubClient | ((slug: string) => import('./intake.mjs').GithubClient),
 *   tracing?: import('./telemetry.mjs').Tracing,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   signal?: AbortSignal,
 *   out?: (line: string) => void,
 *   err?: (line: string) => void,
 *   home?: string,
 *   write?: (path: string, text: string) => void,
 *   writeStatus?: (path: string, text: string) => void,
 * }} [deps]
 *   `env` without `projects`: one project, the environment's `MYCELIUM_REPO` (tests, and a run with no forest.json).
 *   Neither: forest.json's projects ({@link withEnvFile}). `github`: one client for every project, or one per slug.
 */
export async function main(argv, deps = {}) {
  const loaded = deps.env ? null : withEnvFile(process.env)
  const {
    env = /** @type {NonNullable<typeof loaded>} */ (loaded).env,
    fetch = /** @type {any} */ (globalThis.fetch),
    signal,
    sleep = (ms) =>
      new Promise((r) => {
        const t = setTimeout(r, ms)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t)
            r(undefined)
          },
          { once: true },
        )
      }),
    now = Date.now,
    out = (l) => process.stdout.write(`${l}\n`),
    err = (l) => process.stderr.write(`${l}\n`),
  } = deps
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      repo: { type: 'string' },
      state: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const [verb, name] = positionals
  if (values.help || !verb || verb === 'help') {
    out(HELP)
    return verb || values.help ? 0 : 1
  }
  const dryRun = values['dry-run']
  /** @type {Project[]} */
  const all = deps.projects ?? loaded?.projects ?? (env.MYCELIUM_REPO ? [{ slug: String(env.MYCELIUM_REPO), env }] : [])
  if (verb === 'install') return install(env, all, dryRun, deps, out)
  let projects = all
  if (values.repo) {
    projects = all.filter((p) => p.slug === values.repo)
    if (!projects.length) {
      if (loaded) throw new Error(`--repo ${values.repo}: forest.json has no projects["${values.repo}"].mycelium`)
      projects = [{ slug: values.repo, env: { ...env, MYCELIUM_REPO: values.repo } }]
    }
  }
  if (!projects.length) {
    if (!dryRun && !deps.github && verb !== 'broker')
      throw new Error(
        'no repository: add a "mycelium" subsection to a project in forest.json\'s "projects" map (or pass --repo <owner/name>, or set MYCELIUM_REPO)',
      )
    projects = [{ slug: null, env }]
  }
  const githubOf = (/** @type {string | null} */ slug) =>
    typeof deps.github === 'function'
      ? slug
        ? deps.github(slug)
        : offline
      : (deps.github ?? (slug ? graftClient({ repo: slug }) : offline))
  // A cursor file from before projects: its cursors are the one project's when only one is served.
  const adopt = all.length === 1 ? all[0].slug : null
  const store = dryRun ? memoryStore() : fileState(values.state ?? defaultStatePath(env, deps.home), { adopt })
  const hours = Number(env.MYCELIUM_BACKFILL_HOURS ?? BACKFILL_HOURS)
  const backfillMs = (Number.isFinite(hours) && hours >= 0 ? hours : BACKFILL_HOURS) * 3_600_000
  // A dry run files nothing, so it records and exports nothing.
  const tracing = dryRun ? NO_TRACING : (deps.tracing ?? (await createTracing({ env })))
  const print = (/** @type {any} */ r) => out(JSON.stringify(r))
  const interval = Number(env.MYCELIUM_NOTIFY_INTERVAL_S)
  const units = projects.map((p) => {
    const github = githubOf(p.slug)
    const state = store.project(p.slug ?? '-')
    const channels = channelsFromEnv({ env: p.env, fetch, sleep })
    return {
      ...p,
      github,
      state,
      intake: createIntake(github, { tracer: tracing.tracer, repo: p.slug }),
      notifier:
        Object.keys(channels).length && github.issuesSince
          ? createNotifier({
              github: /** @type {any} */ (github),
              channels,
              state,
              backfillMs,
              dryRun,
              print,
              intervalMs: Number.isFinite(interval) && interval > 0 ? interval * 1000 : undefined,
            })
          : null,
      channels,
    }
  })
  /** @param {(typeof units)[number]} u */
  const ctxOf = (u) => ({ intake: u.intake, state: u.state, backfillMs, dryRun, print })
  // The broker is the machine's: one decisions channel, never one of any project's intake channels.
  const intakeChannels = [
    ...new Set([...all, ...projects].flatMap((p) => String(p.env.MYCELIUM_DISCORD_CHANNELS ?? '').split(','))),
  ]
    .map((c) => c.trim())
    .filter(Boolean)
    .join(',')
  const brokerEnv = { ...env, MYCELIUM_DISCORD_CHANNELS: intakeChannels }
  // Validated for every verb: a decisions channel that is also intake is refused before anything runs.
  const brokerCfg = brokerConfig(brokerEnv)
  const broker =
    brokerCfg && !dryRun
      ? openBroker({ env, home: deps.home, tracer: tracing.tracer, log: (r) => err(JSON.stringify(r)) })
      : null
  const brokerJob = broker && brokerCfg ? broker.job({ fetch, sleep, config: brokerCfg }) : null
  const named = (/** @type {string | null} */ slug, /** @type {string} */ line) =>
    projects.length > 1 && slug ? `${slug} ${line}` : line

  try {
    if (verb === 'notify') {
      const on = units.filter((u) => u.notifier)
      if (!on.length)
        throw new Error('notify: no channel is enabled (set MYCELIUM_DISCORD_NOTIFY=true) or no repository')
      for (const u of on) err(named(u.slug, await /** @type {any} */ (u.notifier).run(now())))
      return 0
    }
    if (verb === 'broker') {
      if (!brokerJob) throw new Error('broker: no decisions channel (set MYCELIUM_DECISIONS_CHANNEL); no dry run')
      err(await brokerJob.run(now()))
      return 0
    }
    if (verb === 'poll') {
      if (!name) throw new Error(`usage: mycelium poll <source>  (${SOURCES.join(', ')})`)
      /** @type {string[]} */
      const missing = []
      let polled = 0
      for (const u of units) {
        let source
        try {
          source = sourceFromEnv(name, { env: u.env, fetch, sleep })
        } catch (e) {
          if (/unknown source/.test(/** @type {Error} */ (e).message)) throw e
          missing.push(/** @type {Error} */ (e).message)
          continue
        }
        const tally = await pass(source, { ...ctxOf(u), now: now() })
        polled++
        err(
          named(
            u.slug,
            `${tally.source}: ${tally.created} created, ${tally.commented} commented, ${tally.skipped} skipped`,
          ),
        )
      }
      if (!polled) throw new Error(missing[0] ?? `${name}: not configured`)
      return 0
    }
    if (verb === 'run') {
      /** @type {(import('./runner.mjs').Source & import('./runner.mjs').Scope)[]} */
      const sources = []
      /** @type {import('./status.mjs').ProjectInput[]} */
      const status = []
      for (const u of units) {
        /** @type {import('./runner.mjs').Source[]} */
        const mine = []
        /** @type {Record<string, string>} */
        const needs = {}
        for (const n of SOURCES) {
          try {
            mine.push(sourceFromEnv(n, { env: u.env, fetch, sleep }))
          } catch (e) {
            const message = /** @type {Error} */ (e).message
            needs[n] = message.replace(`${n}: `, '')
            err(named(u.slug, `${message} (skipped)`))
          }
        }
        for (const s of mine) sources.push({ ...s, project: u.slug, intake: u.intake, state: u.state })
        status.push({
          slug: u.slug ?? '-',
          sources: SOURCES.map((n) => {
            const s = mine.find((x) => x.name === n)
            return {
              name: n,
              configured: Boolean(s),
              needs: needs[n] ?? null,
              target: s ? targetOf(n, u.env) : null,
              intervalMs: s?.intervalMs ?? null,
            }
          }),
          notify: u.notifier ? { channels: Object.keys(u.channels), intervalMs: u.notifier.intervalMs } : null,
        })
      }
      if (sources.length === 0 && !brokerJob) throw new Error('no source is configured')
      const stamp = (/** @type {string} */ l) => err(`${new Date(now()).toISOString()} ${l}`)
      const brokering = brokerJob ? `broker ${broker?.path}` : 'broker off'
      for (const u of units) {
        const mine = sources.filter((s) => s.project === u.slug)
        const notifying = u.notifier ? `notify ${Object.keys(u.channels).join(', ')}` : 'notify off'
        stamp(`mycelium up: ${u.slug ?? '(no repo)'}; sources ${mine.map((s) => s.name).join(', ')}; ${notifying}`)
      }
      stamp(`mycelium up: ${units.length} project${units.length === 1 ? '' : 's'}; ${brokering}`)
      const statusFile = dryRun
        ? null
        : createStatus({
            path: defaultStatusPath(env, deps.home),
            now,
            ...(deps.writeStatus ? { write: deps.writeStatus } : {}),
            projects: status,
          })
      /** @type {(import('./runner.mjs').Job & import('./runner.mjs').Scope)[]} */
      const jobs = [
        ...units.flatMap((u) => (u.notifier ? [{ ...u.notifier, project: u.slug ?? '-' }] : [])),
        ...(brokerJob ? [brokerJob] : []),
      ]
      try {
        await runLoop(sources, {
          intake: units[0].intake,
          state: units[0].state,
          backfillMs,
          dryRun,
          print,
          now,
          sleep,
          signal,
          report: stamp,
          jobs,
          observe: (r) => statusFile?.pass(r),
        })
      } finally {
        statusFile?.stop()
      }
      return 0
    }
    throw new Error(`unknown verb '${verb}'\n\n${HELP}`)
  } finally {
    // Spans are batched: flush them before the process exits. Telemetry
    // trouble is reported, never the reason a command fails.
    broker?.close()
    await tracing.shutdown().catch((e) => err(`tracing: span export failed: ${e?.message || e?.code || e}`))
  }
}

/**
 * Write the launchd agent. Refused when no project configures a source: KeepAlive would restart a process that exits
 * at once, every ThrottleInterval, forever.
 *
 * @param {Record<string, string | undefined>} env @param {Project[]} projects @param {boolean} dryRun
 * @param {{ home?: string, write?: (path: string, text: string) => void }} deps @param {(l: string) => void} out
 */
function install(env, projects, dryRun, deps, out) {
  const home = deps.home ?? env.HOME ?? homedir()
  const text = plist({
    node: process.execPath,
    bin: resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mycelium.mjs'),
    home,
    path: env.PATH ?? '/usr/bin:/bin',
    logFile: logPath(home),
    forest: env.OAKGREEN_FOREST_CONFIG_PATH,
  })
  const target = plistPath(home)
  if (dryRun) {
    out(`# would write ${target}\n${text}`)
    return 0
  }
  if (!projects.length)
    throw new Error(`no repository: add a project's mycelium settings to ${settingsHint(env, home)}`)
  const configured = projects.flatMap((p) =>
    SOURCES.filter((n) => {
      try {
        return Boolean(sourceFromEnv(n, { env: p.env, fetch: /** @type {any} */ (null), sleep: async () => {} }))
      } catch {
        return false
      }
    }).map((n) => (projects.length > 1 ? `${p.slug} ${n}` : n)),
  )
  if (!configured.length) throw new Error(`no source is configured; write settings to ${settingsHint(env, home)} first`)
  const write =
    deps.write ??
    ((/** @type {string} */ p, /** @type {string} */ t) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, t)
    })
  write(target, text)
  if (!deps.write) mkdirSync(dirname(logPath(home)), { recursive: true })
  out(`wrote ${target} (sources: ${configured.join(', ')})\nstart it: oakgreen start mycelium`)
  return 0
}
