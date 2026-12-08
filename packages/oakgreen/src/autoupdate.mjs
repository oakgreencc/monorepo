// @ts-check
/**
 * Optional self-update: a launchd job that runs `oakgreen update --auto` at load and then every hour.
 *
 * `--auto` does nothing but print one line when oakgreen and its standalone tools are current; otherwise it is a
 * full `oakgreen update` (install, config migrate, restart the running services, doctor). launchd starts a fresh
 * process each time, so every run is the installed version's code, and it never runs two at once.
 *
 * Off unless asked for: `oakgreen start` with no names does not write this agent, `oakgreen start autoupdate` does,
 * and `oakgreen stop autoupdate` turns it off again.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { serviceDir } from '@oakgreencc/graft/forest'
import { OAKGREEN_BIN, agentPlist } from './proxy.mjs'

export const LABEL = 'com.oakgreencc.autoupdate'
/** Seconds between looks at the registry. */
export const INTERVAL = 3600

export const logPath = (/** @type {string} */ home) =>
  join(serviceDir('autoupdate', { home }), 'logs', 'autoupdate.log')
export const plistPath = (/** @type {string} */ home) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)

/** @param {{ node: string, bin: string, home: string, path: string }} o */
export const plist = (o) =>
  agentPlist({ ...o, label: LABEL, args: ['update', '--auto'], logFile: logPath(o.home), interval: INTERVAL })

/**
 * Write the agent.
 * @param {{ home: string, path: string, write?: (p: string, t: string) => void, out: (s: string) => void }} io
 * @returns {number}
 */
export function installAutoupdate({ home, path, write, out }) {
  const text = plist({ node: process.execPath, bin: OAKGREEN_BIN, home, path })
  const target = plistPath(home)
  const put =
    write ??
    ((/** @type {string} */ p, /** @type {string} */ t) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, t)
      mkdirSync(dirname(logPath(home)), { recursive: true })
    })
  put(target, text)
  out(`wrote ${target} (oakgreen update --auto, hourly)\n`)
  return 0
}
