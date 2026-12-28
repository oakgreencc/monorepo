// @ts-check
/**
 * What a tick leaves behind on disk: the heartbeat (with each repo's counts and cost), canopy's queue view and the
 * snapshots file followers read. Local files only; all run while paused too.
 */
import { settingsOf } from './config.mjs'
import { watchStates } from './watch.mjs'
import { stallStates } from './merge-stall.mjs'
import { stallState } from './stall.mjs'
import { Q, queueOf, RUNNING } from './labels.mjs'
import { iso, MIN } from './issue-state.mjs'
import { GRAPHS } from './graph-engine.mjs'
import { describeGraph } from './graph/describe.mjs'
import { gcReport } from './gc.mjs'
import { decide } from './graphs/decide.mjs'
import { openBlockers } from './blockers.mjs'
import { isBlocked, queueView } from './queue-view.mjs'
import { snapshotsFile } from './snapshot-file.mjs'
import { costDays, costOf, dayOf, overBudget } from './cost.mjs'

/**
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {import('./tick-ctx.mjs').Event} Event
 * @typedef {import('./tick-ctx.mjs').StepResult} StepResult
 * @typedef {import('./read.mjs').ReadKind} ReadKind
 */

/**
 * @typedef {{ intake: number, task: number, human: number, promote: number, running: number, review: number,
 *   blocked: number }} Counts
 *   `blocked`: held by an open "blocked by" issue (queue-view.mjs `isBlocked`), and so in no other queue's count.
 * @typedef {{
 *   version: 1,
 *   host: string,
 *   pid: number,
 *   mode: import('./store.mjs').Mode,
 *   daemon: { startedAt: string | null, tickSeconds: number },
 *   tick: { n: number, startedAt: string, finishedAt: string, durationMs: number, nextAt: string },
 *   steps: StepResult[],
 *   counts: Counts & { workers: number },
 *   caps: { task: number, dispatch: number },
 *   starts: { perTick: number, held: import('./host.mjs').Hold[], host: import('./host.mjs').HostReading | null },
 *   repos: {
 *     slug: string, ok: boolean, error: string | null, read: ReadKind | null, counts: Counts | null,
 *     base: import('./base-health.mjs').BaseHealth | null,
 *     watch: import('./watch.mjs').WatchState[],
 *     stalls: import('./merge-stall.mjs').Stall[],
 *     stall: import('./stall.mjs').StallState,
 *     blocked: { number: number, blockers: number[] }[],
 *     rateLimit: { cost: number, remaining: number, resetAt: string } | null,
 *     cost: { issues: IssueCost[], days: import('./cost.mjs').CostDay[] },
 *   }[],
 *   workers: {
 *     repo: string, issue: number, phase: string, pid: number, alive: boolean, attempt: number, branch: string,
 *     worktree: string, startedAt: string, elapsedMs: number, wallClockMs: number, killedReason: string | null,
 *     logs: { stdout: string, stderr: string },
 *   }[],
 *   events: Event[],
 *   graphs: import('./graph/describe.mjs').GraphDescription[],
 *   costFlagUsd: number,
 *   gc: import('./gc.mjs').GcReport | null,
 *   devices: import('./device-slots.mjs').DevicesView | null,
 * }} HeartbeatState
 *   `starts.held`: the host limits (host.mjs) that keep every new worker from starting; empty: none. `starts.host`: the
 *   readings behind them, null when not read this tick.
 *   `gc`: what the last worktree sweep kept, and why; null before the first.
 *   `devices`: the booted simulators and emulators and who waits for a slot; null when not looked at this tick.
 *   `workers[].wallClockMs`: the worker's cap, plus the time it has waited for a device slot.
 * @typedef {{
 *   number: number, title: string, url: string, labels: string[], cost: import('./cost.mjs').Cost, flagged: boolean,
 * }} IssueCost
 *   An active (`q:intake`, `q:task`, `running`) or `q:human` issue that has cost something. `flagged`: its task
 *   spend is over `costFlagUsd` and it has no merged PR (cost.mjs `overBudget`).
 */

/** Days of the per-repo cost ledger the heartbeat carries, today included. */
export const COST_DAYS = 14

/**
 * The repo's issues worth a cost line, most expensive first.
 * @param {Snapshot} snap @param {number} flagUsd @returns {IssueCost[]}
 */
export function issueCosts(snap, flagUsd) {
  /** @type {IssueCost[]} */
  const out = []
  for (const issue of snap.issues.values()) {
    if (issue.state !== 'OPEN') continue
    const q = queueOf(issue.labels)
    if (q !== Q.intake && q !== Q.task && q !== Q.human && !issue.labels.includes(RUNNING)) continue
    const marker = issue.stateComment?.marker
    const cost = costOf(marker)
    if (!cost.total.runs) continue
    const merged = snap.prs.some(
      (p) =>
        p.state === 'MERGED' && (p.closes.includes(issue.number) || (marker?.pr != null && p.number === marker.pr)),
    )
    out.push({
      number: issue.number,
      title: issue.title,
      url: issue.url,
      labels: issue.labels,
      cost,
      flagged: overBudget(cost, flagUsd, merged),
    })
  }
  return out.sort((a, b) => b.cost.total.usd - a.cost.total.usd || a.number - b.number)
}

/** @param {Snapshot} snap @returns {Counts} */
function countsOf(snap) {
  const c = { intake: 0, task: 0, human: 0, promote: 0, running: 0, review: 0, blocked: 0 }
  for (const issue of snap.issues.values()) {
    if (issue.state !== 'OPEN') {
      // Closed and merged, waiting for promotion (promotion.mjs).
      if (issue.labels.includes(Q.promote)) c.promote++
      continue
    }
    if (isBlocked(issue)) {
      c.blocked++
      continue
    }
    const q = queueOf(issue.labels)
    if (q === Q.intake) c.intake++
    else if (q === Q.task) c.task++
    else if (q === Q.human) c.human++
    else if (q === Q.promote) c.promote++
    if (issue.labels.includes(RUNNING)) c.running++
  }
  c.review = snap.prs.filter((p) => p.state === 'OPEN').length
  return c
}

/** @type {import('./graph/describe.mjs').GraphDescription[] | undefined} */
let described
/**
 * Every graph cambium defines, as plain JSON; built once, on first use. `decide`
 * is driven by a session, not the tick, so it is not in GRAPHS (`cambium run`), but canopy shows it all the same.
 */
const graphDescriptions = () => {
  described ??= [...Object.values(GRAPHS), decide].map(describeGraph)
  return described
}

/** @param {Deps} deps @param {Ctx} ctx @returns {HeartbeatState} */
export function heartbeatState(deps, ctx) {
  const { config } = deps
  const finished = deps.clock.now()
  const since = dayOf(ctx.now - (COST_DAYS - 1) * 86_400_000)
  const ledger = deps.store.costs(since)
  const repos = config.repos.map((r) => {
    const snap = ctx.snaps.get(r.slug)
    return {
      slug: r.slug,
      ok: Boolean(snap),
      error: ctx.readErrors.get(r.slug) ?? null,
      read: ctx.reads.get(r.slug) ?? null,
      counts: snap ? countsOf(snap) : null,
      base: snap?.base ?? null,
      watch: watchStates(deps, r.slug),
      stalls: stallStates(deps.store, r.slug),
      stall: stallState(deps.store, r.slug),
      blocked: snap
        ? [...snap.issues.values()].filter(isBlocked).map((i) => ({ number: i.number, blockers: openBlockers(i) }))
        : [],
      rateLimit: snap?.rateLimit ?? null,
      cost: {
        issues: snap ? issueCosts(snap, config.costFlagUsd) : [],
        days: costDays(ledger.filter((row) => row.repo === r.slug)),
      },
    }
  })
  const total = { intake: 0, task: 0, human: 0, promote: 0, running: 0, review: 0, blocked: 0 }
  for (const r of repos)
    if (r.counts) for (const k of /** @type {(keyof Counts)[]} */ (Object.keys(total))) total[k] += r.counts[k]
  const workers = deps.store.workers().map((w) => {
    const caps = settingsOf(config, w.repo).phases[/** @type {'task'} */ (w.phase)]
    return {
      repo: w.repo,
      issue: w.issue,
      phase: w.phase,
      pid: w.pid,
      alive: deps.procs.alive(w.pid),
      attempt: w.attempt,
      branch: w.branch,
      worktree: w.worktree,
      startedAt: iso(w.startedAt),
      elapsedMs: finished - w.startedAt,
      wallClockMs: caps.wallClockMinutes * MIN + w.waitedMs,
      killedReason: w.killedReason,
      logs: { stdout: w.stdout, stderr: w.stderr },
    }
  })
  return {
    version: 1,
    host: config.host,
    pid: deps.pid ?? process.pid,
    mode: ctx.mode,
    daemon: { startedAt: deps.daemonStartedAt ? iso(deps.daemonStartedAt) : null, tickSeconds: config.tickSeconds },
    tick: {
      n: deps.tickNumber ?? 0,
      startedAt: iso(ctx.now),
      finishedAt: iso(finished),
      durationMs: finished - ctx.now,
      nextAt: iso(finished + config.tickSeconds * 1000),
    },
    steps: [...ctx.steps],
    counts: { ...total, workers: workers.length },
    caps: { task: config.phases.task.cap, dispatch: config.phases.dispatch.cap },
    starts: { perTick: config.starts.perTick, held: ctx.host?.held ?? [], host: ctx.host?.reading ?? null },
    repos,
    workers,
    events: deps.events?.() ?? [],
    graphs: graphDescriptions(),
    costFlagUsd: config.costFlagUsd,
    gc: gcReport(deps.store),
    devices: ctx.devices,
  }
}

// ---- Queue view

/**
 * canopy's board, from this tick's snapshots (queue-view.mjs). Local files only; runs while paused too.
 * @param {Deps} deps @param {Ctx} ctx
 */
export async function writeQueueView(deps, ctx) {
  if (!deps.queues) return
  const view = queueView({
    repos: deps.config.repos.map((r) => r.slug),
    snaps: ctx.snaps,
    readErrors: ctx.readErrors,
    now: deps.clock.now(),
    tickSeconds: deps.config.tickSeconds,
    prev: deps.queues.prev?.() ?? null,
  })
  await deps.queues.write(view)
}

/**
 * Each repo's full snapshot, as this tick leaves it, for `run … --follow` (snapshot-file.mjs). Local files only.
 * @param {Deps} deps @param {Ctx} ctx
 */
export async function writeSnapshotsFile(deps, ctx) {
  await deps.snapshots?.write(
    snapshotsFile({
      repos: deps.config.repos.map((r) => r.slug),
      snaps: ctx.snaps,
      readErrors: ctx.readErrors,
      fetchedAt: ctx.now,
      now: deps.clock.now(),
      tickSeconds: deps.config.tickSeconds,
    }),
  )
}
