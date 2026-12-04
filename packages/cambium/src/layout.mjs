// @ts-check
/**
 * cambium's files on disk, for cambium and for the services that read them (canopy, oakgreen). The one place their
 * paths are worked out: import it as `@oakgreencc/cambium/layout`.
 */
import { join } from 'node:path'
import { homeOf, serviceDir, untilde } from '@oakgreencc/graft/forest'

/**
 * @typedef {{
 *   home: string, db: string, heartbeat: string, queues: string, snapshots: string, logs: string,
 *   traces: string, briefs: string,
 * }} Layout
 *   `home`: its state (`~/.oakgreen/cambium`). `heartbeat`: `state.json`. `queues`: the queue view canopy shows.
 *   `logs`: the daemon's and each worker's logs. `traces`: the spans its local collector writes
 *   (`otel/traces.jsonl`). `briefs`: the session briefs.
 */

/**
 * cambium's paths from its forest.json section's `paths` (`home`, `db`, `heartbeat`, `queues`, `snapshots`, `logs`),
 * each defaulting under `paths.home`, itself `~/.oakgreen/cambium`. `~` resolves against `where`'s home.
 * @param {Record<string, any> | null | undefined} section the `cambium` section
 * @param {import('@oakgreencc/graft/forest').Where} [where]
 * @returns {Layout}
 */
export function cambiumLayout(section, where = {}) {
  const paths = section?.paths ?? {}
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' && v ? v : undefined)
  const at = (/** @type {string} */ p) => untilde(p, homeOf(where), where.cwd)
  const home = at(str(paths.home) ?? serviceDir('cambium', where))
  const under = (/** @type {string} */ key, /** @type {string[]} */ ...rel) => at(str(paths[key]) ?? join(home, ...rel))
  return {
    home,
    db: under('db', 'cambium.db'),
    heartbeat: under('heartbeat', 'state.json'),
    queues: under('queues', 'queues.json'),
    snapshots: under('snapshots', 'snapshots.json'),
    logs: under('logs', 'logs'),
    traces: join(home, 'otel', 'traces.jsonl'),
    briefs: join(home, 'briefs'),
  }
}
