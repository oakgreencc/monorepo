// @ts-check
/**
 * One holder at a time, across processes: a file created with `wx`, naming the holder's pid. A lock whose process
 * is gone is cleared, under a second lock so that two waiters cannot clear each other's.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PublishError } from '../errors.mjs'

const WAIT_MS = 60_000
const POLL_MS = 100

/** @param {string} file */
const take = (file) => {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 })
    return true
  } catch (err) {
    if (/** @type {any} */ (err).code === 'EEXIST') return false
    throw err
  }
}

/** Is the lock held by a process that no longer runs? Unreadable or half-written is "no". @param {string} file */
const abandoned = (file) => {
  try {
    const pid = Number(readFileSync(file, 'utf8'))
    if (!Number.isInteger(pid) || pid <= 0) return false
    process.kill(pid, 0)
    return false
  } catch (err) {
    return /** @type {any} */ (err).code === 'ESRCH'
  }
}

/**
 * @template T
 * @param {string} file @param {() => Promise<T>} fn @param {{ waitMs?: number }} [opts]
 * @returns {Promise<T>}
 */
export async function withLock(file, fn, { waitMs = WAIT_MS } = {}) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + waitMs
  while (!take(file)) {
    const breaker = `${file}.break`
    if (abandoned(file) && take(breaker)) {
      try {
        if (abandoned(file)) rmSync(file, { force: true })
      } finally {
        rmSync(breaker, { force: true })
      }
      continue
    }
    if (Date.now() > deadline)
      throw new PublishError(`another graft holds ${file}. If none is running, delete it and ${breaker}, then retry.`)
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  try {
    return await fn()
  } finally {
    rmSync(file, { force: true })
  }
}
