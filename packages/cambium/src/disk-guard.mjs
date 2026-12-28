// @ts-check
/**
 * The low-disk emergency (`devices.minFreeDiskGb`, off while unset). Booted simulators can eat several GB of disk in two
 * minutes, through swap, so this runs on its own timer beside the ticks (daemon.mjs), every {@link GUARD_EVERY_MS}:
 *
 * 1. Free disk is under the limit: no worker starts and no device slot is given (host.mjs `noteDisk`), and the devices
 *    of ended jobs are shut down.
 * 2. A reading at least {@link SETTLE_MS} later is still under it: running jobs' devices are shut down too, and each
 *    job is told.
 * 3. A reading at or above the limit ends it.
 *
 * A device no job owns is never touched.
 */
import { covers, giveUp, jobLog, labelOf, listDevices, ownedDevices, shutDown } from './device-slots.mjs'
import { noteDisk, setEmergency, takeReading } from './host.mjs'

/** How often the free disk is read. */
export const GUARD_EVERY_MS = 10_000
/** How long macOS gets to give back the swap of the ended jobs' devices before running jobs lose theirs. */
export const SETTLE_MS = 20_000

/** One look at the disk. @param {import('./tick-ctx.mjs').Deps} deps */
export async function guardDisk(deps) {
  const { store, clock } = deps
  const min = deps.config.devices.minFreeDiskGb
  if (min === null || !deps.devices) return
  const e = noteDisk(deps, (await takeReading(deps))?.freeDiskGb ?? null)
  if (!e) return
  const low = `free disk was ${e.freeDiskGb} GB, below the limit of ${min} GB (devices.minFreeDiskGb)`

  const { ended, running } = ownedDevices(deps, await listDevices(deps))
  if (e.endedAt === null) {
    deps.log('warn', `${low}: no worker starts; shutting down ${ended.length} device(s) of ended jobs`)
    await shutDown(deps, ended, low)
    setEmergency(store, { ...e, endedAt: clock.now() })
    return
  }
  if (clock.now() - e.endedAt < SETTLE_MS) return

  /** @param {typeof running[number]} o */
  const told = ({ device }) =>
    `cambium shuts down ${labelOf(device)}: ${low}. Its slot is given back: claim again before you boot it`
  // Told first: a worker whose test just broke asks at once.
  for (const o of running) store.putNotice(o.run, o.device.id, told(o))
  const down = await shutDown(deps, [...ended, ...running], low)
  for (const o of running.filter(({ device }) => down.has(device))) {
    jobLog(store, o.run, told(o), clock.now())
    store.atomically(() => {
      for (const c of store.claims())
        if (c.run === o.run && c.state === 'held' && covers(c, o.device)) giveUp(store, c, clock.now())
    })
  }
}
