// @ts-check
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cambiumLayout } from '@oakgreencc/cambium/layout'
import { isSlug, loadForest, serviceDir, untilde } from '@oakgreencc/graft/forest'

export { isSlug }

/**
 * canopy's settings, from forest.json (`@oakgreencc/graft/forest`): flags first, then the environment, then its
 * `canopy` section, then what cambium's `cambium` section implies, then the defaults under `~/.oakgreen`.
 *
 * The `canopy` section may set `port`, `host`, `graft`, `deeplink`, and the paths `state`, `queues`,
 * `traces`, `logs`, `intake`. The repos are the `projects` map's, less those whose `canopy` subsection says
 * `"hidden": true`; each project's `path` is its checkout. From the `cambium` section only `paths` is read.
 *
 * @param {{ state?: string, config?: string, repos?: string[], traces?: string, intake?: string, queues?: string, logs?: string }} flags
 * @param {{ env?: Record<string, string | undefined>, home?: string, read?: (p: string) => string | null,
 *   exists?: (p: string) => boolean }} [deps]
 *   `read` may return null or throw ENOENT for a missing file.
 * @returns {{ statePath: string, queuesPath: string, tracesPath: string, logsPath: string, intakePath: string, repos: string[],
 *   configPath: string,
 *   configError: string | null,
 *   serve: { port?: unknown, host?: unknown, cache?: unknown, graft?: unknown, deeplink?: unknown, publicUrl?: unknown },
 *   briefs: { dir: string, paths: Record<string, string> }, login: string | null, answerers: unknown[],
 *   historyPath: string }}
 *   `login`: the `canopy` section's `login`, the person's GitHub login for their replies (actions.mjs `resolveLogin`).
 *   `answerers`: cambium's `decide.answerers.github`, the next guess at that login.
 *   `historyPath`: canopy's timeline, `<oakgreen home>/canopy/history.jsonl` (history.mjs).
 *   `queuesPath`: cambium's queue view (snapshot.mjs): `--queues`, then `canopy.queues`, then cambium's
 *   `paths.queues`, then `<paths.home>/queues.json`.
 *   `logsPath`: cambium's worker logs: `--logs`, then `canopy.logs`, then cambium's `paths.logs`, then
 *   `<paths.home>/logs`.
 *   `briefs`: where cambium writes session briefs (`<home>/briefs`) and each repo's checkout (its project's `path`).
 *   `serve`: the `canopy` section's port, host, graft, deeplink and publicUrl, for the flags to override; `cache` (deprecated,
 *   no effect) only so the CLI can warn about it.
 *   Throws on a machine still holding the pre-forest files (run `oakgreen config migrate`).
 */
export function resolveSettings(
  flags,
  { env = process.env, home = env.HOME ?? homedir(), read = (p) => readFileSync(p, 'utf8'), exists = existsSync } = {},
) {
  const where = { env, home, read, exists, config: flags.config }
  // cambium's files: canopy shows its heartbeat, queue view, logs, traces and briefs.
  const cambium = loadForest('cambium', where)
  if (cambium.error?.migrate) throw cambium.error
  const layout = cambiumLayout(cambium.section, { env, home })
  const loaded = loadForest('canopy', {
    ...where,
    flags,
    settings: {
      state: { default: layout.heartbeat, path: true },
      queues: { default: layout.queues, path: true },
      traces: { default: layout.traces, path: true },
      logs: { default: layout.logs, path: true },
      // mycelium's status file (mycelium's README, Status file).
      intake: {
        env: 'MYCELIUM_STATUS',
        default: str(cambium.forest.mycelium?.status) ?? join(serviceDir('mycelium', { env, home }), 'status.json'),
        path: true,
      },
    },
  })
  if (loaded.error?.migrate) throw loaded.error
  let configError = loaded.error?.message ?? cambium.error?.message ?? null
  if (!loaded.present && loaded.explicit && !configError) configError = `forest.json ${loaded.path}: not found`
  const own = loaded.section
  const listed = flags.repos?.length
    ? flags.repos
    : loaded.projects.filter((p) => p.section?.hidden !== true).map((p) => p.slug)
  for (const r of listed) if (!isSlug(r)) throw new Error(`repo must be owner/name, got ${r}`)
  /** @type {Record<string, string>} */
  const paths = {}
  for (const p of loaded.projects) if (p.path) paths[p.slug] = untilde(p.path, home)
  const { state, queues, traces, logs, intake } = loaded.settings
  return {
    statePath: state,
    queuesPath: queues,
    tracesPath: traces,
    logsPath: logs,
    intakePath: intake,
    repos: [...new Set(/** @type {string[]} */ (listed))],
    configPath: loaded.path,
    configError,
    serve: {
      port: own.port,
      host: own.host,
      cache: own.cache,
      graft: own.graft,
      deeplink: own.deeplink,
      publicUrl: own.publicUrl,
    },
    briefs: { dir: layout.briefs, paths },
    login: str(own.login) ?? null,
    answerers: Array.isArray(cambium.section?.decide?.answerers?.github) ? cambium.section.decide.answerers.github : [],
    historyPath: join(serviceDir('canopy', { env, home }), 'history.jsonl'),
  }
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' && v ? v : undefined)
