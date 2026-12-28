// @ts-check
/**
 * `cambium device claim|release|list`: how a worker takes a slot before it boots a simulator or emulator, gives it
 * back, and learns why cambium shut one down. The rules are device-slots.mjs's.
 */
import { covers, gapsOf, giveUp, holdingOf, jobLog, nameOf, ownerOf, tryClaim, usage } from './device-slots.mjs'
import { realDevices } from './devices.mjs'
import { openStore } from './store.mjs'

/** No slot yet; ask again (sysexits' EX_TEMPFAIL). */
export const EXIT_NO_SLOT = 75
/** The job is at `devices.perJob`: only giving a slot back helps. */
export const EXIT_JOB_LIMIT = 3

/** Together with a last look at the devices, under the 2 minutes a worker's shell command gets by default. */
const WAIT_SECONDS = 90
/** Under the 10 minutes it can ask for. */
const MAX_WAIT_SECONDS = 540
const POLL_MS = 5_000
/** A shorter prefix is too likely to match a device made later by somebody else. */
const MIN_PREFIX = 5

const USAGE = `usage: cambium device claim (<simulator UDID | emulator serial | AVD name> | --prefix <text>) [--wait <seconds>]
       cambium device release <the same name>
       cambium device list`

const UDID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** @param {string} name */
const canonical = (name) => (UDID.test(name) ? name.toUpperCase() : name)

/**
 * @param {string[]} argv
 * @returns {{ name: string | undefined, prefix: string | undefined, wait: number } | null} null: not understood
 */
function parse(argv) {
  /** @type {Record<string, string>} */
  const flags = {}
  /** @type {string[]} */
  const words = []
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) words.push(argv[i])
    else if (['--prefix', '--wait', '--config'].includes(argv[i]) && argv[i + 1] !== undefined)
      flags[argv[i]] = argv[++i]
    else return null
  }
  const wait = Number(flags['--wait'] ?? WAIT_SECONDS)
  if (words.length > 1 || !(wait >= 0 && wait <= MAX_WAIT_SECONDS)) return null
  return { name: words[0] && canonical(words[0]), prefix: flags['--prefix'], wait }
}

/** Why a name cannot be claimed at all, or null. @param {import('./store.mjs').Claim['kind']} kind @param {string} key @param {import('./devices.mjs').Listing} l */
function badName(kind, key, l) {
  if (kind === 'prefix')
    return key.length < MIN_PREFIX
      ? `a prefix needs at least ${MIN_PREFIX} characters, and only this job may use it`
      : null
  if (UDID.test(key))
    return gapsOf(l) || l.devices.some((d) => d.id === key) ? null : `there is no simulator with the UDID ${key}`
  if (!/^[\w.-]+$/.test(key) || l.devices.some((d) => d.platform === 'ios' && d.name === key))
    return `name a simulator by its UDID, not "${key}": several can share a name`
  return null
}

/** @param {number} ms */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {import('./config.mjs').Config} config @param {string[]} argv @param {import('./cli.mjs').IO} io
 * @returns {Promise<number>}
 */
export async function deviceCmd(config, argv, io) {
  const fail = (/** @type {string} */ msg, code = 1) => {
    io.err(`cambium: ${msg}`)
    return code
  }
  const [sub, ...rest] = argv
  const args = parse(rest)
  if (!args || !['claim', 'release', 'list'].includes(sub)) return fail(USAGE)
  const run = io.env.CAMBIUM_RUN
  if (!run) return fail('only a worker cambium started has device slots (no CAMBIUM_RUN); see `cambium status`')
  const store = openStore(config.paths.db)
  const c = { config, store, run, io, fail, devices: io.devices ?? realDevices, now: io.now ?? Date.now }
  const tell = () => {
    for (const msg of store.takeNotices(run)) io.out(msg)
  }
  try {
    tell()
    const code = await { claim, release, list }[/** @type {'claim'} */ (sub)](c, args)
    tell()
    return code
  } finally {
    store.close()
  }
}

/**
 * @typedef {{
 *   config: import('./config.mjs').Config, store: import('./store.mjs').Store, run: string,
 *   io: import('./cli.mjs').IO, fail: (msg: string, code?: number) => number,
 *   devices: import('./devices.mjs').DeviceSys, now: () => number,
 * }} Cmd
 * @typedef {NonNullable<ReturnType<typeof parse>>} Args
 */

/** What the job holds and how to give it back. @param {Cmd} c @param {import('./devices.mjs').Listing} l */
function holding({ store, run }, l) {
  const held = holdingOf(run, store.claims(), l.devices)
  return held.length
    ? `Your job holds ${held.join(', ')}. Give one back: cambium device release ${held[0]}`
    : 'Your job holds none.'
}

/** @param {Cmd} c @param {Args} args */
async function claim(c, { name, prefix, wait }) {
  const { store, config, run, io, fail, now } = c
  if ((name === undefined) === (prefix === undefined)) return fail(USAGE)
  const want = {
    kind: /** @type {'exact' | 'prefix'} */ (prefix === undefined ? 'exact' : 'prefix'),
    key: prefix ?? name ?? '',
  }
  const start = now()
  let since = start
  for (let said = ''; ; ) {
    const listing = await c.devices.list()
    const bad = badName(want.kind, want.key, listing)
    if (bad) return fail(bad)
    const at = now()
    const r = tryClaim({ store, config }, { run, want, listing, now: at, since })
    since = at
    const waited = Math.round((at - start) / 1000)
    const log = (/** @type {string} */ how) =>
      waited && jobLog(store, run, `waited ${waited} s for a device slot (${nameOf(want)}): ${how}`, at)
    if (r.state === 'held') {
      log('got it')
      io.out(`slot held for ${nameOf(want)}. When you are done with the device: cambium device release ${want.key}`)
      return 0
    }
    if (r.state !== 'waiting') {
      log(r.why)
      return r.state === 'job-limit' ? fail(`no slot: ${r.why}. ${holding(c, listing)}`, EXIT_JOB_LIMIT) : fail(r.why)
    }
    if (at + POLL_MS > start + wait * 1000 || io.signal?.aborted) {
      log('none yet')
      return fail(
        `no slot yet: ${r.why}. Run the same command again within a minute to keep your place, or give back a slot you hold. ${holding(c, listing)}`,
        EXIT_NO_SLOT,
      )
    }
    if (r.why !== said) io.out(`waiting for a slot: ${r.why}`)
    said = r.why
    await (io.sleep ?? delay)(POLL_MS)
  }
}

/** Shut the device down, then free its slot; a place in line is just left. @param {Cmd} c @param {Args} args */
async function release(c, { name, prefix }) {
  const { store, config, run, io, fail, now } = c
  const key = prefix ?? name
  if (key === undefined) return fail(USAGE)
  const listing = await c.devices.list()
  const claims = store.claims()
  const mine = claims.filter((x) => x.run === run && x.key === key && (x.state === 'held' || x.state === 'waiting'))
  const held = mine.filter((x) => x.state === 'held')
  /** An emulator of this run booted without a claim can be given back by its own name. */
  const wants = held.length ? held : [{ kind: /** @type {const} */ ('exact'), key }]
  const devices = listing.devices.filter(
    (d) => d.booted && wants.some((w) => covers(w, d)) && ownerOf(d, claims, { store, config }) === run,
  )
  if (!mine.length && !devices.length) return fail(`your job has no slot for ${key}. ${holding(c, listing)}`)
  const gaps = gapsOf(listing)
  if (held.length && gaps) return fail(`slot kept, since the device may still be booted: ${gaps}. Try again`)
  for (const d of devices)
    try {
      await c.devices.shutdown(d)
      io.out(`shut down ${d.name}`)
    } catch (err) {
      return fail(`slot kept: could not shut down ${d.name}: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
  store.atomically(() => {
    for (const x of store.claims()) if (mine.some((m) => m.id === x.id)) giveUp(store, x, now())
  })
  io.out(`gave back ${key}`)
  return 0
}

/** @param {Cmd} c */
async function list(c) {
  const { store, config, run, io } = c
  const listing = await c.devices.list()
  const claims = store.claims()
  const { perHost, perJob } = config.devices
  const used = usage(
    claims.filter((x) => x.state === 'held'),
    listing.devices,
  )
  const of = (/** @type {number | null} */ limit) => (limit === null ? '' : ` of ${limit}`)
  io.out(`slots in use: ${used.total}${of(perHost)} on this host, ${used.of(run)}${of(perJob)} by your job`)
  const gaps = gapsOf(listing)
  if (gaps) io.out(`could not see every device: ${gaps}`)
  io.out(holding(c, listing))
  for (const x of claims) if (x.run === run && x.state === 'waiting') io.out(`waiting for a slot for ${nameOf(x)}`)
  return 0
}
