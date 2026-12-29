// @ts-check
/**
 * What every tick step shares: the injected collaborators ({@link Deps}), the tick's context ({@link Ctx}), and the
 * per-item loops a step runs its work in ({@link each}, {@link eachWorker}). tick.mjs orders the steps; the
 * engines (graph-engine.mjs, dispatch-engine.mjs, …) and the other steps import from here, never from tick.mjs.
 */
import { key, MIN } from './issue-state.mjs'
import { RUNNING } from './labels.mjs'
import { expireLeases, held } from './lease.mjs'

/**
 * @typedef {import('./github.mjs').Issue} Issue
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 * @typedef {import('./store.mjs').Worker} Worker
 * @typedef {{ at: string, level: 'info' | 'warn' | 'error', msg: string, repo?: string, issue?: number }} Event
 * @typedef {{
 *   config: import('./config.mjs').Config,
 *   clock: { now(): number },
 *   github: import('./github.mjs').GitHub,
 *   store: import('./store.mjs').Store,
 *   spawner: import('./workers.mjs').Spawner,
 *   procs: import('./workers.mjs').Procs,
 *   log: (level: Event['level'], msg: string, where?: { repo?: string, issue?: number }) => void,
 *   events?: () => Event[],
 *   heartbeat?: (state: import('./heartbeat.mjs').HeartbeatState) => void | Promise<void>,
 *   queues?: { write(view: import('./queue-view.mjs').QueuesFile): void | Promise<void>,
 *     prev?(): import('./queue-view.mjs').QueuesFile | null },
 *   snapshots?: { write(file: import('./snapshot-file.mjs').SnapshotsFile): void | Promise<void> },
 *   daemonFeed?: { latest(slug: string): import('./snapshot-file.mjs').Feed },
 *   tickNumber?: number,
 *   telemetry?: import('./tracing.mjs').Telemetry,
 *   updater?: import('./update.mjs').Updater,
 *   host?: () => Promise<import('./host.mjs').HostReading>,
 *   devices?: import('./devices.mjs').DeviceSys,
 *   gc?: (opts?: { lowDisk?: boolean }) => Promise<unknown>,
 *   briefs?: { dir: string, fs?: import('./briefs.mjs').BriefFs },
 *   daemonStartedAt?: number,
 *   pid?: number,
 *   signal?: AbortSignal,
 * }} Deps
 *   `signal`: aborted once this step is over its limit (tick.mjs `runStep`): no further item or graph node starts.
 *   `queues`: writes the queue view canopy reads (queue-view.mjs); `prev` is the last one written, whose boards a repo
 *   not read this tick keeps. `snapshots`: writes each repo's full snapshot (snapshot-file.mjs), for followers.
 *   `host`: this machine's readings, which gate worker starts and the self-update (host.mjs); absent: no gate.
 *   `devices`: this machine's simulators and emulators; absent: none are looked at or shut down.
 *   `daemonFeed`: a follower's view of a live daemon's snapshots (graph-engine.mjs `runIssue`); the tick ignores it.
 * @typedef {{ name: string, ok: boolean, ms: number, error: string | null }} StepResult
 * @typedef {{
 *   now: number, mode: import('./store.mjs').Mode, snaps: Map<string, Snapshot>,
 *   readErrors: Map<string, string>, touched: Set<string>, steps: StepResult[],
 *   reads: Map<string, import('./read.mjs').ReadKind>,
 *   host: { reading: import('./host.mjs').HostReading, held: import('./host.mjs').Hold[] } | null, started: number,
 *   devices: import('./device-slots.mjs').DevicesView | null,
 * }} Ctx
 *   `reads`: per repo read this tick, whether it probed and reused the last snapshot or read it in full.
 *   `host`: the host's readings and the limits they are over (null: not read). `started`: workers started this tick.
 * @typedef {(deps: Deps, ctx: Ctx) => Promise<void>} StepFn
 */

/** A tick's context; leases nobody holds any more go first. @param {Deps} deps @returns {Ctx} */
export function newCtx(deps) {
  expireLeases(deps)
  return {
    now: deps.clock.now(),
    mode: deps.store.mode(),
    snaps: new Map(),
    readErrors: new Map(),
    reads: new Map(),
    touched: new Set(),
    steps: [],
    host: null,
    started: 0,
    devices: null,
  }
}

/**
 * Run each item's work on its own: one failure is logged, the rest still run, until `deps.signal` is aborted.
 * @template T
 * @param {Deps} deps @param {T[]} items @param {(item: T) => Promise<void>} fn
 * @param {(item: T) => { repo?: string, issue?: number }} where
 */
export async function each(deps, items, fn, where) {
  for (const item of items) {
    if (deps.signal?.aborted) return
    try {
      await fn(item)
    } catch (err) {
      deps.log('error', /** @type {Error} */ (err)?.message ?? String(err), where(item))
    }
  }
}

/** The first retry of a worker row whose reconcile failed waits this long; each further failure doubles it. */
export const RETRY_BASE_MS = MIN
/** The longest wait between retries of a failing worker row. */
export const RETRY_MAX_MS = 60 * MIN

/**
 * {@link each} over worker rows, with a backoff: a row whose reconcile throws (a GitHub write refused, say) keeps
 * its row, so the next tick would redo the same failing transition. Instead the failure is counted on the row and
 * the row is skipped until its `retryAt`: 1 minute, then doubling up to an hour. A new worker for the issue gets a
 * fresh row, and so a fresh count.
 *
 * @param {Deps} deps @param {Ctx} ctx @param {Worker[]} workers @param {(w: Worker) => Promise<void>} fn
 */
export async function eachWorker(deps, ctx, workers, fn) {
  for (const w of workers) {
    if (deps.signal?.aborted) return
    if (w.retryAt != null && w.retryAt > ctx.now) continue
    try {
      await fn(w)
    } catch (err) {
      const msg = /** @type {Error} */ (err)?.message ?? String(err)
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** w.failures)
      const failures = deps.store.noteFailure(w.repo, w.issue, ctx.now + delay)
      deps.log('error', `${msg} (failure ${failures}; retried in ${Math.round(delay / MIN)}m)`, {
        repo: w.repo,
        issue: w.issue,
      })
    }
  }
}

/**
 * Open issues labelled `running` on this host (or no host), no worker tracked or starting, untouched this tick.
 * @param {Deps} deps @param {Ctx} ctx @param {string} slug @param {Snapshot} snap
 */
export function staleLeases(deps, ctx, slug, snap) {
  return [...snap.issues.values()].filter((issue) => {
    if (issue.state !== 'OPEN' || !issue.labels.includes(RUNNING)) return false
    if (ctx.touched.has(key(slug, issue.number)) || held(deps, slug, issue.number)) return false
    const host = issue.stateComment?.marker.host
    return !host || host === deps.config.host
  })
}
