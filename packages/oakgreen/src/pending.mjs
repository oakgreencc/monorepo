// @ts-check
/**
 * What an `oakgreen update` still has to do after its install, kept in `~/.oakgreen/update/pending.json` so an
 * interrupted one is finished by the next: the config migration, and the services still on the old code.
 * No file: nothing is pending.
 */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { serviceDir, writeAtomic } from '@oakgreencc/graft/forest'
import { SERVICES } from './services.mjs'

/** @typedef {{ migrate: boolean, restart: string[] }} Pending `restart`: service names */

export const pendingPath = (/** @type {string} */ home) => join(serviceDir('update', { home }), 'pending.json')

/** Null when nothing is pending. A service this oakgreen does not know is dropped. @param {string} home @returns {Pending | null} */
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

/** Saves it, or removes the file when nothing is left. @param {string} home @param {Pending | null} pending */
export function writePending(home, pending) {
  const file = pendingPath(home)
  if (pending && (pending.migrate || pending.restart.length)) writeAtomic(file, `${JSON.stringify(pending)}\n`)
  else rmSync(file, { force: true })
}
