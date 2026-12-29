// @ts-check
/**
 * Whose a booted simulator or emulator is, and who may boot the next one.
 *
 * A worker claims a slot before it boots a device (`cambium device claim`, device-cli.mjs), naming the device by id or
 * by the start of the name it will get. The claim is kept in cambium's database under the run's `CAMBIUM_RUN`. A device
 * belongs to a job when the job's claim covers it, or when it is an emulator whose process carries the run's
 * `CAMBIUM_RUN`; names on their own prove nothing. Everything else is a person's: it counts towards `devices.perHost`
 * and is never shut down. That holds because {@link tryClaim} refuses a claim that would cover a device already booted
 * by somebody else.
 *
 * A claim goes `waiting` → `held` → `released` (given back), or → `ended` when its run is over ({@link endRun}): its
 * devices are then shut down, at once by turn.mjs `endWorker`, and by {@link devicesStep} every tick for whatever that
 * missed (a daemon that was down, a tool that failed).
 */
import { appendFileSync } from 'node:fs'
import { sep } from 'node:path'
import { emergencyOf } from './host.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {import('./store.mjs').Store} Store
 * @typedef {import('./store.mjs').Claim} Claim
 * @typedef {import('./devices.mjs').Device} Device
 * @typedef {import('./devices.mjs').Listing} Listing
 * @typedef {import('./config.mjs').Config} Config
 * @typedef {Pick<Claim, 'kind' | 'key'>} Want
 * @typedef {{ repo: string, issue: number }} Job
 * @typedef {{ state: 'held' }
 *   | { state: 'refused' | 'job-limit', why: string }
 *   | { state: 'waiting', why: string }} ClaimResult
 *   `refused`: asking again will not help. `waiting`: its place is kept for {@link PLACE_KEPT_MS}.
 * @typedef {{
 *   perHost: number | null, perJob: number | null, error: string | null,
 *   booted: { platform: string, id: string, name: string, job: Job | null, ended: boolean }[],
 *   waiting: { repo: string, issue: number, name: string, since: string }[],
 * }} DevicesView
 *   For the heartbeat. `job`: null when no job owns it. `ended`: that job is over, so it is being shut down. `error`:
 *   why `booted` may be incomplete.
 */

/** A waiting command that has not asked again for this long has lost its place. */
export const PLACE_KEPT_MS = 60_000
/** An ended claim whose devices are down is kept this long, for a boot that was still on its way. */
export const ENDED_KEPT_MS = 10_000

/** @param {Pick<Claim, 'kind' | 'key'>} c @param {Device} d */
export const covers = (c, d) =>
  c.kind === 'prefix' ? d.name.startsWith(c.key) : d.id === c.key || (d.platform === 'android' && d.name === c.key)

/** @param {Device} d */
export const labelOf = (d) => (d.id === d.name ? d.name : `${d.name} (${d.id})`)

/** @param {Want} c */
export const nameOf = (c) => (c.kind === 'prefix' ? `${c.key}*` : c.key)

/** The job a run was for: its log's path is `…/<owner>__<name>/issue-<n>/<file>`. @param {string} run @returns {Job | null} */
export function jobOf(run) {
  const m = /([^/\\]+)[/\\]issue-(\d+)[/\\][^/\\]+$/.exec(run)
  return m ? { repo: m[1].replace('__', '/'), issue: Number(m[2]) } : null
}

/** @param {string} run */
const jobName = (run) => {
  const j = jobOf(run)
  return j ? `${j.repo}#${j.issue}` : run
}

/** The tool failures that leave devices out of a listing, or null. @param {Listing} l */
export function gapsOf(l) {
  const failed = Object.entries(l.tools).filter(([, e]) => e && !e.missing)
  return failed.length ? failed.map(([name, e]) => `${name}: ${e?.message}`).join('; ') : null
}

/**
 * The run a device belongs to, or null. A `CAMBIUM_RUN` counts only when it is one of this cambium's.
 * @param {Device} d @param {Claim[]} claims @param {{ store: Store, config: Config }} at
 */
export function ownerOf(d, claims, { store, config }) {
  const run = d.run
  if (
    run &&
    (run.startsWith(config.paths.logs + sep) ||
      claims.some((c) => c.run === run) ||
      store.workers().some((w) => w.stdout === run))
  )
    return run
  return claims.find((c) => (c.state === 'held' || c.state === 'ended') && covers(c, d))?.run ?? null
}

/**
 * Slots in use. A held claim takes one before its device is up, and one for each device it covers after; a booted
 * device no held claim covers takes one too, whoever's it is.
 * @param {Pick<Claim, 'run' | 'kind' | 'key'>[]} held @param {Device[]} devices
 */
export function usage(held, devices) {
  const free = new Set(devices.filter((d) => d.booted))
  /** @type {Map<string | null, number>} */
  const byRun = new Map()
  const add = (/** @type {string | null} */ run, /** @type {number} */ n) => byRun.set(run, (byRun.get(run) ?? 0) + n)
  for (const c of held) {
    const own = [...free].filter((d) => covers(c, d))
    for (const d of own) free.delete(d)
    add(c.run, Math.max(1, own.length))
  }
  for (const d of free) add(d.run, 1)
  return {
    total: [...byRun.values()].reduce((a, b) => a + b, 0),
    of: (/** @type {string} */ run) => byRun.get(run) ?? 0,
  }
}

/** Take a claim out of use; one the run has held stays known as its own. @param {Store} store @param {Claim} c @param {number} now */
export function giveUp(store, c, now) {
  if (c.owned) store.putClaim({ ...c, state: 'released', at: now })
  else store.dropClaim(c.id)
}

/** What a run holds, for a message: its claims, and its emulators booted without one. @param {string} run @param {Claim[]} claims @param {Device[]} devices */
export function holdingOf(run, claims, devices) {
  const held = claims.filter((c) => c.run === run && c.state === 'held')
  const loose = devices.filter((d) => d.booted && d.run === run && !held.some((c) => covers(c, d)))
  return [...held.map((c) => c.key), ...loose.map((d) => d.id)]
}

/**
 * Why `want` may not be claimed whatever the limits: it would cover a device that is not this run's.
 * @param {Want} want @param {string} run @param {Claim[]} claims @param {Device[]} devices
 * @param {{ store: Store, config: Config }} at
 * @returns {{ refuse: string } | { wait: string } | null}
 */
function clashOf(want, run, claims, devices, at) {
  const prefix = want.kind === 'prefix'
  for (const c of claims) {
    if (c.run === run || (c.state !== 'held' && c.state !== 'ended')) continue
    const both = devices.filter((d) => covers(c, d) && covers(want, d))
    if (c.state === 'ended') {
      if (both.some((d) => d.booted)) return { wait: `${jobName(c.run)} has ended and its device is being shut down` }
      continue
    }
    const keys =
      (c.kind === 'prefix' && want.key.startsWith(c.key)) || (prefix ? c.key.startsWith(want.key) : c.key === want.key)
    if (both.length || keys) return { refuse: `${jobName(c.run)} has a claim on ${nameOf(c)}` }
  }
  const foreign = devices.find((d) => d.booted && covers(want, d) && ownerOf(d, claims, at) !== run)
  if (foreign)
    return {
      refuse:
        `${labelOf(foreign)} is already booted and no claim of this job covers it, so it may be a person's. ` +
        'Leave it alone and use another device. Claim before you boot',
    }
  // Its own from an earlier claim may still be there, shut down.
  if (!prefix || claims.some((c) => c.run === run && c.owned && c.kind === 'prefix' && c.key === want.key)) return null
  const known = devices.find((d) => covers(want, d))
  return known
    ? { refuse: `${labelOf(known)} already exists and starts with "${want.key}": use a prefix no device has yet` }
    : null
}

/**
 * One try at a slot, atomic across processes. It is granted when it fits the limits with every earlier waiter served
 * first; else the run waits in line, and asks again.
 *
 * @param {{ store: Store, config: Config }} at
 * @param {{ run: string, want: Want, listing: Listing, now: number, since: number }} o
 *   `since`: when this command last asked; the time from then to `now` was spent waiting
 * @returns {ClaimResult}
 */
export function tryClaim(at, { run, want, listing, now, since }) {
  const { store, config } = at
  const { perHost, perJob, minFreeDiskGb } = config.devices
  return store.atomically(() => {
    const runs = new Set(store.workers().map((w) => w.stdout))
    if (!runs.has(run)) return { state: 'refused', why: 'this is not a running cambium worker' }
    for (const c of store.claims())
      if (c.state === 'waiting' && (!runs.has(c.run) || now - c.seenAt > PLACE_KEPT_MS)) giveUp(store, c, now)

    const claims = store.claims()
    const mine = claims.find((c) => c.run === run && c.kind === want.kind && c.key === want.key)
    if (mine?.state === 'held') return { state: 'held' }
    const place = mine?.state === 'waiting' ? mine : null
    const leave = () => place && giveUp(store, place, now)

    const clash = clashOf(want, run, claims, listing.devices, at)
    if (clash && 'refuse' in clash) {
      leave()
      return { state: 'refused', why: clash.refuse }
    }
    const held = claims.filter((c) => c.state === 'held')
    const after = usage([...held, { run, ...want }], listing.devices)
    if (perJob !== null && after.of(run) > perJob) {
      leave()
      return { state: 'job-limit', why: `this job is at its limit of ${perJob} (devices.perJob)` }
    }
    const waiting = claims.filter((c) => c.state === 'waiting')
    const ahead = place ? waiting.indexOf(place) : waiting.length
    const emergency = emergencyOf(store, config, now)
    const gaps = gapsOf(listing)
    /** @type {string | null} */
    let why = null
    if (emergency)
      why = `free disk is ${emergency.freeDiskGb} GB, below ${minFreeDiskGb} GB (devices.minFreeDiskGb); no slot is given until it recovers`
    else if (gaps) why = `could not see which devices are booted: ${gaps}`
    else if (clash) why = clash.wait
    else if (perHost !== null && after.total + ahead > perHost)
      why = `this host is at its limit of ${perHost} (devices.perHost)${ahead ? `, with ${ahead} waiting ahead of you` : ''}`

    const claim = { run, ...want, at: place?.at ?? now, seenAt: now, owned: mine?.owned ?? false }
    if (place) store.addWaited(run, since, now)
    if (why) {
      store.putClaim({ ...claim, state: 'waiting' })
      return { state: 'waiting', why }
    }
    // An ended run's claim on the same device, already shut down, must not take this one down with it.
    for (const c of claims)
      if (c.state === 'ended' && (c.key === want.key || listing.devices.some((d) => covers(c, d) && covers(want, d))))
        store.dropClaim(c.id)
    store.putClaim({ ...claim, state: 'held', at: now, owned: true })
    return { state: 'held' }
  })
}

/** A line in the job's own log (its stderr file). @param {Store} store @param {string} run @param {string} msg @param {number} now */
export function jobLog(store, run, msg, now) {
  const w = store.workers().find((x) => x.stdout === run)
  if (!w) return
  try {
    appendFileSync(w.stderr, `cambium: ${new Date(now).toISOString()} ${msg}\n`)
  } catch {
    // Its log directory is gone; the daemon's log and the notice still say it.
  }
}

// ---- The daemon's side

/** The devices now. A tool that is missing or fails is logged once, until it works or says something else. @param {Deps} deps @returns {Promise<Listing>} */
export async function listDevices(deps) {
  if (!deps.devices) return { devices: [], tools: {} }
  /** @type {Listing} */
  let listing
  try {
    listing = await deps.devices.list()
  } catch (err) {
    const message = /** @type {Error} */ (err)?.message ?? String(err)
    listing = { devices: [], tools: { devices: { message, missing: false } } }
  }
  for (const [name, err] of Object.entries(listing.tools)) {
    const key = `devices.tool.${name}`
    const message = err?.message ?? ''
    if (message === (deps.store.get(key) ?? '')) continue
    deps.store.set(key, message)
    if (err) deps.log(err.missing ? 'info' : 'warn', `${name}: ${message}; its simulators or emulators may not be seen`)
  }
  return listing
}

/** Shutdowns under way, so that two steps wanting the same one share it. @type {WeakMap<object, Map<string, Promise<boolean>>>} */
const underWay = new WeakMap()

/**
 * Shut devices down, logging each. Never throws; one that fails is logged once and left for the next step to retry.
 * @param {Deps} deps @param {{ device: Device, run: string }[]} owned @param {string} why
 * @returns {Promise<Set<Device>>} those that are down
 */
export async function shutDown(deps, owned, why) {
  const sys = deps.devices
  /** @type {Set<Device>} */
  const down = new Set()
  if (!sys) return down
  const busy = underWay.get(sys) ?? new Map()
  underWay.set(sys, busy)
  await Promise.all(
    owned.map(async ({ device, run }) => {
      const id = `${device.platform}:${device.id}`
      const failed = `devices.failed.${id}`
      const one = async () => {
        const where = jobOf(run) ?? {}
        try {
          await sys.shutdown(device)
          if (deps.store.get(failed)) deps.store.set(failed, '')
          deps.log('info', `shut down ${labelOf(device)}: ${why}`, where)
          return true
        } catch (err) {
          const msg = /** @type {Error} */ (err)?.message ?? String(err)
          if (deps.store.get(failed) !== msg) {
            deps.store.set(failed, msg)
            deps.log('warn', `could not shut down ${labelOf(device)}: ${msg}`, where)
          }
          return false
        }
      }
      if (!busy.has(id))
        busy.set(
          id,
          one().finally(() => busy.delete(id)),
        )
      if (await busy.get(id)) down.add(device)
    }),
  )
  return down
}

/** The runs whose worker is alive. @param {Deps} deps */
const liveRuns = ({ store, procs }) =>
  new Set(
    store
      .workers()
      .filter((w) => procs.alive(w.pid))
      .map((w) => w.stdout),
  )

/** The booted devices jobs own, each with its run, split by whether the run is over. @param {Deps} deps @param {Listing} listing */
export function ownedDevices(deps, listing) {
  const claims = deps.store.claims()
  const live = liveRuns(deps)
  const owned = listing.devices
    .filter((d) => d.booted)
    .map((device) => ({ device, run: ownerOf(device, claims, deps) }))
    .filter((o) => o.run !== null)
    .map((o) => ({ device: o.device, run: String(o.run) }))
  return { ended: owned.filter((o) => !live.has(o.run)), running: owned.filter((o) => live.has(o.run)) }
}

/** A run is over: its places and notices go, and what it held is `ended`. @param {Store} store @param {string} run @param {number} now */
function endClaims(store, run, now) {
  store.atomically(() => {
    for (const c of store.claims()) {
      if (c.run !== run || c.state === 'ended') continue
      if (c.state === 'held') store.putClaim({ ...c, state: 'ended', at: now })
      else store.dropClaim(c.id)
    }
    store.takeNotices(run)
  })
}

/** Forget `which` ended claims, but for those whose device is up, or may be. @param {Store} store @param {Listing} listing @param {(c: Claim) => boolean} which */
function forgetEnded(store, listing, which) {
  if (gapsOf(listing)) return
  for (const c of store.claims())
    if (c.state === 'ended' && which(c) && !listing.devices.some((d) => d.booted && covers(c, d))) store.dropClaim(c.id)
}

const JOB_ENDED = 'its job has ended'

/**
 * A worker is over: release its claims and shut its devices down. Called at once, and once more (`last`) when its
 * processes are gone; what is still up after that is {@link devicesStep}'s.
 * @param {Deps} deps @param {string} run @param {{ last?: boolean }} [o]
 */
export async function endRun(deps, run, { last = false } = {}) {
  if (!deps.devices) return
  endClaims(deps.store, run, deps.clock.now())
  const listing = await listDevices(deps)
  const mine = ownedDevices(deps, listing).ended.filter((o) => o.run === run)
  const down = await shutDown(deps, mine, JOB_ENDED)
  if (!last) return
  const devices = listing.devices.map((d) => (down.has(d) ? { ...d, booted: false } : d))
  forgetEnded(deps.store, { ...listing, devices }, (c) => c.run === run)
}

/**
 * The tick's `devices` step: end the claims of runs that are over, shut down their devices (not waited for), and keep
 * what `cambium status` shows.
 * @param {Deps} deps @param {Ctx} ctx
 */
export async function devicesStep(deps, ctx) {
  const { store } = deps
  const listing = await listDevices(deps)
  const now = deps.clock.now()
  const live = liveRuns(deps)
  for (const run of new Set(store.claims().map((c) => c.run))) if (!live.has(run)) endClaims(store, run, now)
  const { ended, running } = ownedDevices(deps, listing)
  void shutDown(deps, ended, JOB_ENDED)
  forgetEnded(store, listing, (c) => now - c.at >= ENDED_KEPT_MS)

  const owner = new Map([...ended, ...running].map((o) => [o.device, o.run]))
  const { perHost, perJob } = deps.config.devices
  ctx.devices = {
    perHost,
    perJob,
    error: gapsOf(listing),
    booted: listing.devices
      .filter((d) => d.booted)
      .map((d) => {
        const run = owner.get(d)
        return {
          platform: d.platform,
          id: d.id,
          name: d.name,
          job: run ? jobOf(run) : null,
          ended: ended.some((o) => o.device === d),
        }
      }),
    waiting: store
      .claims()
      .filter((c) => c.state === 'waiting' && now - c.seenAt <= PLACE_KEPT_MS)
      .map((c) => ({
        .../** @type {Job} */ (jobOf(c.run) ?? { repo: c.run, issue: 0 }),
        name: nameOf(c),
        since: new Date(c.at).toISOString(),
      })),
  }
}

/** `cambium status`'s lines; none while nothing is booted, wanted, limited or wrong. @param {DevicesView | null | undefined} v @returns {string[]} */
export function describeDevices(v) {
  if (!v || (!v.booted.length && !v.waiting.length && !v.error && v.perHost === null && v.perJob === null)) return []
  const limits = [
    ...(v.perHost === null ? [] : [`${v.perHost} on this host`]),
    ...(v.perJob === null ? [] : [`${v.perJob} per job`]),
  ]
  return [
    `devices: ${v.booted.length} booted${limits.length ? ` (at most ${limits.join(', ')})` : ''}`,
    ...(v.error ? [`  could not see them all: ${v.error}`] : []),
    ...v.booted.map(
      (d) =>
        `  ${d.platform} ${d.name === d.id ? d.name : `${d.name} (${d.id})`} · ` +
        `${d.job ? `${d.job.repo}#${d.job.issue}${d.ended ? ' (ended; shutting down)' : ''}` : 'not owned by a job'}`,
    ),
    ...v.waiting.map((w) => `  waiting for a slot: ${w.repo}#${w.issue}, for ${w.name}, since ${w.since}`),
  ]
}

/** The rule a task worker gets in its prompt, while any device setting is on. @param {import('./config.mjs').DeviceLimits} limits */
export function deviceRule({ perHost, perJob, minFreeDiskGb }) {
  if (perHost === null && perJob === null && minFreeDiskGb === null) return ''
  const limits = [
    ...(perHost === null ? [] : [`at most ${perHost} booted on this host`]),
    ...(perJob === null ? [] : [`at most ${perJob} for your job`]),
  ]
  return `- iOS simulators and Android emulators need a slot${limits.length ? ` (${limits.join(', ')})` : ''}. Before you boot one: \`cambium device claim <simulator UDID | AVD name>\`. For a script that creates its own devices: \`cambium device claim --prefix <start of the name>\`, one claim per device, with a prefix no device has yet (the issue number plus random characters, say). It waits its turn for up to 90 seconds; exit 75 means no slot yet: run it again, or give back one you hold. As soon as you are done with a device: \`cambium device release <the same UDID, AVD or prefix>\`, which shuts it down. A device that shut down by itself: \`cambium device list\` says why. Never shut down a device you did not claim.
`
}
