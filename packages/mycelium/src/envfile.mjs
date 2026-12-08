// @ts-check
/**
 * mycelium's settings: the `MYCELIUM_*` environment variables, read from four places.
 *
 * Machine-wide: the process environment wins over `~/.oakgreen/env` (secrets, `KEY=value`), which wins over
 * forest.json's `mycelium` section ({@link MACHINE_KEYS}: the guild, the files, the intervals). Per project: each
 * `projects["owner/name"].mycelium` subsection sets that project's sources ({@link PROJECT_KEYS}: its Discord
 * channels, its App Store app, its Play package, its device-log pool) over the machine-wide settings, and its repo
 * is the project's key. A project's credential is a named key in `~/.oakgreen/env` (`"ascKeyP8": { "env":
 * "SEKTOR_ASC_KEY_P8" }`); none named, the machine-wide key (`MYCELIUM_ASC_KEY_P8`) serves.
 *
 * Both hold the settings in camelCase without the prefix: `"discordChannels"` is `MYCELIUM_DISCORD_CHANNELS`. Values
 * are strings, numbers or booleans; a list joins with commas. A literal credential in forest.json is refused.
 */
import { existsSync, readFileSync } from 'node:fs'
import { envFilePath, forestPath, loadForest, readEnvFile, secretOf, withTelemetryEnv } from '@oakgreencc/graft/forest'

export { envFilePath, parseEnvFile } from '@oakgreencc/graft/forest'

/** @typedef {Record<string, string | undefined>} Env */

/** Credentials: only ever in `~/.oakgreen/env` (or the environment). */
export const SECRET_KEYS = Object.freeze([
  'MYCELIUM_DISCORD_TOKEN',
  'MYCELIUM_ASC_KEY_ID',
  'MYCELIUM_ASC_ISSUER_ID',
  'MYCELIUM_ASC_KEY_P8',
  'MYCELIUM_PLAY_KEY_JSON',
  'MYCELIUM_DEVICELOG_USER',
  'MYCELIUM_DEVICELOG_PASSWORD',
  'MYCELIUM_DEVICELOG_TOTP_SECRET',
])

/** What forest.json's `mycelium` section may hold. */
export const SETTING_KEYS = Object.freeze([
  'MYCELIUM_REPO',
  'MYCELIUM_STATE',
  'MYCELIUM_STATUS',
  'MYCELIUM_BACKFILL_HOURS',
  'MYCELIUM_NOTIFY_INTERVAL_S',
  'MYCELIUM_DISCORD_CHANNELS',
  'MYCELIUM_DISCORD_GUILD',
  'MYCELIUM_DISCORD_NOTIFY',
  'MYCELIUM_DECISIONS_CHANNEL',
  'MYCELIUM_BROKER_DB',
  'MYCELIUM_BROKER_INTERVAL_S',
  'MYCELIUM_ASC_APP_ID',
  'MYCELIUM_PLAY_PACKAGE',
  'MYCELIUM_PLAY_KEY_PATH',
  'MYCELIUM_DISCORD_INTERVAL_S',
  'MYCELIUM_ASC_INTERVAL_S',
  'MYCELIUM_TESTFLIGHT_INTERVAL_S',
  'MYCELIUM_PLAY_INTERVAL_S',
  'MYCELIUM_VITALS_INTERVAL_S',
  'MYCELIUM_DEVICELOG_API',
  'MYCELIUM_DEVICELOG_CLIENT_ID',
  'MYCELIUM_DEVICELOG_POOL_ID',
  'MYCELIUM_DEVICELOG_STAGE',
  'MYCELIUM_DEVICELOG_CRASHES',
  'MYCELIUM_DEVICELOG_INTERVAL_S',
])

/** How often each source and job runs: machine-wide defaults a project may override. */
const INTERVAL_KEYS = Object.freeze([
  'MYCELIUM_DISCORD_INTERVAL_S',
  'MYCELIUM_ASC_INTERVAL_S',
  'MYCELIUM_TESTFLIGHT_INTERVAL_S',
  'MYCELIUM_PLAY_INTERVAL_S',
  'MYCELIUM_VITALS_INTERVAL_S',
  'MYCELIUM_DEVICELOG_INTERVAL_S',
])

/** What forest.json's top-level `mycelium` section may hold: one Discord guild, one set of files, the defaults. */
export const MACHINE_KEYS = Object.freeze([
  'MYCELIUM_STATE',
  'MYCELIUM_STATUS',
  'MYCELIUM_BACKFILL_HOURS',
  'MYCELIUM_NOTIFY_INTERVAL_S',
  'MYCELIUM_DISCORD_GUILD',
  'MYCELIUM_DECISIONS_CHANNEL',
  'MYCELIUM_BROKER_DB',
  'MYCELIUM_BROKER_INTERVAL_S',
  ...INTERVAL_KEYS,
])

/** What only a project's `mycelium` subsection may hold: where its intake comes from. */
export const PROJECT_KEYS = Object.freeze([
  'MYCELIUM_DISCORD_CHANNELS',
  'MYCELIUM_DISCORD_NOTIFY',
  'MYCELIUM_ASC_APP_ID',
  'MYCELIUM_PLAY_PACKAGE',
  'MYCELIUM_PLAY_KEY_PATH',
  'MYCELIUM_DEVICELOG_API',
  'MYCELIUM_DEVICELOG_CLIENT_ID',
  'MYCELIUM_DEVICELOG_POOL_ID',
  'MYCELIUM_DEVICELOG_STAGE',
  'MYCELIUM_DEVICELOG_CRASHES',
])

/** The credentials a project may name a key for. The Discord token is the one client's, machine-wide. */
export const PROJECT_SECRET_KEYS = Object.freeze(SECRET_KEYS.filter((k) => k !== 'MYCELIUM_DISCORD_TOKEN'))

/** `discordChannels` → `MYCELIUM_DISCORD_CHANNELS`. @param {string} key */
export const envKeyOf = (key) => `MYCELIUM_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`

/** `MYCELIUM_DISCORD_CHANNELS` → `discordChannels`. @param {string} name */
export const forestKeyOf = (name) =>
  name
    .replace(/^MYCELIUM_/, '')
    .toLowerCase()
    .replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase())

/** One setting's value as an environment string. @param {string} where @param {unknown} value */
function envValue(where, value) {
  if (Array.isArray(value)) return value.map(String).join(',')
  if (['string', 'number', 'boolean'].includes(typeof value)) return String(value)
  throw new Error(`${where} must be a string, number, boolean or list`)
}

/**
 * forest.json's top-level `mycelium` section as environment variables. Throws on a credential, on a project's
 * setting (it belongs in `projects[...].mycelium`), or on a key mycelium does not know.
 * @param {Record<string, unknown>} section @returns {Record<string, string>}
 */
export function sectionEnv(section) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const [key, value] of Object.entries(section)) {
    const name = envKeyOf(key)
    if (SECRET_KEYS.includes(name))
      throw new Error(`forest.json: mycelium.${key} is a credential; set ${name} in ~/.oakgreen/env instead`)
    if (PROJECT_KEYS.includes(name) || name === 'MYCELIUM_REPO')
      throw new Error(
        `forest.json: mycelium.${key} belongs to a project, in projects["owner/name"].mycelium; run \`oakgreen config migrate\``,
      )
    if (!MACHINE_KEYS.includes(name)) throw new Error(`forest.json: mycelium.${key} is not a mycelium setting`)
    out[name] = envValue(`forest.json: mycelium.${key}`, value)
  }
  return out
}

/**
 * One project's environment: the machine-wide one less every project setting, then the project's subsection, its
 * credentials (named keys, else the machine-wide ones) and `MYCELIUM_REPO` = its slug. Throws on a literal credential,
 * a named key not set, the Discord token or guild (machine-wide), or a key mycelium does not know.
 * @param {string} slug @param {Record<string, unknown>} section @param {Env} machine
 * @returns {Env}
 */
export function projectEnv(slug, section, machine) {
  const where = (/** @type {string} */ key) => `forest.json: projects["${slug}"].mycelium.${key}`
  /** @type {Env} */
  const out = { ...machine }
  for (const k of [...PROJECT_KEYS, ...PROJECT_SECRET_KEYS, 'MYCELIUM_REPO']) delete out[k]
  for (const name of PROJECT_SECRET_KEYS) {
    const key = forestKeyOf(name)
    const v = secretOf({ slug, service: 'mycelium', name: key, ref: section[key], fallback: name, values: machine })
    if (v) out[name] = v
  }
  for (const [key, value] of Object.entries(section)) {
    const name = envKeyOf(key)
    if (PROJECT_SECRET_KEYS.includes(name)) continue
    if (name === 'MYCELIUM_DISCORD_TOKEN' || name === 'MYCELIUM_DISCORD_GUILD')
      throw new Error(`${where(key)}: one Discord client and guild serve every project; set it machine-wide`)
    if (!PROJECT_KEYS.includes(name) && !INTERVAL_KEYS.includes(name))
      throw new Error(`${where(key)} is not a project's mycelium setting`)
    out[name] = envValue(where(key), value)
  }
  out.MYCELIUM_REPO = slug
  return out
}

/**
 * The environment over `~/.oakgreen/env` over forest.json's `mycelium` section (and its `telemetry` section's OTEL_*), and each project with a `mycelium`
 * subsection, its environment ({@link projectEnv}). `file` is the env file read, or null when there is none. Throws
 * on forest.json in the old shape (`mycelium.repo`) and on a machine still holding `~/.mycelium` (run
 * `oakgreen config migrate`).
 *
 * @param {Env} env
 * @param {{ home?: string, config?: string, read?: (p: string) => string | null, exists?: (p: string) => boolean }} [o]
 * @returns {{ env: Env, file: string | null, forest: string, projects: { slug: string, env: Env }[] }}
 */
export function withEnvFile(env, o = {}) {
  const where = { env, home: o.home }
  const read = o.read ?? ((p) => (existsSync(p) ? readFileSync(p, 'utf8') : null))
  const loaded = loadForest('mycelium', { ...where, config: o.config, read, exists: o.exists ?? existsSync })
  if (loaded.error) throw loaded.error
  const file = readEnvFile(where, read)
  /** @type {Env} */
  // forest.json's shared `telemetry` section supplies OTEL_* under everything else.
  const merged = withTelemetryEnv({ ...sectionEnv(loaded.section), ...file.values }, loaded.telemetry)
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== '') merged[k] = v
  const projects = loaded.projects.map((p) => ({
    slug: p.slug,
    env: projectEnv(p.slug, /** @type {Record<string, unknown>} */ (p.section), merged),
  }))
  return { env: merged, file: file.present ? file.path : null, forest: loaded.path, projects }
}

/** Where `mycelium install` tells you to put settings. @param {Env} env @param {string} [home] */
export const settingsHint = (env, home) =>
  `forest.json's projects["owner/name"].mycelium (${forestPath(undefined, { env, home })}), credentials in ${envFilePath({ env, home })}`
