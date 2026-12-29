// @ts-check
/** This host's lease on an issue, `starting` → `running` → `ending` → no row. The rules: README.md, "One tick", Sweep. */
import { randomUUID } from 'node:crypto'
import { MIN } from './issue-state.mjs'

/** @typedef {import('./tick-ctx.mjs').Deps} Deps */

export const START_LIMIT_MS = 30 * MIN

/** @param {Deps} deps */
const ownerOf = (deps) => deps.pid ?? process.pid

/** Every tick begins with this, so a `starting` row a step sees is a live start. @param {Deps} deps */
export function expireLeases(deps) {
  const now = deps.clock.now()
  for (const l of deps.store.leases()) {
    if (l.state === 'running') continue
    const old = now - l.since >= START_LIMIT_MS
    const dead = l.state === 'starting' && l.ownerPid !== ownerOf(deps) && !deps.procs.alive(l.ownerPid ?? 0)
    if (old || dead) deps.store.dropLease(l.repo, l.issue, l.token)
  }
}

/** @param {Pick<Deps, 'store'>} deps @param {string} slug @param {number} n */
export function starting(deps, slug, n) {
  return deps.store.lease(slug, n)?.state === 'starting'
}

/** A worker is tracked or starting, whatever its phase. @param {Pick<Deps, 'store'>} deps @param {string} slug @param {number} n */
export function held(deps, slug, n) {
  return Boolean(deps.store.worker(slug, n)) || starting(deps, slug, n)
}

/** @param {Pick<Deps, 'store'>} deps @param {string} phase */
export function slotsUsed({ store }, phase) {
  const workers = store.workers().filter((w) => w.phase === phase)
  const starts = store.leases().filter((l) => l.phase === phase && l.state === 'starting')
  return workers.length + starts.length
}

/** Throws while a start or a live worker has the issue. @param {Deps} deps @param {string} slug @param {number} issue @param {string} phase */
export function leaseStart(deps, slug, issue, phase) {
  const { store, procs } = deps
  const token = randomUUID()
  const last = store.lease(slug, issue)
  if (last?.state === 'running' && !procs.alive(last.pid ?? 0)) store.dropLease(slug, issue, last.token)
  const lease = { repo: slug, issue, phase, token, ownerPid: ownerOf(deps), since: deps.clock.now() }
  if (!store.takeLease(lease)) throw new Error('not started: a worker is already starting or running for it')
  const drop = () => store.dropLease(slug, issue, token)
  return {
    drop,
    failed() {
      if (!drop()) throw new Error('a start that was given up failed; nothing written')
    },
    /** @param {Parameters<typeof store.addWorker>[0]} row */
    started(row) {
      if (store.addWorker(row, token)) return
      procs.kill(row.pid)
      throw new Error(`a start that was given up finished: its worker pid ${row.pid} stopped, nothing written`)
    },
  }
}
