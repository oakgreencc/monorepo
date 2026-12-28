// @ts-check
/**
 * The process seams: a {@link Spawner} that starts a `claude -p` worker in its
 * own worktree (the target repo's convention, see convention.mjs) and process
 * group, behind the prepare step, with its output in rotated log files on this
 * host, and {@link Procs} to probe and kill by pid.
 */
import { spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeCodeEnv, NO_TELEMETRY } from '@oakgreencc/graft/forest'
import { settingsOf } from './config.mjs'
import { runCleanup } from './cleanup.mjs'
import { readConvention, topicOf } from './convention.mjs'
import { exec as defaultExec } from './github.mjs'
import { alive, childrenOf, descendants, psTable, realWorktreeSys, sigkill } from './processes.mjs'
import { lockHolds, lockOf, real } from './worktree-lock.mjs'

/**
 * @typedef {import('./convention.mjs').Convention} Convention
 * @typedef {{
 *   repo: import('./config.mjs').Repo, convention: Convention, issue: number, attempt: number, branch: string,
 *   phase: string, maxTurns: number, buildPrompt: (agentsMd: string | null) => string, foreground?: boolean,
 *   readOnly?: boolean, env?: Record<string, string>,
 * }} StartSpec
 *   `readOnly`: a disposable checkout for a worker that only reads (triage): detached at the base branch, no
 *   install, hydrate or prepare, no Edit/Write; `branch` only names its directory (see {@link topicOf}).
 *   `env`: added to the worker's environment after Claude Code's telemetry and `config.worker.env` (the step's
 *   `TRACEPARENT`).
 * @typedef {{
 *   pid: number, worktree: string, stdout: string, stderr: string, prompt: string, exited: Promise<number | null>,
 *   reused: string | null,
 * }} Started `reused`: why the previous attempt's worktree was kept, when it was
 * @typedef {{ removed: boolean, reason: string | null, archive?: string }} Teardown
 * @typedef {{ clean: boolean, reason: string | null, failed: boolean, merged: number | null }} Held
 *   `clean`: `graft status` says GitHub holds all of it. `failed`: it could not say. `merged`: the branch's merged
 *   PR, when all GitHub lacks is uncommitted paths and the branch has no open PR.
 * @typedef {{ repo: import('./config.mjs').Repo, worktree: string, branch: string, issue?: number | null }} Checkout
 *   `issue`: the one its branch names, for the cleanup commands.
 * @typedef {{
 *   convention(repo: import('./config.mjs').Repo): Convention,
 *   start(spec: StartSpec): Promise<Started>,
 *   end(w: Checkout & { readOnly: boolean, run: string }): Promise<Teardown>,
 *   cleanup(w: Checkout & { save?: () => Promise<string>, dryRun?: boolean }): Promise<Teardown>,
 *   trim(w: Checkout & { dryRun?: boolean }): Promise<string[]>,
 *   busy(worktree: string): boolean,
 *   ending(slug: string, issue: number): boolean,
 *   held(w: Checkout): Promise<Held>,
 *   tail(path: string, lines?: number): string,
 *   readLog(path: string): string,
 * }} Spawner
 *   `end`: a worker is over: stop what it left running, run the repo's `cleanup.workerEnd`, then remove its worktree
 *   if GitHub holds all of it. `run` is its stdout path. Takes as long as those commands do: the tick does not wait.
 *   `cleanup`: remove a worktree the caller found {@link Held} `clean`, or whose content `save` archives first (it
 *   returns where; when it throws, the worktree stays). `dryRun`: only say whether it could go.
 *   `trim`: delete the repo's `cleanup.rebuildable` output, resolving to what went (`dryRun`: would go).
 *   `busy`: one of these is under way there. `ending`: a task worker's `end` is under way for the issue, so its
 *   next attempt has to wait.
 * @typedef {{ alive(pid: number): boolean, terminate(pid: number): void, kill(pid: number): void }} Procs
 *   `terminate`: the graceful first step (see {@link stopOverdue}); `kill`: SIGKILL, the whole tree.
 * @typedef {import('./processes.mjs').WorktreeSys} WorktreeSys
 */

/** The workers' tools. Labels and the issue body are cambium's, and approvals and answers a person's: those are denied. */
export const WORKER_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash']
export const WORKER_DENIED = [
  'Bash(graft issue label:*)',
  'Bash(graft issue edit:*)',
  'Bash(graft pr approve:*)',
  'Bash(cambium answer:*)',
  'Bash(gh:*)',
]

/** A read-only worker's tools: it reads code and issues; cambium makes every write on its verdict. */
export const READONLY_TOOLS = ['Read', 'Glob', 'Grep', 'Bash']
export const READONLY_DENIED = [
  ...WORKER_DENIED,
  'Edit',
  'Write',
  'NotebookEdit',
  'Bash(graft publish:*)',
  'Bash(graft merge:*)',
  'Bash(graft pr:*)',
  'Bash(graft issue create:*)',
  'Bash(graft issue comment:*)',
  'Bash(graft issue close:*)',
  'Bash(graft issue assign:*)',
  'Bash(git commit:*)',
  'Bash(git push:*)',
]

/** @param {import('./config.mjs').Config} config @param {number} maxTurns @param {{ readOnly?: boolean }} [opts] */
export const workerArgs = (config, maxTurns, { readOnly = false } = {}) => [
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  // Thinking is redacted in stream-json without this; summaries become `claude.turn` spans (tracing.mjs).
  '--thinking-display',
  'summarized',
  '--max-turns',
  String(maxTurns),
  '--allowedTools',
  (readOnly ? READONLY_TOOLS : WORKER_TOOLS).join(','),
  '--disallowedTools',
  (readOnly ? READONLY_DENIED : WORKER_DENIED).join(','),
  ...config.worker.args,
]

/** The last line `graft status` prints when the worktree holds nothing GitHub lacks. */
export const GRAFT_CLEAN = 'nothing local that GitHub does not have'

const PREPARE_MAIN = join(dirname(fileURLToPath(import.meta.url)), 'prepare.mjs')

/** `owner/name` → a directory name. @param {string} slug */
export const slugDir = (slug) => slug.replace('/', '__')

/**
 * Keep the newest `keep` runs in a log directory. A run is every file sharing
 * the `a<attempt>-<stamp>` prefix; stamps sort lexically by time.
 *
 * @param {string} dir @param {number} keep
 */
export function rotateLogs(dir, keep) {
  if (!existsSync(dir)) return []
  const files = readdirSync(dir)
  const runOf = (/** @type {string} */ f) => f.split('.')[0]
  const stampOf = (/** @type {string} */ run) => run.slice(run.indexOf('-') + 1)
  const runs = [...new Set(files.map(runOf))].sort((a, b) => stampOf(b).localeCompare(stampOf(a)))
  const dropped = runs.slice(keep)
  for (const f of files) if (dropped.includes(runOf(f))) rmSync(join(dir, f), { force: true })
  return dropped
}

/** The last lines of a log file, or '' when it cannot be read. @param {string} path @param {number} [lines] */
export function tailFile(path, lines = 30) {
  try {
    const size = statSync(path).size
    const buf = Buffer.alloc(Math.min(size, 16 * 1024))
    const fd = openSync(path, 'r')
    try {
      const n = readSync(fd, buf, 0, buf.length, size - buf.length)
      return buf.subarray(0, n).toString('utf8').split('\n').filter(Boolean).slice(-lines).join('\n')
    } finally {
      closeSync(fd)
    }
  } catch {
    return ''
  }
}

/** A whole log file, or '' when it cannot be read. @param {string} path */
export function readLogFile(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** A merged or open PR in `graft status`'s report. */
const GRAFT_PR = /^PR #(\d+) \((.+) → .+\): (\w+)/
const GRAFT_UNCOMMITTED = /^local only \(not on GitHub\): \d+ uncommitted paths?$/

/**
 * The branch's merged PR, from `graft status`'s report, when all GitHub lacks is uncommitted paths and the branch
 * has no other PR still open. @param {string[]} lines @param {string} branch
 */
function mergedPull(lines, branch) {
  if (!GRAFT_UNCOMMITTED.test(lines.at(-1) ?? '')) return null
  const pulls = lines.map((l) => GRAFT_PR.exec(l)).filter((m) => m?.[2] === branch)
  if (pulls.some((m) => m?.[3] === 'open')) return null
  const merged = pulls.find((m) => m?.[3] === 'merged')
  return merged ? Number(merged[1]) : null
}

/** How often a worktree is looked at again for processes that started while others were being stopped. */
const STOP_ROUNDS = 3

/**
 * @param {{ config: import('./config.mjs').Config, exec?: import('./github.mjs').Exec,
 *   spawnFn?: typeof spawn, stamp?: () => string, sys?: WorktreeSys, procs?: Pick<Procs, 'alive'>,
 *   log?: import('./tick-ctx.mjs').Deps['log'], live?: () => string[], protect?: () => number[],
 *   cleanupLimitMs?: number, configPath?: string }} opts
 *   `configPath`: the forest.json in use, for the workers' `cambium device`; `live`: the worktrees of tracked workers; `protect`: pids never to signal (the daemon, for `cambium gc`)
 * @returns {Spawner}
 */
export function processSpawner({
  config,
  exec = defaultExec,
  spawnFn = spawn,
  stamp = () => new Date().toISOString().replace(/[:.]/g, '-'),
  sys = realWorktreeSys,
  procs = realProcs,
  log = () => {},
  live = () => [],
  protect = () => [],
  cleanupLimitMs,
  configPath,
}) {
  const git = (/** @type {string} */ repoPath, /** @type {string[]} */ args) => exec('git', ['-C', repoPath, ...args])
  const graftEnv = (/** @type {string} */ slug) => {
    const app = settingsOf(config, slug).graftApp
    return { ...process.env, ...(app ? { GRAFT_APP: app } : {}) }
  }
  const trash = join(config.paths.home, 'trash')
  // A previous daemon's erase may have died with it (a reboot): finish the job.
  if (existsSync(trash)) for (const d of readdirSync(trash)) sys.erase(join(trash, d))

  /** @typedef {{ worktree: string, task: { slug: string, issue: number } | null, done: Promise<unknown> }} Job */
  /** What `end`, `cleanup` and `trim` have under way. @type {Set<Job>} */
  const jobs = new Set()
  /** Worktrees a worker is being started in. @type {Set<string>} */
  const starting = new Set()

  /**
   * Run `fn` as the one thing happening to a worktree: {@link Spawner.start} waits for it.
   * @template T @param {string} worktree @param {Job['task']} task @param {() => Promise<T>} fn @returns {Promise<T>}
   */
  function job(worktree, task, fn) {
    const done = fn()
    /** @type {Job} */
    const j = { worktree: real(worktree), task, done }
    jobs.add(j)
    const over = () => jobs.delete(j)
    done.then(over, over)
    return done
  }

  /**
   * Why nothing may be stopped, cleaned or removed in a worktree now, or null: a live worker's, or locked (a Claude
   * Code session's lock counts while that session is alive). @param {string} worktree
   */
  async function guarded(worktree) {
    const at = real(worktree)
    if (starting.has(at) || live().some((w) => real(w) === at)) return 'a cambium worker holds it'
    const lock = lockOf(worktree)
    return (await lockHolds({ procs, exec }, lock)) ? `locked: ${lock || 'no reason given'}` : null
  }

  /**
   * Stop what finished workers left running: `run`'s processes, and orphans in the worktree (processes.mjs
   * `classify`). @param {string} worktree @param {string | null} run
   * @returns {Promise<string | null>} who is still in there, as a reason to keep it
   */
  async function clear(worktree, run) {
    for (let round = 0; ; round++) {
      const { leftovers, others } = await sys.occupants(worktree, run, protect())
      const left = round < STOP_ROUNDS ? others : [...others, ...leftovers]
      if (!leftovers.length || round === STOP_ROUNDS) return left.length ? `in use by pid ${left.join(', ')}` : null
      log('info', `stopping leftover processes of ${worktree}: pid ${leftovers.join(', ')}`)
      await sys.stop(leftovers)
    }
  }

  /** The repo's cleanup lists; none when its package.json does not read. @param {import('./config.mjs').Repo} repo */
  function cleanupOf(repo) {
    try {
      return readConvention(repo.path).cleanup
    } catch (err) {
      log('warn', `no cleanup commands: ${/** @type {Error} */ (err)?.message ?? err}`, { repo: repo.slug })
      return { workerEnd: [], beforeRemove: [], rebuildable: [] }
    }
  }

  /**
   * @param {import('./cleanup.mjs').Moment} moment @param {string[]} commands @param {Checkout} w
   */
  const runCommands = (moment, commands, { repo, worktree, branch, issue = null }) =>
    runCleanup(commands, { moment, worktree, repo: repo.slug, issue, branch, log, limitMs: cleanupLimitMs })

  /**
   * Take a worktree away without waiting for its bytes to go: stop its nx daemon (left running, it answers the
   * next client from a tree that no longer exists, until `nx reset`), move it into `<home>/trash` (one rename),
   * prune git's record of it, and erase the trash in the background. A Pods-sized tree took `git worktree remove`
   * past the 120 s step timeout. A rename that fails (another volume) falls back to removing it in place.
   *
   * @param {import('./config.mjs').Repo} repo @param {string} worktree
   */
  async function discard(repo, worktree) {
    sys.stopNxDaemon(worktree)
    // Only a lock that no longer holds gets here; git neither removes nor prunes a locked worktree.
    if (lockOf(worktree) !== null) await git(repo.path, ['worktree', 'unlock', worktree])
    const to = join(trash, `${basename(worktree)}-${stamp()}`)
    try {
      mkdirSync(trash, { recursive: true })
      renameSync(worktree, to)
    } catch {
      if (existsSync(join(worktree, '.git'))) await git(repo.path, ['worktree', 'remove', '--force', worktree])
      else rmSync(worktree, { recursive: true, force: true })
      await git(repo.path, ['worktree', 'prune']).catch(() => {})
      return
    }
    await git(repo.path, ['worktree', 'prune']).catch(() => {})
    sys.erase(to)
  }

  /**
   * Fast-forward the central checkout to the just-fetched base, so the convention
   * and hydrate sources a worker gets are current. Only when that checkout sits on
   * the base branch with no tracked changes; `--ff-only` refuses rather than discards.
   *
   * @param {import('./config.mjs').Repo} repo @returns {Promise<boolean>} whether it moved
   */
  async function syncCentral(repo) {
    const head = (await git(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim()
    if (head !== repo.baseBranch) return false
    if ((await git(repo.path, ['status', '--porcelain', '--untracked-files=no'])).trim()) return false
    const before = (await git(repo.path, ['rev-parse', 'HEAD'])).trim()
    await git(repo.path, ['merge', '--ff-only', '--quiet', `origin/${repo.baseBranch}`]).catch(() => {})
    return (await git(repo.path, ['rev-parse', 'HEAD'])).trim() !== before
  }

  /**
   * Whether GitHub holds everything in a worktree, per `graft status`. An empty `branch` (a detached HEAD)
   * is left out of the call.
   *
   * @param {Checkout} w
   * @returns {Promise<Held>}
   */
  async function held({ repo, worktree, branch }) {
    let out
    try {
      out = await exec(
        config.graft.command,
        ['status', ...(branch ? [branch] : []), '-C', worktree, '--repo', repo.slug],
        {
          cwd: worktree,
          env: graftEnv(repo.slug),
        },
      )
    } catch (err) {
      const reason = `graft status failed: ${/** @type {Error} */ (err)?.message ?? err}`
      return { clean: false, reason, failed: true, merged: null }
    }
    const lines = out.trim().split('\n')
    const verdict = lines.at(-1) ?? ''
    if (verdict === GRAFT_CLEAN) return { clean: true, reason: null, failed: false, merged: null }
    if (!verdict) return { clean: false, reason: 'graft status printed nothing', failed: true, merged: null }
    return { clean: false, reason: verdict, failed: false, merged: mergedPull(lines, branch) }
  }

  /**
   * Remove a worktree and its local branch, or keep it and say why. The order: nobody holds it, leftover processes
   * are stopped, nobody else works in it, the repo's `cleanup.beforeRemove` runs, `save` archives, and only then it
   * goes. The caller has established that GitHub holds all of it, or passes `save`.
   *
   * @param {Checkout & { save?: () => Promise<string>, dryRun?: boolean, replace?: boolean }} w
   *   `replace`: {@link Spawner.start} makes the same worktree again, inside the tick: without the commands, which
   *   run when that one goes
   * @returns {Promise<Teardown>}
   */
  async function remove({ save, dryRun = false, replace = false, ...w }) {
    const { repo, worktree, branch } = w
    const keep = (/** @type {string} */ reason) => ({ removed: false, reason })
    try {
      const hold = replace ? null : await guarded(worktree)
      if (hold) return keep(hold)
      if (dryRun) {
        const { others } = await sys.occupants(worktree, null, protect())
        return others.length ? keep(`in use by pid ${others.join(', ')}`) : { removed: true, reason: null }
      }
      const inUse = await clear(worktree, null)
      if (inUse) return keep(inUse)
      const commands = replace ? [] : cleanupOf(repo).beforeRemove
      if (commands.length) {
        await runCommands('before-remove', commands, w)
        // They may have taken minutes: look again.
        const now = (await guarded(worktree)) ?? (await clear(worktree, null))
        if (now) return keep(now)
      }
    } catch (err) {
      return keep(`could not check who uses it: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
    let archive
    try {
      archive = await save?.()
    } catch (err) {
      return keep(`could not archive it: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
    const head = (await git(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim()
    await discard(repo, worktree)
    if (head && head === branch) await git(repo.path, ['branch', '-D', branch]).catch(() => {})
    return { removed: true, reason: null, ...(archive ? { archive } : {}) }
  }

  /**
   * Remove a finished worker's worktree only once {@link held} says GitHub holds everything in it.
   * @param {Checkout & { replace?: boolean }} w @returns {Promise<Teardown>}
   */
  async function teardown(w) {
    if (!existsSync(w.worktree)) {
      await git(w.repo.path, ['worktree', 'prune']).catch(() => {})
      return { removed: true, reason: null }
    }
    const h = await held(w)
    return h.clean ? remove(w) : { removed: false, reason: h.reason }
  }

  /**
   * A read-only checkout holds nothing of value: it is removed outright, never checked with `graft status`.
   * @param {import('./config.mjs').Repo} repo @param {string} worktree @returns {Promise<Teardown>}
   */
  async function dispose(repo, worktree) {
    if (existsSync(worktree)) await discard(repo, worktree)
    else await git(repo.path, ['worktree', 'prune']).catch(() => {})
    return { removed: true, reason: null }
  }

  /** @type {Spawner['end']} */
  async function end({ readOnly, run, ...w }) {
    const { repo, worktree } = w
    const hold = await guarded(worktree)
    if (hold) return { removed: false, reason: hold }
    try {
      // Its nx daemon serves this worktree alone, so it goes too, unless somebody else works here.
      if (!(await clear(worktree, run))) sys.stopNxDaemon(worktree)
    } catch (err) {
      log('warn', `could not stop leftover processes of ${worktree}: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
    if (readOnly) return dispose(repo, worktree)
    if (existsSync(worktree)) await runCommands('worker-end', cleanupOf(repo).workerEnd, w)
    return teardown(w)
  }

  /** @type {Spawner['trim']} */
  async function trim({ repo, worktree, dryRun = false }) {
    const { rebuildable } = cleanupOf(repo)
    if (!rebuildable.length || (await guarded(worktree))) return []
    if ((await sys.occupants(worktree, null, protect())).others.length) return []
    // `-X`: only what git ignores. Tracked files and untracked ones it does not ignore stay, whatever the paths say.
    const clean = ['--literal-pathspecs', 'clean', dryRun ? '-ndX' : '-fdX', '--', ...rebuildable]
    const out = await git(worktree, clean).catch((err) => {
      log('warn', `could not delete all rebuildable output of ${worktree}: ${err?.message ?? err}`, { repo: repo.slug })
      return ''
    })
    return out
      .split('\n')
      .map((l) => /^(?:Removing|Would remove) (.+)$/.exec(l)?.[1])
      .filter((p) => p !== undefined)
  }

  /** @type {Spawner} */
  const spawner = {
    convention: (repo) => readConvention(repo.path),
    async start({
      repo,
      convention,
      issue,
      attempt,
      branch,
      phase,
      maxTurns,
      buildPrompt,
      foreground = false,
      readOnly = false,
      env: extraEnv = {},
    }) {
      const worktree = join(convention.root, topicOf(branch))
      if (config.worker.fetch) {
        await git(repo.path, ['fetch', 'origin', repo.baseBranch])
        if (await syncCentral(repo)) {
          try {
            convention = readConvention(repo.path)
          } catch {
            // The updated package.json does not parse: keep the convention this tick read.
          }
        }
      }
      /** @type {string | null} */
      let reused = null
      const lock = lockOf(worktree)
      const locked = existsSync(worktree) && (await lockHolds({ procs, exec }, lock))
      if (locked && readOnly) throw new Error(`${worktree} is locked: ${lock || 'no reason given'}`)
      if (locked) reused = `locked: ${lock || 'no reason given'}`
      else if (readOnly) await dispose(repo, worktree)
      // The same topic every attempt: a leftover is removed if GitHub holds it all, else continued in.
      else if (existsSync(join(worktree, '.git'))) {
        const left = await teardown({ repo, worktree, branch, issue, replace: true })
        if (!left.removed) reused = left.reason
      } else rmSync(worktree, { recursive: true, force: true })
      if (!reused) {
        mkdirSync(dirname(worktree), { recursive: true })
        const at = `origin/${repo.baseBranch}`
        await git(
          repo.path,
          readOnly
            ? ['worktree', 'add', '--detach', worktree, at]
            : ['worktree', 'add', '--no-track', '-B', branch, worktree, at],
        )
      }
      const agentsPath = join(worktree, 'AGENTS.md')
      const agentsMd = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : null

      const logDir = join(config.paths.logs, slugDir(repo.slug), `issue-${issue}`)
      mkdirSync(logDir, { recursive: true })
      const base = join(logDir, `a${attempt}-${stamp()}`)
      const files = { prompt: `${base}.prompt.md`, stdout: `${base}.out.log`, stderr: `${base}.err.log` }
      writeFileSync(files.prompt, buildPrompt(agentsMd))
      rotateLogs(logDir, config.logs.keepPerIssue)

      const fds = [openSync(files.prompt, 'r'), openSync(files.stdout, 'a'), openSync(files.stderr, 'a')]
      const env = {
        ...process.env,
        CAMBIUM_REPO: repo.slug,
        CAMBIUM_ISSUE: String(issue),
        CAMBIUM_PHASE: phase,
        ...(readOnly ? {} : { CAMBIUM_BRANCH: branch }),
        CAMBIUM_PREPARE: JSON.stringify(
          readOnly
            ? { worktree, source: repo.path, install: null, hydrate: { dirs: [], files: [] }, prepare: [] }
            : {
                worktree,
                source: repo.path,
                install: convention.install,
                hydrate: convention.hydrate,
                prepare: convention.prepare,
              },
        ),
        ...(repo.workerApp ? { GRAFT_APP: repo.workerApp } : {}),
        // Claude Code's own spans (forest.json's telemetry.claudeCode), config.worker.env over them, then this
        // start's (TRACEPARENT).
        ...claudeCodeEnv(config.telemetry ?? NO_TELEMETRY),
        ...config.worker.env,
        ...extraEnv,
        // Marks every process this run starts, so `end` finds the ones that outlive it (processes.mjs).
        CAMBIUM_RUN: files.stdout,
        ...(configPath ? { CAMBIUM_CONFIG: configPath } : {}),
      }
      // A triage worker has no branch, even when cambium itself runs inside a worker's environment.
      if (readOnly) delete env.CAMBIUM_BRANCH
      /** @type {import('node:child_process').ChildProcess} */
      let child
      try {
        child = spawnFn(
          process.execPath,
          [PREPARE_MAIN, '--', config.worker.command, ...workerArgs(config, maxTurns, { readOnly })],
          { cwd: worktree, detached: !foreground, stdio: [fds[0], fds[1], fds[2]], env },
        )
      } finally {
        for (const fd of fds) closeSync(fd)
      }
      const exited = new Promise((res) => {
        child.on('exit', (code) => res(code))
        child.on('error', () => res(null))
      })
      if (!child.pid) throw new Error(`could not start the worker (${process.execPath} ${PREPARE_MAIN})`)
      if (!foreground) child.unref()
      return { pid: child.pid, worktree, ...files, exited, reused }
    },
    end: (w) => job(w.worktree, w.readOnly || !w.issue ? null : { slug: w.repo.slug, issue: w.issue }, () => end(w)),
    cleanup: (w) => job(w.worktree, null, () => remove(w)),
    trim: (w) => job(w.worktree, null, () => trim(w)),
    busy: (worktree) => [...jobs].some((j) => j.worktree === real(worktree)),
    ending: (slug, issue) => [...jobs].some((j) => j.task?.slug === slug && j.task.issue === issue),
    held,
    tail: tailFile,
    readLog: readLogFile,
  }
  return {
    ...spawner,
    // Alone in its worktree: after whatever is still under way there, and with everything else kept out meanwhile.
    async start(spec) {
      const at = real(join(spec.convention.root, topicOf(spec.branch)))
      const under = () => [...jobs].filter((j) => j.worktree === at).map((j) => j.done)
      while (under().length) await Promise.allSettled(under())
      starting.add(at)
      try {
        return await spawner.start(spec)
      } finally {
        starting.delete(at)
      }
    },
  }
}

/** How long a terminated worker gets to end its spans and exit before SIGKILL. */
export const KILL_GRACE_MS = 30 * 1000
const MIN_MS = 60 * 1000

/**
 * The wall-clock cap, gracefully. Over the cap, {@link Procs.terminate}: the worker's tool processes (a test
 * run) die at once, so the tool span ends, and Claude Code gets SIGTERM, on which it ends its interaction span
 * and flushes its exporter (a bare SIGKILL left `claude_code.*` spans orphaned under a root that never came).
 * Still alive {@link KILL_GRACE_MS} past the cap, and at least one call later: SIGKILL, the whole tree.
 * Time spent waiting for a device slot (`waitedMs`) does not count towards the cap.
 *
 * @param {{ procs: Procs, store: { markKilled(repo: string, issue: number, reason: string): void },
 *   log: (level: any, msg: string, at?: any) => void }} deps
 * @param {{ repo: string, issue: number, pid: number, startedAt: number, killedReason: string | null, waitedMs?: number }} w
 * @param {number} wallClockMinutes @param {number} now
 * @returns {'running' | 'stopping' | 'gone'} `gone`: run the exit check now
 */
export function stopOverdue({ procs, store, log }, w, wallClockMinutes, now) {
  if (!procs.alive(w.pid)) return 'gone'
  const at = { repo: w.repo, issue: w.issue }
  const deadline = w.startedAt + wallClockMinutes * MIN_MS + (w.waitedMs ?? 0)
  if (!w.killedReason) {
    if (now <= deadline) return 'running'
    const reason = `killed: over the ${wallClockMinutes} min wall-clock cap`
    procs.terminate(w.pid)
    store.markKilled(w.repo, w.issue, reason)
    w.killedReason = reason
    log('warn', `${reason} (pid ${w.pid}; SIGTERM, SIGKILL in ${KILL_GRACE_MS / 1000} s)`, at)
    return procs.alive(w.pid) ? 'stopping' : 'gone'
  }
  if (now <= deadline + KILL_GRACE_MS) return 'stopping'
  procs.kill(w.pid)
  log('warn', `pid ${w.pid} outlived SIGTERM; SIGKILL`, at)
  return 'gone'
}

/** @type {Procs} */
export const realProcs = {
  alive,
  kill(pid) {
    // The process group is not enough: Claude Code runs each Bash command in a group of its own, so a test
    // run the worker started outlives the group kill and loads the next attempt. Snapshot the tree first
    // (killed children reparent to launchd and drop out of it), then kill it and the group.
    const tree = descendants(pid, psTable())
    // A detached worker leads its own process group: the negative pid takes its children with it.
    if (!sigkill(-pid)) sigkill(pid)
    for (const p of tree) sigkill(p)
  },
  terminate(pid) {
    // `pid` is the prepare step; its child is `claude`, which it exits with. Everything below `claude` (Bash
    // tools, a test run) is SIGKILLed now, `claude` gets SIGTERM. Signalling `pid` itself would orphan `claude`.
    const table = psTable()
    const direct = childrenOf(pid, table)
    const keep = new Set(direct)
    for (const p of descendants(pid, table)) if (!keep.has(p)) sigkill(p)
    if (direct.length) for (const p of direct) sigkill(p, 'SIGTERM')
    else sigkill(pid, 'SIGTERM')
  },
}
