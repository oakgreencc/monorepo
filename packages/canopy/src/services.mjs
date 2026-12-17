// @ts-check
/**
 * The oakgreen services on this machine, as `oakgreen services --json` reports them (launchd agents: the collector,
 * cambium, mycelium, canopy, the proxy, autoupdate). canopy asks the oakgreen CLI rather than importing it, because
 * oakgreen depends on canopy. Each answer is kept for TTL_MS so the 5s poll doesn't run launchctl six times a poll.
 */
import { execFile } from 'node:child_process'

export const TTL_MS = 15_000

/**
 * @typedef {{ status: 'ok', list: any[] } | { status: 'error', message: string }} Services
 * @typedef {(cmd: string, args: string[]) => Promise<string>} Exec
 */

/** @type {Exec} */
const defaultExec = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1024 * 1024, timeout: 10_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()))
      else resolve(stdout)
    })
  })

/**
 * A reader for the services, cached for TTL_MS. Never throws: a missing oakgreen or bad output is an error answer.
 * @param {{ exec?: Exec, bin?: string, now?: () => number }} [opts]
 * @returns {() => Promise<Services>}
 */
export function oakgreenServices({ exec = defaultExec, bin = 'oakgreen', now = Date.now } = {}) {
  /** @type {{ at: number, value: Promise<Services> } | null} */
  let hit = null
  return () => {
    const t = now()
    if (hit && t - hit.at < TTL_MS) return hit.value
    const value = exec(bin, ['services', '--json'])
      .then((out) => {
        const list = JSON.parse(out)
        if (!Array.isArray(list)) throw new Error('not a list')
        return /** @type {Services} */ ({ status: 'ok', list })
      })
      .catch((e) => /** @type {Services} */ ({ status: 'error', message: `${bin} services: ${e.message}` }))
    hit = { at: t, value }
    return value
  }
}
