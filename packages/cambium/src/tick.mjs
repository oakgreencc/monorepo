// @ts-check
/**
 * One tick: Read → Reconcile → Watch → Sweep → Adopt → Host → Schedule → Decide → Release → Workflows → Stalls → Upkeep →
 * GC → Briefs → Devices, then the queue view, the snapshots file and the heartbeat. Every collaborator is injected
 * (tick-ctx.mjs `Deps`); the daemon is a loop around this function. Each step is bounded by `stepTimeoutSeconds`;
 * a step that throws or times out is recorded and the tick moves on. Nothing here waits on a worker.
 *
 * This file only orders the steps. Reconcile, Watch, Sweep, Schedule and Upkeep drive the graphs
 * (graph-engine.mjs); Read is read.mjs; what a tick writes to disk is heartbeat.mjs.
 */
import { newCtx } from './tick-ctx.mjs'
import { read } from './read.mjs'
import { GRAPH_STEPS } from './graph-engine.mjs'
import { adopt } from './adopt.mjs'
import { driveDecisions } from './decide-driver.mjs'
import { releaseGraphs } from './graphs/release.mjs'
import { watchWorkflows } from './watch.mjs'
import { watchStalls } from './merge-stall.mjs'
import { hostStep } from './host.mjs'
import { gcStep } from './gc.mjs'
import { devicesStep } from './device-slots.mjs'
import { briefsStep } from './briefs.mjs'
import { heartbeatState, writeQueueView, writeSnapshotsFile } from './heartbeat.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {import('./tick-ctx.mjs').StepFn} StepFn
 */

/**
 * The steps this tick runs, in order. Paused: Read, Host, Briefs and Devices only. Draining: everything but Schedule.
 * @param {Deps} deps @param {Ctx} ctx @returns {[string, StepFn][]}
 */
export function steps(deps, ctx) {
  const paused = ctx.mode === 'paused'
  /** @type {[string, StepFn | false | undefined][]} */
  const all = [
    ['read', read],
    ['reconcile', !paused && GRAPH_STEPS.reconcile],
    ['watch', !paused && GRAPH_STEPS.watch],
    ['sweep', !paused && GRAPH_STEPS.sweep],
    ['adopt', !paused && adopt],
    // Right before the first step that starts workers, so the readings are fresh. Paused too: the heartbeat shows them.
    ['host', Boolean(deps.host) && hostStep],
    ['schedule', ctx.mode === 'running' && GRAPH_STEPS.schedule],
    ['decide', !paused && driveDecisions],
    ['release', !paused && releaseGraphs],
    ['workflows', !paused && watchWorkflows],
    ['stalls', !paused && watchStalls],
    ['upkeep', !paused && GRAPH_STEPS.upkeep],
    ['gc', !paused && Boolean(deps.gc) && gcStep],
    ['briefs', Boolean(deps.briefs) && briefsStep],
    // Paused too: a dead job's devices are shut down whatever the mode.
    ['devices', Boolean(deps.devices) && devicesStep],
  ]
  return /** @type {[string, StepFn][]} */ (all.filter(([, fn]) => fn))
}

/**
 * @param {Deps} deps
 * @returns {Promise<import('./heartbeat.mjs').HeartbeatState>}
 */
export async function tick(deps) {
  const ctx = newCtx(deps)
  for (const [name, fn] of steps(deps, ctx)) await runStep(deps, ctx, name, (d) => fn(d, ctx))
  if (deps.queues) await runStep(deps, ctx, 'queues', () => writeQueueView(deps, ctx))
  if (deps.snapshots) await runStep(deps, ctx, 'snapshots', () => writeSnapshotsFile(deps, ctx))
  const state = heartbeatState(deps, ctx)
  if (deps.heartbeat) await runStep(deps, ctx, 'heartbeat', async () => deps.heartbeat?.(state))
  return state
}

/**
 * One step, bounded by `stepTimeoutSeconds`: its result (ok or the error) is recorded on the tick, and an error is
 * logged rather than thrown. Over the limit, `fn`'s `deps.signal` is aborted: what is in flight finishes, no more begins.
 * @param {Deps} deps @param {Ctx} ctx @param {string} name @param {(deps: Deps) => Promise<void>} fn
 */
export async function runStep(deps, ctx, name, fn) {
  const t0 = performance.now()
  const limit = deps.config.stepTimeoutSeconds * 1000
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  const over = new AbortController()
  try {
    await Promise.race([
      fn({ ...deps, signal: over.signal }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          over.abort()
          reject(new Error(`step exceeded ${deps.config.stepTimeoutSeconds}s`))
        }, limit)
      }),
    ])
    ctx.steps.push({ name, ok: true, ms: Math.round(performance.now() - t0), error: null })
  } catch (err) {
    const error = /** @type {Error} */ (err)?.message ?? String(err)
    ctx.steps.push({ name, ok: false, ms: Math.round(performance.now() - t0), error })
    deps.log('error', `${name}: ${error}`)
  } finally {
    clearTimeout(timer)
  }
}
