// @ts-check
/**
 * This machine's iOS simulators (`xcrun simctl`) and Android emulators (their processes): what there is, and how to
 * shut one down. Never deletes one. Who a device belongs to is device-slots.mjs.
 */
import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { alive, capture, runOf, sigkill } from './processes.mjs'

/**
 * @typedef {{
 *   platform: 'ios' | 'android', id: string, name: string, booted: boolean, run: string | null, pid?: number,
 * }} Device
 *   `id`: a simulator's UDID; a running emulator's serial (`emulator-5554`), else `pid-<n>`; an AVD that is not running
 *   has its name. `name`: the simulator's or AVD's. `run`: the `CAMBIUM_RUN` an emulator's process carries; always null
 *   for a simulator, whose processes are launchd's. `pid`: the emulator's process.
 * @typedef {{ message: string, missing: boolean }} ToolError `missing`: not installed, so it has no devices here
 * @typedef {{ devices: Device[], tools: Record<string, ToolError | null> }} Listing
 *   `tools`: each tool asked, with what went wrong, or null.
 * @typedef {{ list(): Promise<Listing>, shutdown(device: Device): Promise<void> }} DeviceSys
 *   `list`: every device, booted or not; never throws. `shutdown`: resolves once it is down (at once when it already
 *   was), rejects when it could not be.
 */

const LIST_LIMIT_MS = 10_000
/** Under {@link import('./host.mjs').EMERGENCY_STALE_MS}, with the listing: the disk guard waits for a shutdown. */
const SHUTDOWN_LIMIT_MS = 45_000
/** How long an emulator gets to exit on SIGTERM, and then on SIGKILL. */
const TERM_MS = 10_000
const KILL_MS = 2_000

const run = promisify(execFile)

/** @param {string} cmd @param {string[]} args @param {number} timeout */
const tool = async (cmd, args, timeout) =>
  (await run(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 })).stdout

/** @param {any} err @returns {ToolError} */
function toolError(err) {
  const said = String(err?.stderr || err?.message || err)
    .trim()
    .split('\n')[0]
  if (err?.code === 'ENOENT') return { message: 'not installed', missing: true }
  // `xcrun` without a full Xcode: there is no simulator to find.
  if (/unable to find utility|requires Xcode/.test(String(err?.stderr))) return { message: said, missing: true }
  return { message: err?.killed ? 'timed out' : said, missing: false }
}

/** `simctl list devices --json` → its devices. @param {string} json @returns {Device[]} */
export const parseSimctl = (json) =>
  Object.values(/** @type {Record<string, any[]>} */ (JSON.parse(json).devices)).flatMap((ds) =>
    ds.map((d) => ({
      platform: /** @type {const} */ ('ios'),
      id: d.udid,
      name: d.name,
      booted: d.state === 'Booted' || d.state === 'Booting',
      run: null,
    })),
  )

/** An emulator's AVD and, when its port was given, its serial, from its command line; null: not an emulator's. @param {string} command */
export function parseEmulator(command) {
  const name = /\s(?:-avd\s+|@)([\w.-]+)/.exec(command)?.[1]
  if (!name) return null
  const port = /\s-ports?\s+(\d+)/.exec(command)?.[1]
  return { name, serial: port ? `emulator-${port}` : null }
}

/** The AVDs on this machine, by name; [] when there are none. @returns {string[]} */
function avds() {
  const { ANDROID_AVD_HOME, ANDROID_USER_HOME } = process.env
  try {
    return readdirSync(ANDROID_AVD_HOME ?? join(ANDROID_USER_HOME ?? join(homedir(), '.android'), 'avd'))
      .filter((f) => f.endsWith('.ini'))
      .map((f) => basename(f, '.ini'))
  } catch {
    return []
  }
}

/** AVD name → serial, for the emulators whose name only one of them has. @returns {Promise<Map<string, string>>} */
async function serials() {
  /** @type {Map<string, string[]>} */
  const byName = new Map()
  const out = await tool('adb', ['devices'], LIST_LIMIT_MS)
  for (const [serial] of out.matchAll(/^emulator-\d+(?=\s)/gm)) {
    // One still starting does not answer yet: it keeps its pid as its id.
    const said = await tool('adb', ['-s', serial, 'emu', 'avd', 'name'], 3_000).catch(() => '')
    const name = said.split('\n')[0].trim()
    if (name) byName.set(name, [...(byName.get(name) ?? []), serial])
  }
  return new Map([...byName].filter(([, s]) => s.length === 1).map(([name, [serial]]) => [name, serial]))
}

/** The running emulators. `adb` is asked only when one's serial is not on its command line. @param {Listing['tools']} tools */
async function emulators(tools) {
  const table = (await capture('ps', ['-A', '-ww', '-o', 'pid=,comm='])) ?? ''
  const pids = table
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(.+?)\s*$/.exec(l))
    .filter((m) => m && basename(m[2]).startsWith('qemu-system-'))
    .map((m) => Number(m?.[1]))
  const found = []
  for (const pid of pids) {
    const e = parseEmulator((await capture('ps', ['-ww', '-o', 'command=', '-p', String(pid)])) ?? '')
    if (e) found.push({ ...e, pid, run: await runOf(pid) })
  }
  /** @type {Map<string, string>} */
  let known = new Map()
  if (found.some((e) => !e.serial))
    try {
      known = await serials()
      tools.adb = null
    } catch (err) {
      // Not fatal: the emulator is known by its AVD, and shut down by its pid.
      tools.adb = { ...toolError(err), missing: true }
    }
  return found.map((e) => ({
    platform: /** @type {const} */ ('android'),
    id: e.serial ?? known.get(e.name) ?? `pid-${e.pid}`,
    name: e.name,
    booted: true,
    run: e.run,
    pid: e.pid,
  }))
}

/** @param {number} pid @param {number} ms */
async function gone(pid, ms) {
  for (let i = 0; i < ms / 100 && alive(pid); i++) await sleep(100)
  return !alive(pid)
}

/** @type {DeviceSys} */
export const realDevices = {
  async list() {
    /** @type {Listing['tools']} */
    const tools = {}
    /** @param {string} name @param {() => Promise<Device[]>} fn @returns {Promise<Device[]>} */
    const ask = async (name, fn) => {
      try {
        const found = await fn()
        tools[name] = null
        return found
      } catch (err) {
        tools[name] = toolError(err)
        return []
      }
    }
    const [sims, running] = await Promise.all([
      ask('xcrun simctl', async () =>
        parseSimctl(await tool('xcrun', ['simctl', 'list', 'devices', '--json'], LIST_LIMIT_MS)),
      ),
      ask('ps', () => emulators(tools)),
    ])
    const idle = avds()
      .filter((name) => !running.some((d) => d.name === name))
      .map((name) => ({ platform: /** @type {const} */ ('android'), id: name, name, booted: false, run: null }))
    return { devices: [...sims, ...running, ...idle], tools }
  },
  async shutdown(d) {
    if (d.platform === 'ios') {
      await tool('xcrun', ['simctl', 'shutdown', d.id], SHUTDOWN_LIMIT_MS).catch((err) => {
        if (!/current state: Shutdown/.test(String(err?.stderr))) throw new Error(toolError(err).message)
      })
      return
    }
    const pid = Number(d.pid)
    sigkill(pid, 'SIGTERM')
    if (await gone(pid, TERM_MS)) return
    sigkill(pid)
    if (!(await gone(pid, KILL_MS))) throw new Error(`pid ${pid} is still running`)
  },
}
