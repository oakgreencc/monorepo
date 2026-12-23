// @ts-check
/**
 * Who holds a worktree: git's worktree lock, which Claude Code takes for a session's worktree. Everything that
 * stops processes in, cleans or removes a worktree asks here first.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { exec as defaultExec } from './github.mjs'

/** `p` with its symlinks resolved, its parent's when `p` itself is gone. @param {string} p */
export const real = (p) => {
  try {
    return realpathSync(p)
  } catch {
    try {
      return join(realpathSync(dirname(p)), basename(p))
    } catch {
      return resolve(p)
    }
  }
}

/** The worktree's git directory, from its `.git` file. @param {string} wt */
export function gitDirOf(wt) {
  try {
    const m = /^gitdir: (.+)$/m.exec(readFileSync(join(wt, '.git'), 'utf8'))
    return m ? resolve(wt, m[1].trim()) : null
  } catch {
    return null
  }
}

/** A worktree's lock reason ('' when it has none to give), or null when it is not locked. @param {string} wt */
export function lockOf(wt) {
  const dir = gitDirOf(wt)
  if (!dir) return null
  try {
    return readFileSync(join(dir, 'locked'), 'utf8').trim()
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' ? null : ''
  }
}

/** A Claude Code session lock's reason → its pid and start (UTC), or null. @param {string} reason */
export function sessionLock(reason) {
  const m = /^claude session .*\(pid (\d+) start ([^)]+)\)$/.exec(reason.trim())
  return m ? { pid: Number(m[1]), start: m[2] } : null
}

/** @param {string} s */
const utc = (s) => Date.parse(`${s.trim().replace(/\s+/g, ' ')} UTC`)

/**
 * Whether a lock still holds. Anything but a Claude Code session lock always does; a session lock
 * holds while its pid is alive with the start it names. An unreadable start counts as a match.
 *
 * @param {{ procs: { alive(pid: number): boolean }, exec?: import('./github.mjs').Exec }} deps
 * @param {string | null} reason
 */
export async function lockHolds(deps, reason) {
  if (reason === null) return false
  const s = sessionLock(reason)
  if (!s) return true
  if (!deps.procs.alive(s.pid)) return false
  const run = deps.exec ?? defaultExec
  const out = await run('ps', ['-o', 'lstart=', '-p', String(s.pid)], { env: { ...process.env, TZ: 'UTC' } }).catch(
    () => '',
  )
  const [a, b] = [utc(out), utc(s.start)]
  return Number.isNaN(a) || Number.isNaN(b) || Math.abs(a - b) < 2000
}
