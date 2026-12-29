// @ts-check
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { suggestLimits } from '@oakgreencc/cambium/limits'
import { envFilePath, legacyPaths, MIGRATE, oldShapeOf } from '@oakgreencc/graft/forest'
import { LABEL_GUIDE_PATH } from './label-guide.mjs'
import { readPending } from './pending.mjs'
import {
  QUEUE_LABELS,
  configuredRepos,
  diskPaths,
  gitRoot,
  heartbeatFreshness,
  heartbeatPath,
  loadStackForest,
  myceliumSources,
  projectConfigSource,
} from './stack.mjs'

/**
 * @typedef {{ name: string, ok: boolean, required: boolean, detail: string, fix: string | null, data?: LimitData }} Check
 * @typedef {import('@oakgreencc/cambium/limits').Machine} Machine
 * @typedef {{
 *   machine: Machine, deviceCost: import('@oakgreencc/cambium/limits').DeviceCost | null,
 *   limits: import('@oakgreencc/cambium/limits').Limit[],
 * }} LimitData the numbers behind a host-limit check, for `--json`
 * @typedef {{
 *   env: import('./stack.mjs').Env,
 *   home: string,
 *   cwd: string,
 *   now: number,
 *   nodeVersion: string,
 *   engines: string,
 *   config?: string,
 *   repo?: string,
 *   runTool: (tool: import('./tools.mjs').Tool, args: string[], opts?: { cwd?: string }) => Promise<import('./tools.mjs').Result>,
 *   github: import('./github.mjs').GithubClient,
 *   which: (name: string) => string | null,
 *   readMachine: (paths: string[]) => Promise<Machine>,
 *   myceliumProjects?: { slug: string, env: import('./stack.mjs').Env }[],
 * }} Context
 */

/** @param {string} v */
const parts = (v) =>
  v
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)

/**
 * Only the `>=x[.y[.z]]` form the stack's packages declare.
 *
 * @param {string} version
 * @param {string} range
 */
export function satisfies(version, range) {
  const m = /^>=\s*(\d+(?:\.\d+){0,2})$/.exec(range.trim())
  if (!m) return false
  const have = parts(version)
  const need = parts(m[1])
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== (need[i] ?? 0)) return (have[i] ?? 0) > (need[i] ?? 0)
  return true
}

/** @param {import('./tools.mjs').Result} r */
function summarizeGraftDoctor(r) {
  const lines = `${r.stdout}\n${r.stderr}`
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const passed = lines.filter((l) => l.startsWith('✓')).length
  const failed = lines.filter((l) => l.startsWith('✗')).map((l) => l.slice(1).trim())
  if (failed.length) return `${failed.length} failing: ${failed.join('; ')}`
  if (r.code === 0 && passed) return `${passed} checks passed`
  return lines.at(-1) ?? `exit ${r.code}`
}

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} detail
 * @param {string} fix
 * @param {boolean} [required]
 * @returns {Check}
 */
const check = (name, ok, detail, fix, required = true) => ({ name, ok, required, detail, fix: ok ? null : fix })

/** @param {Context} ctx @returns {Promise<Check[]>} */
export async function runDoctor(ctx) {
  const checks = []
  checks.push(
    check(
      'node',
      satisfies(ctx.nodeVersion, ctx.engines),
      `Node ${ctx.nodeVersion} (engines ${ctx.engines})`,
      `install Node ${ctx.engines.replace('>=', '')} or newer`,
    ),
  )

  checks.push(...pendingChecks(ctx.home))

  const graft = await ctx.runTool('graft', ['doctor'], { cwd: ctx.cwd })
  checks.push(
    check(
      'graft doctor',
      graft.code === 0,
      summarizeGraftDoctor(graft),
      graft.code === 127 ? 'npm install -g @oakgreencc/graft' : 'run `graft doctor` and follow its fixes',
    ),
  )

  const claude = ctx.which('claude')
  checks.push(
    check(
      'claude on PATH',
      claude != null,
      claude ?? 'not found',
      'install Claude Code: npm install -g @anthropic-ai/claude-code',
    ),
  )

  const loaded = loadStackForest(ctx)
  const configFile = loaded.path
  const present = loaded.forest.cambium !== undefined
  checks.push(...machineChecks(ctx, loaded))
  checks.push(
    check(
      'cambium config',
      present,
      present ? `"cambium" in ${configFile}` : `no "cambium" section in ${configFile}`,
      'oakgreen setup',
    ),
  )

  checks.push(await cambiumStatusCheck(ctx, present && !loaded.error, configFile))

  const beat = heartbeatFreshness(heartbeatPath(loaded, ctx.home), ctx.now)
  checks.push(check('cambium heartbeat', beat.ok, beat.detail, 'cambium start --once, or check the launchd agent'))

  checks.push(...(await limitChecks(ctx, loaded, present)))

  checks.push(...(await labelChecks(ctx, loaded.projects)))
  checks.push(...myceliumChecks(ctx.env, ctx.myceliumProjects ?? []))

  const root = gitRoot(ctx.cwd)
  for (const tool of /** @type {const} */ (['canker', 'deadwood'])) {
    const source = root ? projectConfigSource(root, tool) : null
    checks.push(
      check(
        `${tool} config`,
        source != null,
        !root
          ? `${ctx.cwd} is not in a git repository`
          : (source ?? `no ${tool}.json or package.json "${tool}" in ${root}`),
        `add ${tool}.json at the repository root`,
        false,
      ),
    )
  }
  const guide = root ? join(root, LABEL_GUIDE_PATH) : null
  const guideOk = guide != null && existsSync(guide) && readFileSync(guide, 'utf8').includes('q:intake')
  checks.push(
    check(
      'label guide',
      guideOk,
      !root
        ? `${ctx.cwd} is not in a git repository`
        : guideOk
          ? LABEL_GUIDE_PATH
          : `no ${LABEL_GUIDE_PATH} naming q:intake in ${root}`,
      'oakgreen setup, from the repository',
      false,
    ),
  )
  return checks
}

/** What an interrupted `oakgreen update` left undone; no check when nothing is. @param {string} home @returns {Check[]} */
function pendingChecks(home) {
  const pending = readPending(home)
  if (!pending) return []
  const todo = [
    ...(pending.migrate ? ['oakgreen config migrate'] : []),
    ...(pending.restart.length ? [`restart ${pending.restart.join(', ')}`] : []),
  ]
  return [
    check('pending update', false, `an update did not finish; still to do: ${todo.join('; ')}`, 'oakgreen update'),
  ]
}

/**
 * forest.json parses and its projects are valid, `~/.oakgreen/env` is the owner's alone (0600), and no pre-forest
 * file is left.
 * @param {Context} ctx @param {import('@oakgreencc/graft/forest').Loaded} loaded @returns {Check[]}
 */
export function machineChecks(ctx, loaded) {
  const file = loaded.path
  // The old shape is the shape check's; the old files are the old paths check's.
  const error = loaded.error && !loaded.error.migrate ? loaded.error.message : null
  const where = { home: ctx.home, env: ctx.env }
  const envFile = envFilePath(where)
  const mode = existsSync(envFile) ? statSync(envFile).mode & 0o777 : null
  const old = Object.values(legacyPaths(where))
    .flat()
    .filter((p) => existsSync(p))
  return [
    check(
      'forest.json',
      loaded.present && !error,
      error ?? (loaded.present ? file : `missing ${file}`),
      error ? `fix the JSON in ${file}` : 'oakgreen setup',
    ),
    check(
      'env file',
      mode === null || mode === 0o600,
      mode === null ? `no ${envFile} (no secrets set)` : `${envFile} mode ${mode.toString(8).padStart(4, '0')}`,
      `chmod 600 ${envFile}`,
    ),
    check('old paths', old.length === 0, old.length ? `still there: ${old.join(', ')}` : 'none left', MIGRATE),
    ...(loaded.present
      ? (() => {
          const shape = oldShapeOf(loaded.forest)
          return [
            check(
              'forest.json shape',
              shape.length === 0,
              shape.length
                ? `repos listed the old way (${shape.join(', ')}); every service refuses it until it is one "projects" map`
                : 'one "projects" map',
              MIGRATE,
            ),
          ]
        })()
      : []),
  ]
}

/**
 * Skipped without a config: `cambium status` would create its database under the default home.
 *
 * @param {Context} ctx @param {boolean} configured @param {string} configFile @returns {Promise<Check>}
 */
async function cambiumStatusCheck(ctx, configured, configFile) {
  if (!configured) return check('cambium status', false, 'skipped: no usable cambium config', 'oakgreen setup')
  const status = await ctx.runTool('cambium', ['status', '--json', '--config', configFile], { cwd: ctx.cwd })
  if (status.code === 127) {
    return check('cambium status', false, 'cambium not installed', 'npm install -g @oakgreencc/cambium')
  }
  let report = null
  try {
    report = JSON.parse(status.stdout)
  } catch {}
  const ok = status.code === 0 && Boolean(report?.heartbeat)
  const detail = !report
    ? `exit ${status.code}: ${(status.stderr || status.stdout).trim().split('\n').at(-1) ?? ''}`
    : `mode ${report.mode}${report.heartbeat ? '' : ', no heartbeat'}`
  return check('cambium status', ok, detail, 'start the daemon: cambium install, then launchctl bootstrap')
}

/** The host-limit checks, and the settings each one covers. */
const LIMIT_CHECKS = /** @type {const} */ ([
  ['cambium devices', ['devices.']],
  ['cambium task cap', ['phases.']],
  ['cambium starts and gc', ['starts.', 'gc.']],
])

/**
 * The host limits in forest.json against what suits this machine. Optional, and only a suggestion: nothing is written.
 * @param {Context} ctx @param {import('@oakgreencc/graft/forest').Loaded} loaded @param {boolean} present
 * @returns {Promise<Check[]>}
 */
async function limitChecks(ctx, loaded, present) {
  const skipped = (/** @type {string} */ why, /** @type {string} */ fix) => [
    check('cambium limits', false, `skipped: ${why}`, fix, false),
  ]
  if (!present || loaded.error) return skipped('no usable cambium config', 'oakgreen setup')
  const section = loaded.section ?? {}
  const machine = await ctx.readMachine(diskPaths(loaded, ctx.home))
  let suggestion
  try {
    suggestion = suggestLimits(machine, section)
  } catch (err) {
    return skipped(/** @type {Error} */ (err).message, `correct the "cambium" section of ${loaded.path}`)
  }
  const { limits, reason, deviceCost } = suggestion
  return LIMIT_CHECKS.map(([name, prefixes]) => {
    const own = limits.filter((l) => prefixes.some((p) => l.name.startsWith(p)))
    if (!own.length) return check(name, true, 'no Xcode or Android SDK, so no simulator limits to suggest', '', false)
    // The reasoning is the same for all of them: said once.
    const why = own[0] === limits[0] ? `\n${reason}` : ''
    const wrong = own.filter((l) => l.state !== 'ok')
    const said = (wrong.length ? wrong : own).map((l) => {
      const short = l.name.replace(/^(devices|phases)\./, '')
      if (l.state === 'unset') return `${short} not set, ${l.suggested} suits this machine`
      return `${short} ${l.effective}${l.state === 'high' ? ' is too high' : l.state === 'low' ? ' is too low' : ''}${l.why ? `: ${l.why}` : ''}`
    })
    return {
      ...check(name, !wrong.length, `${said.join('; ')}${why}`, limitFix(wrong, section, loaded.path), false),
      data: { machine, deviceCost, limits: own },
    }
  })
}

/**
 * The lines to paste for `wrong`: each a whole top-level key of the `cambium` section with what it already holds, so
 * replacing the old one loses nothing.
 * @param {import('@oakgreencc/cambium/limits').Limit[]} wrong @param {Record<string, any>} section @param {string} file
 */
function limitFix(wrong, section, file) {
  const paste = wrong.filter((l) => l.state !== 'disk')
  const full = wrong.filter((l) => l.state === 'disk').map((l) => Number(l.effective))
  const next = structuredClone(section)
  for (const { name, suggested } of paste) {
    const keys = name.split('.')
    const last = String(keys.pop())
    let at = next
    for (const k of keys) at = at[k] ??= {}
    at[last] = suggested
  }
  const lines = [...new Set(paste.map((l) => l.name.split('.')[0]))].map(
    (k) => `${JSON.stringify(k)}: ${JSON.stringify(next[k])}`,
  )
  return [
    ...(full.length ? [`free up disk space, to at least ${Math.max(...full)} GB`] : []),
    ...(lines.length
      ? [`in the "cambium" section of ${file}, in place of any line of the same name:\n${lines.join(',\n')}`]
      : []),
  ].join('\n')
}

/** @param {Context} ctx @param {{ slug: string }[]} projects @returns {Promise<Check[]>} */
async function labelChecks(ctx, projects) {
  const repos = configuredRepos({ repo: ctx.repo, slugs: projects.map((p) => p.slug) })
  if (!repos.length) {
    return [
      check(
        'queue labels',
        false,
        'no repository configured',
        'pass --repo owner/name or add your repos to forest.json\'s "projects" map',
      ),
    ]
  }
  const want = QUEUE_LABELS.map((l) => l.name)
  return Promise.all(
    repos.map(async (repo) => {
      try {
        const have = new Set(await ctx.github.listLabels(repo))
        const missing = want.filter((l) => !have.has(l))
        return check(
          `queue labels ${repo}`,
          missing.length === 0,
          missing.length ? `missing ${missing.join(' ')}` : `${want.length} present`,
          `oakgreen setup --repo ${repo}`,
        )
      } catch (err) {
        return check(`queue labels ${repo}`, false, /** @type {Error} */ (err).message, 'graft doctor, then retry')
      }
    }),
  )
}

/**
 * Each project's enabled mycelium sources, checked for the settings they lack. With no project (no `mycelium`
 * subsection in forest.json's `projects`), a source the machine-wide settings enable has no repo to file into.
 * @param {import('./stack.mjs').Env} env @param {{ slug: string, env: import('./stack.mjs').Env }[]} projects
 * @returns {Check[]}
 */
function myceliumChecks(env, projects) {
  const NO_PROJECT = 'a project with a "mycelium" subsection in forest.json\'s "projects"'
  const each = projects.length
    ? projects.flatMap((p) => myceliumSources(p.env).map((s) => ({ ...s, name: `mycelium ${p.slug} ${s.source}` })))
    : myceliumSources(env).map((s) => ({ ...s, name: `mycelium ${s.source}`, missing: [...s.missing, NO_PROJECT] }))
  if (!each.length) return [check('mycelium', true, 'no source enabled', '', false)]
  return each.map(({ name, missing }) =>
    check(
      name,
      missing.length === 0,
      missing.length ? `missing ${missing.join(', ')}` : 'configured',
      `set ${missing.join(', ')}`,
    ),
  )
}

/** @param {Check[]} checks */
export const doctorOk = (checks) => checks.every((c) => c.ok || !c.required)

/** @param {Check[]} checks */
export function formatDoctor(checks) {
  const lines = checks.map((c) => {
    const [first, ...more] = c.detail.split('\n')
    const optional = c.ok || c.required ? '' : ' (optional)'
    const head = [`${c.ok ? '✓' : '✗'} ${c.name}: ${first}${optional}`, ...more.map((l) => `    ${l}`)].join('\n')
    return c.ok ? head : `${head}\n    fix: ${c.fix?.replaceAll('\n', '\n      ')}`
  })
  return `${lines.join('\n')}\n`
}
