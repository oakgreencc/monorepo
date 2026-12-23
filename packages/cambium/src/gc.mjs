// @ts-check
/**
 * Worktree garbage collection. Every worktree under a repo's convention root
 * that no live worker and no live Claude Code session holds ends one of these ways:
 *
 *   complete — `graft status` says GitHub holds all of it: removed, with its local branch;
 *   finished — its issue is closed, its PR merged, and only untracked files are left: archived, then removed;
 *   stale    — idle `gc.staleDays` with work GitHub lacks: archived under `<home>/gc/`
 *              (a bundle of the commits the base lacks, the uncommitted diff, the untracked files), then removed;
 *   kept     — anything else, with the reason; the last sweep's are in the heartbeat with their size.
 *
 * A worktree touched within `gc.graceMinutes` is left alone; one whose directory is gone is pruned.
 * A lock is respected unless it names a Claude Code session whose process is gone. An answer GitHub or graft did not
 * give keeps the worktree until the next sweep. Leftover processes are stopped only in a worktree about to go.
 *
 * With less than `gc.minFreeDiskGb` free, a sweep starts at once and first deletes the output each repo declares
 * rebuildable (convention.mjs `cleanup`) from every idle worktree.
 */
import { execFile } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { issueOfBranch } from './convention.mjs'
import { exec as defaultExec } from './github.mjs'
import { slugDir } from './workers.mjs'
import { gitDirOf, lockHolds, real } from './worktree-lock.mjs'

const MIN = 60_000
const DAY = 24 * 60 * MIN

/** While the disk stays low, how long until the next low-disk sweep. */
export const LOW_DISK_EVERY_MS = 15 * MIN

/**
 * @typedef {{ path: string, head: string | null, branch: string | null, locked: string | null, prunable: boolean }} Entry
 * @typedef {'removed' | 'archived' | 'pruned' | 'kept' | 'skipped' | 'trimmed'} Action
 *   `trimmed`: its rebuildable output was deleted; the worktree itself gets an outcome of its own.
 * @typedef {{ repo: string, worktree: string, action: Action, reason: string | null, archive?: string }} Outcome
 * @typedef {{
 *   config: import('./config.mjs').Config,
 *   store: Pick<import('./store.mjs').Store, 'workers' | 'get' | 'set'>,
 *   github: Pick<import('./github.mjs').GitHub, 'readIssues'>,
 *   spawner: Pick<import('./workers.mjs').Spawner, 'convention' | 'held' | 'cleanup' | 'trim' | 'busy'>,
 *   procs: Pick<import('./workers.mjs').Procs, 'alive'>,
 *   now: () => number,
 *   exec?: import('./github.mjs').Exec,
 *   stamp?: () => string,
 *   sizeOf?: (dir: string) => Promise<number | null>,
 * }} GcDeps
 * @typedef {{ dryRun?: boolean, repo?: string, lowDisk?: boolean }} GcOptions
 * @typedef {{
 *   at: string, lowDisk: boolean,
 *   kept: { repo: string, worktree: string, reason: string | null, bytes: number | null }[],
 * }} GcReport
 *   The last sweep, for the heartbeat. `bytes`: by `du`, so an upper bound of what removing it frees (worktrees share
 *   files); null until measured, or when it could not be.
 */

/** @type {Record<string, (e: Entry, v: string) => void>} */
const FIELDS = {
  worktree: (e, v) => {
    e.path = v
  },
  HEAD: (e, v) => {
    e.head = v
  },
  branch: (e, v) => {
    e.branch = v.replace(/^refs\/heads\//, '')
  },
  locked: (e, v) => {
    e.locked = v
  },
  prunable: (e) => {
    e.prunable = true
  },
}

/** `git worktree list --porcelain` → its entries. @param {string} out @returns {Entry[]} */
export function parseWorktrees(out) {
  return out
    .split(/\n\s*\n/)
    .filter((b) => b.trim())
    .map((block) => {
      /** @type {Entry} */
      const e = { path: '', head: null, branch: null, locked: null, prunable: false }
      for (const line of block.split('\n')) {
        const at = line.indexOf(' ')
        const [k, v] = at === -1 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)]
        FIELDS[k]?.(e, v)
      }
      return e
    })
}

/** `child` is strictly inside `root`. @param {string} root @param {string} child */
export const inside = (root, child) => {
  const rel = relative(root, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** @param {string} p */
const mtime = (p) => {
  try {
    return lstatSync(p).mtimeMs
  } catch {
    return 0
  }
}

/**
 * The last time anything in a worktree moved: its directory, its HEAD and reflog, and every path
 * `git status` reports. Not the index: any `git status` (graft's included) rewrites it.
 *
 * @param {(args: string[]) => Promise<string>} git runs in the worktree @param {string} wt
 */
export async function lastActivity(git, wt) {
  const gd = gitDirOf(wt)
  const paths = [wt, ...(gd ? ['HEAD', 'logs/HEAD'].map((f) => join(gd, f)) : [])]
  const status = await git([
    '--no-optional-locks',
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
  ]).catch(() => '')
  for (const rec of status.split('\0')) if (rec.length > 3) paths.push(join(wt, rec.slice(3)))
  return Math.max(...paths.map(mtime))
}

/**
 * Save what GitHub may lack before a stale worktree goes: `commits.bundle` (HEAD less the base),
 * `changes.patch` (`git diff --binary HEAD`), `untracked/`, and `worktree.json`.
 *
 * @param {GcDeps} deps @param {import('./config.mjs').Repo} repo @param {Entry} e
 * @param {(args: string[]) => Promise<string>} git runs in the worktree @param {string} why
 * @returns {Promise<string>} the archive directory; rejects, leaving none, when any part could not be saved
 */
export async function archive(deps, repo, e, git, why) {
  const stamp = (deps.stamp ?? (() => new Date(deps.now()).toISOString().replace(/[:.]/g, '-')))()
  const dir = join(deps.config.paths.home, 'gc', slugDir(repo.slug), `${basename(e.path)}-${stamp}`)
  mkdirSync(dir, { recursive: true })
  try {
    const base = `refs/remotes/origin/${repo.baseBranch}`
    const not = (await git(['rev-parse', '--verify', '-q', base]).catch(() => '')).trim() ? ['--not', base] : []
    const ahead = Number((await git(['rev-list', '--count', 'HEAD', ...not])).trim())
    if (ahead > 0) await git(['bundle', 'create', join(dir, 'commits.bundle'), 'HEAD', ...not])
    // Written by git itself: the bytes of a patch need not be valid UTF-8.
    const patch = join(dir, 'changes.patch')
    await git(['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', `--output=${patch}`, 'HEAD'])
    if (existsSync(patch) && !statSync(patch).size) rmSync(patch)
    const untracked = (await git(['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean)
    for (const f of untracked) {
      mkdirSync(dirname(join(dir, 'untracked', f)), { recursive: true })
      cpSync(join(e.path, f), join(dir, 'untracked', f), { recursive: true, verbatimSymlinks: true })
    }
    const info = { worktree: e.path, branch: e.branch, head: e.head, commits: ahead, reason: why, at: stamp }
    writeFileSync(join(dir, 'worktree.json'), `${JSON.stringify(info, null, 2)}\n`)
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    throw err
  }
  return dir
}

/**
 * @typedef {{
 *   repo: import('./config.mjs').Repo, e: Entry, dryRun: boolean, issue: number | null,
 *   git: (args: string[], cwd?: string) => Promise<string>,
 * }} One
 */

/** @param {number} ms */
const ago = (ms) => (ms >= DAY ? `${Math.floor(ms / DAY)}d` : `${Math.floor(ms / MIN)}m`)

/**
 * Why this worktree is not looked at, or how long it has been idle. @param {GcDeps} deps @param {One} one
 * @returns {Promise<{ skip: string } | { idle: number }>}
 */
async function look(deps, { repo, e, git }) {
  const at = real(e.path)
  if (deps.store.workers().some((w) => w.repo === repo.slug && real(w.worktree) === at))
    return { skip: 'a cambium worker holds it' }
  if (deps.spawner.busy(e.path)) return { skip: 'cambium is cleaning it up' }
  if (await lockHolds(deps, e.locked)) return { skip: `locked: ${e.locked || 'no reason given'}` }
  const idle = deps.now() - (await lastActivity((args) => git(args, e.path), e.path))
  return idle < deps.config.gc.graceMinutes * MIN ? { skip: `active ${ago(idle)} ago` } : { idle }
}

/** @param {Entry} e */
const isGone = (e) => e.prunable || !existsSync(e.path)

/** @param {GcDeps} deps @param {One} one @returns {Promise<Omit<Outcome, 'repo' | 'worktree'>>} */
async function collectOne(deps, one) {
  const { repo, e, dryRun, git, issue } = one
  if (isGone(e)) return { action: 'pruned', reason: 'its directory is gone' }
  const seen = await look(deps, one)
  if ('skip' in seen) return { action: 'skipped', reason: seen.skip }
  const wt = (/** @type {string[]} */ args) => git(args, e.path)
  const w = { repo, worktree: e.path, branch: e.branch ?? '', issue, dryRun }
  const h = await deps.spawner.held(w)
  if (h.clean) {
    const t = await deps.spawner.cleanup(w)
    return t.removed
      ? { action: 'removed', reason: 'complete: GitHub holds all of it' }
      : { action: 'kept', reason: t.reason }
  }
  if (h.failed) return { action: 'kept', reason: h.reason }
  const why =
    seen.idle >= deps.config.gc.staleDays * DAY
      ? `stale: idle ${ago(seen.idle)}; ${h.reason}`
      : await finished(deps, one, h.merged)
  if (!why) return { action: 'kept', reason: h.reason }
  const t = await deps.spawner.cleanup({ ...w, save: () => archive(deps, repo, e, wt, why) })
  if (!t.removed) return { action: 'kept', reason: t.reason }
  return { action: 'archived', reason: why, ...(t.archive ? { archive: t.archive } : {}) }
}

/**
 * Why a worktree with uncommitted paths is finished, or null: its PR merged, its issue is closed, and git reports
 * nothing but untracked files. Throws when GitHub or git does not answer, which keeps it.
 * @param {GcDeps} deps @param {One} one @param {number | null} merged
 */
async function finished(deps, { repo, e, git, issue }, merged) {
  if (merged === null || issue === null) return null
  const status = await git(['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames'], e.path)
  if (!status.split('\0').every((rec) => !rec || rec.startsWith('?? '))) return null
  const found = await deps.github.readIssues(repo.slug, [issue]).catch((err) => {
    throw new Error(`GitHub lookup of #${issue} failed: ${err?.message ?? err}`)
  })
  if (found.get(issue)?.state !== 'CLOSED') return null
  return `finished: #${issue} is closed, PR #${merged} merged; only untracked files left`
}

/**
 * Delete an idle worktree's rebuildable output. Its directory's mtime is put back: this is not activity.
 * @param {GcDeps} deps @param {One} one @returns {Promise<Omit<Outcome, 'repo' | 'worktree'> | null>}
 */
async function trimOne(deps, one) {
  const { repo, e, dryRun, issue } = one
  if (isGone(e) || 'skip' in (await look(deps, one))) return null
  const { atime, mtime } = statSync(e.path)
  const gone = await deps.spawner.trim({ repo, worktree: e.path, branch: e.branch ?? '', issue, dryRun })
  if (!dryRun) utimesSync(e.path, atime, mtime)
  if (!gone.length) return null
  return { action: 'trimmed', reason: `low disk: ${gone.join(', ')}` }
}

/**
 * One repo's worktrees under its convention root, never the checkout itself, through `each`.
 *
 * @param {GcDeps} deps @param {import('./config.mjs').Repo} repo @param {boolean} dryRun
 * @param {(deps: GcDeps, one: One) => Promise<Omit<Outcome, 'repo' | 'worktree'> | null>} each
 * @returns {Promise<Outcome[]>}
 */
async function overRepo(deps, repo, dryRun, each) {
  const run = deps.exec ?? defaultExec
  const git = (/** @type {string[]} */ args, cwd = repo.path) => run('git', ['-C', cwd, ...args])
  const convention = deps.spawner.convention(repo)
  const root = real(convention.root)
  const entries = parseWorktrees(await git(['worktree', 'list', '--porcelain'])).filter((e) => inside(root, e.path))
  /** @type {Outcome[]} */
  const out = []
  for (const e of entries) {
    const issue = e.branch ? issueOfBranch(convention.branch, e.branch) : null
    /** @type {Omit<Outcome, 'repo' | 'worktree'> | null} */
    let o
    try {
      o = await each(deps, { repo, e, dryRun, git, issue })
    } catch (err) {
      o = { action: 'kept', reason: /** @type {Error} */ (err)?.message ?? String(err) }
    }
    if (o) out.push({ repo: repo.slug, worktree: e.path, ...o })
  }
  if (!dryRun && out.some((o) => o.action === 'pruned')) await git(['worktree', 'prune']).catch(() => {})
  return out
}

/**
 * Collect every configured repo's worktrees (or only `repo`'s). `dryRun` reports what would happen. `lowDisk`:
 * rebuildable output goes first, from every repo, before any whole worktree is considered.
 *
 * @param {GcDeps} deps @param {GcOptions} [opts]
 * @returns {Promise<Outcome[]>}
 */
export async function collectGarbage(deps, { dryRun = false, repo, lowDisk = false } = {}) {
  const repos = deps.config.repos.filter((r) => !repo || r.slug === repo)
  /** @type {Outcome[]} */
  const out = []
  // One that could not be trimmed is collected all the same: only what was trimmed is an outcome.
  if (lowDisk)
    for (const r of repos) out.push(...(await overRepo(deps, r, dryRun, trimOne)).filter((o) => o.action === 'trimmed'))
  for (const r of repos) out.push(...(await overRepo(deps, r, dryRun, collectOne)))
  return out
}

/**
 * Whether a host reading (host.mjs) has less free disk than `gc.minFreeDiskGb`. No reading is not low.
 * @param {import('./config.mjs').Config} config @param {import('./host.mjs').HostReading | null | undefined} reading
 */
export const diskLow = ({ gc }, reading) =>
  reading?.freeDiskGb != null && gc.minFreeDiskGb > 0 && reading.freeDiskGb < gc.minFreeDiskGb

/** One line per outcome. @param {Outcome} o */
export const describe = (o) =>
  `${o.action.padEnd(8)} ${o.worktree}${o.reason ? `  (${o.reason})` : ''}${o.archive ? `\n         archive ${o.archive}` : ''}`

/** What `du` says a directory holds, in bytes; null when it cannot say. @param {string} dir @returns {Promise<number | null>} */
const duBytes = (dir) =>
  new Promise((res) => {
    execFile('du', ['-sk', dir], { encoding: 'utf8', timeout: 10 * MIN }, (_err, stdout) => {
      const kb = Number.parseInt(stdout, 10)
      res(Number.isNaN(kb) ? null : kb * 1024)
    })
  })

const REPORT = 'gc.report'

/** The last sweep's report, or null before the first. @param {Pick<import('./store.mjs').Store, 'get'>} store */
export function gcReport(store) {
  const raw = store.get(REPORT)
  return raw ? /** @type {GcReport} */ (JSON.parse(raw)) : null
}

/**
 * The daemon's sweep: at most one run at a time, never awaited by the tick (a run checks each worktree
 * with GitHub and can outlast a step). A low-disk sweep asked for during another one follows it. What it removed,
 * archived, trimmed or pruned is logged; what it kept goes into the report ({@link gcReport}), and is then measured.
 *
 * @param {GcDeps} deps @param {import('./tick-ctx.mjs').Deps['log']} log
 * @returns {(opts?: { lowDisk?: boolean }) => Promise<Outcome[] | null>} null while a run is in flight; else resolves
 *   once what it kept is measured
 */
export function gcRunner(deps, log) {
  /** @type {{ lowDisk: boolean } | null} */
  let running = null
  let lowDiskNext = false
  let sweeps = 0

  /** @param {number} n @param {GcReport} report */
  async function measure(n, report) {
    for (const k of report.kept) {
      k.bytes = await (deps.sizeOf ?? duBytes)(k.worktree)
      if (n !== sweeps) return // a newer sweep has its own report
      deps.store.set(REPORT, JSON.stringify(report))
    }
  }

  /** @param {boolean} lowDisk @returns {Promise<Outcome[]>} */
  async function sweep(lowDisk) {
    running = { lowDisk }
    const n = ++sweeps
    /** @type {Outcome[]} */
    let out = []
    /** @type {GcReport | null} */
    let report = null
    try {
      out = await collectGarbage(deps, { lowDisk })
      for (const o of out)
        if (o.action !== 'kept' && o.action !== 'skipped') log('info', `gc: ${describe(o)}`, { repo: o.repo })
      const kept = out
        .filter((o) => o.action === 'kept')
        .map(({ repo, worktree, reason }) => ({ repo, worktree, reason, bytes: null }))
      report = { at: new Date(deps.now()).toISOString(), lowDisk, kept }
      deps.store.set(REPORT, JSON.stringify(report))
    } catch (err) {
      log('error', `gc: ${/** @type {Error} */ (err)?.message ?? err}`)
    }
    running = null
    if (lowDiskNext) {
      lowDiskNext = false
      void sweep(true)
    }
    if (report)
      await measure(n, report).catch((err) => log('warn', `gc: could not measure what it kept: ${err?.message ?? err}`))
    return out
  }

  return ({ lowDisk = false } = {}) => {
    if (!running) return sweep(lowDisk)
    if (lowDisk && !running.lowDisk) lowDiskNext = true
    return Promise.resolve(null)
  }
}

// ---- The tick's GC step

/**
 * Start a worktree sweep ({@link gcRunner}) every `gc.everyMinutes` (0 switches that off), and at once when the disk
 * is low ({@link diskLow}, by the tick's `host` step), then every {@link LOW_DISK_EVERY_MS} while it stays low. Not awaited: a sweep asks
 * GitHub about each worktree and can outlast the step.
 *
 * @param {import('./tick-ctx.mjs').Deps} deps @param {import('./tick-ctx.mjs').Ctx} ctx
 */
export async function gcStep(deps, ctx) {
  const { everyMinutes, minFreeDiskGb } = deps.config.gc
  const since = (/** @type {string} */ k) => ctx.now - Number(deps.store.get(k) ?? 0)
  const reading = ctx.host?.reading
  const low = diskLow(deps.config, reading)
  const early = low && since('gc.lastLowDisk') >= LOW_DISK_EVERY_MS
  if (!early && !(everyMinutes && since('gc.lastRun') >= everyMinutes * MIN)) return
  deps.store.set('gc.lastRun', String(ctx.now))
  if (low) deps.store.set('gc.lastLowDisk', String(ctx.now))
  if (early)
    deps.log('warn', `gc: ${reading?.freeDiskGb} GB free, under gc.minFreeDiskGb (${minFreeDiskGb}); sweeping now`)
  void deps.gc?.({ lowDisk: low })
}
