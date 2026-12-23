// @ts-check
// The one count of the loop every part of the page agrees on: how many items need you, how many are being worked,
// ready, parked, in review and awaiting release, and one verdict over them. The functions use nothing but their
// arguments and each other, and the constants are plain values, because page.mjs inlines this module's source with
// `toString()` (and the constants as JSON); the server adds `census(state, now)` to /api/state, and tests call them
// directly.

/** An error event this recent turns the verdict to `warn`. */
export const RECENT_ERROR_MS = 15 * 60_000
/** A cambium span this recent means tracing is on. */
export const TRACING_WINDOW_MS = 24 * 3_600_000

/** What each census figure counts, in plain English: the page shows these as tooltips. */
export const DEFS = {
  verdict:
    'The loop in one word: down (no fresh heartbeat), warn (a step or a GitHub read failed, a recent error, cambium paused, or no room on the host for another worker), working (workers running or work ready), waiting (only you can move it) or idle.',
  needsYou:
    'Items only a person can move: issues in q:human, issues stranded when their agent PR closed unmerged, and issues whose spend is over the cost flag with no merged PR.',
  working: "Live worker processes on this host, against cambium's task cap.",
  ready: 'Issues cambium can pick up now: awaiting triage (q:intake) or queued for a worker (q:task, not yet running).',
  parked:
    'Issues triage deferred (wait:deferred), and issues in any queue held by an open "blocked by" issue. cambium resumes them; they need nothing from you.',
  review: 'Open agent/* pull requests: written, waiting on checks, review or the merge queue.',
  release: 'Closed issues whose PR merged but are still in q:promote: merged, not yet released.',
  ci: 'The workflows cambium watches on each repo, by their newest run: passing, failing or not known.',
  github: 'Whether cambium read every repository from GitHub without error.',
  tracing: "Whether cambium's spans reached the trace file in the last 24 hours.",
  spend: "What workers cost, from cambium's ledger: today (UTC) and the last 7 days.",
}

/** The earliest of some ISO times, or null. @param {(string | null | undefined)[]} times */
export function earliest(times) {
  let best = null
  let bestMs = Infinity
  for (const t of times) {
    const ms = t ? Date.parse(t) : NaN
    if (Number.isFinite(ms) && ms < bestMs) {
      best = t
      bestMs = ms
    }
  }
  return best || null
}

/** Count with the right noun. @param {number} n @param {string} one @param {string} many */
export function countOf(n, one, many) {
  return n + ' ' + (n === 1 ? one : many)
}

/**
 * The census of `/api/state` (without its own `census`).
 * @param {any} state @param {number} now epoch ms
 */
export function census(state, now) {
  const hb = state.heartbeat || {}
  const d = hb.data || null
  const gh = state.github || {}
  const cols = gh.columns || {}
  const col = (/** @type {string} */ k) => cols[k] || []
  const human = col('human')
  const stranded = gh.stranded || []
  const flagged = gh.flagged || []
  const inbox = [...human, ...stranded, ...flagged]
  const needsYou = {
    n: inbox.length,
    oldestAt: earliest(inbox.map((/** @type {any} */ i) => i.createdAt || i.updatedAt)),
  }
  const workers = d ? (d.workers || []).filter((/** @type {any} */ w) => w.alive !== false) : []
  const working = { n: workers.length, cap: d && d.caps && d.caps.task != null ? d.caps.task : null }
  const ready = { n: col('intake').length + col('task').length }
  const parked = { n: col('waiting').length }
  const review = { n: (gh.prs || []).length }
  const promote = col('promote')
  const release = {
    n: promote.length,
    oldestAt: earliest(promote.map((/** @type {any} */ i) => i.closedAt || i.updatedAt)),
  }

  const ci = { passing: 0, failing: 0, unknown: 0, total: 0 }
  for (const r of (d && d.repos) || [])
    for (const w of r.watch || []) {
      ci.total++
      if (w.state === 'green') ci.passing++
      else if (w.state === 'red') ci.failing++
      else ci.unknown++
    }

  // A paused read (the GraphQL budget spent) is waiting, not failing.
  const failingRepos = new Map()
  // A repo with no board because cambium's queue view is missing is that problem, not a failing GitHub read.
  for (const r of gh.repos || [])
    if (!r.ok && (r.fetchedAt || !gh.problem)) failingRepos.set(r.slug, r.error || 'read failed')
  for (const r of (d && d.repos) || [])
    if (!r.ok && !r.pausedUntil && r.slug && !failingRepos.has(r.slug))
      failingRepos.set(r.slug, r.error || 'cambium could not read it')
  const events = (d && d.events) || []
  const errors = events.filter((/** @type {any} */ e) => e && e.level === 'error' && e.at)
  const lastErrorEvent = errors.reduce(
    (/** @type {any} */ a, /** @type {any} */ e) => (!a || Date.parse(e.at) > Date.parse(a.at) ? e : a),
    null,
  )
  const ghErrorEvent = errors
    .filter((/** @type {any} */ e) => /graphql|github|rate limit|\bread\b/i.test(e.msg || ''))
    .reduce((/** @type {any} */ a, /** @type {any} */ e) => (!a || Date.parse(e.at) > Date.parse(a.at) ? e : a), null)
  const failing = [...failingRepos.keys()]
  const github = {
    ok: failing.length === 0,
    failing,
    lastErrorAt: failing.length ? new Date(now).toISOString() : ghErrorEvent ? ghErrorEvent.at : null,
    lastError: failing.length
      ? failing[0] + ': ' + failingRepos.get(failing[0])
      : ghErrorEvent
        ? ghErrorEvent.msg || null
        : null,
  }

  const tr = state.traces
  const lastSpanMs = tr && tr.status === 'ok' && typeof tr.lastCambiumAt === 'number' ? tr.lastCambiumAt : null
  const tracing = {
    on: lastSpanMs != null && now - lastSpanMs <= TRACING_WINDOW_MS,
    lastSpanAt: lastSpanMs != null ? new Date(lastSpanMs).toISOString() : null,
  }

  const days = (state.cost && state.cost.days) || []
  const spend = {
    today: days.length ? days[days.length - 1].total || 0 : 0,
    week: Math.round(days.reduce((/** @type {number} */ a, /** @type {any} */ x) => a + (x.total || 0), 0) * 1e6) / 1e6,
  }

  const parts = { needsYou, working, ready, parked, review, release, ci, github, tracing, spend }
  return { verdict: verdictOf(state, parts, now, lastErrorEvent), ...parts }
}

/**
 * The one-line verdict: down, warn, working, waiting or idle, with a sentence of detail.
 * @param {any} state @param {any} c the census parts @param {number} now @param {any} lastError newest error event
 * @returns {{ tone: 'working' | 'idle' | 'waiting' | 'warn' | 'down', text: string, detail: string }}
 */
export function verdictOf(state, c, now, lastError) {
  const hb = state.heartbeat || {}
  const d = hb.data
  if (hb.status !== 'ok' || !d)
    return {
      tone: 'down',
      text: 'Down — no heartbeat',
      detail: hb.message || 'canopy cannot read cambium’s heartbeat.',
    }
  if (hb.stale)
    return { tone: 'down', text: 'Down — cambium has stopped ticking', detail: hb.message || 'No recent tick.' }
  const failedSteps = (d.steps || []).filter((/** @type {any} */ s) => !s.ok)
  if (failedSteps.length)
    return {
      tone: 'warn',
      text: 'Trouble — ' + failedSteps.map((/** @type {any} */ s) => s.name).join(', ') + ' failed in the last tick',
      detail: failedSteps.map((/** @type {any} */ s) => s.name + ': ' + (s.error || 'no reason given')).join('; '),
    }
  if (!c.github.ok)
    return {
      tone: 'warn',
      text: 'Trouble — GitHub reads failing for ' + c.github.failing.join(', '),
      detail: c.github.lastError || 'A repository could not be read; what is shown may be out of date.',
    }
  if (lastError && now - Date.parse(lastError.at) <= RECENT_ERROR_MS)
    return {
      tone: 'warn',
      text: 'Trouble — an error in the last 15 minutes',
      detail:
        (lastError.repo && lastError.issue ? lastError.repo + '#' + lastError.issue + ': ' : '') +
        (lastError.msg || ''),
    }
  if (d.mode && d.mode !== 'running')
    return {
      tone: 'warn',
      text: 'cambium is ' + d.mode,
      detail:
        d.mode === 'paused'
          ? 'It reads and reports but starts nothing and moves no labels.'
          : 'It finishes what is running and starts nothing new.',
    }
  const held = d.startsHeld || []
  if (held.length)
    return {
      tone: 'warn',
      text: 'Held — this host has no room for another worker',
      detail: held.join('; ') + '. cambium starts none until it does; running workers carry on.',
    }
  if (c.working.n > 0 || c.ready.n > 0)
    return {
      tone: 'working',
      text: 'Working — ' + countOf(c.working.n, 'worker', 'workers') + (c.ready.n ? ', ' + c.ready.n + ' ready' : ''),
      detail:
        (c.working.n
          ? countOf(c.working.n, 'worker is', 'workers are') +
            ' running' +
            (c.working.cap != null ? ' (task cap ' + c.working.cap + ')' : '')
          : 'No worker is running yet') +
        '; ' +
        countOf(c.ready.n, 'issue is', 'issues are') +
        ' ready to work' +
        (c.needsYou.n ? '; ' + countOf(c.needsYou.n, 'item needs', 'items need') + ' you.' : '.'),
    }
  if (c.needsYou.n > 0)
    return {
      tone: 'waiting',
      text: 'Idle — the loop is waiting on you',
      detail:
        'Nothing is ready to work; ' +
        countOf(c.needsYou.n, 'item needs', 'items need') +
        ' an answer before cambium can continue.',
    }
  return {
    tone: 'idle',
    text: 'Idle — nothing to do',
    detail:
      'No work is queued and nothing needs you' +
      (c.parked.n ? '; ' + countOf(c.parked.n, 'issue is', 'issues are') + ' parked.' : '.'),
  }
}
