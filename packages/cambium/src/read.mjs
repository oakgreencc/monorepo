// @ts-check
/**
 * The tick's Read step: each repo's snapshot, probed first and reused while nothing changed, with the GraphQL
 * budget guarded (reads pause before it runs out).
 */
import { projectOf } from './config.mjs'
import { iso, MIN } from './issue-state.mjs'
import { fromJson, toJson } from './snapshot-file.mjs'

/**
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 */

/**
 * @typedef {'first' | 'config' | 'due' | 'pending' | 'changed' | 'probe-failed' | 'always'} FullReadWhy
 *   Why a repo was read in full: no snapshot yet; its config changed; `fullReadEvery` reached; an open PR's
 *   checks, merge queue or `mergeable` are still settling (none bumps `updatedAt`); a probe request answered 200;
 *   a probe request failed; no probe at all (`fullReadEvery` 1, or a GitHub without one).
 * @typedef {{ kind: 'probe', why: null } | { kind: 'full', why: FullReadWhy }} ReadKind
 * @typedef {{ snap: Snapshot, etags: Record<string, string | null>, key: string, reused: number }} CachedRead
 *   `reused`: ticks the snapshot has been reused since it was read. `key`: the config it was read under.
 *   `etags`: the probe's, from just before that read, by request (github.mjs `probeRequests`).
 */

/**
 * The last full read per repo, per daemon (its GitHub client: each step has its own deps), tick to tick. Also kept in the store
 * ({@link CACHE_KEYS}), so a restarted daemon probes first instead of reading in full.
 * @type {WeakMap<Deps['github'], Map<string, CachedRead>>}
 */
const READS = new WeakMap()

/** The store keys of a repo's cached read: the snapshot (written on a full read) and the probe state (every tick). */
export const CACHE_KEYS = {
  snap: (/** @type {string} */ slug) => `read.snapshot:${slug}`,
  probe: (/** @type {string} */ slug) => `read.probe:${slug}`,
}

/** @param {Deps} deps */
const readsOf = (deps) => {
  const m = READS.get(deps.github) ?? new Map()
  READS.set(deps.github, m)
  return m
}

/** The cached read: in memory, else from the store (after a restart), else none. @param {Deps} deps @param {string} slug */
function cachedRead(deps, slug) {
  const m = readsOf(deps)
  const hit = m.get(slug)
  if (hit) return hit
  try {
    const p = deps.store.get(CACHE_KEYS.probe(slug))
    const snap = deps.store.get(CACHE_KEYS.snap(slug))
    if (!p || !snap) return undefined
    const { etags, key, reused } = JSON.parse(p)
    if (!etags || typeof key !== 'string' || !Number.isInteger(reused)) return undefined
    const read = { snap: fromJson(JSON.parse(snap)), etags, key, reused }
    m.set(slug, read)
    return read
  } catch {
    return undefined
  }
}

/** @param {Deps} deps @param {string} slug @param {CachedRead | null} read @param {{ snap?: boolean }} [opts] */
function keepRead(deps, slug, read, { snap = true } = {}) {
  const m = readsOf(deps)
  if (!read) {
    m.delete(slug)
    deps.store.set(CACHE_KEYS.probe(slug), '')
    deps.store.set(CACHE_KEYS.snap(slug), '')
    return
  }
  m.set(slug, read)
  if (snap) deps.store.set(CACHE_KEYS.snap(slug), JSON.stringify(toJson(read.snap)))
  deps.store.set(CACHE_KEYS.probe(slug), JSON.stringify({ etags: read.etags, key: read.key, reused: read.reused }))
}

/** What the snapshot read depends on in the config: a change reads afresh. @param {Deps} deps @param {string} slug */
const readKey = (deps, slug) => JSON.stringify([projectOf(deps.config, slug), deps.config.intake])

/**
 * An open PR whose state may change with no `updatedAt` to show it: checks running, in the merge queue, or
 * `mergeable` still being computed.
 * @param {Snapshot} snap
 */
export const settling = (snap) =>
  snap.prs.some(
    (p) =>
      p.state === 'OPEN' &&
      (p.checks === 'PENDING' || p.checks === 'EXPECTED' || p.inMergeQueue || p.mergeable === 'UNKNOWN'),
  )

/**
 * Whether the repo must be read in full this tick, before probing: the reason, or null (the probe decides).
 * @param {CachedRead | undefined} cached @param {string} key @param {number} every
 * @returns {FullReadWhy | null}
 */
export function fullReadDue(cached, key, every) {
  if (!cached) return 'first'
  if (cached.key !== key) return 'config'
  if (cached.reused + 1 >= every) return 'due'
  if (settling(cached.snap)) return 'pending'
  return null
}

/**
 * One repo's snapshot. With a probe (`github.probe`, `fullReadEvery` > 1): probe first, then reuse the last full
 * read when every probe request answered 304 ({@link fullReadDue}). The probe runs before a full read too, and its
 * ETags are kept with it, so the snapshot is never older than the tags it is compared by: a change between the
 * two only costs a read.
 * @param {Deps} deps @param {Ctx} ctx @param {string} slug @returns {Promise<Snapshot>}
 */
export async function readRepo(deps, ctx, slug) {
  const every = deps.config.fullReadEvery ?? 1
  const full = async (/** @type {FullReadWhy} */ why, /** @type {Record<string, string | null> | null} */ etags) => {
    keepRead(deps, slug, null)
    // Every full read logs its GraphQL cost and wall-clock time, the measure of the query's size (#240).
    const started = performance.now()
    const took = () => `${Math.round(performance.now() - started)}ms`
    /** @type {Snapshot} */
    let snap
    try {
      snap = await deps.github.read(slug)
    } catch (err) {
      deps.log('info', `snapshot read (${why}): failed after ${took()}`, { repo: slug })
      throw err
    }
    deps.log('info', `snapshot read (${why}): cost ${snap.rateLimit?.cost ?? '?'}, ${took()}`, { repo: slug })
    if (etags) keepRead(deps, slug, { snap: structuredClone(snap), etags, key: readKey(deps, slug), reused: 0 })
    ctx.reads.set(slug, { kind: 'full', why })
    return snap
  }
  if (!deps.github.probe || every <= 1) return full('always', null)
  const cached = cachedRead(deps, slug)
  const key = readKey(deps, slug)
  /** @type {import('./github.mjs').Probe} */
  let probe
  try {
    probe = await deps.github.probe(slug, cached?.etags ?? {})
  } catch (err) {
    deps.log('warn', `probe: ${/** @type {Error} */ (err)?.message ?? err}; reading in full`, { repo: slug })
    return full('probe-failed', null)
  }
  if (probe.errors.length) deps.log('warn', `probe: ${probe.errors.join('; ')}; reading in full`, { repo: slug })
  const due = fullReadDue(cached, key, every)
  if (due) return full(due, probe.etags)
  if (probe.changed) return full(probe.errors.length ? 'probe-failed' : 'changed', probe.etags)
  const was = /** @type {CachedRead} */ (cached)
  was.reused++
  keepRead(deps, slug, was, { snap: false })
  ctx.reads.set(slug, { kind: 'probe', why: null })
  // The budget as of the last full read (a 304 reports none), at its cost: the pause below allows for the next one.
  const snap = structuredClone(was.snap)
  // Not read this tick: a release part reused waits for the next read, as a kept one does (github.mjs).
  if (snap.release) snap.release.fresh = false
  return snap
}

/** @param {Deps} deps @param {Ctx} ctx */
export async function read(deps, ctx) {
  let skipped = 0
  for (const repo of deps.config.repos) {
    const where = { repo: repo.slug }
    const pausedKey = `ratelimit.until:${repo.slug}`
    const until = Number(deps.store.get(pausedKey) ?? 0)
    if (ctx.now < until) {
      ctx.readErrors.set(repo.slug, `GraphQL budget spent; reads paused until ${iso(until)}`)
      skipped++
      continue
    }
    const backoff = serverBackoff(deps, repo.slug)
    if (ctx.now < backoff.until) {
      ctx.readErrors.set(
        repo.slug,
        `GitHub server errors (${backoff.failures} in a row); reads paused until ${iso(backoff.until)}`,
      )
      skipped++
      continue
    }
    const pause = (/** @type {number} */ at, /** @type {string} */ why) => {
      deps.store.set(pausedKey, String(at))
      deps.log('warn', `${why}; reads paused until ${iso(at)}`, where)
    }
    try {
      const snap = await readRepo(deps, ctx, repo.slug)
      ctx.snaps.set(repo.slug, snap)
      if (backoff.failures) deps.store.set(BACKOFF_KEY(repo.slug), '')
      // Stop one read short of the wall: the budget left must cover this read and a margin for workers' calls.
      const rl = snap.rateLimit
      const resetAt = Date.parse(rl?.resetAt ?? '')
      if (rl && resetAt > ctx.now && rl.remaining < rl.cost * RATE_LIMIT_MARGIN)
        pause(resetAt, `GraphQL budget nearly spent (${rl.remaining} left, ${rl.cost} a read)`)
    } catch (err) {
      const msg = /** @type {Error} */ (err)?.message ?? String(err)
      ctx.readErrors.set(repo.slug, msg)
      deps.log('error', `read: ${msg}`, where)
      if (/RATE_LIMIT|rate limited/.test(msg)) {
        const at = Date.parse(msg.match(/rate limited until (\S+Z)/)?.[1] ?? '')
        pause(at > ctx.now ? at : ctx.now + RATE_LIMIT_FALLBACK_MINUTES * MIN, 'GraphQL rate limited')
      } else if (serverError(msg)) {
        const failures = backoff.failures + 1
        const at = ctx.now + backoffMs(deps.config.tickSeconds * 1000, failures)
        deps.store.set(BACKOFF_KEY(repo.slug), JSON.stringify({ failures, until: at }))
        deps.log('warn', `GitHub server error ${failures} in a row; reads paused until ${iso(at)}`, where)
      }
    }
  }
  const failed = ctx.readErrors.size - skipped
  if (failed > 0 && failed === deps.config.repos.length - skipped) throw new Error(`no repository could be read`)
}

/** Reads pause while the GraphQL budget left is under this many reads' worth. */
export const RATE_LIMIT_MARGIN = 5
/** How long reads pause after a rate-limit error that does not say when the budget resets. */
export const RATE_LIMIT_FALLBACK_MINUTES = 10

/** How long, at most, a repo's reads pause after GitHub server errors in a row ({@link backoffMs}). */
export const READ_BACKOFF_MAX_MINUTES = 10

/** The store key of a repo's server-error backoff: `{ failures, until }` as JSON, or '' when its last read worked. */
const BACKOFF_KEY = (/** @type {string} */ slug) => `read.backoff:${slug}`

/** @param {Deps} deps @param {string} slug @returns {{ failures: number, until: number }} */
function serverBackoff(deps, slug) {
  try {
    const { failures, until } = JSON.parse(deps.store.get(BACKOFF_KEY(slug)) || '{}')
    if (Number.isInteger(failures) && failures > 0 && Number.isFinite(until)) return { failures, until }
  } catch {}
  return { failures: 0, until: 0 }
}

/**
 * A read failure that says GitHub (or the way to it) is unwell, not that the request was wrong: a 500, 502, 503
 * or 504 (graft's `<path>: <status> <body>`, or the edge's HTML page title), or a connection that dropped.
 * A 4xx, a parse error or anything else is not one.
 * @param {string} msg
 */
export const serverError = (msg) =>
  /:\s*50[0-4]\b|\b(Bad Gateway|Service Unavailable|Gateway Time-?out|Internal Server Error)\b/i.test(msg) ||
  /\b(fetch failed|socket hang up|UND_ERR_SOCKET|UND_ERR_CLOSED|ECONNRESET|EPIPE|ETIMEDOUT)\b/.test(msg)

/**
 * How long reads pause after the `failures`th server error in a row: one tick, doubling each time, up to
 * {@link READ_BACKOFF_MAX_MINUTES}. Half a tick more, so a tick that starts a little early or late skips as many
 * ticks as the schedule says (1, 2, 4, …).
 * @param {number} tickMs @param {number} failures
 */
export const backoffMs = (tickMs, failures) =>
  Math.min(READ_BACKOFF_MAX_MINUTES * MIN, tickMs * 2 ** (failures - 1)) + tickMs / 2
