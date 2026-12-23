// @ts-check
/**
 * The tracking board's model: each inbox item's acuity, its waiting clock and the actions that resolve it; the
 * timeline's lanes from canopy's own history; and the Status page's figures. Inlined into the page like the other
 * view modules: every function uses only its arguments and the other functions here.
 */

/** Acuity by `priority:*`: the colour on a row's leading edge, most urgent first. */
export const ACUITY = ['critical', 'high', 'medium', 'low']

/** @param {{ priority?: string | null }} it @returns {'critical' | 'high' | 'medium' | 'low' | 'none'} */
export function acuityOf(it) {
  const p = it.priority || ''
  return /** @type {any} */ (ACUITY.includes(p) ? p : 'none')
}

/** How long an item has waited, and when that becomes a problem: a week turns the clock amber, four weeks red. */
export const WAIT_WARN_MS = 7 * 864e5
export const WAIT_LATE_MS = 28 * 864e5

/**
 * The waiting clock: how long the item has sat untouched (since its last activity on GitHub; GitHub does not say
 * when it entered q:human), as short text (`23 h`, `4 d`, `9 w`) and its tone.
 * @param {string | null | undefined} at last activity @param {number} now @param {string | null} [opened]
 * @returns {{ text: string, tone: '' | 'amber' | 'red', title: string }}
 */
export function waitClock(at, now, opened) {
  const t = at ? Date.parse(at) : Number.NaN
  if (!Number.isFinite(t)) return { text: '–', tone: '', title: 'No activity time known' }
  const o = opened ? Date.parse(opened) : Number.NaN
  const day = (/** @type {number} */ ms) => new Date(ms).toISOString().slice(0, 10)
  const ms = Math.max(0, now - t)
  const m = Math.floor(ms / 6e4),
    hr = Math.floor(ms / 36e5),
    d = Math.floor(ms / 864e5)
  const text = m < 60 ? `${m} m` : hr < 48 ? `${hr} h` : d < 100 ? `${d} d` : `${Math.floor(d / 7)} w`
  const tone = ms >= WAIT_LATE_MS ? 'red' : ms >= WAIT_WARN_MS ? 'amber' : ''
  const title =
    `Quiet for ${text}: last activity ${day(t)}` +
    (Number.isFinite(o) ? `, opened ${day(o)}` : '') +
    '. Amber after a week untouched, red after four.'
  return { text, tone, title }
}

/**
 * Board order: acuity, then the longest wait first.
 * @template {{ priority?: string | null, at?: string | null }} T @param {T[]} items @returns {T[]}
 */
export function boardOrder(items) {
  const rank = (/** @type {T} */ it) => {
    const i = ACUITY.indexOf(it.priority || '')
    return i < 0 ? ACUITY.length : i
  }
  const at = (/** @type {T} */ it) => {
    const t = it.at ? Date.parse(it.at) : Number.NaN
    return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY
  }
  return [...items].sort((a, b) => rank(a) - rank(b) || at(a) - at(b))
}

/**
 * What resolves an item, for its group (inbox.mjs groupOf), as the server's action kinds plus two page-only ones:
 * `session` (start or copy the session command) and `compose` (write an answer, sent as `answer`). The first is the
 * row's primary button; the pane offers all of them.
 * @param {string} group @param {{ labels?: string[], brief?: any, decideCommand?: string, pr?: any }} it
 * @returns {{ kind: string, label: string, title: string, confirm?: string }[]}
 */
export function actionsOf(group, it) {
  const labels = it.labels || []
  const session = it.decideCommand || (it.brief && it.brief.command)
  const A = {
    session: {
      kind: 'session',
      label: 'Start session',
      title: 'Start claude in the repo with the brief or the decision',
    },
    compose: {
      kind: 'compose',
      label: 'Answer',
      title: 'Reply on the issue; cambium reads it on its next tick',
    },
    done: { kind: 'done', label: 'Mark done', title: 'Comment that it is done; cambium wakes it next tick' },
    approve: {
      kind: 'approve',
      label: 'Approve',
      title: labels.includes('needs:approval')
        ? 'Approve the commit shown; cambium merges it once CI is green'
        : 'Merge the PR (or comment approval when there is none)',
    },
    requeue: {
      kind: 'requeue',
      label: 'Requeue',
      title: 'Drop q:human and its why:*, add q:task: a worker picks it up again',
    },
    close: {
      kind: 'close',
      label: 'Close',
      title: 'Close the issue as not planned',
      confirm: 'Close this issue as not planned?',
    },
  }
  /** @type {(keyof typeof A)[]} */
  let keys
  if (group === 'session') keys = session ? ['session', 'compose', 'requeue'] : ['compose', 'requeue']
  else if (group === 'comment') keys = ['compose', 'session']
  else if (group === 'chores') keys = ['done', 'compose']
  else if (group === 'approvals') keys = ['approve', 'compose']
  else if (group === 'stranded') keys = ['requeue', 'close']
  else keys = ['compose', 'requeue']
  if (!session) keys = keys.filter((k) => k !== 'session')
  if (!labels.includes('q:human')) keys = keys.filter((k) => k !== 'compose' || group !== 'stranded')
  return keys.map((k) => A[k]).concat(group === 'stranded' ? [] : [A.close])
}

/**
 * Timeline lanes from /api/history over [from, to]: each mark as a fraction of the window (x, and w for spans).
 * Lanes: ticks (ok / failed), workers (spans), merged, asked (an item first seen needing you), github (read
 * failures as spans), errors (error and warn events). `recorded` is false before canopy's history begins.
 * @param {any} hist /api/history @param {number} from @param {number} to
 */
export function timelineModel(hist, from, to) {
  const span = Math.max(1, to - from)
  const x = (/** @type {number} */ t) => Math.min(1, Math.max(0, (t - from) / span))
  const ms = (/** @type {any} */ v) => (typeof v === 'number' ? v : Date.parse(v))
  const inWin = (/** @type {number} */ t) => Number.isFinite(t) && t >= from && t <= to
  const h = hist || {}
  const ticks = (h.ticks || [])
    .map((/** @type {any} */ t) => ({ t: ms(t.at), ok: t.ok !== false }))
    .filter((/** @type {any} */ t) => inWin(t.t))
    .map((/** @type {any} */ t) => ({ x: x(t.t), ok: t.ok }))
  const workers = (h.workers || [])
    // history.mjs writes { key, phase, from, to }; `to` is null while the worker runs.
    .map((/** @type {any} */ w) => {
      const end = w.to ?? w.end
      return { a: ms(w.from ?? w.start), b: end ? ms(end) : to, w, live: !end }
    })
    .filter((/** @type {any} */ s) => Number.isFinite(s.a) && s.b >= from && s.a <= to)
    .map((/** @type {any} */ s) => ({
      x: x(s.a),
      w: Math.max(0.002, x(s.b) - x(s.a)),
      title: `${s.w.key || `${s.w.repo || ''}#${s.w.issue ?? ''}`} ${s.w.phase || ''}`.trim(),
      live: s.live,
    }))
  const marks = (/** @type {any[]} */ xs, /** @type {(v: any) => string} */ title) =>
    (xs || [])
      .filter((/** @type {any} */ v) => inWin(ms(v.at)))
      .map((/** @type {any} */ v) => ({ x: x(ms(v.at)), title: title(v) }))
  const keyOf = (/** @type {any} */ v) => v.key || `${v.repo || ''}#${v.number ?? ''}`
  const rec0 = h.recordingSince ? ms(h.recordingSince) : Number.NaN
  const merged = marks(h.merged, (v) => `Merged ${keyOf(v)} ${v.title || ''}`.trim())
  // An item already waiting when canopy started recording was not asked then: only later arrivals count as asks.
  const asked = marks(
    (h.asked || []).filter((/** @type {any} */ v) => !(ms(v.at) - rec0 < 6e4)),
    (v) => `Needs you: ${keyOf(v)} ${v.title || ''}`.trim(),
  )
  const errors = (h.events || [])
    .filter((/** @type {any} */ e) => (e.level === 'error' || e.level === 'warn') && inWin(ms(e.at)))
    .map((/** @type {any} */ e) => ({ x: x(ms(e.at)), level: e.level, title: String(e.message || '').slice(0, 200) }))
  // GitHub: consecutive samples with readOk false form a failing span.
  /** @type {{ x: number, w: number }[]} */
  const github = []
  let down = null
  for (const s of (h.samples || []).map((/** @type {any} */ v) => ({ t: ms(v.at), ok: v.readOk !== false }))) {
    if (!s.ok && down == null) down = s.t
    if (s.ok && down != null) {
      if (s.t >= from && down <= to) github.push({ x: x(down), w: Math.max(0.003, x(s.t) - x(down)) })
      down = null
    }
  }
  if (down != null && down <= to) github.push({ x: x(down), w: Math.max(0.003, 1 - x(down)) })
  const rec = h.recordingSince ? ms(h.recordingSince) : null
  return {
    from,
    to,
    recordedFrom: rec != null && Number.isFinite(rec) && rec > from ? x(rec) : 0,
    // `sampled` lanes come only from canopy's own recording; the others are read back from GitHub and the heartbeat.
    lanes: [
      { id: 'ticks', label: 'Ticks', ticks, sampled: true },
      { id: 'workers', label: 'Workers', spans: workers, sampled: true },
      { id: 'merged', label: 'Merged', marks: merged, sampled: false },
      { id: 'asked', label: 'Asked you', marks: asked, sampled: true },
      { id: 'github', label: 'GitHub reads', spans: github, sampled: true },
      { id: 'errors', label: 'Errors', marks: errors, sampled: false },
    ],
    counts: {
      merged: merged.length,
      workers: workers.length,
      asked: asked.length,
      errors: errors.filter((/** @type {any} */ e) => e.level === 'error').length,
      failedTicks: ticks.filter((/** @type {any} */ t) => !t.ok).length,
    },
  }
}

/**
 * Hour labels for the axis: every `stepH` hours on the hour, as fractions of the window, in local time.
 * @param {number} from @param {number} to @param {number} stepH
 */
export function axisTicks(from, to, stepH) {
  const step = stepH * 36e5
  const first = Math.ceil(from / step) * step
  const out = []
  for (let t = first; t <= to; t += step) {
    const d = new Date(t)
    out.push({ x: (t - from) / (to - from), text: `${String(d.getHours()).padStart(2, '0')}:00` })
  }
  return out
}

/**
 * Backlog age across every open issue in the loop (intake, parked, task, running, needs you): four buckets by when
 * each was opened. Merged issues awaiting release are not backlog.
 * @param {any} columns /api/state github.columns @param {number} now
 */
export function backlogAge(columns, now) {
  const c = columns || {}
  const all = ['intake', 'waiting', 'task', 'running', 'human'].flatMap((k) => c[k] || [])
  const B = [
    ['day', 'under 1 d', 864e5],
    ['week', '1–7 d', 7 * 864e5],
    ['month', '1–4 w', 28 * 864e5],
    ['older', 'older', Number.POSITIVE_INFINITY],
  ]
  const n = [0, 0, 0, 0]
  for (const i of all) {
    const t = Date.parse(i.createdAt)
    if (!Number.isFinite(t)) continue
    const age = now - t
    n[B.findIndex((b) => age < /** @type {number} */ (b[2]))]++
  }
  return { total: n.reduce((a, b) => a + b, 0), parts: B.map((b, i) => ({ id: b[0], label: b[1], n: n[i] })) }
}

/**
 * Merged per day over the last `days` local days, from history's merges and the release queue's closed issues
 * (deduped by repo#number): what the loop shipped.
 * @param {any} hist @param {any[]} promote @param {number} now @param {number} days
 */
export function mergedPerDay(hist, promote, now, days) {
  const seen = new Map()
  for (const m of (hist && hist.merged) || []) seen.set(m.key || `${m.repo}#${m.number}`, Date.parse(m.at))
  for (const i of promote || []) if (i.closedAt) seen.set(`${i.repo}#${i.number}`, Date.parse(i.closedAt))
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const out = []
  for (let k = days - 1; k >= 0; k--) {
    const a = start.getTime() - k * 864e5,
      b = a + 864e5
    let n = 0
    for (const t of seen.values()) if (t >= a && t < b) n++
    out.push({ day: new Date(a).toLocaleDateString('en', { weekday: 'short' }), n, at: a })
  }
  return out
}
