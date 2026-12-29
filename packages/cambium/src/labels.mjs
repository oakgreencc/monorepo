// @ts-check
export const Q = /** @type {const} */ ({
  intake: 'q:intake',
  task: 'q:task',
  human: 'q:human',
  promote: 'q:promote',
})
export const QUEUE_LABELS = Object.values(Q)
export const RUNNING = 'running'
/**
 * A parked `q:intake` issue triage already looked at, so canopy can tell it from one awaiting triage:
 * `wait:deferred` rests at the dispatch graph's `deferred` node until `deferUntil`; `wait:blocked` has open GitHub
 * `blockedBy` issues. Any queue move drops them unless it names one again.
 */
export const WAIT = /** @type {const} */ ({
  deferred: 'wait:deferred',
  blocked: 'wait:blocked',
})
/**
 * Why an issue is in q:human. Beside it, an `ask:*` label (ask.mjs) may say what the person is asked to do. Both
 * leave with `q:human`; a new hand-off into it replaces the ask.
 */
export const WHY = /** @type {const} */ ({
  budget: 'why:budget',
  reject: 'why:reject',
  approve: 'why:approve',
  triage: 'why:triage',
  rescue: 'why:rescue',
})

/**
 * On an issue whose PR a person must approve before it merges. Not a queue label: every queue move leaves it on, and
 * graft enforces it (graft/src/human-approval.mjs `APPROVAL_LABEL`), so taking it off as the App lifts nothing.
 */
export const NEEDS_APPROVAL = 'needs:approval'

/** Marks a root-cause ticket the rescue graph filed (graphs/rescue.mjs). Not a `why:` label: those leave with `q:human`. */
export const RESCUE_LABEL = 'rescue'

/** Marks an issue caught in a blocked-by loop (stall.mjs); older cambium versions put it on a report they filed. */
export const STALL_LABEL = 'stall'

/** The label graft refused because the repo lacks it, or null for another failure. @param {unknown} err */
export const missingLabelOf = (err) =>
  /label '([^']+)' does not exist/.exec(/** @type {Error} */ (err)?.message ?? String(err))?.[1] ?? null

/**
 * The board's columns, as cambium's queue view (queue-view.mjs) and canopy (`@oakgreencc/cambium/labels`) place
 * issues in them. `waiting`: in `q:intake`, but triage parked it (`wait:*`).
 */
export const COLUMNS = /** @type {const} */ (['intake', 'waiting', 'task', 'running', 'human', 'promote'])
/** @typedef {(typeof COLUMNS)[number]} Column */

/**
 * The column an open issue belongs in, by its labels: `running` wins over any queue; null when it is in no queue.
 * @param {string[]} labels @returns {Column | null}
 */
export function columnOf(labels) {
  if (labels.includes(RUNNING)) return 'running'
  if (labels.includes(Q.intake) && (labels.includes(WAIT.deferred) || labels.includes(WAIT.blocked))) return 'waiting'
  for (const c of /** @type {const} */ (['human', 'task', 'promote', 'intake'])) if (labels.includes(Q[c])) return c
  return null
}

/** @param {string[]} labels */
export const queueOf = (labels) => labels.find((l) => l.startsWith('q:')) ?? null

/**
 * @param {string[]} labels @param {string | null} target `null` leaves every queue
 * @param {{ running?: boolean, extra?: string[] }} [opts] @returns {{ add: string[], remove: string[] }}
 */
export function move(labels, target, { running = false, extra = [] } = {}) {
  const want = new Set([...(target ? [target] : []), ...extra, ...(running ? [RUNNING] : [])])
  // A hand-off into q:human names its reason (`why:*`); its ask, if any, replaces the one there before.
  const handOff = target === Q.human && extra.some((l) => l.startsWith('why:'))
  const leaving = (/** @type {string} */ l) =>
    !want.has(l) &&
    ((l.startsWith('q:') && l !== target) ||
      l === RUNNING ||
      (l.startsWith('why:') && target !== Q.human) ||
      (l.startsWith('ask:') && (target !== Q.human || handOff)) ||
      l.startsWith('wait:'))
  return {
    add: [...want].filter((l) => !labels.includes(l)),
    remove: labels.filter(leaving),
  }
}

/** @param {string[]} labels @param {{ add: string[], remove: string[] }} change */
export const apply = (labels, { add, remove }) => [...labels.filter((l) => !remove.includes(l)), ...add]

/** @typedef {{ labels: string[], createdAt: string }} Sortable */
/** @param {string[]} priorityLabels @returns {(a: Sortable, b: Sortable) => number} */
export function byPriorityThenAge(priorityLabels) {
  const rank = (/** @type {string[]} */ labels) => {
    const i = priorityLabels.findIndex((p) => labels.includes(p))
    return i === -1 ? priorityLabels.length : i
  }
  return (a, b) => rank(a.labels) - rank(b.labels) || Date.parse(a.createdAt) - Date.parse(b.createdAt)
}
