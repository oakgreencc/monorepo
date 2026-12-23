// @ts-check
// The Health tab's model and the page chrome around every tab (header, banners, tab badges): pure functions from
// /api/state to what is drawn. They use nothing but their arguments and the other view functions page.mjs embeds
// alongside them (format.mjs, queue-view.mjs, intake-view.mjs) because page.mjs inlines their source with
// `toString()`; tests call them directly.
import { ago, dur, homeless, plural, until } from './format.mjs'
import { inFlight, needsYou, wallClock } from './queue-view.mjs'
import { intakeBadge } from './intake-view.mjs'

/**
 * A banner: `lead` in bold, then `parts`, each text or a link.
 * @typedef {{ url: string | null | undefined, text: string }} LinkPart
 * @typedef {{ tone: '' | 'warn' | 'err', lead: string | null, parts: (string | LinkPart | null)[], queues?: boolean }} Banner
 *   `queues`: the banner about cambium's queue view itself (missing, another version, old).
 */

/**
 * The page's one health word: the worst of no heartbeat, a failed step, a killed worker, a red watched workflow
 * (all `err`), then a stale tick, a mode other than running, worker starts held for want of room on the host, a paused read, no usable queue view, a failed GitHub read
 * (cambium's), an error event in the last 15 minutes (`warn`).
 * @param {any} s /api/state
 * @returns {[tone: 'ok' | 'warn' | 'err', why: string]}
 */
export function healthOf(s) {
  const hb = s.heartbeat,
    d = hb.data
  if (hb.status !== 'ok' || !d) return ['err', 'no readable heartbeat']
  const failedSteps = d.steps.filter((/** @type {any} */ st) => !st.ok).map((/** @type {any} */ st) => st.name)
  if (failedSteps.length) return ['err', failedSteps.join(', ') + ' failed in the last tick']
  if (d.workers.some((/** @type {any} */ w) => w.killedReason)) return ['err', 'a worker was killed']
  const red = d.repos.flatMap((/** @type {any} */ r) =>
    r.watch.filter((/** @type {any} */ w) => w.state === 'red').map((/** @type {any} */ w) => w.workflow),
  )
  if (red.length) return ['err', red.join(', ') + ' red']
  if (hb.stale) return ['warn', 'no recent tick']
  if (d.mode !== 'running') return ['warn', 'cambium is ' + d.mode]
  if ((d.startsHeld || []).length) return ['warn', 'no worker starts: ' + d.startsHeld.join('; ')]
  const paused = d.repos.filter((/** @type {any} */ r) => r.pausedUntil).map((/** @type {any} */ r) => r.slug)
  if (paused.length) return ['warn', 'reads paused for ' + paused.join(', ')]
  if (s.github && s.github.problem && !(s.github.repos || []).some((/** @type {any} */ r) => r.fetchedAt))
    return ['warn', 'no queue view from cambium']
  const failed = [
    ...new Set([
      ...((s.github && s.github.repos) || [])
        .filter((/** @type {any} */ r) => !r.ok && (r.fetchedAt || !s.github.problem))
        .map((/** @type {any} */ r) => r.slug),
      ...d.repos.filter((/** @type {any} */ r) => !r.ok && !r.pausedUntil).map((/** @type {any} */ r) => r.slug),
    ]),
  ]
  if (failed.length) return ['warn', 'GitHub read failed for ' + failed.join(', ')]
  const now = Date.parse(s.now) || Date.now()
  const errors = d.events.filter(
    (/** @type {any} */ e) => e && e.level === 'error' && now - Date.parse(e.at) <= 15 * 60_000,
  )
  if (errors.length)
    return [
      'warn',
      plural(errors.length, 'error', 'errors') + ' in the last 15 min: ' + (errors[errors.length - 1].msg || ''),
    ]
  return ['ok', 'healthy']
}

/**
 * The header line: cambium's mode, host, last and next tick, and when the queues were read.
 * @param {any} s @param {number} now
 */
export function headerOf(s, now) {
  const hb = s.heartbeat,
    d = hb.data,
    gh = s.github
  const MODE = { running: 'ok', draining: 'warn', paused: 'warn' }
  let next = null
  if (d && d.tick.nextAt && !hb.stale) {
    const left = Date.parse(d.tick.nextAt) - now
    next = left > 0 ? 'next in ' + dur(left) : 'next tick due now'
  }
  return {
    cambium: d
      ? {
          mode: d.mode,
          tone: /** @type {Record<string, string>} */ (MODE)[d.mode] || '',
          host: (d.host || '?') + (d.pid ? ' · pid ' + d.pid : ''),
          tick:
            'tick ' +
            (d.tick.n ?? '–') +
            ' · ' +
            ago(d.tick.finishedAt, now) +
            (d.tick.durationMs != null ? ' · took ' + dur(d.tick.durationMs) : ''),
          stale: !!hb.stale,
          next,
        }
      : null,
    read: gh.fetchedAt ? 'queues read by cambium ' + ago(gh.fetchedAt, now) : 'cambium has not read the queues yet',
    readTitle:
      "Queues and issues from cambium's queue view, written every tick" +
      (gh.fetchedAt ? ' (read ' + gh.fetchedAt + ')' : '') +
      '. canopy reads nothing from GitHub itself.',
  }
}

/**
 * The banners over every tab, worst first: the heartbeat, worker starts held for want of room on the host, a missing or old queue view, a failed read, each repo cambium could
 * not read (or paused), each red watched workflow, and any notes.
 * @param {any} s @param {number} now
 * @returns {Banner[]}
 */
export function bannersOf(s, now) {
  /** @type {Record<string, string>} */
  const HB_TITLE = {
    missing: 'No heartbeat yet',
    unreadable: "Can't read the heartbeat",
    'unknown-version': 'Heartbeat version mismatch',
  }
  /** @type {Banner[]} */
  const out = []
  const hb = s.heartbeat
  if (hb.status !== 'ok')
    out.push({
      tone: 'err',
      lead: (HB_TITLE[hb.status] || 'Heartbeat ' + hb.status) + ': ',
      parts: [hb.message],
    })
  else if (hb.stale) out.push({ tone: 'warn', lead: 'cambium may have stopped: ', parts: [hb.message] })
  const held = (hb.data && hb.data.startsHeld) || []
  if (held.length && !hb.stale)
    out.push({
      tone: 'warn',
      lead: 'cambium is starting no workers: ',
      parts: [held.join('; ') + '. Running workers carry on; it checks again every tick.'],
    })
  if (s.github.problem)
    out.push({ tone: 'warn', lead: "cambium's queue view: ", parts: [s.github.problem], queues: true })
  // A repo cambium never read is already explained by the queue-view banner when there is one.
  for (const r of s.github.repos)
    if (!r.ok && (r.fetchedAt || !s.github.problem))
      out.push({
        tone: 'err',
        lead: 'GitHub read failed for ' + r.slug + ': ',
        parts: [
          r.error,
          r.fetchedAt
            ? '. Showing what it returned ' + ago(r.fetchedAt, now) + '.'
            : ". Its issues and PRs aren't shown.",
        ],
      })
  for (const r of (hb.data && hb.data.repos) || []) {
    if (r.pausedUntil)
      out.push({
        tone: '',
        lead: 'Reads paused for ' + r.slug + ': ',
        parts: [
          r.pausedFor === 'errors'
            ? 'GitHub keeps answering with server errors, so cambium backs off and reads again ' +
              until(r.pausedUntil, now) +
              '.'
            : 'the GraphQL budget is spent, so cambium waits for it to reset ' +
              until(r.pausedUntil, now) +
              '. Nothing is failing.',
        ],
      })
    else if (!r.ok)
      out.push({ tone: 'warn', lead: 'cambium could not read ' + r.slug + ': ', parts: [r.error || 'no reason given'] })
    for (const w of r.watch)
      if (w.state === 'red')
        out.push({
          tone: 'err',
          lead: w.workflow + ' is red' + (w.branch ? ' on ' + w.branch : '') + ' in ' + r.slug + ': ',
          parts: [
            w.run && w.run.url ? { url: w.run.url, text: 'the newest run' } : 'the newest run',
            ' concluded ' + ((w.run && w.run.conclusion) || 'failing'),
            w.issue ? ' · ' : null,
            w.issue
              ? { url: 'https://github.com/' + r.slug + '/issues/' + w.issue, text: 'watch issue #' + w.issue }
              : null,
          ],
        })
  }
  for (const n of s.notes || []) out.push({ tone: '', lead: null, parts: [n] })
  return out
}

/**
 * The last tick in words: which one, when it finished, how long it took, and when the next is due; the slowest steps
 * (a second or more), each failed step with its error, then every step for whoever wants them all.
 * @param {any} d the heartbeat's data @param {number} now
 */
export function tickOf(d, now) {
  const t = d.tick || {},
    steps = d.steps || []
  const failed = steps.filter((/** @type {any} */ st) => !st.ok)
  return {
    head: [
      t.n != null ? 'Tick ' + t.n : 'Last tick',
      t.finishedAt ? 'finished ' + ago(t.finishedAt, now) : 'not finished',
      t.durationMs != null ? 'took ' + dur(t.durationMs) : null,
      t.nextAt
        ? 'next ' + (Date.parse(t.nextAt) > now ? until(t.nextAt, now) : 'overdue since ' + ago(t.nextAt, now))
        : null,
    ]
      .filter(Boolean)
      .join(' · '),
    verdict: failed.length
      ? { tone: 'err', text: failed.length + ' of ' + steps.length + ' steps failed' }
      : { tone: 'ok', text: steps.length ? 'all ' + steps.length + ' steps ok' : 'no steps reported' },
    slow: steps
      .filter((/** @type {any} */ st) => st.ok && st.ms >= 1000)
      .sort((/** @type {any} */ x, /** @type {any} */ y) => y.ms - x.ms)
      .slice(0, 3)
      .map((/** @type {any} */ st) => st.name + ' ' + dur(st.ms)),
    errors: failed.map((/** @type {any} */ st) => st.name + ': ' + (st.error || 'failed')),
    steps: steps.map((/** @type {any} */ st) => ({
      name: st.name,
      tone: st.ok ? '' : 'err',
      title: st.error || '',
      took: st.ms != null ? dur(st.ms) : '',
    })),
  }
}

/**
 * The task slots in words, for the Workers heading: "1 of 2 task slots in use, dispatch cap 1".
 * @param {any} d the heartbeat's data
 */
export function slotsOf(d) {
  const caps = d.caps || {}
  if (caps.task == null) return null
  const live = d.workers.filter((/** @type {any} */ w) => w.alive && w.phase === 'task').length
  return live + ' of ' + caps.task + ' task slots in use' + (caps.dispatch ? ', dispatch cap ' + caps.dispatch : '')
}

/**
 * Each repo cambium reads: whether its last read worked and the GraphQL budget left.
 * @param {any} d the heartbeat's data @param {number} now
 */
export function repoRows(d, now) {
  return d.repos.map((/** @type {any} */ r) => {
    const read = r.pausedUntil
      ? { tone: 'warn', word: 'paused', title: r.error || '' }
      : r.ok
        ? { tone: 'ok', word: 'read', title: null }
        : { tone: 'err', word: 'read failed', title: r.error || '' }
    const rl = r.rateLimit
    const budget =
      r.pausedUntil && r.pausedFor !== 'errors'
        ? { text: 'spent · resets ' + until(r.pausedUntil, now), reset: null, title: null, faint: false }
        : rl
          ? {
              text: rl.remaining.toLocaleString() + ' left',
              reset: rl.resetAt ? ' · resets ' + until(rl.resetAt, now) : null,
              title: rl.cost != null ? 'Each read costs ' + rl.cost : null,
              faint: false,
            }
          : { text: 'not reported', reset: null, title: null, faint: true }
    return { slug: r.slug, url: 'https://github.com/' + r.slug, read, budget }
  })
}

/**
 * What cambium watches between ticks, one row each: every watched CI workflow (its newest run's state) and every
 * PR stalled armed, green and blocked.
 * @param {any} d the heartbeat's data @param {number} now
 */
export function watchRows(d, now) {
  const WATCH = { green: ['ok', 'passing'], red: ['err', 'failing'], unknown: ['', 'unknown'] }
  return d.repos.flatMap((/** @type {any} */ r) => [
    ...(r.watch || []).map((/** @type {any} */ w) => {
      const [tone, word] = /** @type {Record<string, string[]>} */ (WATCH)[w.state] || WATCH.unknown
      return {
        repo: r.slug,
        kind: 'workflow',
        name: w.workflow + (w.branch ? ' @ ' + w.branch : ''),
        url: (w.run && w.run.url) || null,
        tone,
        word,
        title: w.run && w.run.conclusion ? 'newest run: ' + w.run.conclusion : 'no completed run read yet',
        issue: w.issue ? { url: 'https://github.com/' + r.slug + '/issues/' + w.issue, text: '#' + w.issue } : null,
        detail: w.checkedAt ? 'checked ' + ago(w.checkedAt, now) : 'not checked yet',
        error: w.error || null,
      }
    }),
    ...(r.stalls || []).map((/** @type {any} */ p) => ({
      repo: r.slug,
      kind: 'merge stall',
      name: '#' + p.number + ' ' + p.title,
      url: p.url,
      tone: 'warn',
      word: 'stalled',
      title: p.reason,
      issue: null,
      detail: 'armed, green and blocked for ' + dur(p.minutes * 60000),
      error: null,
    })),
  ])
}

/**
 * The oakgreen services on this machine (`oakgreen services --json`), one row each with its state in a word.
 * @param {any} sv /api/state's `services`: `{ status: 'ok', list }` or `{ status: 'error', message }`
 */
export function serviceRows(sv) {
  if (!sv || sv.status !== 'ok') return null
  return sv.list.map((/** @type {any} */ x) => {
    const [tone, word] = !x.installed
      ? ['', x.optional ? 'not set up' : 'not installed']
      : !x.loaded
        ? ['err', 'stopped']
        : x.interval
          ? ['ok', 'scheduled']
          : x.pid != null
            ? ['ok', 'running']
            : ['err', 'not running']
    return {
      name: x.name,
      what: x.what || '',
      tone,
      word,
      detail: [
        x.pid != null ? 'pid ' + x.pid : null,
        x.interval ? 'every ' + dur(x.interval * 1000) : null,
        x.lastExit != null && x.lastExit !== 0 ? 'last exit ' + x.lastExit : null,
      ]
        .filter(Boolean)
        .join(' · '),
      exitTone: x.lastExit != null && x.lastExit !== 0 ? 'warn' : '',
    }
  })
}

/**
 * The workers on this host, one row each, with their log paths.
 * @param {any} d the heartbeat's data @param {number | null | undefined} ageMs
 */
export function workerRows(d, ageMs) {
  return d.workers.map((/** @type {any} */ w) => {
    const c = wallClock(w, ageMs)
    return {
      repo: w.repo,
      issue: w.issue,
      url: w.repo && w.issue ? 'https://github.com/' + w.repo + '/issues/' + w.issue : null,
      name: (w.repo || '') + '#' + (w.issue ?? '?'),
      phase: w.phase || '–',
      attempt: w.attempt ?? '–',
      pid: w.pid ?? '–',
      alive: !!w.alive,
      killed: w.killedReason || null,
      pct: c.pct,
      tone: c.tone,
      elapsed: dur(c.elapsed),
      cap: ' / ' + dur(w.wallClockMs),
      branch: w.branch || '–',
      logs: [w.logs.stdout, w.logs.stderr]
        .filter(Boolean)
        .map((/** @type {string} */ l) => ({ path: l, short: homeless(l) })),
    }
  })
}

/**
 * The newest 60 events, newest first.
 * @param {any} d the heartbeat's data
 */
export function eventRows(d) {
  return d.events
    .slice()
    .reverse()
    .map((/** @type {any} */ e) => ({
      at: e.at || '',
      time: e.at ? new Date(e.at).toLocaleTimeString([], { hour12: false }) : '–',
      level: e.level || '',
      tone: e.level === 'error' ? 'err' : e.level === 'warn' ? 'warn' : 'faint',
      where: e.repo && e.issue ? e.repo.split('/')[1] + '#' + e.issue + ' ' : null,
      msg: e.msg || '',
    }))
}

/**
 * The tab strip's badges: the inbox count, issues queued, health, traced runs, live workers, intake sources.
 * @param {any} s /api/state
 */
export function tabsOf(s) {
  const tr = s.traces,
    traced = tr && tr.status === 'ok'
  const lvN = s.heartbeat.data
    ? (s.heartbeat.data.workers || []).filter((/** @type {any} */ w) => w.alive !== false).length
    : null
  const evs = s.heartbeat.data ? s.heartbeat.data.events || [] : null
  const evErr = evs ? evs.filter((/** @type {any} */ e) => e.level === 'error').length : 0
  const [iN, iAttn, iWhy] = intakeBadge(s)
  return {
    human: needsYou(s.github),
    queued: inFlight(s.github),
    health: healthOf(s),
    traces: {
      n: traced ? tr.total : '–',
      attn: !!(traced && tr.errored),
      why: traced
        ? plural(tr.total, 'run', 'runs') + ' traced' + (tr.errored ? ', ' + tr.errored + ' with a failed span' : '')
        : (tr && tr.message) || 'tracing is off',
    },
    live: {
      n: lvN == null ? '–' : lvN,
      why: lvN == null ? 'no heartbeat' : plural(lvN, 'worker', 'workers') + ' running now',
    },
    events: {
      n: evs == null ? '–' : evErr || evs.length,
      attn: evErr > 0,
      why:
        evs == null
          ? 'no heartbeat'
          : evErr
            ? plural(evErr, 'error', 'errors') + ' among the last ' + plural(evs.length, 'event', 'events')
            : plural(evs.length, 'event', 'events') + ', none an error',
    },
    intake: { n: iN, attn: iAttn, why: iWhy },
  }
}
