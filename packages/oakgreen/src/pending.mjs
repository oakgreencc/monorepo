// @ts-check
/** What an `oakgreen update` still has to do after its install, saved so the next run finishes an interrupted one. */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { serviceDir, writeAtomic } from '@oakgreencc/graft/forest'
import { SERVICES } from './services.mjs'

/** @typedef {{ migrate: boolean, restart: string[] }} Pending */

export const pendingPath = (/** @type {string} */ home) => join(serviceDir('update', { home }), 'pending.json')

/** Null when nothing is pending; unknown services are dropped. @param {string} home @returns {Pending | null} */
export function readPending(home) {
  let j
  try {
    j = JSON.parse(readFileSync(pendingPath(home), 'utf8'))
  } catch {
    return null
  }
  const names = Array.isArray(j?.restart) ? j.restart : []
  const restart = SERVICES.map((s) => s.name).filter((n) => names.includes(n))
  const migrate = j?.migrate === true
  return migrate || restart.length ? { migrate, restart } : null
}

/** Removes the file when nothing is left. @param {string} home @param {Pending | null} pending */
export function writePending(home, pending) {
  const file = pendingPath(home)
  if (pending && (pending.migrate || pending.restart.length)) writeAtomic(file, `${JSON.stringify(pending)}\n`)
  else rmSync(file, { force: true })
}
