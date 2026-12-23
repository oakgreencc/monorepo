// @ts-check
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { parseAction, runAction } from './actions.mjs'
import { census } from './census.mjs'
import { isSlug } from './config.mjs'
import { costByDay, withCosts } from './cost.mjs'
import { readHeartbeat as defaultReadHeartbeat } from './heartbeat.mjs'
import { readIntake as defaultReadIntake, intakeActivity } from './intake.mjs'
import { PAGE } from './page.mjs'
import { emptyColumns } from './queues.mjs'
import { SESSION_ID } from './sessions.mjs'
import { summarize, traceDetail, traceIndex, traceList } from './traces.mjs'

export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 4317
export const POLL_MS = 5000
/** Days of cost-by-phase the page shows, today included. */
export const COST_DAYS_SHOWN = 7

/**
 * @typedef {{
 *   statePath: string,
 *   repos: string[],
 *   queues: { get(slugs: string[]): Promise<import('./queues.mjs').QueueView & { source?: string, problem?: string | null }> },
 *   readHeartbeat?: (path: string) => Promise<import('./heartbeat.mjs').Heartbeat>,
 *   intakePath?: string,
 *   readIntake?: (path: string, o: { now: number }) => Promise<import('./intake.mjs').IntakeStatus>,
 *   now?: () => number,
 *   host?: string,
 *   publicUrl?: string,
 *   notes?: string[],
 *   traces?: import('./traces.mjs').TraceStore,
 *   sessions?: import('./sessions.mjs').SessionLogs,
 *   issues?: { issue(slug: string, number: number): Promise<import('./snapshot.mjs').IssueRead> },
 *   briefs?: Briefs,
 *   deeplink?: string,
 *   history?: import('./history.mjs').HistoryStore,
 *   writer?: import('./actions.mjs').GraftWriter,
 *   login?: () => Promise<string | null>,
 *   services?: () => Promise<import('./services.mjs').Services>,
 *   token?: string,
 * }} AppOptions
 *   `queues`, `issues`: cambium's queue view (snapshot.mjs `cambiumQueues`), canopy's only source for both.
 *   `deeplink`: the URL template for each command's Open link (deeplinkOf); '' shows none.
 *   `history`: canopy's own timeline (history.mjs); each /api/state is recorded into it, and /api/history reads it.
 *   `writer`: the five inbox actions' graft calls (actions.mjs `graftWriter`); without one, /api/action answers 501.
 *   `login`: the person's GitHub login, the answerer of their replies (actions.mjs `resolveLogin`).
 *   `token`: what POST /api/action must carry in `x-canopy-token`; random per start unless given (tests).
 * @typedef {{ dir: string, paths: Record<string, string>, exists?: (path: string) => boolean }} Briefs
 *   cambium's session briefs: `<dir>/<owner>__<repo>/issue-<n>.md`, written for the `q:human` items worth an
 *   interactive session. `paths`: each repo's checkout, for the `cd` in the command.
 */

/** A POSIX shell word: as is when safe, else single-quoted. @param {string} s */
export const shellWord = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/** The default Open link template: none, so Open shows only once a deeplink is configured. */
export const DEFAULT_DEEPLINK = ''

/**
 * The link that opens a terminal running `command`: the template with `{command}` replaced by the URL-encoded
 * command, or the encoded command appended when the template has no `{command}`. null for an empty template.
 *
 * @param {string} template @param {string} command
 */
export function deeplinkOf(template, command) {
  if (!template) return null
  const enc = encodeURIComponent(command)
  return template.includes('{command}') ? template.replaceAll('{command}', enc) : template + enc
}

/**
 * The session brief cambium wrote for this item, and the command that starts a session with it; null when there is
 * none (not a session candidate, or cambium has not written it yet).
 *
 * @param {Briefs} briefs @param {{ repo: string, number: number }} item
 * @returns {{ path: string, command: string } | null}
 */
export function briefOf({ dir, paths, exists = existsSync }, { repo, number }) {
  const path = join(dir, repo.replace('/', '__'), `issue-${number}.md`)
  if (!exists(path)) return null
  const run = `claude "$(cat ${shellWord(path)})"`
  const cwd = paths[repo]
  return { path, command: cwd ? `cd ${shellWord(cwd)} && ${run}` : run }
}

/**
 * The command that starts or resumes a decision in claude (the plugin's `/oakgreen:decide`), in the repo's checkout
 * when cambium's config says where it is.
 *
 * @param {Record<string, string>} paths @param {{ repo: string, number: number }} item
 */
export function decideCommandOf(paths, { repo, number }) {
  const run = `claude "/oakgreen:decide ${repo}#${number}"`
  const cwd = paths[repo]
  return cwd ? `cd ${shellWord(cwd)} && ${run}` : run
}

/** A decision item: `ask:decide`, or a `decide` summary from cambium's queue view. @param {import('./queues.mjs').Item} i */
const isDecide = (i) => i.labels.includes('ask:decide') || !!i.decide

/** What mycelium filed is worked out again once this old, as the Graphs flow is. */
const ACTIVITY_FRESH_MS = 15_000
/** @type {WeakMap<import('./traces.mjs').TraceFile, { at: number, activity: ReturnType<typeof intakeActivity> }>} */
const activities = new WeakMap()
/** @param {import('./traces.mjs').TraceFile | undefined} f @param {number} now */
function activityOf(f, now) {
  if (f?.status !== 'ok') return null
  const hit = activities.get(f)
  if (hit && now >= hit.at && now - hit.at < ACTIVITY_FRESH_MS) return hit.activity
  const activity = intakeActivity(f.traces, now)
  activities.set(f, { at: now, activity })
  return activity
}

/** Repos named on the command line or in cambium's config, else the ones the heartbeat lists. */
const reposFor = (/** @type {string[]} */ fixed, /** @type {import('./heartbeat.mjs').Heartbeat} */ hb) =>
  fixed.length ? fixed : [...new Set((hb.data?.repos ?? []).map((/** @type {any} */ r) => r.slug).filter(isSlug))]

/**
 * The `/api/state` document.
 *
 * @param {AppOptions} opts
 */
export async function buildState({
  statePath,
  repos,
  queues,
  readHeartbeat = defaultReadHeartbeat,
  now = Date.now,
  notes = [],
  traces,
  briefs,
  deeplink = DEFAULT_DEEPLINK,
  intakePath,
  readIntake = defaultReadIntake,
  history,
  services,
}) {
  const [heartbeat, traceFile, intake, svc] = await Promise.all([
    readHeartbeat(statePath),
    traces?.read(),
    intakePath ? readIntake(intakePath, { now: now() }) : null,
    services ? services() : null,
  ])
  const slugs = reposFor(repos, heartbeat)
  const read = slugs.length
    ? await queues.get(slugs)
    : {
        repos: [],
        columns: emptyColumns(),
        prs: [],
        stranded: [],
        fetchedAt: null,
        cached: false,
        source: null,
        problem: null,
      }
  const github = withCosts(read, heartbeat.data)
  // Copies: the queue answer is not ours to change.
  const human = github.columns.human.map((i) => {
    const found = briefs ? briefOf(briefs, i) : null
    const brief = found ? { ...found, link: deeplinkOf(deeplink, found.command) } : null
    const decideCommand = isDecide(i) ? decideCommandOf(briefs?.paths ?? {}, i) : null
    const decideLink = decideCommand ? deeplinkOf(deeplink, decideCommand) : null
    return brief || decideCommand
      ? { ...i, ...(brief ? { brief } : {}), ...(decideCommand ? { decideCommand, decideLink } : {}) }
      : i
  })
  const state = {
    now: new Date(now()).toISOString(),
    pollMs: POLL_MS,
    notes: slugs.length
      ? notes
      : [...notes, 'no repositories to read: pass --repo owner/name or set repos in cambium config'],
    heartbeat,
    github: { ...github, columns: { ...github.columns, human } },
    traces: traceFile ? traceIndex(traceFile, now()) : null,
    intake: intake && { ...intake, activity: activityOf(traceFile, now()) },
    services: svc,
    cost: { days: costByDay(heartbeat.data, now(), COST_DAYS_SHOWN), flagUsd: heartbeat.data?.costFlagUsd ?? null },
  }
  const full = { ...state, census: census(state, now()) }
  try {
    history?.record(full)
  } catch {}
  return full
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

/** Loopback by name: the usual three, or any `*.localhost` (RFC 6761), which is how `oakgreen proxy` serves canopy. */
const isLoopback = (/** @type {string} */ h) => LOOPBACK.has(h) || h.endsWith('.localhost')

/** Hostname of a Host header, without port or IPv6 brackets. */
export function hostnameOf(/** @type {string | undefined} */ header) {
  if (!header) return ''
  const h = header.trim().toLowerCase()
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'))
  return h.replace(/:\d+$/, '')
}

/** Longest /api/action body read. */
const MAX_BODY = 128 * 1024

/**
 * The request's body, up to `max` bytes; null past it.
 * @param {import('node:http').IncomingMessage} req @param {number} max @returns {Promise<string | null>}
 */
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const parts = []
    let size = 0
    req.on('data', (/** @type {Buffer} */ d) => {
      size += d.length
      if (size <= max) parts.push(d)
    })
    req.on('end', () => resolve(size > max ? null : Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })
}

/** Same length and bytes, in constant time. @param {string} a @param {string} b */
const sameToken = (a, b) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * Request handler. Refuses foreign Host headers so a page elsewhere cannot
 * read local paths through DNS rebinding. Reads are GET/HEAD; the one write
 * is POST /api/action, which also needs a loopback (or no) Origin, a JSON
 * body and the per-start token from /api/session.
 *
 * With `publicUrl` (the HTTPS address a proxy such as `tailscale serve` puts
 * canopy at), its hostname is allowed too, and a request that is neither
 * loopback nor forwarded as HTTPS (`X-Forwarded-Proto`) is redirected there.
 *
 * @param {AppOptions} opts
 * @returns {import('node:http').RequestListener}
 */
export function createHandler(opts) {
  const extra = opts.host?.toLowerCase()
  const pub = opts.publicUrl ? new URL(opts.publicUrl) : null
  const allowed = (/** @type {string} */ h) => isLoopback(h) || h === extra || h === pub?.hostname
  const anyHost = opts.host === '0.0.0.0' || opts.host === '::'
  const token = opts.token ?? randomBytes(24).toString('hex')
  /** @type {Promise<string | null> | null} */
  let login = null
  const loginOf = () => {
    login ??= (opts.login ? opts.login() : Promise.resolve(null)).catch(() => null)
    return login
  }
  return async (req, res) => {
    const send = (/** @type {number} */ status, /** @type {string} */ type, /** @type {string} */ body) => {
      res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    if (pub && !isLoopback(hostnameOf(req.headers.host)) && req.headers['x-forwarded-proto'] !== 'https') {
      // Joined, not resolved: a `//other.host` request path must stay a path on canopy's own origin.
      const path = req.url?.startsWith('/') ? req.url : '/'
      res.writeHead(308, { location: pub.origin + path, 'cache-control': 'no-store' })
      return res.end()
    }
    if (!anyHost && !allowed(hostnameOf(req.headers.host)))
      return send(403, 'text/plain; charset=utf-8', 'forbidden host\n')
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname
    const sendJson = (/** @type {number} */ status, /** @type {unknown} */ body) =>
      send(status, 'application/json; charset=utf-8', JSON.stringify(body))
    if (path === '/api/action') {
      if (req.method !== 'POST') return send(405, 'text/plain; charset=utf-8', 'POST only\n')
      const origin = req.headers.origin
      if (origin) {
        let host = ''
        try {
          host = hostnameOf(new URL(origin).host)
        } catch {}
        if (!allowed(host) && !anyHost) return sendJson(403, { ok: false, error: 'forbidden origin' })
      }
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? '')))
        return sendJson(415, { ok: false, error: 'content-type must be application/json' })
      const given = req.headers['x-canopy-token']
      if (typeof given !== 'string' || !sameToken(given, token))
        return sendJson(403, { ok: false, error: 'missing or stale token: reload the page' })
      try {
        const [status, body] = await act(opts, req, loginOf)
        return sendJson(status, body)
      } catch (err) {
        return sendJson(500, { ok: false, error: /** @type {Error} */ (err).message })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain; charset=utf-8', 'read-only\n')
    if (path === '/' || path === '/index.html') return send(200, 'text/html; charset=utf-8', PAGE)
    const json = async (/** @type {() => Promise<unknown>} */ fn, missing = 'no such trace') => {
      try {
        const body = await fn()
        if (body === null) return send(404, 'application/json; charset=utf-8', JSON.stringify({ error: missing }))
        return send(200, 'application/json; charset=utf-8', JSON.stringify(body))
      } catch (err) {
        return send(
          500,
          'application/json; charset=utf-8',
          JSON.stringify({ error: /** @type {Error} */ (err).message }),
        )
      }
    }
    if (path === '/api/state') return json(() => buildState(opts))
    if (path === '/api/session') return json(async () => ({ token, login: await loginOf() }))
    const { history } = opts
    if (history && path === '/api/history') {
      const h = Number(url.searchParams.get('hours') ?? 24)
      return json(async () => history.query(Number.isFinite(h) ? Math.round(h) : 24))
    }
    const { traces } = opts
    if (traces && path === '/api/traces') return json(async () => traceList(await traces.read()))
    const one = /^\/api\/traces\/([0-9a-f]{32})$/.exec(path)
    if (traces && one) return json(async () => traceDetail(await traces.read(), one[1]))
    const ses = /^\/api\/traces\/([0-9a-f]{32})\/sessions\/([0-9a-f-]{36})$/.exec(path)
    if (traces && opts.sessions && ses && SESSION_ID.test(ses[2])) {
      const { sessions } = opts
      // Only a session the trace names: the page is not a general-purpose reader of local files.
      return json(async () => {
        const f = await traces.read()
        const spans = f.traces.get(ses[1])
        if (!spans?.some((s) => s.name === 'claude.session' && s.attrs['claude.session_id'] === ses[2])) return null
        const { repo, issue } = summarize(ses[1], spans)
        return sessions.find({ repo, issue, sessionId: ses[2] })
      }, 'no such session in this trace')
    }
    const issue = /^\/api\/issue\/([\w.-]+)\/([\w.-]+)\/([1-9]\d{0,9})$/.exec(path)
    if (opts.issues && issue) {
      const { issues, readHeartbeat = defaultReadHeartbeat } = opts
      const slug = `${issue[1]}/${issue[2]}`
      // Only the repos canopy watches, and only what cambium's queue view holds: canopy reads no GitHub itself.
      return json(async () => {
        if (!reposFor(opts.repos, await readHeartbeat(opts.statePath)).includes(slug)) return null
        const read = await issues.issue(slug, Number(issue[3]))
        return read.issue ? read : null
      }, `no copy of ${slug}#${issue[3]} in a watched repo: cambium's queue view holds the issues on its board`)
    }
    return send(404, 'text/plain; charset=utf-8', 'not found\n')
  }
}

/**
 * POST /api/action, past the checks: one inbox action through graft, recorded in the history. The page shows its
 * effect from cambium's next tick, when the queue view is written again.
 *
 * @param {AppOptions} opts @param {import('node:http').IncomingMessage} req
 * @param {() => Promise<string | null>} loginOf
 * @returns {Promise<[number, { ok: true, message: string, at: string } | { ok: false, error: string }]>}
 */
async function act(opts, req, loginOf) {
  const { readHeartbeat = defaultReadHeartbeat, now = Date.now } = opts
  const raw = await readBody(req, MAX_BODY)
  if (raw === null) return [413, { ok: false, error: 'body too large' }]
  let body
  try {
    body = JSON.parse(raw)
  } catch {
    return [400, { ok: false, error: 'body is not JSON' }]
  }
  const watched = reposFor(opts.repos, await readHeartbeat(opts.statePath))
  const a = parseAction(body, watched)
  if (typeof a === 'string') return [400, { ok: false, error: a }]
  if (!opts.writer) return [501, { ok: false, error: 'this canopy has no graft to write with' }]
  // What canopy last read of the issue: its labels (for requeue) and, for an approval, the agent PR that closes it.
  /** @type {any} */
  let view = null
  try {
    view = await opts.queues.get(watched)
  } catch {}
  const same = (/** @type {any} */ i) => i.repo === a.repo && i.number === a.number
  const item = view ? [...Object.values(view.columns ?? {}).flat(), ...(view.stranded ?? [])].find(same) : null
  const pr =
    a.pr ??
    (a.kind === 'approve' || a.kind === 'answer'
      ? (view?.prs ?? []).find((/** @type {any} */ p) => p.repo === a.repo && p.closes?.includes(a.number))?.number
      : undefined)
  const at = new Date(now()).toISOString()
  let message
  try {
    message = await runAction(
      { ...a, ...(pr ? { pr } : {}) },
      {
        graft: opts.writer,
        login: await loginOf(),
        at,
        labels: item ? item.labels : null,
        waits: Boolean(item?.approval),
      },
    )
  } catch (err) {
    const error = /** @type {Error} */ (err).message
    opts.history?.event({ at, level: 'error', message: `${a.kind} ${a.repo}#${a.number} failed: ${error}` })
    return [502, { ok: false, error }]
  }
  opts.history?.event({ at, level: 'action', message, repo: a.repo, issue: a.number })
  return [200, { ok: true, message, at }]
}

/** @param {AppOptions} opts */
export const createApp = (opts) => createServer(createHandler(opts))
