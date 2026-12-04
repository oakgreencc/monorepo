// @ts-check
// The Intake tab's model: pure functions from /api/state (mycelium's status and its mycelium.intake spans) to what
// the tab draws. They use nothing but their arguments, format.mjs and the constants below, because page.mjs inlines
// their source with `toString()` and the constants as JSON; tests call them directly.
import { ago, dur, plural } from './format.mjs'

export const SOURCE_LABEL = {
  discord: 'Discord',
  asc: 'App Store reviews',
  testflight: 'TestFlight feedback',
  play: 'Google Play reviews',
  vitals: 'Android vitals',
  'device-logs': 'In-app bug reports',
}
export const SOURCE_READS = {
  discord: 'channel messages and forum posts',
  asc: 'customer reviews',
  testflight: 'tester feedback and crashes',
  play: 'reviews from the last week',
  vitals: 'crash and ANR clusters',
  'device-logs': 'reports sent from the app',
}
/** A source's state as a tone and a word. */
export const SOURCE_STATE = {
  ok: ['ok', 'polling'],
  waiting: ['', 'first pass due'],
  failing: ['err', 'failing'],
  overdue: ['warn', 'overdue'],
  stopped: ['', 'stopped'],
}

/** A source's name for people: its label, else its key. @param {string} n */
export function sourceLabel(n) {
  return /** @type {Record<string, string>} */ (SOURCE_LABEL)[n] || n
}
/** A configured source that needs a look. @param {any} src */
export function srcTrouble(src) {
  return src.state === 'failing' || src.state === 'overdue'
}
/** What a pass or a window filed: "2 opened, 3 comments", or "nothing new". @param {any} c */
export function filedText(c) {
  const bits = [
    c.created ? c.created + ' opened' : null,
    c.commented ? plural(c.commented, 'comment', 'comments') : null,
  ].filter(Boolean)
  return bits.length ? bits.join(', ') : 'nothing new'
}

/**
 * The Intake tab's badge: configured sources, amber when one is failing or late, or mycelium is not running.
 * @param {any} s /api/state
 * @returns {[n: number | string, attn: boolean, why: string]}
 */
export function intakeBadge(s) {
  const it = s.intake
  if (!it) return ['–', false, 'This canopy server reads no mycelium status; restart it to pick up the new version.']
  if (it.status !== 'ok') return ['–', it.status !== 'missing', it.message]
  const on = it.data.sources.filter((/** @type {any} */ x) => x.configured),
    bad = on.filter(srcTrouble)
  const why =
    plural(on.length, 'source', 'sources') +
    ' configured' +
    (bad.length ? ', ' + bad.map((/** @type {any} */ x) => x.name + ' ' + x.state).join(', ') : '') +
    (it.running ? '' : '; mycelium is not running')
  return [on.length, bad.length > 0 || !it.running, why]
}

/**
 * What the tab shows in place of its body when mycelium's status can't be shown: a calm note or an error banner;
 * null when it can. `stopped` heads the banner over a readable status that says why mycelium may be down.
 * @param {any} s /api/state
 */
export function intakeBlock(s) {
  const it = s.intake
  if (!it)
    return {
      calm: [
        'No intake view yet.',
        'This canopy server predates the Intake tab; restart it to pick up the new version.',
      ],
    }
  if (it.status === 'missing') return { calm: ['mycelium is not reporting here.', it.message] }
  if (it.status !== 'ok')
    return {
      error: [
        it.status === 'unknown-version' ? 'mycelium status version mismatch: ' : "Can't read mycelium's status: ",
        it.message,
      ],
    }
  return null
}

/**
 * The Intake tab's figures: sources configured and in trouble, filings over the last day per configured source, and
 * where mycelium files and whom it answers.
 * @param {any} s /api/state @param {number} now
 */
export function intakeFigures(s, now) {
  const it = s.intake,
    d = it.data,
    act = it.activity
  const on = d.sources.filter((/** @type {any} */ x) => x.configured),
    bad = on.filter(srcTrouble)
  const sources = {
    n: on.length,
    of: 'of ' + d.sources.length + ' configured',
    bad: bad.length ? plural(bad.length, 'needs', 'need') + ' a look' : null,
    up:
      (d.stoppedAt
        ? 'stopped ' + ago(d.stoppedAt, now)
        : 'up ' + (d.startedAt ? dur(now - Date.parse(d.startedAt)) : '–')) + (d.pid ? ' · pid ' + d.pid : ''),
    upTitle: d.startedAt ? 'Started ' + d.startedAt : null,
  }
  let day
  if (!act)
    day = {
      note:
        s.traces && s.traces.status !== 'ok'
          ? s.traces.message
          : 'Tracing is off, so there are no filings to count. mycelium records each one when OTEL_EXPORTER_OTLP_ENDPOINT is set.',
    }
  else {
    const rows = [...new Set(on.map((/** @type {any} */ x) => x.name))].map((name) => ({
      name,
      c: (act.bySource[name] || {}).day || { created: 0, commented: 0, failed: 0 },
    }))
    const sum = (/** @type {string} */ k) => rows.reduce((n, r) => n + r.c[k], 0)
    const max = Math.max(1, ...rows.map((r) => r.c.created + r.c.commented))
    day = {
      note: null,
      sub: plural(sum('created'), 'issue', 'issues') + ' opened · ' + plural(sum('commented'), 'comment', 'comments'),
      rows: rows.map((r) => {
        const n = r.c.created + r.c.commented
        return {
          label: sourceLabel(r.name),
          n,
          width: n ? Math.round((n / max) * 100) + '%' : null,
          title: sourceLabel(r.name) + ': ' + filedText(r.c) + (r.c.failed ? ', ' + r.c.failed + ' failed' : ''),
        }
      }),
      failed: sum('failed') ? plural(sum('failed'), 'filing', 'filings') + ' failed' : null,
    }
  }
  const into = {
    repos: d.repos.map((/** @type {string} */ r) => ({
      name: r,
      url: 'https://github.com/' + r + '/issues?q=is%3Aopen+label%3Aq%3Aintake',
    })),
    waiting: plural(s.github.columns.intake.length, 'issue', 'issues') + ' awaiting triage',
    notify: d.notify
      ? {
          channels: d.notify.channels.map(sourceLabel).join(', '),
          failed: d.notify.last && !d.notify.last.ok ? d.notify.last.error || '' : null,
        }
      : null,
  }
  return { sources, day, into }
}

/**
 * The configured sources' table, one row each, and the sources not configured with what each needs. `multi`: the
 * sources span more than one project, so each row names its own.
 * @param {any} s /api/state @param {number} now
 */
export function sourceRows(s, now) {
  const d = s.intake.data,
    act = s.intake.activity
  const on = d.sources.filter((/** @type {any} */ x) => x.configured),
    off = d.sources.filter((/** @type {any} */ x) => !x.configured)
  const multi = new Set(on.concat(off).map((/** @type {any} */ x) => x.project)).size > 1
  const filed = (/** @type {string} */ name, /** @type {string} */ w) => {
    if (!act) return { n: null }
    const c = (act.bySource[name] || {})[w]
    if (!c) return { n: 0, none: true }
    const n = c.created + c.commented
    return {
      n,
      title: filedText(c) + (c.failed ? ', ' + c.failed + ' failed' : ''),
      failed: c.failed ? ' · ' + c.failed + ' failed' : null,
    }
  }
  const rows = on.map((/** @type {any} */ x) => {
    const [tone, word] = /** @type {Record<string, string[]>} */ (SOURCE_STATE)[x.state] || ['', x.state]
    const l = x.last,
      next = x.nextAt ? Date.parse(x.nextAt) - now : null
    return {
      name: x.name,
      tone,
      word,
      project: multi && x.project ? x.project : null,
      target: x.target || null,
      reads: /** @type {Record<string, string>} */ (SOURCE_READS)[x.name] || '',
      every: x.intervalMs ? dur(x.intervalMs) : '–',
      last: l
        ? {
            at: l.at,
            ago: ago(l.at, now),
            ok: l.ok,
            filed: filedText(l),
            skipped: l.skipped ? l.skipped + ' skipped' : null,
            took: l.ms != null ? ' · took ' + dur(l.ms) : null,
          }
        : null,
      next:
        x.state === 'stopped' || next == null
          ? null
          : x.state === 'overdue'
            ? { tone: 'warn', text: 'late by ' + dur(-(/** @type {number} */ (next))), at: x.nextAt }
            : { tone: null, text: next > 0 ? 'in ' + dur(next) : 'due now', at: x.nextAt },
      day: filed(x.name, 'day'),
      week: filed(x.name, 'week'),
      error: l && l.error ? l.error : null,
    }
  })
  const offRows = off.map((/** @type {any} */ x) => ({
    name: x.name,
    project: multi && x.project ? x.project : null,
    needs: (x.needs || 'not configured').replace('not configured; set ', 'needs '),
  }))
  return { rows, off: offRows }
}

/**
 * Recent filings, newest first: when, from which source, what it did, and the issue it touched. An issue with no
 * repo of its own is in the one repo mycelium files into, when there is just one.
 * @param {any} s /api/state @param {number} now
 */
export function filingRows(s, now) {
  const d = s.intake.data,
    act = s.intake.activity
  const tr = s.traces
  if (!act)
    return {
      note:
        tr && tr.status !== 'ok'
          ? tr.message
          : 'Tracing is off. Filings show here once mycelium exports spans to the collector canopy reads.',
    }
  if (!act.recent.length) return { note: 'mycelium has filed nothing in the traces canopy holds.', empty: true }
  const ACTION = { create: ['ok', 'opened'], comment: ['', 'commented'] }
  return {
    note: null,
    rows: act.recent.map((/** @type {any} */ f) => {
      const [tone, word] = f.failed
        ? ['err', 'failed']
        : /** @type {Record<string, string[]>} */ (ACTION)[f.action] || ['', f.action || '?']
      const repo = f.repo || (d.repos.length === 1 ? d.repos[0] : null)
      return {
        at: new Date(f.at).toISOString(),
        ago: ago(new Date(f.at).toISOString(), now),
        source: sourceLabel(f.source),
        tone,
        word,
        issue: f.issue
          ? {
              url: repo ? 'https://github.com/' + repo + '/issues/' + f.issue : null,
              text: (repo && d.repos.length > 1 ? repo.split('/')[1] : '') + '#' + f.issue,
            }
          : null,
        traceId: f.traceId,
        externalId: f.externalId || '–',
      }
    }),
  }
}
