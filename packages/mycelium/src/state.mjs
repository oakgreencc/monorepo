// @ts-check
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { serviceDir } from '@oakgreencc/graft/forest'

/** `$MYCELIUM_STATE`, else `~/.oakgreen/mycelium/state.json`. @param {Record<string, string | undefined>} env @param {string} [home] */
export function defaultStatePath(env = process.env, home = undefined) {
  return env.MYCELIUM_STATE || join(serviceDir('mycelium', { env, home }), 'state.json')
}

/**
 * @typedef {{ project: (slug: string) => import('./runner.mjs').State }} Store
 *   Cursors by project: `project(slug)` is that project's per-connector state.
 */

/**
 * Every project's per-connector cursors in one JSON file (`{ "projects": { "<owner/name>": { "cursors": {…} } } }`),
 * written atomically after every advance so a crash re-reads at most the envelope in flight.
 *
 * A file from before projects holds one flat `cursors`, the one repo's mycelium served then. `adopt` names the
 * project they become (the only one this run serves); without it they are left alone.
 *
 * @param {string} path @param {{ adopt?: string | null }} [o] @returns {Store}
 */
export function fileState(path, { adopt = null } = {}) {
  /** @type {{ projects: Record<string, { cursors: Record<string, unknown> }>, cursors?: Record<string, unknown> }} */
  const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { projects: {} }
  data.projects ??= {}
  if (adopt && data.cursors && !data.projects[adopt]) {
    data.projects[adopt] = { cursors: data.cursors }
    delete data.cursors
  }
  return {
    project(slug) {
      const own = () => {
        data.projects[slug] ??= { cursors: {} }
        data.projects[slug].cursors ??= {}
        return data.projects[slug].cursors
      }
      return {
        get: (/** @type {string} */ key) => data.projects[slug]?.cursors?.[key] ?? null,
        set: (/** @type {string} */ key, /** @type {unknown} */ cursor) => {
          own()[key] = cursor
          mkdirSync(dirname(path), { recursive: true })
          const tmp = `${path}.${process.pid}.tmp`
          writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`)
          renameSync(tmp, path)
        },
      }
    },
  }
}

/** In memory, by project: dry runs. @returns {Store} */
export function memoryStore() {
  /** @type {Map<string, ReturnType<typeof memoryState>>} */
  const all = new Map()
  return {
    project(slug) {
      if (!all.has(slug)) all.set(slug, memoryState())
      return /** @type {ReturnType<typeof memoryState>} */ (all.get(slug))
    },
  }
}

/** In memory: dry runs and tests. */
export function memoryState(/** @type {Record<string, unknown>} */ initial = {}) {
  const cursors = { ...initial }
  return {
    get: (/** @type {string} */ key) => cursors[key] ?? null,
    set: (/** @type {string} */ key, /** @type {unknown} */ cursor) => {
      cursors[key] = cursor
    },
  }
}

/**
 * A timestamp cursor that also remembers the ids seen at exactly that
 * instant, so a restart between two same-second events loses neither.
 *
 * @typedef {{ at: number, ids: string[] }} TimeCursor
 */

/**
 * @param {TimeCursor | null} cursor
 * @param {number} at
 * @param {string} id
 */
export function isNew(cursor, at, id) {
  if (!cursor) return true
  return at > cursor.at || (at === cursor.at && !cursor.ids.includes(id))
}

/**
 * @param {TimeCursor | null} cursor
 * @param {number} at
 * @param {string} id
 * @returns {TimeCursor}
 */
export function advance(cursor, at, id) {
  if (!cursor || at > cursor.at) return { at, ids: [id] }
  if (at === cursor.at && !cursor.ids.includes(id)) return { at, ids: [...cursor.ids, id] }
  return cursor
}

/**
 * Oldest first, each paired with the cursor that holds once it is filed.
 *
 * @param {{ at: number, envelope: import('./envelope.mjs').Envelope }[]} found
 * @param {TimeCursor} from
 */
export function ordered(found, from) {
  found.sort((a, b) => a.at - b.at || a.envelope.externalId.localeCompare(b.envelope.externalId))
  let c = from
  return found.map((f) => {
    c = advance(c, f.at, f.envelope.externalId)
    return { envelope: f.envelope, cursor: c }
  })
}
