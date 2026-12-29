// @ts-check
/**
 * Which host limits suit a machine: `devices`, `phases.task.cap`, `starts` and `gc.minFreeDiskGb`. For `oakgreen
 * doctor`, which imports it as `@oakgreencc/cambium/limits`; the daemon never changes a limit by itself.
 *
 * - {@link readMachine} takes the readings. It boots nothing and writes nothing, and every command it runs has a timeout.
 * - {@link suggestLimits} is pure: readings and the `cambium` section in, one {@link Limit} per setting out.
 *
 * The model: a job (the agent, its build, its tests) and a booted device each cost memory, the rest of the machine
 * keeps some, and `starts.minFreeMemoryPercent` stays free. Each device is counted together with the job that drives
 * it. A setting is `high` only when even a quiet machine, with all its memory given away, could not take it.
 */
import { existsSync } from 'node:fs'
import { availableParallelism, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { defaults, resolveConfig } from './config.mjs'
import { realDevices } from './devices.mjs'
import { readHost } from './host.mjs'
import { capture, descendants } from './processes.mjs'

/**
 * @typedef {{ platform: 'ios' | 'android', id: string, name: string, costGb: number | null }} BootedDevice
 *   `costGb`: see {@link costOf}; null when it could not be measured.
 * @typedef {{
 *   memoryGb: number | null, cpus: number | null, freeDiskGb: number | null, freeMemoryPercent: number | null,
 *   swapGb: number | null, simulatorTools: boolean, booted: BootedDevice[] | null,
 * }} Machine
 *   A reading that could not be taken is null. Memory and swap in GB of 2^30 bytes, disk in GB of 10^9, as `starts`
 *   counts it. `simulatorTools`: Xcode's `simctl` or an Android SDK is here. `booted`: null when it is unknown.
 * @typedef {'ok' | 'unset' | 'high' | 'low' | 'disk'} State
 *   `unset`: no value in forest.json, and the default is no answer. `high`: well above what the machine can take.
 *   `low`: too low to protect it. `disk`: the value is fine, but the disk is fuller than it allows.
 * @typedef {{
 *   name: string, set: number | null, effective: number | null, suggested: number, most: number | null,
 *   state: State, why: string,
 * }} Limit
 *   `set`: the value in forest.json. `effective`: that, or cambium's default. `most`: above this it is `high`, null
 *   when the readings cannot say. `why`: what is wrong, or '' when `state` is ok.
 * @typedef {{ gb: number, measured: number | null, estimated: boolean }} DeviceCost
 *   What one device is counted as, what the booted ones measure on average, and whether `gb` is the estimate.
 * @typedef {{ limits: Limit[], reason: string, deviceCost: DeviceCost | null }} Suggestion
 *   `deviceCost`: null on a machine with no simulator tools.
 */

/**
 * One booted device with an app under test, when none can be measured. Three simulators on a 32 GB host held about
 * 11 GB of swap between them, 3.7 GB each, beside some 2 to 3 GB each in use.
 */
export const DEVICE_GB = 6
/** One worker: the agent (under 1 GB), and a build or test run. */
export const JOB_GB = 3
/** The system and a person's apps; at most half of a small machine. */
export const REST_GB = 8
/** CPUs one job keeps busy while it builds. */
export const JOB_CPUS = 4
/** What one device may push into swap, and so onto the disk. */
const DEVICE_SWAP_GB = 4
/** How far macOS shrinks idle memory when it compresses or swaps it. */
const COMPRESSION = 3
/** A load per CPU no machine works well at. */
const MOST_LOAD_PER_CPU = 4

const GB = 2 ** 30
const round = (/** @type {number} */ n) => Math.round(n * 10) / 10
const plural = (/** @type {number} */ n, /** @type {string} */ what) => `${n} ${what}${n === 1 ? '' : 's'}`
const atLeast1 = (/** @type {number} */ n) => Math.max(1, Math.floor(n))

// ---- Readings

/** `7504K`, `29M+` → bytes. @param {string} text */
const bytesOf = (text) => Number.parseFloat(text) * 1024 ** Math.max(0, 'BKMGT'.indexOf(text.replace(/[\d.+-]/g, '')))

/**
 * pid → its weight, in bytes, from macOS's `top -l 1 -stats pid,mem,cmprs`. MEM is the process's footprint, and
 * CMPRS the part of it that is compressed or swapped: that part counts at its compressed size.
 * @param {string} text @returns {Map<number, number>}
 */
export function parseTop(text) {
  /** @type {Map<number, number>} */
  const out = new Map()
  for (const [, pid, mem, cmprs] of text.matchAll(/^(\d+)\*?\s+([\d.]+[BKMGT][+-]?)\s+([\d.]+[BKMGT][+-]?)\s*$/gm)) {
    const idle = Math.min(bytesOf(cmprs), bytesOf(mem))
    out.set(Number(pid), bytesOf(mem) - idle + idle / COMPRESSION)
  }
  return out
}

/**
 * What a booted device costs in GB: the memory really in use, RAM and swap, split by weight between the device's
 * processes and all others. Summing its processes instead overstates it badly, since they count what they share again
 * and again: one just booted, with 320 processes, summed to 14 GB while the memory in use grew by 2 GB. Null when its
 * processes or their weights are not found.
 * @param {import('./devices.mjs').Device} device
 * @param {string} table `ps -A -ww -o pid=,ppid=,command=` @param {Map<number, number>} weights bytes by pid
 * @param {number} inUseGb
 */
export function costOf(device, table, weights, inUseGb) {
  // Every process of a simulator descends from its own launchd, whose command line has the UDID.
  const root =
    device.pid ??
    Number.parseInt(table.split('\n').find((l) => l.includes('launchd_sim') && l.includes(device.id)) ?? '', 10)
  if (!Number.isInteger(root)) return null
  const own = [root, ...descendants(root, table)].reduce((sum, pid) => sum + (weights.get(pid) ?? 0), 0)
  const total = [...weights.values()].reduce((a, b) => a + b, 0)
  return own ? round((own / total) * inUseGb) : null
}

/** pid → bytes. Linux: resident memory. @returns {Promise<Map<number, number>>} */
async function processWeights() {
  if (process.platform === 'darwin')
    return parseTop((await capture('top', ['-l', '1', '-stats', 'pid,mem,cmprs'])) ?? '')
  const rows = ((await capture('ps', ['-A', '-o', 'pid=,rss='])) ?? '').split('\n').map((l) => l.trim().split(/\s+/))
  return new Map(rows.map(([pid, kb]) => [Number(pid), Number(kb) * 1024]))
}

/** An Android SDK where its tools look for one. @param {Record<string, string | undefined>} env */
const androidSdk = (env) =>
  [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk')].some(
    (dir) => dir && existsSync(dir),
  )

/**
 * This machine's readings now. Never throws.
 * @param {string[]} paths what cambium writes to: the fullest of their volumes is read
 * @returns {Promise<Machine>}
 */
export async function readMachine(paths) {
  const [host, { devices, tools }] = await Promise.all([readHost(paths), realDevices.list()])
  const booted = devices.filter((d) => d.booted)
  let table = ''
  /** @type {Map<number, number>} */
  let weights = new Map()
  if (booted.length)
    try {
      ;[table, weights] = await Promise.all([
        capture('ps', ['-A', '-ww', '-o', 'pid=,ppid=,command=']).then((t) => t ?? ''),
        processWeights(),
      ])
    } catch {
      // Too slow to answer: the estimate stands in.
    }
  const memoryGb = totalmem() / GB
  const inUseGb =
    host.freeMemoryPercent === null || host.swapPercent === null
      ? null
      : ((100 - host.freeMemoryPercent + host.swapPercent) / 100) * memoryGb
  return {
    memoryGb: round(memoryGb),
    cpus: availableParallelism(),
    freeDiskGb: host.freeDiskGb === null ? null : round(host.freeDiskGb),
    freeMemoryPercent: host.freeMemoryPercent,
    swapGb: host.swapPercent === null ? null : round((host.swapPercent / 100) * memoryGb),
    // A tool that is there but failed still means simulators may be used here.
    simulatorTools: !tools['xcrun simctl']?.missing || devices.length > 0 || androidSdk(process.env),
    booted: Object.values(tools).some((e) => e && !e.missing)
      ? null
      : booted.map((d) => ({
          platform: d.platform,
          id: d.id,
          name: d.name,
          costGb: inUseGb && costOf(d, table, weights, inUseGb),
        })),
  }
}

// ---- The suggestion

/** What to count one device as: never less than the estimate, since one that only just booted looks cheap. @param {Machine} m @returns {DeviceCost} */
function deviceCostOf({ booted }) {
  const costs = (booted ?? []).flatMap((d) => (d.costGb === null ? [] : [d.costGb]))
  const measured = costs.length ? round(costs.reduce((a, b) => a + b, 0) / costs.length) : null
  const gb = Math.max(DEVICE_GB, measured ?? 0)
  return { gb, measured, estimated: gb !== measured }
}

/**
 * The limits that suit machine `m`, beside what the `cambium` section sets. Throws when the section is invalid.
 * A count whose readings are missing is suggested at 1, the lowest, and a value set for it is not judged.
 * @param {Machine} m @param {Record<string, any>} [section] @returns {Suggestion}
 */
export function suggestLimits(m, section = {}) {
  const config = resolveConfig(section)
  const { starts, gc } = config
  const { cpus, freeDiskGb: disk } = m
  const cost = m.simulatorTools ? deviceCostOf(m) : null
  /** @type {Limit[]} */
  const limits = []
  /** @param {string} name @param {Omit<Limit, 'name' | 'set'>} rest */
  const add = (name, rest) => {
    const set = name.split('.').reduce((/** @type {any} */ o, k) => o?.[k], section) ?? null
    limits.push({ name, set, ...rest })
  }

  // Swap in use with no device booted is memory the rest of the machine already lacks; else it may be the devices'.
  const swapped = m.booted?.length ? 0 : m.swapGb
  const known = m.memoryGb !== null && cpus !== null && swapped !== null
  const memory = m.memoryGb ?? 0
  const cores = cpus ?? 0
  const quietRest = Math.min(REST_GB, memory / 2)
  const rest = round(quietRest + (swapped ?? 0))
  /** Memory to plan with, and all a quiet machine could give. */
  const plan = known ? memory * (1 - Math.max(10, starts.minFreeMemoryPercent) / 100) - rest : 0
  const all = memory - quietRest

  /** @param {number | null} effective @param {number | null} most @param {boolean} unset @returns {State} */
  const stateOf = (effective, most, unset) =>
    unset || effective === null ? 'unset' : most !== null && effective > most ? 'high' : 'ok'

  /** What a `high` count runs out of. @param {number} gb @param {number} jobs */
  const shortOf = (gb, jobs) =>
    gb > all
      ? `need about ${round(gb)} GB, and at most ${round(all)} of ${memory} GB is left beside the rest of the machine`
      : `keep about ${jobs * JOB_CPUS} CPUs busy, and there are ${cores}`

  // Devices.
  let onHost = 0
  if (cost) {
    const each = cost.gb + JOB_GB
    const { perHost, perJob } = config.devices
    const suggested = atLeast1(Math.min(plan / each, cores / JOB_CPUS))
    const most = known ? atLeast1(Math.min(all / each, (cores * 2) / JOB_CPUS)) : null
    const state = stateOf(perHost, most, false)
    onHost = state === 'ok' ? Number(perHost) : suggested
    add('devices.perHost', {
      effective: perHost,
      suggested,
      most,
      state,
      why: state === 'high' ? `${perHost} with a job each ${shortOf(Number(perHost) * each, Number(perHost))}` : '',
    })
    const greedy = perJob !== null && perJob > 1 && perJob >= onHost
    add('devices.perJob', {
      effective: perJob,
      // Half the host's at most, so one job cannot keep the others waiting.
      suggested: known ? atLeast1(onHost / 2) : 1,
      most: Math.max(1, onHost - 1),
      state: perJob === null ? 'unset' : greedy ? 'high' : 'ok',
      why: greedy ? `one job could hold all ${onHost} of the host's devices` : '',
    })
  }

  // Jobs, in the memory the devices leave.
  const deviceGb = onHost * (cost?.gb ?? 0)
  const cap = config.phases.task.cap
  const mostCap = known ? atLeast1(Math.min((all - deviceGb) / JOB_GB, (cores * 2) / JOB_CPUS)) : null
  const capState = stateOf(cap, mostCap, section.phases?.task?.cap == null)
  add('phases.task.cap', {
    effective: cap,
    suggested: atLeast1(Math.min((plan - deviceGb) / JOB_GB, cores / JOB_CPUS)),
    most: mostCap,
    state: capState,
    why:
      capState === 'high'
        ? `${plural(cap, 'job')}${onHost ? ` and ${plural(onHost, 'device')}` : ''} ${shortOf(cap * JOB_GB + deviceGb, cap)}`
        : '',
  })

  // Starts and gc: the defaults are the suggestion, unless this machine needs another. 0 is off, by choice.
  const base = defaults()
  /** @param {string} name @param {number} effective @param {number} suggested @param {number | null} most @param {[State, string] | false | null} [problem] */
  const check = (name, effective, suggested, most, problem) => {
    const [state, why] = (effective !== 0 && problem) || /** @type {[State, string]} */ (['ok', ''])
    add(name, { effective, suggested, most, state, why })
  }

  const mostStarts = cpus === null ? null : atLeast1(cores / JOB_CPUS)
  check(
    'starts.perTick',
    starts.perTick,
    Math.min(base.starts.perTick, mostStarts ?? 1),
    mostStarts,
    mostStarts !== null &&
      starts.perTick > mostStarts && [
        'high',
        `${cores} CPUs suit ${mostStarts} new job${mostStarts > 1 ? 's' : ''} at a time`,
      ],
  )

  // Room for what the devices swap out, without asking for more than half of what is free.
  const startsDisk = Math.max(base.starts.minFreeDiskGb, Math.floor(Math.min(onHost * DEVICE_SWAP_GB, (disk ?? 0) / 2)))
  const onDisk = starts.minFreeDiskGb
  /** @type {[State, string] | false} */
  const diskProblem =
    disk !== null && disk < onDisk
      ? ['disk', `only ${disk} GB is free, so no worker starts`]
      : onDisk * 2 < startsDisk && ['low', `${onHost} devices can swap out about ${onHost * DEVICE_SWAP_GB} GB`]
  check('starts.minFreeDiskGb', onDisk, startsDisk, null, diskProblem)
  const holdsAt = onDisk === 0 || (diskProblem && diskProblem[0] === 'low') ? startsDisk : onDisk

  const share = starts.minFreeMemoryPercent
  const mostShare = m.memoryGb === null ? null : Math.floor((all / memory) * 100)
  const heldGb = round((memory * share) / 100)
  check(
    'starts.minFreeMemoryPercent',
    share,
    m.memoryGb === null
      ? base.starts.minFreeMemoryPercent
      : Math.min(25, Math.max(10, Math.ceil((JOB_GB / memory) * 100))),
    mostShare,
    mostShare !== null &&
      (share > mostShare
        ? ['high', `even a quiet machine has only about ${mostShare}% free, so no worker would start`]
        : heldGb * 2 < JOB_GB && ['low', `that is ${heldGb} GB, and one job takes about ${JOB_GB} GB`]),
  )

  const swapRoom = disk === null || m.swapGb === null ? null : disk + m.swapGb
  const mostSwap = swapRoom === null || !memory ? null : Math.min(100, Math.floor((swapRoom / memory) * 100))
  check(
    'starts.maxSwapPercent',
    starts.maxSwapPercent,
    mostSwap === null || !swapRoom
      ? base.starts.maxSwapPercent
      : Math.min(base.starts.maxSwapPercent, Math.max(5, Math.floor(((swapRoom - holdsAt) / memory) * 100))),
    mostSwap,
    mostSwap !== null &&
      starts.maxSwapPercent > mostSwap && [
        'high',
        `that is ${round((memory * starts.maxSwapPercent) / 100)} GB of swap, and the disk has room for ${round(Number(swapRoom))} GB`,
      ],
  )

  check(
    'starts.maxLoadPerCpu',
    starts.maxLoadPerCpu,
    base.starts.maxLoadPerCpu,
    MOST_LOAD_PER_CPU,
    starts.maxLoadPerCpu > MOST_LOAD_PER_CPU && ['high', 'the machine is far behind its work before starts are held'],
  )

  check(
    'gc.minFreeDiskGb',
    gc.minFreeDiskGb,
    holdsAt * 2,
    null,
    gc.minFreeDiskGb <= holdsAt
      ? ['low', `space should be freed before starts are held, at ${holdsAt} GB`]
      : disk !== null &&
          disk < gc.minFreeDiskGb && ['disk', `only ${disk} GB is free, so cambium sweeps every 15 minutes`],
  )

  if (cost) {
    const min = config.devices.minFreeDiskGb
    const below = onDisk || startsDisk
    const high = min !== null && min >= below
    limits.splice(2, 0, {
      name: 'devices.minFreeDiskGb',
      set: min,
      effective: min,
      suggested: below >= 2 ? Math.floor(below / 2) : below / 2,
      most: below,
      state: min === null ? 'unset' : high ? 'high' : 'ok',
      why: high ? `running jobs would lose their devices before new ones are held, at ${below} GB` : '',
    })
  }
  return { limits, reason: reasonOf(m, { known, rest, swapped: swapped ?? 0, cost }), deviceCost: cost }
}

/** @param {Machine} m @param {{ known: boolean, rest: number, swapped: number, cost: DeviceCost | null }} o */
function reasonOf(m, { known, rest, swapped, cost }) {
  const missing = [
    m.memoryGb === null && 'memory',
    m.cpus === null && 'CPU count',
    !known && m.swapGb === null && 'swap',
  ]
  if (!known) return `could not read ${missing.filter(Boolean).join(', ')}, so the lowest numbers are suggested`
  const inUse = m.freeMemoryPercent === null ? '' : ` (${Math.round(100 - m.freeMemoryPercent)}% in use now)`
  const seen = m.booted?.length ?? 0
  const device =
    cost &&
    (cost.estimated
      ? `a simulator about ${cost.gb} GB (an estimate${cost.measured !== null ? `; the ${seen} booted measure${seen === 1 ? 's' : ''} ${cost.measured} GB now, which may be before any app runs` : seen ? '; the booted ones could not be measured' : '; none is booted to measure'})`
      : `a simulator ${cost.gb} GB (measured, ${seen} booted)`)
  return [
    `${m.memoryGb} GB of memory${inUse} and ${m.cpus} CPUs`,
    `the rest of the machine is allowed ${rest} GB${swapped ? `, ${swapped} GB of it for swap in use` : ''}`,
    `a job takes about ${JOB_GB} GB and ${JOB_CPUS} CPUs${device ? `, ${device}` : ''}`,
  ].join('; ')
}
