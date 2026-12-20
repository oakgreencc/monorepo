// @ts-check
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveSettings } from './config.mjs'
import { logPath, plist, plistPath } from './launchd.mjs'
import { graftWriter, resolveLogin } from './actions.mjs'
import { oakgreenServices } from './services.mjs'
import { historyStore } from './history.mjs'
import { buildState, createApp, DEFAULT_DEEPLINK, DEFAULT_HOST, DEFAULT_PORT } from './server.mjs'
import { cambiumQueues } from './snapshot.mjs'
import { sessionLogs } from './sessions.mjs'
import { traceStore } from './traces.mjs'

/** How often a serving canopy records the state into its history, tab open or not. */
export const RECORD_MS = 15_000

export const HELP = `canopy — a local page over cambium's heartbeat and queues

usage: canopy [--port <n>] [--host <addr>] [--state <file>] [--queues <file>] [--traces <file>] [--logs <dir>] [--intake <file>] [--config <file>] [--repo <owner/name>]... [--deeplink <url>] [--public-url <https url>]
       canopy install [--dry-run]   write the launchd agent; it takes no flags, settings come from forest.json
                                    (start it: oakgreen start canopy; --dry-run prints it)

Every flag but --repo may instead be set in the "canopy" section of forest.json (port, host, state, queues,
traces, logs, intake, graft, deeplink, publicUrl); a flag wins. The repos are forest.json's "projects", less any with
"canopy": { "hidden": true }. Defaults come from the "cambium" section and ~/.oakgreen.

  --port <n>         listen port (default ${DEFAULT_PORT})
  --host <addr>      listen address (default ${DEFAULT_HOST}; loopback only unless you say otherwise)
  --state <file>     cambium heartbeat (default: cambium's paths.heartbeat, else ~/.oakgreen/cambium/state.json)
  --queues <file>    cambium's queue view, canopy's source for the queues and the Inbox pane (default: cambium's
                     paths.queues, else <paths.home>/queues.json)
  --traces <file>    OTLP/JSON spans from cambium's collector (default: <paths.home>/otel/traces.jsonl)
  --logs <dir>       cambium's worker logs, for session transcripts (default: cambium's paths.logs, else
                     <paths.home>/logs)
  --intake <file>    mycelium's status file (default: $MYCELIUM_STATUS, else ~/.oakgreen/mycelium/status.json)
  --config <file>    forest.json (default: $OAKGREEN_FOREST_CONFIG_PATH, else ~/.oakgreen/forest.json)
  --repo <o/n>       repository to show queues for; repeatable (default: forest.json's projects, else the heartbeat's)
  --graft <cmd>      graft binary, for the inbox actions (default: graft on PATH)
  --deeplink <url>   URL behind each command's Open button; {command} becomes the URL-encoded command, else it is
                     appended; '' (the default) hides Open
  --public-url <url> the https:// address a proxy (tailscale serve) puts canopy at: its host is allowed, and a
                     non-loopback request not forwarded as HTTPS is redirected there (308)

Makes no GitHub reads of its own: the queues and the issues come from cambium's queue view. Writes only through the five inbox actions (answer, done, approve, requeue, close), each one graft
call, on a loopback POST to /api/action carrying the token from /api/session. Open http://<host>:<port>/ ; the
page polls /api/state (and /api/traces on the Traces tab, /api/issue/<owner>/<name>/<n> for the Inbox pane,
/api/history for the timeline). The timeline is kept in ~/.oakgreen/canopy/history.jsonl.
`

/**
 * Parse flags and build the server; the caller listens. Returns a number
 * (exit code) when there is nothing to serve.
 *
 * @param {string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   out?: (s: string) => void,
 *   err?: (s: string) => void,
 *   home?: string,
 *   write?: (path: string, text: string) => void,
 *   writer?: import('./actions.mjs').GraftWriter,
 *   historyPath?: string,
 * }} [deps]
 * @returns {number | { server: import('node:http').Server, host: string, port: number }}
 */
export function main(
  argv,
  {
    env = process.env,
    out = (s) => process.stdout.write(s),
    err = (s) => process.stderr.write(s),
    home,
    write,
    writer,
    historyPath,
  } = {},
) {
  let values
  let positionals
  let tokens
  try {
    ;({ values, positionals, tokens } = parseArgs({
      args: argv,
      allowPositionals: true,
      tokens: true,
      options: {
        'dry-run': { type: 'boolean' },
        port: { type: 'string' },
        host: { type: 'string' },
        state: { type: 'string' },
        queues: { type: 'string' },
        traces: { type: 'string' },
        logs: { type: 'string' },
        intake: { type: 'string' },
        config: { type: 'string' },
        repo: { type: 'string', multiple: true },
        cache: { type: 'string' }, // deprecated, no effect: accepted so old launch commands still start
        graft: { type: 'string' },
        deeplink: { type: 'string' },
        'public-url': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }))
  } catch (e) {
    err(`canopy: ${/** @type {Error} */ (e).message}\n\n${HELP}`)
    return 2
  }
  if (values.help) {
    out(HELP)
    return 0
  }
  const [verb, ...extra] = positionals
  if ((verb && verb !== 'install') || extra.length) {
    err(`canopy: unexpected argument ${verb === 'install' ? extra[0] : verb}\n\n${HELP}`)
    return 2
  }
  if (values['dry-run'] && verb !== 'install') {
    err('canopy: --dry-run only goes with install\n')
    return 2
  }
  if (verb === 'install') {
    const flags = tokens.filter((t) => t.kind === 'option' && t.name !== 'dry-run').map((t) => t.rawName)
    if (flags.length) {
      err(`canopy: install takes no serve flags (${flags.join(' ')}); set them in forest.json's "canopy" section\n`)
      return 2
    }
    return install(Boolean(values['dry-run']), { env, home, write, out })
  }
  let settings
  try {
    settings = resolveSettings(
      {
        state: values.state,
        queues: values.queues,
        traces: values.traces,
        logs: values.logs,
        intake: values.intake,
        config: values.config,
        repos: values.repo,
      },
      { env, ...(home ? { home } : {}) },
    )
  } catch (e) {
    err(`canopy: ${/** @type {Error} */ (e).message}\n`)
    return 2
  }
  const { serve } = settings
  const port = Number(values.port ?? serve.port ?? DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    err(`canopy: port must be 0-65535, got ${values.port ?? JSON.stringify(serve.port)}\n`)
    return 2
  }
  if (values.cache !== undefined || serve.cache !== undefined)
    err(
      `canopy: ${values.cache !== undefined ? '--cache' : "forest.json's canopy.cache"} is deprecated and has no effect: canopy reads the queues from cambium, not GitHub. Remove it.\n`,
    )
  const host = values.host ?? (typeof serve.host === 'string' ? serve.host : DEFAULT_HOST)
  const publicUrl = values['public-url'] ?? (typeof serve.publicUrl === 'string' ? serve.publicUrl : undefined)
  if (publicUrl !== undefined && !isHttpsOrigin(publicUrl)) {
    err(`canopy: public URL must be https://<host>[:port] with no path, got ${JSON.stringify(publicUrl)}\n`)
    return 2
  }
  const bin = values.graft ?? (typeof serve.graft === 'string' ? serve.graft : 'graft')
  const queues = cambiumQueues({ path: settings.queuesPath })
  const notes = settings.configError ? [settings.configError] : []
  const history = historyStore({ path: historyPath ?? settings.historyPath })
  /** @type {import('./server.mjs').AppOptions} */
  const opts = {
    statePath: settings.statePath,
    repos: settings.repos,
    queues,
    issues: queues,
    host,
    publicUrl,
    notes,
    traces: traceStore({ path: settings.tracesPath }),
    sessions: sessionLogs({ logs: settings.logsPath }),
    intakePath: settings.intakePath,
    briefs: settings.briefs,
    deeplink: values.deeplink ?? (typeof serve.deeplink === 'string' ? serve.deeplink : DEFAULT_DEEPLINK),
    history,
    writer: writer ?? graftWriter({ bin }),
    services: oakgreenServices(),
    login: () => resolveLogin({ configured: settings.login, answerers: settings.answerers, env }),
  }
  const server = createApp(opts)
  // The timeline is kept while no tab is open: a state every RECORD_MS, once the old history is read back.
  /** @type {NodeJS.Timeout | null} */
  let timer = null
  server.on('listening', () => {
    history.load().then(() => {
      if (!server.listening) return
      const tick = () => buildState(opts).catch(() => {})
      tick()
      timer = setInterval(tick, RECORD_MS)
      timer.unref()
    })
  })
  server.on('close', () => {
    if (timer) clearInterval(timer)
    history.flush()
  })
  return { server, host, port }
}

/**
 * Write the launchd agent that serves canopy. It carries no settings: canopy reads forest.json at start. Picked up by
 * `oakgreen start canopy`; `oakgreen restart` (and `oakgreen update`) then bring up new code and settings.
 *
 * @param {boolean} dryRun
 * @param {{ env: Record<string, string | undefined>, home?: string, write?: (path: string, text: string) => void,
 *   out: (s: string) => void }} io
 */
function install(dryRun, { env, home: givenHome, write, out }) {
  const home = givenHome ?? env.HOME ?? homedir()
  const text = plist({
    node: process.execPath,
    bin: resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canopy.mjs'),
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
  const put =
    write ??
    ((/** @type {string} */ p, /** @type {string} */ t) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, t)
    })
  put(target, text)
  if (!write) mkdirSync(dirname(logPath(home)), { recursive: true })
  out(`wrote ${target}\nstart it: oakgreen start canopy (settings: forest.json's "canopy" section)\n`)
  return 0
}

/** An `https://host[:port]` URL with nothing after the origin (a trailing `/` is fine). */
function isHttpsOrigin(/** @type {string} */ s) {
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash
  } catch {
    return false
  }
}
