// @ts-check
/**
 * The verbs. `main(argv, io)` returns an exit code; every side effect beyond
 * the config, the store and the heartbeat file goes through `io`, so tests
 * drive it with fakes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { issueRefs } from './blockers.mjs'
import { loadConfig } from './config.mjs'
import { deviceCmd } from './device-cli.mjs'
import { collectGarbage, describe, diskLow } from './gc.mjs'
import { acquireLock, readHeartbeat, realDeps, runDaemon } from './daemon.mjs'
import { describeDevices } from './device-slots.mjs'
import { plist, plistPath } from './launchd.mjs'
import { openStore } from './store.mjs'
import { REPO_GRAPHS, runIssue } from './graph-engine.mjs'
import { advanceDecision, describePosition, load as loadDecision } from './decide-session.mjs'
import { takeReading } from './host.mjs'
import { graftGitHub } from './github.mjs'
import { holdOf, meaningOf } from './approval.mjs'
import { renderAnswerMarker, replyContextOf } from './human-reply.mjs'
import { WHY } from './labels.mjs'
import { heartbeatFresh } from './snapshot-file.mjs'
import { withTelemetryEnv } from '@oakgreencc/graft/forest'
import { createTelemetry } from './tracing.mjs'
import { defaultExec, realUpdater, runUpdate, VERSION } from './update.mjs'

export { VERSION }

export const HELP = `cambium ${VERSION} — the scheduler daemon

  cambium start [--once]                foreground daemon: one tick every tickSeconds
  cambium status [--json]               last heartbeat, mode, workers, worktrees kept
  cambium pause                         read + heartbeat only: no transitions, no starts
  cambium resume                        back to running
  cambium drain                         reconcile and watch, start no new workers
  cambium run <task|pr|dispatch> --issue <n> [--repo <owner/name>] [--follow]
                                        advance the issue in the foreground to the first wait that is not
                                        ready; --follow keeps polling until the graph ends. task: a q:task
                                        issue runs its worker in the foreground.
                                        dispatch: triage a q:intake issue with a foreground triage worker
  cambium run release-prepare [--repo <owner/name>]
                                        open or refresh the promotion PR now (the day's run)
  cambium run release-promote [--repo <owner/name>] [--issue <pr>]
                                        merge each approved q:promote promotion PR (or only <pr>)
  cambium run rescue [--repo <owner/name>] [--issue <n>]
                                        list the stuck issues and PRs (changes nothing); with
                                        --issue, rescue that one now with a foreground rescue worker
  cambium decide show <owner/repo#n> [--json] [--lens <product|technical>]
                                        where the issue's decision stands, and the output its next node takes
  cambium decide advance <owner/repo#n> --output <file|-> [--as <login>] [--lens <product|technical>]
                                        check the session's output for the current node against its schema,
                                        follow the edge, write the cambium:decide marker, print the next node
  cambium answer <owner/repo#n> [--as <login>] (<text> | --body <text> | --body-file <file|->)
                                        record a person's reply to a q:human ask from a session: posts it with a
                                        cambium:answer marker, so the next tick sends the issue back to triage.
                                        On a PR waiting for approval (needs:approval): yes approves the head the
                                        issue asks about, anything else sends it back to a worker as the reason
  cambium gc [--dry-run] [--repo <owner/name>]
                                        remove worktrees GitHub holds all of; archive (to ~/.oakgreen/cambium/gc) then
                                        remove finished ones (issue closed, PR merged, only untracked files left)
                                        and stale ones; on low disk, delete rebuildable output first; skip live
                                        workers and live Claude Code sessions
  cambium device claim (<simulator UDID | emulator serial | AVD name> | --prefix <text>) [--wait <seconds>]
                                        for a worker: take a slot before booting a simulator or emulator. Waits
                                        its turn; exit 75: no slot yet, ask again; exit 3: the job is at its limit
  cambium device release <name>         shut the device down and give its slot back
  cambium device list                   the job's slots and devices, and why cambium shut one down
  cambium install [--dry-run]           write the launchd agent (KeepAlive); --dry-run prints it
  cambium update [--check] [--version <v>]
                                        install the latest (or <v>) from npm into this global install, then
                                        restart the launchd agent onto it; --check only reports

Common: --config <file>: forest.json, whose "cambium" section is the config and whose "projects" map holds
the repos (default $OAKGREEN_FOREST_CONFIG_PATH, then ~/.oakgreen/forest.json)`

/** @param {string[]} argv @param {string} name */
const flag = (argv, name) => {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}
/** @param {string[]} argv @param {string} name */
const has = (argv, name) => argv.includes(name)

/**
 * Run `fn` with `deps.telemetry` set (from the OTEL_* vars in `io.env` over forest.json's `telemetry` section; a
 * no-op without an endpoint, unless the deps already carry one), shutting it down afterwards so queued spans are exported before
 * the process exits.
 *
 * @template T
 * @param {import('./tick-ctx.mjs').Deps} deps @param {IO} io @param {import('./config.mjs').Config} config
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withTelemetry(deps, io, config, fn) {
  const own = !deps.telemetry
  if (own) deps.telemetry = await createTelemetry({ env: withTelemetryEnv(io.env, config.telemetry) })
  try {
    return await fn()
  } finally {
    if (own) await deps.telemetry?.shutdown().catch(() => {})
  }
}

/**
 * @typedef {{
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 *   env: NodeJS.ProcessEnv,
 *   deps?: (config: import('./config.mjs').Config) => import('./tick-ctx.mjs').Deps,
 *   signal?: AbortSignal,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   updater?: import('./update.mjs').Updater,
 *   exec?: import('./update.mjs').Exec,
 *   uid?: number,
 *   stdin?: () => Promise<string>,
 *   devices?: import('./devices.mjs').DeviceSys,
 * }} IO
 */

/** @param {string[]} argv @param {IO} io @returns {Promise<number>} */
export async function main(argv, io) {
  const [verb, ...rest] = argv
  if (!verb || verb === 'help' || verb === '--help' || verb === '-h') {
    io.out(HELP)
    return verb ? 0 : 1
  }
  if (verb === 'version' || verb === '--version') {
    io.out(VERSION)
    return 0
  }
  if (verb === 'update') {
    try {
      const r = await runUpdate(
        { check: has(rest, '--check'), version: flag(rest, '--version') },
        {
          updater: io.updater ?? realUpdater(),
          exec: io.exec ?? defaultExec,
          uid: io.uid ?? process.getuid?.() ?? 0,
          out: io.out,
        },
      )
      return r.ok ? 0 : fail(io, /** @type {string} */ (r.error))
    } catch (err) {
      return fail(io, `update: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
  }
  // A worker's `cambium device` must reach the daemon that started it, whatever config that one was given.
  const cfgFlag = flag(rest, '--config') ?? (verb === 'device' ? io.env.CAMBIUM_CONFIG : undefined)
  let config
  let cfgPath = ''
  try {
    ;({ path: cfgPath, config } = loadConfig(cfgFlag, io.env))
  } catch (err) {
    return fail(io, /** @type {Error} */ (err).message)
  }
  const depsFor = io.deps ?? ((c) => realDeps(c, { echo: io.out, configPath: resolve(cfgPath) }))

  switch (verb) {
    case 'start': {
      if (!config.repos.length)
        return fail(
          io,
          `no repos in ${cfgPath}: add one to its "projects" map ({ "owner/name": { "path": "<clone>" } }); see the README`,
        )
      const deps = depsFor(config)
      acquireLock(deps.store, deps.procs, deps.pid ?? process.pid)
      await withTelemetry(deps, io, config, () =>
        runDaemon(deps, {
          signal: io.signal,
          once: has(rest, '--once'),
          reload: () => loadConfig(cfgFlag, io.env).config,
          env: io.env,
        }),
      )
      return 0
    }
    case 'status':
      return status(config, io, has(rest, '--json'))
    case 'pause':
    case 'resume':
    case 'drain': {
      const store = openStore(config.paths.db)
      store.setMode(verb === 'pause' ? 'paused' : verb === 'drain' ? 'draining' : 'running')
      io.out(`mode: ${store.mode()}`)
      store.close()
      return 0
    }
    case 'run':
      return runOne(config, rest, io, depsFor)
    case 'gc':
      return gc(config, rest, io, depsFor)
    case 'decide':
      return decideCmd(config, rest, io)
    case 'answer':
      return answerCmd(config, rest, io)
    case 'device':
      return deviceCmd(config, rest, io)
    case 'install':
      return install(cfgPath, config, io, has(rest, '--dry-run'))
  }
  return fail(io, `unknown verb "${verb}"\n\n${HELP}`)
}

/**
 * @param {import('./config.mjs').Config} config @param {string[]} argv @param {IO} io
 * @param {(c: import('./config.mjs').Config) => import('./tick-ctx.mjs').Deps} depsFor
 */
async function gc(config, argv, io, depsFor) {
  const repo = flag(argv, '--repo')
  if (repo && !config.repos.some((r) => r.slug === repo)) return fail(io, `no repo ${repo} in the config`)
  const deps = depsFor(config)
  const dryRun = has(argv, '--dry-run')
  try {
    const lowDisk = diskLow(config, await takeReading(deps))
    const out = await collectGarbage({ ...deps, now: deps.clock.now }, { dryRun, repo, lowDisk })
    for (const o of out) io.out(describe(o))
    if (!out.length) io.out('no worktrees')
    else if (dryRun) io.out('(dry run: nothing changed)')
    return 0
  } finally {
    deps.store.close?.()
  }
}

/** All of stdin. */
async function readStdin() {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  return text
}

/**
 * `decide show|advance <owner/repo#n>`: the terminal driver of the decide graph (decide-session.mjs). The repo need
 * not be in the config; a bare `<n>` (or `#<n>`) names an issue of the only configured repo.
 * @param {import('./config.mjs').Config} config @param {string[]} argv @param {IO} io
 */
async function decideCmd(config, argv, io) {
  const [sub, ref] = argv
  const usage =
    'usage: cambium decide show <owner/repo#n> [--json]\n       cambium decide advance <owner/repo#n> --output <file|-> [--as <login>]'
  const m = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(ref ?? '')
  if ((sub !== 'show' && sub !== 'advance') || !m) return fail(io, usage)
  const at = issueRef(config, ref)
  if (!at.ok) return fail(io, at.error)
  const { slug, number } = at
  const name = `${slug}#${number}`
  const github = io.deps ? io.deps(config).github : graftGitHub({ config })
  const holder = login(argv, io)
  const d = { github, slug, number, holder, home: config.paths.home, now: io.now, lens: flag(argv, '--lens') }
  if (sub === 'show') {
    const loaded = await loadDecision(d)
    if (!loaded.ok) return fail(io, loaded.error)
    if (has(argv, '--json'))
      io.out(JSON.stringify({ node: loaded.pos.node, marker: loaded.marker, state: loaded.pos.input }, null, 2))
    else io.out(describePosition(name, loaded.pos, loaded.marker))
    return 0
  }
  const output = flag(argv, '--output')
  let raw = null
  try {
    raw = output === undefined ? null : output === '-' ? await (io.stdin ?? readStdin)() : readFileSync(output, 'utf8')
  } catch (err) {
    return fail(io, `--output ${output}: ${/** @type {Error} */ (err).message}`)
  }
  const r = await advanceDecision(d, raw)
  if (!r.ok) {
    if (!r.issues) return fail(io, r.error)
    io.err(`cambium: refused: this is not a valid ${r.node} output; the checkpoint is unchanged`)
    for (const i of r.issues) io.err(`  - ${i}`)
    return 1
  }
  if (r.path.length) io.out(`ran ${r.path.join(' → ')}`)
  io.out(describePosition(name, { node: r.marker.node, input: r.marker.input }, r.marker))
  return 0
}

/**
 * `<owner/repo#n>`, or a bare `<n>` / `#<n>` of the only configured repo. The repo need not be in the config.
 * @param {import('./config.mjs').Config} config @param {string | undefined} ref
 * @returns {{ ok: true, slug: string, number: number } | { ok: false, error: string }}
 */
function issueRef(config, ref) {
  const m = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(ref ?? '')
  if (!m) return { ok: false, error: `not an issue: ${ref ?? '(none)'} (want <owner/repo>#<n>)` }
  const slug = m[1] ?? (config.repos.length === 1 ? config.repos[0].slug : undefined)
  if (!slug) return { ok: false, error: `name the repo: <owner/repo>#${m[2]}` }
  return { ok: true, slug, number: Number(m[2]) }
}

/** The person a session acts for: `--as`, else $GITHUB_USER, else $USER. @param {string[]} argv @param {IO} io */
const login = (argv, io) => flag(argv, '--as') ?? io.env.GITHUB_USER ?? io.env.USER ?? 'someone'

/** The flags `answer` takes a value for; every other argument after the ref is the reply's text. */
const ANSWER_FLAGS = new Set(['--as', '--body', '--body-file', '--config'])

/**
 * `answer <owner/repo#n> [--as <login>] (<text> | --body <text> | --body-file <file|->)`: a person answers a
 * `q:human` ask from a session. The reply is posted through graft (so as the App) with an answer marker naming
 * the person, which `humanReplies` counts whoever posts it; the next tick's `wake` (or `replied`, for a parked
 * issue) sends the issue back to triage with the reply quoted. The person runs it themselves (`! cambium answer …`
 * in Claude Code), so the answer is visibly theirs. Refused when the issue waits on no reply.
 *
 * On `why:approve`, only a PR held for a person (approval.mjs) takes an answer: a plain yes is recorded as their
 * approval of the head the issue asked about (`graft pr approve`), anything else is posted and sends the PR back to a
 * worker. Any other `why:approve` is a merge GitHub itself must clear, and is refused.
 * @param {import('./config.mjs').Config} config @param {string[]} argv @param {IO} io
 */
async function answerCmd(config, argv, io) {
  const usage = 'usage: cambium answer <owner/repo#n> [--as <login>] (<text> | --body <text> | --body-file <file|->)'
  const [ref, ...rest] = argv
  if (!ref || ref.startsWith('-')) return fail(io, usage)
  const at = issueRef(config, ref)
  if (!at.ok) return fail(io, at.error)
  const { slug, number } = at
  const name = `${slug}#${number}`
  const words = rest.filter((a, i) => !a.startsWith('--') && !ANSWER_FLAGS.has(rest[i - 1] ?? ''))
  const file = flag(rest, '--body-file')
  let text
  try {
    text =
      flag(rest, '--body') ??
      (file === '-' ? await (io.stdin ?? readStdin)() : file ? readFileSync(file, 'utf8') : words.join(' '))
  } catch (err) {
    return fail(io, `${file}: ${/** @type {Error} */ (err).message}`)
  }
  text = text.trim()
  if (!text) return fail(io, `say what the answer is\n${usage}`)
  const answerer = login(rest, io)
  const github = io.deps ? io.deps(config).github : graftGitHub({ config })
  const issue = (await github.readIssues(slug, [number])).get(number)
  if (!issue) return fail(io, `${name}: no such issue`)
  const m = issue.stateComment?.marker
  const hold = issue.state === 'OPEN' ? holdOf(m) : null
  if (hold) {
    const meaning = meaningOf(text)
    if (meaning === 'unclear')
      return fail(io, `is that a yes? Say only "yes" to approve PR #${hold.pr}, or only what to change`)
    if (meaning === 'approve') {
      if (hold.kind === 'draft' || !hold.sha)
        return fail(io, `PR #${hold.pr} is a draft: mark it ready for review on GitHub, or say what is left to do`)
      try {
        await github.approvePull(slug, hold.pr, { login: answerer, head: hold.sha })
      } catch (err) {
        return fail(io, `not approved: ${/** @type {Error} */ (err).message}`)
      }
      io.out(
        `${name}: @${answerer} approved PR #${hold.pr} at ${hold.sha.slice(0, 7)}; cambium merges it once CI is green`,
      )
      return 0
    }
  } else if (issue.labels.includes(WHY.approve))
    return fail(
      io,
      `${name} is why:approve for a merge GitHub itself must clear, which no answer does: approve, merge or change the PR on GitHub`,
    )
  if (issue.state !== 'OPEN' || !replyContextOf(m))
    return fail(
      io,
      `${name} is not waiting on a reply (${m ? `at ${m.graph} · ${m.node}, ${m.status}` : 'no cambium state'}); nothing to answer`,
    )
  const marker = renderAnswerMarker({
    graph: /** @type {import('./marker.mjs').Marker} */ (m).graph,
    decideAt: null,
    answerer,
  })
  const body = `${marker}\n${text}\n\n_— @${answerer}, answered in a session (\`cambium answer\`)_`
  await github.comment(slug, number, body)
  io.out(`${name}: answer from @${answerer} posted; the next tick sends it back to ${hold ? 'a worker' : 'triage'}`)
  return 0
}

/** @param {IO} io @param {string} msg */
function fail(io, msg) {
  io.err(`cambium: ${msg}`)
  return 1
}

/** The mode, without creating the db or its directory when absent. @param {string} path */
function readMode(path) {
  if (!existsSync(path)) return 'running'
  const store = openStore(path)
  try {
    return store.mode()
  } finally {
    store.close()
  }
}

/** @param {import('./config.mjs').Config} config @param {IO} io @param {boolean} json */
function status(config, io, json) {
  const hb = readHeartbeat(config.paths.heartbeat)
  const mode = readMode(config.paths.db)
  const now = (io.now ?? Date.now)()
  const age = hb ? Math.round((now - Date.parse(hb.tick?.finishedAt)) / 1000) : Number.NaN
  const stale = !heartbeatFresh(hb, now)
  if (json) {
    io.out(JSON.stringify({ mode, heartbeat: hb }, null, 2))
    return stale ? 1 : 0
  }
  io.out(`mode: ${mode}`)
  if (!hb) {
    io.out(`no heartbeat at ${config.paths.heartbeat} (daemon never ticked)`)
    return 1
  }
  io.out(
    `last tick #${hb.tick.n} ${age}s ago on ${hb.host} (pid ${hb.pid})${stale ? ' — STALE: daemon not ticking' : ''}`,
  )
  const c = hb.counts
  io.out(
    `queues: intake ${c.intake} · task ${c.task} · human ${c.human} · blocked ${c.blocked ?? 0} · promote ${c.promote} · running ${c.running} · in review ${c.review}`,
  )
  for (const r of hb.repos ?? [])
    for (const b of r.blocked ?? []) io.out(`  ${r.slug}#${b.number} blocked by ${issueRefs(b.blockers)}`)
  io.out(`workers: ${c.workers}/${hb.caps.task}`)
  for (const h of hb.starts?.held ?? []) io.out(`  no worker starts: ${h.message}`)
  for (const w of hb.workers)
    io.out(
      `  ${w.repo}#${w.issue} ${w.phase} attempt ${w.attempt} pid ${w.pid}${w.alive ? '' : ' (gone)'} ` +
        `${Math.round(w.elapsedMs / 60000)}/${Math.round(w.wallClockMs / 60000)} min · ${w.logs.stdout}`,
    )
  for (const line of describeDevices(hb.devices)) io.out(line)
  if (hb.gc?.kept.length) {
    io.out(`worktrees kept by the gc sweep of ${hb.gc.at} (sizes are upper bounds: worktrees share files):`)
    for (const k of hb.gc.kept)
      io.out(
        `  ${k.bytes === null ? 'size unknown' : `≤ ${(k.bytes / 1e9).toFixed(1)} GB`} ${k.worktree} (${k.reason})`,
      )
  }
  for (const s of hb.steps.filter((s) => !s.ok)) io.out(`  step ${s.name} failed: ${s.error}`)
  return stale ? 1 : 0
}

/**
 * `run <graph> --issue N [--follow]`: the graph runtime in the foreground (graph-engine.mjs `runIssue`), with the
 * daemon's claim and transitions, so the daemon sees the same state afterwards.
 *
 * @param {import('./config.mjs').Config} config @param {string[]} argv @param {IO} io
 * @param {(config: import('./config.mjs').Config) => import('./tick-ctx.mjs').Deps} depsFor
 */
async function runOne(config, argv, io, depsFor) {
  const issueFlag = flag(argv, '--issue')
  const n = Number(issueFlag)
  const graph = argv[0]
  const optional = REPO_GRAPHS.has(graph) && issueFlag === undefined
  if (!graph || graph.startsWith('-') || (!optional && (!Number.isInteger(n) || n <= 0)))
    return fail(
      io,
      'usage: cambium run <graph> --issue <n> [--repo <owner/name>] [--follow]\n' +
        '       cambium run <release-prepare|release-promote> [--repo <owner/name>] [--issue <pr>]\n' +
        '       cambium run rescue [--repo <owner/name>] [--issue <n>]',
    )
  const follow = has(argv, '--follow')
  const slug = flag(argv, '--repo') ?? (config.repos.length === 1 ? config.repos[0].slug : undefined)
  if (!slug || !config.repos.some((r) => r.slug === slug))
    return fail(
      io,
      `--repo must name one of the configured repos: ${config.repos.map((r) => r.slug).join(', ') || '(none)'}`,
    )
  const deps = depsFor(config)
  const r = await withTelemetry(deps, io, config, () =>
    runIssue(deps, {
      graph,
      slug,
      number: optional ? undefined : n,
      follow,
      out: io.out,
      sleep: io.sleep,
      signal: io.signal,
    }),
  )
  return r.ok ? 0 : fail(io, /** @type {string} */ (r.error))
}

/**
 * @param {string} cfgPath @param {import('./config.mjs').Config} config @param {IO} io @param {boolean} dryRun
 */
function install(cfgPath, config, io, dryRun) {
  const home = io.env.HOME ?? homedir()
  const text = plist({
    node: process.execPath,
    bin: resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cambium.mjs'),
    configPath: cfgPath,
    logsDir: config.paths.logs,
    home,
    path: io.env.PATH ?? '/usr/bin:/bin',
  })
  const target = plistPath(home)
  if (dryRun) {
    io.out(`# would write ${target}\n${text}`)
    return 0
  }
  if (!config.repos.length) return fail(io, `no repos in ${cfgPath}: add one to its "projects" map first (README)`)
  if (!existsSync(cfgPath)) return fail(io, `${cfgPath} does not exist`)
  mkdirSync(dirname(target), { recursive: true })
  mkdirSync(config.paths.logs, { recursive: true })
  writeFileSync(target, text)
  io.out(
    `wrote ${target}\nload it:   launchctl bootstrap gui/$(id -u) ${target}\nunload it: launchctl bootout gui/$(id -u)/${'com.oakgreencc.cambium'}`,
  )
  return 0
}
