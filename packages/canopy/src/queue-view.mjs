// @ts-check
// The Queue tab's model: pure functions from /api/state to what the tab draws (work in hand, agent PRs and how far
// each has got, the queue and cost figures). They use nothing but their arguments, format.mjs and the constants
// below, because page.mjs inlines their source with `toString()` and the constants as JSON; tests call them directly.
import { ago, due, dur, plural, usd } from './format.mjs'

/** The queues under the work in hand: key, title, label. Running sits in the top row. */
export const LANES = [
  ['intake', 'Intake', 'q:intake'],
  ['task', 'Task', 'q:task'],
  ['running', 'Running', 'running'],
  ['promote', 'Promote', 'q:promote'],
]
/** Where an issue in the loop sits, for the "In the loop" figure: key, label, colour. */
export const STAGES = [
  ['intake', 'Intake', 'var(--flow-1)'],
  ['waiting', 'Deferred / Blocked', 'var(--bar)'],
  ['task', 'Task', 'var(--flow-2)'],
  ['running', 'Running', 'var(--flow-3)'],
  ['human', 'Human', 'var(--warn)'],
  ['promote', 'Promote', 'var(--flow-4)'],
]
/** What an issue costs, by phase: key, label, colour. */
export const COST_PHASES = [
  ['triage', 'Triage', 'var(--flow-1)'],
  ['task', 'Task', 'var(--flow-3)'],
  ['rescue', 'Rescue', 'var(--warn)'],
]

/** @param {any} gh */
export function strandedOf(gh) {
  return gh.stranded || []
}
/** @param {any} gh */
export function flaggedOf(gh) {
  return gh.flagged || []
}
/** @param {any} gh */
export function waitingOf(gh) {
  return gh.columns.waiting || []
}
/** The inbox count: q:human, stranded and over-budget issues. @param {any} gh */
export function needsYou(gh) {
  return gh.columns.human.length + strandedOf(gh).length + flaggedOf(gh).length
}
/** Issues cambium has in hand or queued: every lane and what triage parked. @param {any} gh */
export function inFlight(gh) {
  return LANES.reduce((n, [k]) => n + gh.columns[k].length, 0) + waitingOf(gh).length
}
export function issueKey(/** @type {string} */ repo, /** @type {number} */ n) {
  return repo + '#' + n
}
/** More than one repo read, so rows name theirs. @param {any} gh */
export function isMulti(gh) {
  return new Set(gh.repos.map((/** @type {any} */ r) => r.slug)).size > 1
}

/**
 * Work in hand: running issues still labelled q:intake are triage, the rest task workers. A worker this host runs
 * whose issue GitHub doesn't show as running (yet, or any more) still shows, as an orphan: truth over comfort.
 * @param {any} s /api/state
 */
export function activeWork(s) {
  const gh = s.github,
    d = s.heartbeat.data
  const workers = new Map((d ? d.workers : []).map((/** @type {any} */ w) => [issueKey(w.repo, w.issue), w]))
  /** @type {any[]} */
  const triage = []
  /** @type {any[]} */
  const running = []
  for (const i of gh.columns.running) (i.labels.includes('q:intake') ? triage : running).push(i)
  const listed = new Set(gh.columns.running.map((/** @type {any} */ i) => issueKey(i.repo, i.number)))
  for (const w of workers.values()) {
    if (listed.has(issueKey(w.repo, w.issue))) continue
    const orphan = {
      repo: w.repo,
      number: w.issue,
      title: 'not labelled running on GitHub',
      url: 'https://github.com/' + w.repo + '/issues/' + w.issue,
      labels: [],
      orphan: true,
    }
    ;(w.phase === 'dispatch' ? triage : running).push(orphan)
  }
  return { triage, running, workers, caps: (d && d.caps) || {} }
}

/**
 * Issues among `xs` whose worker on this host is alive and in `phase`.
 * @param {any[]} xs @param {Map<string, any>} workers @param {string} phase
 */
export function liveIn(xs, workers, phase) {
  return xs.filter((i) => {
    const w = workers.get(issueKey(i.repo, i.number))
    return w && w.alive && w.phase === phase
  }).length
}

/**
 * How far a worker is through its wall clock: elapsed (plus the heartbeat's age while it lives), the fraction used,
 * and `warn` past 80%, `err` at the cap.
 * @param {any} w a heartbeat worker @param {number | null | undefined} ageMs
 */
export function wallClock(w, ageMs) {
  const elapsed = (w.elapsedMs || 0) + (w.alive && ageMs ? ageMs : 0)
  const frac = w.wallClockMs ? Math.min(1, elapsed / w.wallClockMs) : 0
  return { elapsed, frac, pct: Math.round(frac * 100), tone: frac >= 1 ? 'err' : frac > 0.8 ? 'warn' : '' }
}

/**
 * Where an agent PR is on its way in: checks, auto-merge, the merge queue, merged. A merged PR leaves the list, so
 * the last stage only ever shows as next. Each stage is `done`, `now`, `fail` or `todo`.
 * @param {any} p an agent PR
 * @returns {[label: string, state: string][]}
 */
export function stages(p) {
  const RED = { FAILURE: 1, ERROR: 1 }
  const passed = p.checks === 'SUCCESS'
  const reported = p.checks || (p.tally && p.tally.passed + p.tally.failed + p.tally.pending)
  const checks = /** @type {any} */ (RED)[p.checks] ? 'fail' : passed ? 'done' : reported || !p.draft ? 'now' : 'todo'
  const auto = p.inMergeQueue || p.autoMerge ? 'done' : p.mergeState === 'DIRTY' ? 'fail' : passed ? 'now' : 'todo'
  const pos = p.inMergeQueue && p.queue && p.queue.position != null ? ' #' + p.queue.position : ''
  return [
    ['checks', checks],
    ['auto-merge', auto],
    ['queue' + pos, p.inMergeQueue ? 'now' : 'todo'],
    ['merged', 'todo'],
  ]
}

/**
 * An agent PR's checks in words, as tone-and-text pieces. Nothing finished yet says what is happening, since
 * "0 of 2 checks pass" reads as failure.
 * @param {any} p an agent PR
 * @returns {[tone: string | null, text: string][]}
 */
export function tallyOf(p) {
  const CHECK = {
    SUCCESS: ['ok', 'checks pass'],
    FAILURE: ['err', 'checks fail'],
    ERROR: ['err', 'checks errored'],
    PENDING: ['warn', 'checks running'],
    EXPECTED: ['warn', 'checks expected'],
  }
  const t = p.tally,
    total = t ? t.passed + t.failed + t.pending : 0
  if (!total) {
    const [cls, word] = /** @type {any} */ (CHECK)[p.checks] || ['faint', 'no checks reported']
    return [[cls, word]]
  }
  if (!t.passed && !t.failed) return [['muted', plural(t.pending, 'check', 'checks') + ' running']]
  /** @type {[string | null, string][]} */
  const out = [[t.failed ? null : t.pending ? null : 'ok', t.passed + ' of ' + total + ' checks pass']]
  if (t.pending) out.push(['muted', t.pending + ' running'])
  if (t.failed) out.push(['err', t.failed + ' failing'])
  return out
}

/** A PR's merge state when it needs saying: conflicts or behind its base. @param {any} p @returns {[string, string] | null} */
export function mergeStateOf(p) {
  return p.mergeState === 'DIRTY'
    ? ['err', 'merge conflicts']
    : p.mergeState === 'BEHIND'
      ? ['warn', 'behind base']
      : null
}

/** How many agent PRs pass and fail their checks. @param {any[]} prs */
export function prTally(prs) {
  return {
    green: prs.filter((p) => p.checks === 'SUCCESS').length,
    red: prs.filter((p) => p.checks === 'FAILURE' || p.checks === 'ERROR').length,
  }
}

/**
 * A parked intake issue: why it waits (deferred and when it is due, or blocked and by what) and the reason, cut at
 * 200 characters.
 * @param {any} i @param {number} now
 */
export function waitOf(i, now) {
  const w = i.wait || { kind: 'deferred', reason: null, until: null, blockers: [] }
  return {
    kind: w.kind,
    blocked: w.kind === 'blocked',
    blockers: w.blockers,
    when: w.kind === 'deferred' ? due(w.until, now) : null,
    until: w.until,
    on:
      w.kind === 'deferred' && w.on
        ? w.on.workflow + ' on ' + w.on.branch + (w.on.sha ? ' @ ' + w.on.sha.slice(0, 9) : '')
        : null,
    reason: w.reason ? (w.reason.length > 200 ? w.reason.slice(0, 200) + '…' : w.reason) : null,
    reasonFull: w.reason || null,
  }
}

/** The oldest `createdAt` among issues, epoch ms, or null. @param {any[]} xs */
export function oldestOpened(xs) {
  return xs.reduce((m, i) => {
    const t = Date.parse(i.createdAt || '')
    return isFinite(t) && (m == null || t < m) ? t : m
  }, null)
}

/**
 * The Queue tab's figures. `flow`: every issue in the loop by where it sits now, q:human included. `day`: what the
 * loop did over the last day, from the traces, by the last cambium node each active issue reached (the top five,
 * the rest summed); with no throughput, `day.note` says why.
 * @param {any} s /api/state @param {ReturnType<typeof activeWork>} a @param {number} liveTask @param {number} now
 */
export function queueFigures(s, a, liveTask, now) {
  const DAY_SHOWN = 5
  const gh = s.github
  const cells = STAGES.map(([k, label, c]) => {
    const xs = k === 'running' ? [...a.triage, ...a.running] : gh.columns[k] || []
    const old = oldestOpened(xs)
    const sub =
      k === 'running' && a.caps.task
        ? liveTask + ' of ' + a.caps.task + ' slots'
        : old != null
          ? 'oldest ' + dur(now - old)
          : '–'
    return {
      k,
      label,
      c,
      n: xs.length,
      sub,
      title: old != null ? 'Oldest issue here was opened ' + new Date(old).toISOString() : null,
    }
  })
  const total = cells.reduce((n, x) => n + x.n, 0)
  const parts = cells.filter((x) => x.n).map((x) => ({ label: x.label, n: x.n, c: x.c }))
  const tr = s.traces,
    r = tr && tr.status === 'ok' ? tr.recent : null
  let day
  if (!r)
    day = {
      note: !tr
        ? 'Tracing is off, so there is no throughput to show.'
        : tr.status !== 'ok'
          ? tr.message
          : 'This canopy server sends no throughput figures; restart it to pick up the new version.',
    }
  else {
    const top = r.byNode.slice(0, DAY_SHOWN),
      rest = r.byNode.slice(DAY_SHOWN).reduce((/** @type {number} */ n, /** @type {any} */ x) => n + x.n, 0)
    const max = Math.max(1, ...top.map((/** @type {any} */ x) => x.n))
    day = {
      note: null,
      title: 'Traces with a span in the last ' + dur(r.sinceMs) + ', by the last cambium node each reached',
      sub: plural(r.runs, 'issue', 'issues') + ' active · where each ended up',
      runs: r.runs,
      rows: top.map((/** @type {any} */ x) => ({
        node: x.node,
        n: x.n,
        width: Math.round((x.n / max) * 100) + '%',
        title: (x.node || 'no cambium step') + ': ' + x.n + ' of ' + r.runs,
      })),
      rest,
      cost: r.costUsd != null ? usd(r.costUsd) : null,
      errored: r.errored ? plural(r.errored, 'run', 'runs') + ' with a failed span' : null,
    }
  }
  return { cells, total, totalText: plural(total, 'issue', 'issues'), parts, day }
}

/**
 * Spend per day by phase, from cambium's per-repo daily ledger: one stacked column per UTC day, today last, each
 * segment's height in px out of 30. With no days, `note` says why.
 * @param {any} cost /api/state's `cost` @param {number | null} flagUsd
 */
export function costFigure(cost, flagUsd) {
  const days = (cost && cost.days) || []
  if (!days.length)
    return {
      note: cost
        ? 'cambium reports no cost yet.'
        : 'This canopy server sends no cost figures; restart it to pick up the new version.',
    }
  const H = 30
  const max = Math.max(0.01, ...days.map((/** @type {any} */ d) => d.total))
  const sum = (/** @type {string} */ k) =>
    days.reduce((/** @type {number} */ n, /** @type {any} */ d) => n + (d[k] || 0), 0)
  const spent = (/** @type {any} */ d) =>
    COST_PHASES.filter(([k]) => d[k])
      .map(([k, label]) => label.toLowerCase() + ' ' + usd(d[k]))
      .join(', ')
  return {
    note: null,
    sub: 'last ' + days.length + ' days by phase · ' + usd(sum('total')),
    label: 'Cost per day: ' + days.map((/** @type {any} */ d) => d.day + ' ' + usd(d.total)).join(', '),
    days: days.map((/** @type {any} */ d) => ({
      title: d.day + ': ' + usd(d.total) + (d.total ? ' (' + spent(d) + ')' : ''),
      total: d.total ? usd(d.total) : null,
      name: new Date(d.day + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', timeZone: 'UTC' }),
      segs: d.total
        ? COST_PHASES.slice()
            .reverse()
            .filter(([k]) => d[k])
            .map(([k, , c]) => ({ c, px: Math.max(2, Math.round((d[k] / max) * H)) }))
        : [],
    })),
    parts: COST_PHASES.map(([k, label, c]) => ({ label, n: usd(sum(k)), c })),
    flag: flagUsd ? 'Task spend over ' + usd(flagUsd) + ' without a merged PR is flagged in the Inbox.' : null,
  }
}

/**
 * What an issue has cost so far (cambium's heartbeat), per phase for the hover; null with nothing spent.
 * @param {any} c an item's `cost`
 */
export function costChipOf(c) {
  if (!c || !c.usd) return null
  const title =
    'Spent on this issue so far: ' +
    COST_PHASES.filter(([k]) => c[k])
      .map(([k, label]) => label.toLowerCase() + ' ' + usd(c[k]))
      .join(' · ') +
    (c.flagged ? '. Task spend is over the threshold with no merged PR.' : '')
  return { text: usd(c.usd), title, flagged: !!c.flagged }
}

/**
 * A work card's trace progress: the node trail with the last one current, failed spans, the run's cost and when it
 * was last active.
 * @param {any} p the issue's trace progress, or undefined @param {number} now
 */
export function progressOf(p, now) {
  if (!p) return null
  return {
    trail: p.trail && p.trail.length ? p.trail : null,
    trailTitle: (p.graph ? p.graph + ' graph: ' : '') + (p.trail || []).join(' › '),
    errors: p.errors ? plural(p.errors, 'failed span', 'failed spans') : null,
    cost: p.costUsd != null ? usd(p.costUsd) : null,
    active: 'active ' + ago(new Date(p.end).toISOString(), now),
    activeTitle: new Date(p.end).toISOString(),
  }
}
