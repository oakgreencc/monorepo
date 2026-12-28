// @ts-check
/**
 * cambium's config: the `cambium` section of forest.json (`@oakgreencc/graft/forest`), and its repos from the
 * `projects` map: every project with a `path` or a `cambium` subsection. Every field is optional; `loadConfig` merges
 * the section over {@link defaults}, derives `repos` and resolves `~` in paths.
 */
import { hostname } from 'node:os'
import { homeOf, loadForest, NO_TELEMETRY, untilde as untildeAt } from '@oakgreencc/graft/forest'
import { cambiumLayout } from './layout.mjs'

/**
 * @typedef {{
 *   enabled: boolean, time: string, from: string, to: string, check: string | null, readEveryMinutes: number,
 *   signal: PromotionSignal,
 * }} RepoRelease
 *   The promotion PR: `from` (default: the repo's `baseBranch`) is promoted into `to`
 *   (default `main`) once a day at `time`. `enabled`/`time` default to the top-level `release`. Off when
 *   `from === to`. `check` (default: the repo's `requiredCheck`): the check that must be green on the `from`
 *   commit a release is cut at; `null` cuts at the tip. `readEveryMinutes` (default: the top-level `release`, 5):
 *   how often the snapshot reads the promotion part (github.mjs); between reads the last answer is kept, and a
 *   merge into `from` or `to` forces a read on the next tick. `0` reads every tick. `signal` (default `"merged"`):
 *   when a closed issue's `q:promote` comes off (promotion.mjs).
 * @typedef {'merged' | { workflow: string }} PromotionSignal
 *   `"merged"`: once its PR is no longer ahead of `to`. `{ workflow }`: once, in addition, the newest completed run
 *   of that workflow (file name or id) on `to` succeeded on a commit that contains the PR's merge commit.
 * @typedef {'none' | 'green'} MergePolicy
 *   Who merges a Task PR. `none`: not cambium (a merge queue, auto-merge, or a human; past `mergeQueueMinutes`
 *   the issue goes to `q:human`). `green`: cambium, once its checks are green, through `graft pr merge --auto`
 *   (so graft's merge policy still decides).
 * @typedef {{
 *   slug: string, path: string, baseBranch: string, release: RepoRelease, requiredCheck: string | null,
 *   watch: Watch[],
 * } & Settings} Repo
 *   One `projects` entry of forest.json, resolved once ({@link resolveConfig}): every field is plain, its default or
 *   the top-level value already applied, so callers never fall back themselves. `slug` is its key, `path`,
 *   `baseBranch` and `app` its shared facts, the rest its `cambium` subsection.
 *   `requiredCheck` (default `ci`): the check whose runs on `baseBranch` say whether the base is green (see
 *   base-health.mjs); `null` turns the red-base gate and repair off for the repo. `watch`: workflows whose latest
 *   run on a branch must be green (watch.mjs).
 * @typedef {{
 *   merge: MergePolicy, phases: RepoCaps, decide: DecideConfig,
 *   graftApp: string | null, workerApp: string | null, botLogin: string | null,
 * }} Settings
 *   What a project may set over the top-level config, resolved ({@link settingsOf}). `merge` (default: the top-level
 *   `merge`). `phases`: each phase's `wallClockMinutes` and `maxTurns` for this repo's workers, the project's
 *   `phases.<phase>` over the top-level one (the other caps are global: read `config.phases`). `decide`: the hosted
 *   decide driver, the project's `decide` over the top-level one (`answerers` merge per channel). `graftApp`: the
 *   GitHub App cambium's own graft calls act as, the project's `app` else `graft.app`; `workerApp`: the one its
 *   workers act as, the project's `app` else `worker.graftApp`. `botLogin`: that App's bot login, whose markers
 *   count, the project's else `graft.botLogin`.
 * @typedef {Record<'task' | 'dispatch' | 'rescue' | 'decide', { wallClockMinutes: number, maxTurns: number }>} RepoCaps
 * @typedef {{ channel: 'github' | 'discord' | null, answerers: Record<string, string[]>, idleHours: number }} DecideConfig
 *   The hosted decide driver (decide-driver.mjs). `channel` (default null: off): where cambium's
 *   tick walks a person through a `q:human` + `ask:decide` + `ask:session` issue; `github` posts the rounds and the
 *   draft as issue comments and reads replies from them; `discord` sends them through mycelium's broker to a thread
 *   of its decisions channel and reads replies from there. `answerers`: per channel, the logins whose replies count
 *   (for `discord`, Discord usernames or user ids); anyone else's is ignored and noted in the decision's marker. The
 *   channel in use needs at least one.
 *   `idleHours` (default 24): no reply for this long pauses the decision until the next one.
 * @typedef {{ workflow: string, branch: string, issue: boolean, agent: boolean }} Watch
 *   `workflow`: the workflow file name (`release.yml`) or its id. `branch` (default: the repo's `baseBranch`).
 *   `issue` (default true): a failing run opens one issue, closed once the workflow is green again. `agent`
 *   (default true): that issue is a high-priority `q:task` for a worker to fix; false: a `q:human` issue.
 * @typedef {{ cap: number, wallClockMinutes: number, maxTurns: number, maxAttempts: number }} PhaseCaps
 * @typedef {PhaseCaps & { maxReworks: number }} TaskCaps
 *   `maxReworks`: how many times the PR graph sends one PR back to a worker (red CI, a conflict, changes
 *   requested) before it goes to `q:human`. Each rework gets a fresh `maxAttempts`.
 * @typedef {{
 *   host: string,
 *   tickSeconds: number,
 *   stepTimeoutSeconds: number,
 *   fullReadEvery: number,
 *   repos: Repo[],
 *   phases: {
 *     task: TaskCaps, dispatch: PhaseCaps & { maxRounds: number, deferHours: number, maxDefers: number },
 *     rescue: PhaseCaps, decide: PhaseCaps,
 *   },
 *   decide: DecideConfig,
 *   mergeQueueMinutes: number,
 *   mergeStallMinutes: number,
 *   watchEveryMinutes: number,
 *   merge: MergePolicy,
 *   priorityLabels: string[],
 *   release: { enabled: boolean, time: string, readEveryMinutes: number },
 *   reaper: { everyMinutes: number, staleMinutes: number, orphanDays: number },
 *   stall: import('./stall.mjs').StallConfig,
 *   intake: { adopt: boolean, ignoreLabels: string[] },
 *   starts: import('./host.mjs').StartLimits,
 *   devices: DeviceLimits,
 *   rescue: RescueConfig,
 *   paths: { home: string, db: string, heartbeat: string, queues: string, snapshots: string, logs: string },
 *   logs: { keepPerIssue: number, daemonMaxBytes: number },
 *   graft: { command: string, app: string | null, botLogin: string | null },
 *   worker: { command: string, args: string[], graftApp: string | null, fetch: boolean, env: Record<string, string> },
 *   update: { auto: boolean, checkMinutes: number },
 *   gc: GcConfig,
 *   costFlagUsd: number,
 *   telemetry: import('@oakgreencc/graft/forest').Telemetry,
 * }} Config
 *   `telemetry`: forest.json's shared `telemetry` section, not the `cambium` one.
 *   `fullReadEvery`: a repo whose probe shows no change reuses its last snapshot, but at most `fullReadEvery - 1`
 *   ticks running: every `fullReadEvery`th tick reads it in full regardless (read.mjs `read`). 1: always read.
 *   `mergeStallMinutes`: an agent PR whose auto-merge has been armed this long, with green checks, while GitHub
 *   still reports it BLOCKED (a rule cambium cannot see holds it) goes to `q:human` with GitHub's state. 0: off.
 *   `watchEveryMinutes`: how often each repo's `watch` workflows are read (watch.mjs).
 *   `stall`: the stalled-queue fallback (stall.mjs): every `everyMinutes` (0: off) it unparks a
 *   `wait:blocked` issue whose blockers all closed `graceMinutes` ago and a `wait:deferred` one `overdueMinutes` past
 *   its `deferUntil`, reports blocked-by loops (a chain into `q:human` counts once parked `graceMinutes`), and warns
 *   when nothing has merged for `starvedHours` while only parked issues are queued.
 *   `intake.adopt`: an open issue in no queue that cambium has never touched (no state comment, no agent PR naming
 *   it) is labelled `q:intake`, so an issue filed without the label is triaged instead of ignored (adopt.mjs).
 *   `intake.ignoreLabels`: issues with any of these labels are left alone (tracking or parent issues, say).
 *   `costFlagUsd`: an issue whose task-phase spend (cost.mjs) is over this many US dollars with no merged PR is
 *   flagged in the heartbeat, and canopy's Inbox, as a session candidate. 0 turns the flag off.
 * @typedef {{ perHost: number | null, perJob: number | null, minFreeDiskGb: number | null }} DeviceLimits
 *   Booted simulators and emulators, together. `perHost`: the most on this machine, a person's included (theirs count
 *   but are never shut down). `perJob`: the most one job may hold. `minFreeDiskGb`: under this much free disk, starts
 *   are held and jobs' devices are shut down (disk-guard.mjs). Each is off while null; cambium ships no number.
 * @typedef {{
 *   everyMinutes: number, staleHours: number, graceMinutes: number, cooldownHours: number, maxRescues: number,
 *   causeRepo: string | null,
 * }} RescueConfig
 *   The rescue graph (graphs/rescue.mjs, on while `phases.rescue.cap > 0`): every
 *   `everyMinutes` it looks for stuck items. A label that breaks the queue rules counts after `graceMinutes`; an
 *   item left waiting counts after `staleHours`. An item rescued in the last `cooldownHours` is left alone, and one
 *   rescued `maxRescues` times in a week goes to `q:human` without another diagnosis. `causeRepo`: a repo (owner/name)
 *   root-cause tickets may also be filed in, e.g. the one that holds cambium itself; the item's own repo always can.
 * @typedef {{ everyMinutes: number, graceMinutes: number, staleDays: number, minFreeDiskGb: number }} GcConfig
 *   Worktree garbage collection (gc.mjs): the daemon sweeps every `everyMinutes` (0: only `cambium gc`). A
 *   worktree touched within `graceMinutes` is left alone; one idle `staleDays` with work GitHub lacks is
 *   archived under `<home>/gc/`, then removed. Under `minFreeDiskGb` GB (10^9 bytes) of free disk a sweep starts at once,
 *   whatever `everyMinutes`, and deletes rebuildable output first (0: off).
 */

/** @type {readonly MergePolicy[]} */
const MERGE_POLICIES = Object.freeze(['none', 'green'])

/** @param {string} [home] its state and logs, `~/.oakgreen/cambium` when not given @returns {Config} */
export function defaults(home) {
  const { traces: _t, briefs: _b, ...paths } = cambiumLayout(home ? { paths: { home } } : null)
  return {
    host: hostname(),
    tickSeconds: 30,
    stepTimeoutSeconds: 20,
    fullReadEvery: 4,
    repos: [],
    phases: {
      task: { cap: 2, wallClockMinutes: 60, maxTurns: 200, maxAttempts: 3, maxReworks: 3 },
      dispatch: {
        cap: 0,
        wallClockMinutes: 15,
        maxTurns: 50,
        maxAttempts: 3,
        maxRounds: 3,
        deferHours: 6,
        maxDefers: 8,
      },
      rescue: { cap: 0, wallClockMinutes: 20, maxTurns: 80, maxAttempts: 1 },
      decide: { cap: 1, wallClockMinutes: 20, maxTurns: 80, maxAttempts: 3 },
    },
    decide: { channel: null, answerers: {}, idleHours: 24 },
    mergeQueueMinutes: 120,
    mergeStallMinutes: 20,
    watchEveryMinutes: 5,
    merge: 'none',
    priorityLabels: ['priority:critical', 'priority:high', 'priority:medium', 'priority:low'],
    release: { enabled: false, time: '06:00', readEveryMinutes: 5 },
    reaper: { everyMinutes: 60, staleMinutes: 30, orphanDays: 3 },
    stall: { everyMinutes: 15, starvedHours: 6, graceMinutes: 60, overdueMinutes: 60 },
    intake: { adopt: true, ignoreLabels: [] },
    starts: { perTick: 2, minFreeDiskGb: 10, minFreeMemoryPercent: 10, maxSwapPercent: 50, maxLoadPerCpu: 2 },
    devices: { perHost: null, perJob: null, minFreeDiskGb: null },
    rescue: { everyMinutes: 60, staleHours: 12, graceMinutes: 30, cooldownHours: 24, maxRescues: 2, causeRepo: null },
    paths,
    logs: { keepPerIssue: 20, daemonMaxBytes: 10 * 1024 * 1024 },
    graft: { command: 'graft', app: null, botLogin: null },
    worker: { command: 'claude', args: [], graftApp: null, fetch: true, env: {} },
    update: { auto: false, checkMinutes: 360 },
    gc: { everyMinutes: 60, graceMinutes: 60, staleDays: 14, minFreeDiskGb: 20 },
    costFlagUsd: 10,
    telemetry: NO_TELEMETRY,
  }
}

/** @param {string} p */
const untilde = (p) => untildeAt(p, homeOf())

/** @param {any} base @param {any} over @returns {any} */
function merge(base, over) {
  if (over === undefined) return base
  if (Array.isArray(base) || Array.isArray(over) || typeof base !== 'object' || base === null) return over
  const out = { ...base }
  for (const [k, v] of Object.entries(over ?? {})) out[k] = merge(base[k], v)
  return out
}

/** The phase caps a repo may override. */
const REPO_PHASE_KEYS = Object.freeze(['wallClockMinutes', 'maxTurns'])

/** A project's `phases` overrides, checked. @param {string} slug @param {any} raw */
function checkPhases(slug, raw) {
  if (raw === undefined) return
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error(`config: repo ${slug} phases must be an object`)
  for (const [phase, caps] of Object.entries(raw)) {
    if (!PHASES.includes(/** @type {'task'} */ (phase)))
      throw new Error(`config: repo ${slug} phases.${phase}: the phases are task, dispatch, rescue and decide`)
    for (const [k, v] of Object.entries(caps ?? {})) {
      if (!REPO_PHASE_KEYS.includes(k))
        throw new Error(`config: repo ${slug} phases.${phase}.${k}: a repo may set ${REPO_PHASE_KEYS.join(', ')}`)
      if (!(typeof v === 'number' && v > 0))
        throw new Error(`config: repo ${slug} phases.${phase}.${k} must be a number above 0, got ${JSON.stringify(v)}`)
    }
  }
}

/** The `devices` limits, checked: a misspelt one would silently limit nothing. @param {any} raw */
function checkDevices(raw) {
  for (const [k, v] of Object.entries(raw)) {
    if (!['perHost', 'perJob', 'minFreeDiskGb'].includes(k))
      throw new Error(`config: devices.${k}: the settings are perHost, perJob and minFreeDiskGb`)
    if (v === null) continue
    if (k === 'minFreeDiskGb' ? !(typeof v === 'number' && v > 0) : !(Number.isInteger(v) && Number(v) >= 1))
      throw new Error(
        `config: devices.${k} must be ${k === 'minFreeDiskGb' ? 'a number above 0' : 'a whole number, at least 1'}, or null for no limit; got ${JSON.stringify(v)}`,
      )
  }
}

/** @param {string} slug @param {any} raw @param {string} baseBranch @returns {Watch[]} */
function repoWatch(slug, raw, baseBranch) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`config: repo ${slug} watch must be a list of { workflow, branch }`)
  return raw.map((w, i) => {
    const workflow = typeof w === 'string' ? w : w?.workflow
    if (typeof workflow !== 'string' || !workflow)
      throw new Error(`config: repo ${slug} watch[${i}] needs "workflow" (a file name like ci.yml, or its id)`)
    const branch = (typeof w === 'object' && w.branch) || baseBranch
    if (typeof branch !== 'string') throw new Error(`config: repo ${slug} watch[${i}].branch must be a branch name`)
    const issue = typeof w === 'object' && w.issue !== undefined ? w.issue : true
    if (typeof issue !== 'boolean') throw new Error(`config: repo ${slug} watch[${i}].issue must be true or false`)
    const agent = typeof w === 'object' && w.agent !== undefined ? w.agent : true
    if (typeof agent !== 'boolean') throw new Error(`config: repo ${slug} watch[${i}].agent must be true or false`)
    return { workflow, branch, issue, agent }
  })
}

/** The phases a project may override caps for. */
const PHASES = /** @type {const} */ (['task', 'dispatch', 'rescue', 'decide'])

/**
 * A project's settings: its own values over the top-level ones. `r` is the raw project (absent: the top-level
 * settings alone). `config.decide` must already be checked.
 * @param {Config} config @param {any} [r] @returns {Settings}
 */
function settings(config, r = {}) {
  const over = r.phases ?? {}
  return {
    merge: r.merge ?? config.merge,
    phases: /** @type {RepoCaps} */ (
      Object.fromEntries(
        PHASES.map((p) => {
          const { wallClockMinutes, maxTurns } = { ...config.phases[p], ...over[p] }
          return [p, { wallClockMinutes, maxTurns }]
        }),
      )
    ),
    decide:
      r.decide === undefined ? config.decide : decideConfig(`repo ${r.slug} decide`, merge2(config.decide, r.decide)),
    graftApp: r.app ?? config.graft.app,
    workerApp: r.app ?? config.worker.graftApp,
    botLogin: r.botLogin ?? config.graft.botLogin,
  }
}

/** The configured repo `slug`, resolved; undefined when the config has none. @param {Config} config @param {string} slug */
export const projectOf = (config, slug) => config.repos.find((r) => r.slug === slug)

/**
 * The settings that apply to `slug`: its project's, else (a repo the config does not list, say a worker left from
 * one removed) the top-level ones. @param {Config} config @param {string} slug @returns {Settings}
 */
export function settingsOf(config, slug) {
  const repo = projectOf(config, slug)
  if (!repo) return settings(config)
  const { merge, phases, decide, graftApp, workerApp, botLogin } = repo
  return { merge, phases, decide, graftApp, workerApp, botLogin }
}

/** What a project's `cambium` subsection may set. */
export const PROJECT_CAMBIUM_KEYS = Object.freeze([
  'merge',
  'requiredCheck',
  'watch',
  'release',
  'phases',
  'decide',
  'botLogin',
])

/**
 * cambium's repos from forest.json's `projects` map: every project with a `path` or a `cambium` subsection, as the
 * `repos` entries {@link resolveConfig} reads.
 * @param {import('@oakgreencc/graft/forest').Project[]} projects the ones forest.json lists for cambium @returns {any[]}
 */
export function reposOf(projects) {
  return projects
    .filter((p) => p.path || p.section)
    .map((p) => {
      for (const k of Object.keys(p.section ?? {}))
        if (!PROJECT_CAMBIUM_KEYS.includes(k))
          throw new Error(
            `projects["${p.slug}"].cambium.${k}: a project's cambium subsection sets ${PROJECT_CAMBIUM_KEYS.join(', ')}`,
          )
      if (!p.path) throw new Error(`projects["${p.slug}"] needs "path" (a local clone) for cambium`)
      return {
        slug: p.slug,
        path: p.path,
        ...(p.baseBranch ? { baseBranch: p.baseBranch } : {}),
        ...(p.app ? { app: p.app } : {}),
        ...p.section,
      }
    })
}

/**
 * @param {any} raw the `cambium` section, with `repos` derived from the projects map ({@link reposOf})
 * @returns {Config}
 */
export function resolveConfig(raw = {}) {
  raw = withoutEngine(raw)
  const { traces: _t, briefs: _b, ...paths } = cambiumLayout(raw)
  /** @type {Config} */
  const config = merge(defaults(paths.home), raw)
  config.paths = paths
  if (!/^\d{2}:\d{2}$/.test(config.release.time)) throw new Error(`config: release.time must be HH:MM`)
  // Removed: the stall fallback (stall.*) replaced the daily re-triage. An old file's key is ignored.
  delete (/** @type {any} */ (config).retriage)
  for (const k of /** @type {const} */ (['everyMinutes', 'starvedHours', 'graceMinutes', 'overdueMinutes']))
    if (!(typeof config.stall[k] === 'number' && config.stall[k] >= 0))
      throw new Error(`config: stall.${k} must be a number, at least 0, got ${JSON.stringify(config.stall[k])}`)
  if (typeof config.intake.adopt !== 'boolean') throw new Error(`config: intake.adopt must be true or false`)
  if (!Array.isArray(config.intake.ignoreLabels) || config.intake.ignoreLabels.some((l) => typeof l !== 'string'))
    throw new Error(`config: intake.ignoreLabels must be a list of label names`)
  if (!(Number.isInteger(config.starts.perTick) && config.starts.perTick >= 1))
    throw new Error(
      `config: starts.perTick must be a whole number, at least 1, got ${JSON.stringify(config.starts.perTick)}`,
    )
  for (const k of /** @type {const} */ (['minFreeDiskGb', 'minFreeMemoryPercent', 'maxSwapPercent', 'maxLoadPerCpu']))
    if (!(typeof config.starts[k] === 'number' && config.starts[k] >= 0))
      throw new Error(`config: starts.${k} must be a number, at least 0, got ${JSON.stringify(config.starts[k])}`)
  if (config.starts.minFreeMemoryPercent >= 100)
    throw new Error(
      `config: starts.minFreeMemoryPercent must be below 100, got ${config.starts.minFreeMemoryPercent}: nothing would ever start`,
    )
  checkDevices(config.devices)
  config.decide = decideConfig('decide', config.decide)
  if (!MERGE_POLICIES.includes(config.merge))
    throw new Error(`config: merge must be "none" or "green", got ${JSON.stringify(config.merge)}`)
  config.repos = (config.repos ?? []).map((r) => {
    if (!r?.slug || !/^[^/\s]+\/[^/\s]+$/.test(r.slug))
      throw new Error(`config: repo slug must be owner/name, got ${r?.slug}`)
    if (!r.path) throw new Error(`config: repo ${r.slug} needs "path" (a local clone)`)
    const baseBranch = r.baseBranch ?? 'main'
    const requiredCheck = r.requiredCheck === undefined ? 'ci' : r.requiredCheck
    if (requiredCheck !== null && (typeof requiredCheck !== 'string' || !requiredCheck))
      throw new Error(`config: repo ${r.slug} requiredCheck must be a check name or null`)
    /** @type {RepoRelease} */
    const release = {
      enabled: config.release.enabled,
      time: config.release.time,
      readEveryMinutes: config.release.readEveryMinutes,
      from: baseBranch,
      to: 'main',
      check: requiredCheck,
      ...r.release,
      signal: releaseSignal(r.slug, r.release?.signal),
    }
    if (!/^\d{2}:\d{2}$/.test(release.time)) throw new Error(`config: repo ${r.slug} release.time must be HH:MM`)
    if (!(typeof release.readEveryMinutes === 'number' && release.readEveryMinutes >= 0))
      throw new Error(
        `config: repo ${r.slug} release.readEveryMinutes must be a number, at least 0, got ${JSON.stringify(release.readEveryMinutes)}`,
      )
    if (release.check !== null && (typeof release.check !== 'string' || !release.check))
      throw new Error(`config: repo ${r.slug} release.check must be a check name or null`)
    if (r.merge !== undefined && !MERGE_POLICIES.includes(r.merge))
      throw new Error(`config: repo ${r.slug} merge must be "none" or "green", got ${JSON.stringify(r.merge)}`)
    checkPhases(r.slug, r.phases)
    const watch = repoWatch(r.slug, r.watch, baseBranch)
    for (const k of /** @type {const} */ (['app', 'botLogin']))
      if (!(r[k] == null || (typeof r[k] === 'string' && r[k])))
        throw new Error(`config: repo ${r.slug} ${k} must be a string or null`)
    return {
      slug: r.slug,
      path: untilde(r.path),
      baseBranch,
      release,
      requiredCheck,
      watch,
      ...settings(config, r),
    }
  })
  for (const k of /** @type {const} */ (['mergeStallMinutes', 'watchEveryMinutes']))
    if (!(typeof config[k] === 'number' && config[k] >= 0))
      throw new Error(`config: ${k} must be a number, at least 0, got ${JSON.stringify(config[k])}`)
  if (!(Number.isInteger(config.fullReadEvery) && config.fullReadEvery >= 1))
    throw new Error(
      `config: fullReadEvery must be a whole number of ticks, at least 1, got ${JSON.stringify(config.fullReadEvery)}`,
    )
  const wenv = config.worker.env
  if (
    !wenv ||
    typeof wenv !== 'object' ||
    Array.isArray(wenv) ||
    Object.values(wenv).some((v) => typeof v !== 'string')
  )
    throw new Error('config: worker.env must be an object of string values')
  if (typeof config.update.auto !== 'boolean') throw new Error('config: update.auto must be true or false')
  if (!(Number(config.update.checkMinutes) >= 5)) throw new Error('config: update.checkMinutes must be at least 5')
  for (const k of /** @type {const} */ (['everyMinutes', 'graceMinutes', 'staleDays', 'minFreeDiskGb']))
    if (!(typeof config.gc[k] === 'number' && config.gc[k] >= 0))
      throw new Error(`config: gc.${k} must be a number, at least 0`)
  for (const k of /** @type {const} */ (['everyMinutes', 'staleHours', 'graceMinutes', 'cooldownHours', 'maxRescues']))
    if (!(typeof config.rescue[k] === 'number' && config.rescue[k] >= 0))
      throw new Error(`config: rescue.${k} must be a number, at least 0`)
  const causeRepo = config.rescue.causeRepo
  if (causeRepo !== null && (typeof causeRepo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(causeRepo)))
    throw new Error(`config: rescue.causeRepo must be owner/name or null, got ${JSON.stringify(causeRepo)}`)
  if (!(typeof config.costFlagUsd === 'number' && config.costFlagUsd >= 0))
    throw new Error(`config: costFlagUsd must be a number, at least 0, got ${JSON.stringify(config.costFlagUsd)}`)
  return config
}

/**
 * The retired `engine` setting: the task graph is the only engine now. `"graph"` (what a forest.json from before
 * still says) is ignored; anything else is an error, since that config asked for an engine that is gone.
 * @param {any} raw
 */
function withoutEngine(raw) {
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, 'engine')) return raw
  const { engine, ...rest } = raw
  if (engine !== 'graph')
    throw new Error(
      `config: engine ${JSON.stringify(engine)} was removed; the task graph is the only engine. Delete "engine" from the cambium section`,
    )
  return rest
}

/** A repo's `decide` over the top-level one: `answerers` merge per channel. @param {any} base @param {any} over */
const merge2 = (base, over) => ({
  ...base,
  ...over,
  answerers: { ...(base?.answerers ?? {}), ...(over?.answerers ?? {}) },
})

/** The channels the hosted decide driver runs on (decide-driver.mjs `CHANNELS`). */
const DECIDE_CHANNELS = ['github', 'discord']
/** A Discord username (new style, lowercase) or a user id (snowflake). */
const DISCORD_NAME = /^(\d{17,20}|[a-z0-9_.]{2,32})$/i

/**
 * A checked `decide` block. @param {string} where @param {any} raw @returns {DecideConfig}
 */
function decideConfig(where, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`config: ${where} must be an object`)
  const { channel = null, answerers = {}, idleHours = 24 } = raw
  if (channel !== null && !DECIDE_CHANNELS.includes(channel))
    throw new Error(
      `config: ${where}.channel must be ${DECIDE_CHANNELS.map((c) => `"${c}"`).join(', ')} or null, got ${JSON.stringify(channel)}`,
    )
  if (!answerers || typeof answerers !== 'object' || Array.isArray(answerers))
    throw new Error(`config: ${where}.answerers must be an object of channel → logins`)
  for (const [ch, logins] of Object.entries(answerers))
    if (!Array.isArray(logins) || logins.some((l) => typeof l !== 'string' || !l))
      throw new Error(`config: ${where}.answerers.${ch} must be a list of logins`)
  for (const name of answerers.discord ?? [])
    if (!DISCORD_NAME.test(name))
      throw new Error(
        `config: ${where}.answerers.discord: ${JSON.stringify(name)} is not a Discord username (2-32 of a-z 0-9 _ .) or user id`,
      )
  if (channel && !answerers[channel]?.length)
    throw new Error(`config: ${where}.answerers.${channel} needs at least one login: nobody else may answer`)
  if (!(typeof idleHours === 'number' && idleHours > 0))
    throw new Error(`config: ${where}.idleHours must be a number above 0, got ${JSON.stringify(idleHours)}`)
  return { channel, answerers, idleHours }
}

/**
 * `repos[].release.signal`: `"merged"` (also when absent) or `{ "workflow": "<file or id>" }`; anything else throws.
 * @param {string} slug @param {unknown} raw @returns {PromotionSignal}
 */
function releaseSignal(slug, raw) {
  if (raw === undefined || raw === 'merged') return 'merged'
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const { workflow, ...rest } = /** @type {Record<string, unknown>} */ (raw)
    if (typeof workflow === 'string' && workflow && !Object.keys(rest).length) return { workflow }
  }
  throw new Error(
    `config: repo ${slug} release.signal must be "merged" or { "workflow": "<file>.yml" }, got ${JSON.stringify(raw)}`,
  )
}

/**
 * What the daemon bakes in at start: the host its leases name, the db/log/heartbeat paths it opened, and graft's
 * App identity in its children's env.
 */
export const RESTART_KEYS = Object.freeze(['host', 'paths', 'logs', 'graft'])

/**
 * A re-read config applied to the running one in place, since every collaborator holds that object. Keys in
 * {@link RESTART_KEYS} are never applied; they are reported so the daemon can say a restart is needed.
 *
 * @param {Config} live @param {Config} next
 * @returns {{ applied: string[], restart: string[] }}
 */
export function applyReload(live, next) {
  if (!next.repos.length) throw new Error('no repos')
  /** @type {Record<string, unknown>} */
  const target = live
  /** @type {Record<string, unknown>} */
  const source = next
  /** @type {string[]} */
  const applied = []
  /** @type {string[]} */
  const restart = []
  for (const k of new Set([...Object.keys(target), ...Object.keys(source)])) {
    if (JSON.stringify(target[k]) === JSON.stringify(source[k])) continue
    if (RESTART_KEYS.includes(k)) restart.push(k)
    else {
      target[k] = source[k]
      applied.push(k)
    }
  }
  return { applied, restart }
}

/**
 * forest.json's `cambium` section, with its repos from the `projects` map, resolved; `path` is the file read
 * (`--config`, then `$OAKGREEN_FOREST_CONFIG_PATH`, then `~/.oakgreen/forest.json`). No file: the defaults. Throws
 * when the file does not parse, when the section or a project is invalid, and when the machine is not migrated (run
 * `oakgreen config migrate`).
 * @param {string | undefined} flag `--config` @param {Record<string, string | undefined>} [env]
 * @returns {{ path: string, config: Config }}
 */
export function loadConfig(flag, env = process.env) {
  const loaded = loadForest('cambium', { config: flag, env })
  if (loaded.error) throw loaded.error
  try {
    const config = resolveConfig({ ...loaded.section, repos: reposOf(loaded.projects) })
    return { path: loaded.path, config: { ...config, telemetry: loaded.telemetry } }
  } catch (err) {
    throw new Error(`${loaded.path}: ${/** @type {Error} */ (err).message}`)
  }
}
