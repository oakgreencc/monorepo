// @ts-check
/**
 * Whether this host has room for another worker, and whether a worker failed because it had none.
 *
 * - {@link readHost} takes the readings: free disk, free memory, swap in use, load per CPU. One that cannot be taken
 *   is null and named in `errors`; it holds nothing.
 * - {@link hostStep} reads once per tick, just before Schedule, and compares the readings with the config's `starts`
 *   limits. Every phase asks {@link startsLeft} before it starts a worker: 0 while a limit is crossed, else what is
 *   left of `starts.perTick`. Running workers are never touched, nor is a foreground `cambium run`.
 * - {@link noteDisk} keeps the low-disk emergency (`devices.minFreeDiskGb`), which holds starts and device slots;
 *   disk-guard.mjs acts on it.
 * - {@link hostFailure} and {@link workerHostFailure} recognise a full disk or exhausted memory in a failure, which
 *   then costs the issue no attempt (outcome {@link HOST_FAILED}).
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, statfs } from 'node:fs/promises'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {{
 *   perTick: number, minFreeDiskGb: number, minFreeMemoryPercent: number, maxSwapPercent: number, maxLoadPerCpu: number,
 * }} StartLimits
 *   `perTick`: the most workers started in one tick, all phases together. The rest are limits on the host; 0 turns one
 *   off. `minFreeDiskGb`: on the fullest of the volumes holding cambium's home and the repos. `maxSwapPercent`: swap in
 *   use, as a percentage of RAM. `maxLoadPerCpu`: the 1-minute load average over the CPU count.
 * @typedef {{
 *   freeDiskGb: number | null, freeMemoryPercent: number | null, swapPercent: number | null, loadPerCpu: number | null,
 *   errors: string[],
 * }} HostReading
 * @typedef {{ limit: Exclude<keyof StartLimits, 'perTick'> | 'devices.minFreeDiskGb', value: number, threshold: number, message: string }} Hold
 *   A limit the host is over: the measured `value` and the configured `threshold`.
 * @typedef {{ at: number, freeDiskGb: number, endedAt: number | null }} Emergency
 *   Free disk is under `devices.minFreeDiskGb`. `at`: when it was last seen so. `endedAt`: when the devices of ended
 *   jobs were shut down for it, null until then.
 */

/** The history outcome of a run that failed for want of disk or memory: requeued at the same attempt. */
export const HOST_FAILED = 'host-failure'

const run = promisify(execFile)

/** @param {string} name */
const sysctl = async (name) => (await run('sysctl', ['-n', name], { timeout: 5000 })).stdout.trim()

/** @param {number} n */
const round = (n) => Math.round(n * 100) / 100

/** A finite number, or an error naming what was read. @param {string} what @param {number} n */
function finite(what, n) {
  if (!Number.isFinite(n)) throw new Error(`no ${what} in the output`)
  return n
}

/** The nearest directory that exists, for a path not created yet. @param {string} path */
const existing = (path) => {
  let p = path
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p)
  return p
}

/** Free space, in GB, on the fullest of the volumes holding `paths`. @param {string[]} paths */
async function freeDiskGb(paths) {
  const free = await Promise.all(
    paths.map(async (path) => {
      const s = await statfs(existing(path))
      return (s.bavail * s.bsize) / 1e9
    }),
  )
  return Math.min(...free)
}

/** `/proc/meminfo` as percentages of RAM. @param {string} text */
export function parseMeminfo(text) {
  const kb = (/** @type {string} */ key) =>
    finite(key, Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? Number.NaN))
  const total = kb('MemTotal')
  return {
    freeMemoryPercent: () => (kb('MemAvailable') / total) * 100,
    swapPercent: () => ((kb('SwapTotal') - kb('SwapFree')) / total) * 100,
  }
}

/** The `used` of macOS's `vm.swapusage`, in bytes. @param {string} text */
export function parseSwapusage(text) {
  const m = /used = ([\d.]+)([KMGT])/.exec(text)
  return finite('used swap', m ? Number(m[1]) * 1024 ** ('KMGT'.indexOf(m[2]) + 1) : Number.NaN)
}

/** How each platform tells its memory state. @type {Record<string, { memory: () => Promise<number>, swap: () => Promise<number> }>} */
const MEMORY = {
  darwin: {
    // What `memory_pressure` prints as the system-wide free percentage.
    memory: async () => finite('kern.memorystatus_level', Number.parseInt(await sysctl('kern.memorystatus_level'), 10)),
    swap: async () => (parseSwapusage(await sysctl('vm.swapusage')) / totalmem()) * 100,
  },
  linux: {
    memory: async () => parseMeminfo(await readFile('/proc/meminfo', 'utf8')).freeMemoryPercent(),
    swap: async () => parseMeminfo(await readFile('/proc/meminfo', 'utf8')).swapPercent(),
  },
}

/** @param {string} platform */
const unsupported = (platform) => async () => {
  throw new Error(`not supported on ${platform}`)
}

/** The host's readings now. Never throws. @param {string[]} paths @param {string} [platform] @returns {Promise<HostReading>} */
export async function readHost(paths, platform = process.platform) {
  /** @type {string[]} */
  const errors = []
  /** @param {string} what @param {() => Promise<number>} fn */
  const take = async (what, fn) => {
    try {
      return round(await fn())
    } catch (err) {
      errors.push(`${what}: ${/** @type {Error} */ (err)?.message ?? err}`)
      return null
    }
  }
  const mem = MEMORY[platform] ?? { memory: unsupported(platform), swap: unsupported(platform) }
  const [disk, memory, swap, load] = await Promise.all([
    take('free disk', () => freeDiskGb(paths)),
    take('free memory', mem.memory),
    take('swap', mem.swap),
    take('load', async () => loadavg()[0] / availableParallelism()),
  ])
  return { freeDiskGb: disk, freeMemoryPercent: memory, swapPercent: swap, loadPerCpu: load, errors: errors.sort() }
}

/** The limits a reading is over, disk first. @param {HostReading} r @param {StartLimits} limits @returns {Hold[]} */
export function holdsOf(r, limits) {
  /** @type {Hold[]} */
  const holds = []
  /** @param {Exclude<keyof StartLimits, 'perTick'>} limit @param {string} what @param {number | null} value @param {string} unit */
  const check = (limit, what, value, unit) => {
    const threshold = limits[limit]
    const min = limit.startsWith('min')
    if (!threshold || value === null || (min ? value >= threshold : value <= threshold)) return
    const message = `${what} ${value}${unit} is ${min ? 'below' : 'above'} the limit of ${threshold}${unit} (starts.${limit})`
    holds.push({ limit, value, threshold, message })
  }
  check('minFreeDiskGb', 'free disk', r.freeDiskGb, ' GB')
  check('minFreeMemoryPercent', 'free memory', r.freeMemoryPercent, '%')
  check('maxSwapPercent', 'swap in use, as a share of RAM,', r.swapPercent, '%')
  check('maxLoadPerCpu', 'load per CPU', r.loadPerCpu, '')
  return holds
}

/**
 * The injected reading, or null without one. A reading that could not be taken is logged once, until it changes.
 * @param {Deps} deps @returns {Promise<HostReading | null>}
 */
export async function takeReading(deps) {
  if (!deps.host) return null
  /** @type {HostReading | null} */
  let reading = null
  let errors
  try {
    reading = await deps.host()
    errors = reading.errors.join('; ')
  } catch (err) {
    errors = /** @type {Error} */ (err)?.message ?? String(err)
  }
  if (errors !== (deps.store.get('host.errors') ?? '')) {
    if (errors) deps.log('warn', `host reading failed, so it limits nothing: ${errors}`)
    deps.store.set('host.errors', errors)
  }
  return reading
}

/** An emergency nobody has confirmed for this long (the daemon stopped) holds nothing. */
export const EMERGENCY_STALE_MS = 2 * 60 * 1000

const EMERGENCY = 'devices.emergency'

/**
 * The low-disk emergency under way, or null. Any process may ask.
 * @param {import('./store.mjs').Store} store @param {import('./config.mjs').Config} config @param {number} now
 * @returns {Emergency | null}
 */
export function emergencyOf(store, config, now) {
  const raw = config.devices.minFreeDiskGb === null ? null : store.get(EMERGENCY)
  /** @type {Emergency | null} */
  const e = raw ? JSON.parse(raw) : null
  return e && now - e.at <= EMERGENCY_STALE_MS ? e : null
}

/** @param {import('./store.mjs').Store} store @param {Emergency | null} e */
export const setEmergency = (store, e) => store.set(EMERGENCY, e ? JSON.stringify(e) : '')

/**
 * Start, confirm or end the emergency from a reading of free disk; an unknown one (null) changes nothing.
 * @param {Deps} deps @param {number | null} freeDiskGb @returns {Emergency | null} the one under way
 */
export function noteDisk({ store, config, clock }, freeDiskGb) {
  const min = config.devices.minFreeDiskGb
  const now = clock.now()
  const was = emergencyOf(store, config, now)
  if (min === null || freeDiskGb === null) return was
  const is = freeDiskGb < min ? { at: now, freeDiskGb, endedAt: was?.endedAt ?? null } : null
  if (is || store.get(EMERGENCY)) setEmergency(store, is)
  return is
}

/** The tick's `host` step: read the host, and hold or resume starts. Logged when the limits hit change. @param {Deps} deps @param {Ctx} ctx */
export async function hostStep(deps, ctx) {
  const reading = await takeReading(deps)
  if (!reading) return
  const held = holdsOf(reading, deps.config.starts)
  const emergency = noteDisk(deps, reading.freeDiskGb)
  if (emergency) {
    const [value, threshold] = [emergency.freeDiskGb, Number(deps.config.devices.minFreeDiskGb)]
    const message = `free disk ${value} GB is below the limit of ${threshold} GB (devices.minFreeDiskGb)`
    held.push({ limit: 'devices.minFreeDiskGb', value, threshold, message })
  }
  ctx.host = { reading, held }
  const limits = held.map((h) => h.limit).join(',')
  if (limits === (deps.store.get('starts.held') ?? '')) return
  deps.store.set('starts.held', limits)
  if (held.length) deps.log('warn', `starting no workers: ${held.map((h) => h.message).join('; ')}`)
  else deps.log('info', 'the host is within its limits again; workers may start')
}

/** How many more workers may start this tick, whatever their phase. @param {Deps} deps @param {Ctx} ctx */
export const startsLeft = (deps, ctx) =>
  // The emergency may have begun since the host step read the disk.
  ctx.host?.held.length || emergencyOf(deps.store, deps.config, deps.clock.now())
    ? 0
    : Math.max(0, deps.config.starts.perTick - ctx.started)

// ---- Failures the host caused

/** What prepare.mjs, the worker's parent, prints when something killed the worker outright. */
export const WORKER_SIGKILLED_LINE = 'cambium: worker killed by SIGKILL'

/** A full disk, or the system (not one process's own heap limit) out of memory. */
const HOST_ERRORS = [
  /\bENOSPC\b|no space left on device/i,
  /\bENOMEM\b|cannot allocate memory|(?<!heap )\bout of memory\b/i,
  // The OOM killer: cambium's own kills are recorded on the worker's row and never get here.
  new RegExp(`${WORKER_SIGKILLED_LINE}|prepare failed: .* exited 137\\b`),
]

/** The line of `text` that says the host ran out of disk or memory, or null. @param {string} text */
export function hostFailure(text) {
  const line = text.split('\n').find((l) => HOST_ERRORS.some((re) => re.test(l)))
  return line ? line.trim().slice(0, 200) : null
}

/** How many of a run's last tool results may show the failure that ended it. */
const LAST_RESULTS = 3

/**
 * The errors a run ended on, from its stream-json log: failed results among its last {@link LAST_RESULTS} tool calls,
 * and a final `result` that is an error. What the worker read or wrote along the way does not count: an issue about
 * ENOSPC is full of it.
 * @param {string} log
 */
function closingErrors(log) {
  /** @type {{ error: boolean, text: string }[]} */
  let tools = []
  let final = ''
  for (const line of log.split('\n')) {
    /** @type {any} */
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e?.type === 'result') final = e.is_error && typeof e.result === 'string' ? e.result : ''
    if (e?.type !== 'user' || !Array.isArray(e.message?.content)) continue
    for (const b of e.message.content)
      if (b?.type === 'tool_result')
        tools.push({
          error: b.is_error === true,
          text:
            typeof b.content === 'string'
              ? b.content
              : (b.content ?? []).map((/** @type {any} */ c) => c?.text ?? '').join('\n'),
        })
    tools = tools.slice(-LAST_RESULTS)
  }
  return [...tools.filter((t) => t.error).map((t) => t.text), final].join('\n')
}

/**
 * The evidence that a failed worker's host ran out of disk or memory, or null: in its stderr tail (where prepare's
 * output lands too) or in the errors its run ended on. A worker cambium killed at its cap failed for that reason.
 * @param {import('./workers.mjs').Spawner} spawner @param {import('./store.mjs').Worker} w
 */
export const workerHostFailure = (spawner, w) =>
  w.killedReason
    ? null
    : (hostFailure(spawner.tail(w.stderr, 15)) ?? hostFailure(closingErrors(spawner.readLog(w.stdout))))
