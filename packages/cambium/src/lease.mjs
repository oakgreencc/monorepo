// @ts-check
/**
 * This host's lease on an issue: one row in the store's `leases` table, from before the claim until the finished
 * worker is cleaned up after.
 *
 * - `starting` { token, ownerPid, since }: a worker is being started. Written before the issue is claimed on GitHub,
 *   so a start that outlives its step (tick.mjs `runStep`) is not taken for a lost worker by the ticks after it.
 *   It ends early only when its owner process is dead or it is older than {@link START_LIMIT_MS} ({@link expireLeases}).
 * - `running` { pid }: the worker is tracked (`store.addWorker`).
 * - `ending` { since }: the worker is over and being cleaned up after (turn.mjs `endWorker`); it holds nothing back.
 *
 * A start finishes under the token it took. When the lease is no longer its own, someone else has the issue: it stops
 * its own child and writes nothing.
 */
import { randomUUID } from 'node:crypto'
import { MIN } from './issue-state.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {Parameters<import('./store.mjs').Store['addWorker']>[0]} WorkerRow
 */

/** A start older than this is given up. Well past a slow fetch and the cleanup of the last worker it waits for. */
export const START_LIMIT_MS = 30 * MIN

/** The process that owns the starts made with these deps. @param {Deps} deps */
const ownerOf = (deps) => deps.pid ?? process.pid

/**
 * Drop the leases nobody holds any more: a start whose owner is dead or that is too old (it finds its token gone),
 * and an `ending` row its owner never came back to. Every tick starts with this (tick-ctx.mjs `newCtx`), so any
 * `starting` row a step sees is a live start.
 * @param {Deps} deps
 */
export function expireLeases(deps) {
  const now = deps.clock.now()
  for (const l of deps.store.leases()) {
    if (l.state === 'running') continue
    const old = now - l.since >= START_LIMIT_MS
    const dead = l.state === 'starting' && l.ownerPid !== ownerOf(deps) && !deps.procs.alive(l.ownerPid ?? 0)
    if (old || dead) deps.store.dropLease(l.repo, l.issue, l.token)
  }
}

/** A worker of any phase is tracked for the issue, or being started. @param {Deps} deps @param {string} slug @param {number} n */
export const held = (deps, slug, n) => Boolean(deps.store.worker(slug, n)) || starting(deps, slug, n)

/** A worker is being started for the issue. @param {Pick<Deps, 'store'>} deps @param {string} slug @param {number} n */
export const starting = (deps, slug, n) => deps.store.lease(slug, n)?.state === 'starting'

/** The phase's slots in use: its tracked workers and those being started. @param {Pick<Deps, 'store'>} deps @param {string} phase */
export const slotsUsed = ({ store }, phase) =>
  store.workers().filter((w) => w.phase === phase).length +
  store.leases().filter((l) => l.phase === phase && l.state === 'starting').length

/**
 * Take the lease for a start, before anything is written to GitHub. Throws while another start or a live worker has it;
 * a dead worker's is replaced, as its row will be.
 * @param {Deps} deps @param {string} slug @param {number} issue @param {string} phase
 */
export function leaseStart(deps, slug, issue, phase) {
  const token = randomUUID()
  const last = deps.store.lease(slug, issue)
  if (last?.state === 'running' && !deps.procs.alive(last.pid ?? 0)) deps.store.dropLease(slug, issue, last.token)
  if (!deps.store.takeLease({ repo: slug, issue, phase, token, ownerPid: ownerOf(deps), since: deps.clock.now() }))
    throw new Error('not started: a worker is already starting or running for it')
  const drop = () => deps.store.dropLease(slug, issue, token)
  return {
    /** The claim failed: nothing is being started. */
    drop,
    /** The start failed. Throws when the lease was no longer its own: the failure is not this issue's any more. */
    failed() {
      if (!drop()) throw new Error('a start that was given up failed; nothing written')
    },
    /**
     * The worker is up: track it. Throws, having stopped it, when the lease was no longer its own.
     * @param {WorkerRow} row
     */
    started(row) {
      if (deps.store.addWorker(row, token)) return
      deps.procs.kill(row.pid)
      throw new Error(`a start that was given up finished: its worker pid ${row.pid} stopped, nothing written`)
    },
  }
}
