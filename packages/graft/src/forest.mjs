// @ts-check
/**
 * The machine layout every oakgreen service shares:
 *
 *   `~/.oakgreen/forest.json`     config: a `projects` map keyed by `owner/name` (each repo's shared facts and one
 *                                 subsection per service), then one section per service (`cambium`, `mycelium`,
 *                                 `canopy`, `graft`, `proxy`) holding the machine-wide settings and the defaults a
 *                                 project subsection overrides. `$OAKGREEN_FOREST_CONFIG_PATH` points to a different
 *                                 file. Never secrets: a project names a key in `~/.oakgreen/env` (`{ "env": "KEY" }`).
 *                                 A `telemetry` section, shared by every service, says where traces go.
 *   `~/.oakgreen/env`             secrets: `KEY=value` lines, mode 0600.
 *   `~/.oakgreen/<service>/`      each service's state, and its logs under `logs/`.
 *
 * Precedence, in every service: flag > environment variable > forest.json > default.
 *
 * The one home of forest.json's schema: cambium, canopy, mycelium and oakgreen import it as `@oakgreencc/graft/forest`.
 * graft has no dependencies of its own, so depending on it costs the others nothing. A service reads its settings
 * through {@link loadForest}, which finds the file, reads it, refuses an unmigrated machine, picks out the section,
 * validates the projects and applies the precedence; the primitives below it are for `oakgreen config migrate` and
 * the writers.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ env?: Env, home?: string, cwd?: string }} Where `home` over `env.HOME` over the OS's; `cwd` resolves a relative path. */

export const FOREST_PATH_ENV = 'OAKGREEN_FOREST_CONFIG_PATH'
export const MIGRATE = 'oakgreen config migrate'
/** The services with a section in forest.json. */
export const SECTIONS = Object.freeze(['cambium', 'mycelium', 'canopy', 'graft', 'proxy'])
/** The services a project entry may hold a subsection for. */
export const PROJECT_SERVICES = Object.freeze(['cambium', 'mycelium', 'canopy', 'graft'])
/** What a project's `graft` subsection holds. */
export const PROJECT_GRAFT_KEYS = Object.freeze(['agentMerges'])
/** What a project entry holds besides its service subsections: shared by every service. */
export const PROJECT_KEYS = Object.freeze(['path', 'baseBranch', 'app'])
/**
 * Services that act on a project only when it has their subsection (mycelium needs its sources). The others act on
 * every project in the map.
 */
export const NEEDS_SECTION = Object.freeze(['mycelium'])
/** `owner/name`. */
export const SLUG = /^[\w.-]+\/[\w.-]+$/

/** @param {Where} [w] */
export const homeOf = (w = {}) => w.home ?? (w.env ?? process.env).HOME ?? homedir()
/** `~/.oakgreen`. @param {Where} [w] */
export const oakgreenDir = (w = {}) => join(homeOf(w), '.oakgreen')
/** `~/.oakgreen/<service>`: its state, and its logs under `logs/`. @param {string} service @param {Where} [w] */
export const serviceDir = (service, w = {}) => join(oakgreenDir(w), service)
/** `~/.oakgreen/env`. @param {Where} [w] */
export const envFilePath = (w = {}) => join(oakgreenDir(w), 'env')

/**
 * `~` and `~/…` against `home`; anything else resolved against `cwd` (the process's when not given).
 * @param {string} p @param {string} home @param {string} [cwd]
 */
export const untilde = (p, home, cwd) =>
  p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : cwd ? resolve(cwd, p) : resolve(p)

/** Is `s` an `owner/name` slug. @param {unknown} s @returns {s is string} */
export const isSlug = (s) => typeof s === 'string' && SLUG.test(s)

/**
 * forest.json's path: `flag` (a `--config`), then `$OAKGREEN_FOREST_CONFIG_PATH`, then `~/.oakgreen/forest.json`.
 * @param {string | undefined} flag @param {Where} [w]
 */
export function forestPath(flag, w = {}) {
  const env = w.env ?? process.env
  return untilde(flag || env[FOREST_PATH_ENV] || join(oakgreenDir(w), 'forest.json'), homeOf(w), w.cwd)
}

/** @param {string} p @returns {string | null} */
const readIfThere = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null)

/**
 * forest.json parsed. `present` is false when there is no file. Throws, naming the file, when it is not a JSON
 * object.
 * @param {string} path @param {(p: string) => string | null} [read]
 * @returns {{ path: string, present: boolean, forest: Record<string, any> }}
 */
export function readForest(path, read = readIfThere) {
  const text = read(path)
  if (text == null) return { path, present: false, forest: {} }
  let forest
  try {
    forest = JSON.parse(text)
  } catch (err) {
    throw new Error(`${path}: ${/** @type {Error} */ (err).message}`)
  }
  if (!forest || typeof forest !== 'object' || Array.isArray(forest))
    throw new Error(`${path}: must be a JSON object with one section per service`)
  return { path, present: true, forest }
}

/**
 * One service's section, `{}` when absent. @param {Record<string, any>} forest @param {string} service
 * @returns {Record<string, any>}
 */
export function sectionOf(forest, service) {
  const s = forest[service]
  if (s === undefined) return {}
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`forest.json: "${service}" must be an object`)
  return s
}

/** Write a file whole: a temp file renamed over it. `mode` also applies to a file that existed. */
export function writeAtomic(
  /** @type {string} */ path,
  /** @type {string} */ text,
  /** @type {number} */ mode = 0o644,
) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode })
  chmodSync(tmp, mode)
  renameSync(tmp, path)
}

/**
 * Set one service's section, keeping the others. @param {string} path @param {string} service
 * @param {Record<string, any>} value
 */
export function writeSection(path, service, value) {
  const { forest } = readForest(path)
  forest[service] = value
  writeAtomic(path, `${JSON.stringify(forest, null, 2)}\n`)
}

/**
 * Dotenv lines: `#` comments, an optional `export `, values bare, `"double"` or `'single'` quoted (a shell
 * `'\''` inside single quotes is a literal quote, as `set -a; . file` would read it).
 *
 * @param {string} text @returns {Record<string, string>}
 */
export function parseEnvFile(text) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw)
    if (!m) continue
    let v = m[2].trim()
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replaceAll("'\\''", "'")
    else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
    out[m[1]] = v
  }
  return out
}

/** A value as one env-file line, single-quoted. @param {string} key @param {string} value */
export const envLine = (key, value) => `${key}='${value.replaceAll("'", "'\\''")}'`

/**
 * `~/.oakgreen/env` parsed, `{}` when there is none.
 * @param {Where} [w] @param {(p: string) => string | null} [read]
 * @returns {{ path: string, present: boolean, values: Record<string, string> }}
 */
export function readEnvFile(w = {}, read = readIfThere) {
  const path = envFilePath(w)
  const text = read(path)
  return { path, present: text != null, values: text == null ? {} : parseEnvFile(text) }
}

/**
 * The files each service kept before forest.json, which `oakgreen config migrate` folds in. No code reads them;
 * {@link assertMigrated} only looks for them.
 * @param {Where} [w] @returns {Record<string, string[]>}
 */
export function legacyPaths(w = {}) {
  const env = w.env ?? process.env
  const home = homeOf(w)
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, '.config')
  const xdgState = env.XDG_STATE_HOME || join(home, '.local', 'state')
  return {
    cambium: [join(home, '.cambium')],
    mycelium: [join(home, '.mycelium'), join(xdgState, 'mycelium')],
    canopy: [join(home, '.canopy')],
    graft: [join(xdgConfig, 'graft'), join(xdgConfig, 'agit')],
    proxy: [join(home, '.oakgreen', 'proxy.json'), join(home, '.oakgreen', 'logs')],
  }
}

/**
 * Where forest.json still has the shape from before the `projects` map: each a dotted key, empty when current.
 * @param {Record<string, any>} forest @returns {string[]}
 */
export function oldShapeOf(forest) {
  const has = (/** @type {string} */ s, /** @type {string} */ k) =>
    forest[s] && typeof forest[s] === 'object' && !Array.isArray(forest[s]) && forest[s][k] !== undefined
  return [
    ...(has('cambium', 'repos') ? ['cambium.repos'] : []),
    ...(has('mycelium', 'repo') ? ['mycelium.repo'] : []),
    ...(has('canopy', 'repos') ? ['canopy.repos'] : []),
  ]
}

/**
 * Refuse forest.json in the shape from before the `projects` map, naming the command that rewrites it.
 * @param {Record<string, any>} forest
 */
export function assertCurrentShape(forest) {
  const old = oldShapeOf(forest)
  if (old.length)
    throw new Error(
      `forest.json lists repos the old way (${old.join(', ')}); one "projects" map keyed by owner/name holds them now. Run \`${MIGRATE}\``,
    )
}

/**
 * @typedef {{ env: string }} EnvRef A secret's key in `~/.oakgreen/env`.
 * @typedef {{
 *   slug: string, path: string | null, baseBranch: string | null, app: string | null,
 *   section: Record<string, any> | null,
 * }} Project
 *   One entry of the `projects` map. `path` as written (`~` unresolved); `section`: the service's subsection, null
 *   when the entry has none.
 */

/**
 * The `projects` map, checked: keys are `owner/name`, entries are objects holding only {@link PROJECT_KEYS} and
 * {@link PROJECT_SERVICES} subsections. Throws naming the entry. @param {Record<string, any>} forest
 * @returns {Record<string, Record<string, any>>}
 */
export function projectsOf(forest) {
  const map = forest.projects
  if (map === undefined) return {}
  if (!map || typeof map !== 'object' || Array.isArray(map))
    throw new Error('forest.json: "projects" must be an object keyed by owner/name')
  for (const [slug, p] of Object.entries(map)) {
    const where = `forest.json: projects["${slug}"]`
    if (!SLUG.test(slug)) throw new Error(`${where}: the key must be owner/name`)
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`${where} must be an object`)
    for (const [k, v] of Object.entries(p)) {
      if (PROJECT_SERVICES.includes(k)) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${where}.${k} must be an object`)
        if (k === 'graft') checkProjectGraft(v, `${where}.graft`)
      } else if (PROJECT_KEYS.includes(k)) {
        if (!(v === null || (typeof v === 'string' && v)))
          throw new Error(`${where}.${k} must be a string${k === 'app' ? ' or null' : ''}`)
      } else
        throw new Error(
          `${where}.${k}: a project holds ${[...PROJECT_KEYS, ...PROJECT_SERVICES].join(', ')}; ${k} is none of them`,
        )
    }
  }
  return map
}

/** A project's `graft` subsection, checked: a typo must not leave merging on. @param {Record<string, any>} graft @param {string} where */
function checkProjectGraft(graft, where) {
  for (const k of Object.keys(graft))
    if (!PROJECT_GRAFT_KEYS.includes(k))
      throw new Error(`${where}.${k}: a project's graft subsection holds ${PROJECT_GRAFT_KEYS.join(', ')}`)
  if (graft.agentMerges !== undefined && typeof graft.agentMerges !== 'boolean')
    throw new Error(`${where}.agentMerges must be true or false`)
}

/**
 * The projects one service acts on, in the map's order. A service in {@link NEEDS_SECTION} gets only the projects
 * with its subsection; the others get every project. A project hidden from canopy (`canopy.hidden`) is still listed;
 * canopy drops it.
 * @param {Record<string, any>} forest @param {string} service @returns {Project[]}
 */
export function projectsFor(forest, service) {
  return Object.entries(projectsOf(forest))
    .map(([slug, p]) => ({
      slug,
      path: p.path ?? null,
      baseBranch: p.baseBranch ?? null,
      app: p.app ?? null,
      section: p[service] ?? null,
    }))
    .filter((p) => p.section || !NEEDS_SECTION.includes(service))
}

/** `{ "env": "KEY" }`. @param {unknown} v @returns {v is EnvRef} */
export const isEnvRef = (v) =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  typeof (/** @type {any} */ (v).env) === 'string' &&
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(/** @type {any} */ (v).env)

/**
 * A project's secret: its `{ "env": "KEY" }` ref read from `values` (`~/.oakgreen/env`, under the environment), else
 * the machine-wide `fallback` key. A literal in forest.json, a malformed ref, or a named key that is not set throws,
 * naming the project and the key. Null when nothing is named and the fallback is unset.
 * @param {{ slug: string, service: string, name: string, ref: unknown, fallback: string,
 *   values: Record<string, string | undefined> }} o
 * @returns {string | null}
 */
export function secretOf({ slug, service, name, ref, fallback, values }) {
  const where = `forest.json: projects["${slug}"].${service}.${name}`
  if (ref === undefined || ref === null) return values[fallback] || null
  if (typeof ref === 'string' || typeof ref === 'number')
    throw new Error(`${where} is a credential; put it in ~/.oakgreen/env and name its key: { "env": "KEY" }`)
  if (!isEnvRef(ref)) throw new Error(`${where} must be { "env": "KEY" }, a key in ~/.oakgreen/env`)
  const v = values[ref.env]
  if (!v) throw new Error(`${where}: ${ref.env} is not set in ~/.oakgreen/env (project ${slug})`)
  return v
}

/**
 * Refuse to run on a machine not yet moved over: one of the service's old files is there and forest.json has no
 * section for it. @param {string} service @param {Record<string, any>} forest @param {Where} [w]
 * @param {(p: string) => boolean} [exists]
 */
export function assertMigrated(service, forest, w = {}, exists = existsSync) {
  assertCurrentShape(forest)
  if (forest[service] !== undefined) return
  const old = (legacyPaths(w)[service] ?? []).filter((p) => exists(p))
  if (old.length)
    throw new Error(
      `found ${old.join(', ')} from before forest.json, and forest.json has no "${service}" section; run \`${MIGRATE}\``,
    )
}

/** What forest.json's `telemetry` section may hold. */
export const TELEMETRY_KEYS = Object.freeze(['endpoint', 'timeoutMs', 'claudeCode'])

/**
 * @typedef {{ endpoint: string | null, timeoutMs: number | null, claudeCode: boolean }} Telemetry
 *   forest.json's `telemetry` section. `endpoint`: the OTLP/HTTP collector every service sends spans to (null:
 *   tracing off). `timeoutMs`: the exporters' timeout. `claudeCode`: workers also send Claude Code's own spans.
 */

/**
 * forest.json's `telemetry` section, checked. Absent: tracing off. Throws naming the bad key.
 * @param {Record<string, any>} forest @returns {Telemetry}
 */
export function telemetryOf(forest) {
  const t = sectionOf(forest, 'telemetry')
  for (const k of Object.keys(t))
    if (!TELEMETRY_KEYS.includes(k))
      throw new Error(`forest.json: telemetry.${k}: telemetry holds ${TELEMETRY_KEYS.join(', ')}; ${k} is none of them`)
  const { endpoint = null, timeoutMs = null, claudeCode = false } = t
  if (endpoint !== null && !(typeof endpoint === 'string' && /^https?:\/\/\S+$/.test(endpoint)))
    throw new Error('forest.json: telemetry.endpoint must be an http(s) URL, e.g. "http://127.0.0.1:4318"')
  if (timeoutMs !== null && !(Number.isInteger(timeoutMs) && timeoutMs > 0))
    throw new Error('forest.json: telemetry.timeoutMs must be a positive whole number of milliseconds')
  if (typeof claudeCode !== 'boolean') throw new Error('forest.json: telemetry.claudeCode must be true or false')
  return { endpoint, timeoutMs, claudeCode }
}

/** Tracing off: what {@link telemetryOf} gives without a section. @type {Telemetry} */
export const NO_TELEMETRY = Object.freeze({ endpoint: null, timeoutMs: null, claudeCode: false })

/**
 * `env` with the standard `OTEL_EXPORTER_OTLP_*` variables from `telemetry` added where `env` has none (precedence:
 * environment > forest.json). A new object; `env` is not changed.
 * @param {Env} env @param {Telemetry} telemetry @returns {Env}
 */
export function withTelemetryEnv(env, telemetry) {
  /** @type {Env} */
  const out = { ...env }
  const fill = (/** @type {string} */ k, /** @type {unknown} */ v) => {
    if (v != null && (out[k] === undefined || out[k] === '')) out[k] = String(v)
  }
  fill('OTEL_EXPORTER_OTLP_ENDPOINT', telemetry.endpoint)
  fill('OTEL_EXPORTER_OTLP_TIMEOUT', telemetry.timeoutMs)
  return out
}

/**
 * A Claude Code worker's environment for sending its own spans to `telemetry.endpoint` (traces only, OTLP/HTTP, with
 * the prompt text logged), or
 * `{}` unless `claudeCode` is on and there is an endpoint.
 * @param {Telemetry} telemetry @returns {Record<string, string>}
 */
export function claudeCodeEnv(telemetry) {
  if (!telemetry.claudeCode || !telemetry.endpoint) return {}
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
    // The worker's prompt is cambium's brief for the issue, not a person's: show it in canopy rather than <REDACTED>.
    OTEL_LOG_USER_PROMPTS: '1',
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
  }
}

/** A config error: `migrate` when the machine must run `oakgreen config migrate` first. */
export class ForestError extends Error {
  /** @param {string} message @param {boolean} [migrate] */
  constructor(message, migrate = false) {
    super(message)
    this.name = 'ForestError'
    this.migrate = migrate
  }
}

/**
 * @typedef {{ env?: string, default?: unknown, path?: boolean }} Setting
 *   One setting a service reads: its environment variable, its default, and whether it is a path (`~` and relative
 *   paths resolved).
 * @typedef {Where & {
 *   config?: string,
 *   flags?: Record<string, unknown>,
 *   settings?: Record<string, Setting>,
 *   legacy?: boolean,
 *   read?: (p: string) => string | null,
 *   exists?: (p: string) => boolean,
 * }} LoadOptions
 *   `config`: the `--config` flag. `flags`: the flags, keyed by setting. `legacy: false` skips the look for the
 *   service's pre-forest files (the shape is still checked). `read` may return null or throw ENOENT for a missing file.
 * @typedef {{
 *   path: string, explicit: boolean, present: boolean, forest: Record<string, any>,
 *   section: Record<string, any>, projects: Project[], telemetry: Telemetry, settings: Record<string, any>,
 *   error: ForestError | null,
 * }} Loaded
 *   `explicit`: the path came from `--config` or `$OAKGREEN_FOREST_CONFIG_PATH`. `forest`: the file as parsed (`{}`
 *   when absent or unreadable). `section` and `projects`: the service's, validated (`{}`/`[]` when they are not).
 *   `telemetry`: the shared `telemetry` section ({@link telemetryOf}; off when invalid).
 *   `settings`: each of `settings` by precedence. `error`: the first thing wrong, a migration refusal first; the
 *   parts that did load are still filled, for a caller that only reports it.
 */

/**
 * One service's settings from forest.json: the file (`config`, then `$OAKGREEN_FOREST_CONFIG_PATH`, then
 * `~/.oakgreen/forest.json`), refused when the machine is not migrated, its section and the projects it acts on
 * ({@link projectsFor}), and each named setting by precedence: flag > environment variable > section > default.
 * Never throws for a config problem; it returns it as `error`. A missing file is not an error.
 * @param {string} service @param {LoadOptions} [o] @returns {Loaded}
 */
export function loadForest(service, o = {}) {
  const env = o.env ?? process.env
  const where = { env, home: o.home, cwd: o.cwd }
  const home = homeOf(where)
  const path = forestPath(o.config, where)
  const explicit = Boolean(o.config || env[FOREST_PATH_ENV])
  const read = o.read ?? readIfThere
  const readOrNull = (/** @type {string} */ p) => {
    try {
      return read(p)
    } catch (err) {
      if (/** @type {any} */ (err)?.code === 'ENOENT') return null
      throw err
    }
  }
  /** @type {ForestError | null} */
  let error = null
  const fail = (/** @type {unknown} */ err, migrate = false) => {
    error ??= new ForestError(/** @type {Error} */ (err).message, migrate)
  }
  /** @type {Record<string, any>} */
  let forest = {}
  let present = false
  try {
    ;({ forest, present } = readForest(path, readOrNull))
  } catch (err) {
    fail(err)
  }
  /** @type {ForestError | null} */
  let migrateError = null
  try {
    if (o.legacy === false) assertCurrentShape(forest)
    else assertMigrated(service, forest, where, o.exists ?? existsSync)
  } catch (err) {
    migrateError = new ForestError(/** @type {Error} */ (err).message, true)
  }
  if (migrateError) error = migrateError
  /** @type {Record<string, any>} */
  let section = {}
  /** @type {Project[]} */
  let projects = []
  try {
    section = sectionOf(forest, service)
  } catch (err) {
    fail(new Error(`${path}: ${/** @type {Error} */ (err).message}`))
  }
  try {
    projects = projectsFor(forest, service)
  } catch (err) {
    fail(new Error(`${path}: ${/** @type {Error} */ (err).message}`))
  }
  /** @type {Telemetry} */
  let telemetry = NO_TELEMETRY
  try {
    telemetry = telemetryOf(forest)
  } catch (err) {
    fail(new Error(`${path}: ${/** @type {Error} */ (err).message}`))
  }
  /** @type {Record<string, any>} */
  const settings = {}
  const set = (/** @type {unknown} */ v) => v !== undefined && v !== null && v !== ''
  for (const [key, spec] of Object.entries(o.settings ?? {})) {
    const fromEnv = spec.env ? env[spec.env] : undefined
    const v = [o.flags?.[key], fromEnv, section[key]].find(set) ?? spec.default
    settings[key] = spec.path && typeof v === 'string' && v ? untilde(v, home, o.cwd) : v
  }
  return { path, explicit, present, forest, section, projects, telemetry, settings, error }
}
