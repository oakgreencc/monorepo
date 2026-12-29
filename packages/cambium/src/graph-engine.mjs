// @ts-check
/**
 * The Task-phase steps of the tick, driven through the `task` graph (graphs/task.mjs) and the
 * `pr` graph (graphs/pr.mjs).
 *
 * The tick keeps its shape (Reconcile → Watch → Sweep → Schedule); each step only chooses where a turn starts:
 *
 * - Reconcile: every tracked worker's issue at `worker-running` (task graph, which ends at `submit`).
 * - Watch: first, what waited on a blocker that has closed resumes (unblock.mjs). Then every agent PR paired with a
 *   cambium-owned issue, at the PR graph's `assess`: a merged one (its issue open) to close out, an open one once its
 *   CI has settled and its issue has no Task queued or running. A merged PR is also paired with the advisory issue its
 *   branch names.
 * - Sweep: a stale `running` lease runs its node's `recover` (default: `requeue`).
 * - Schedule: the gate on the task entry. Caps and priority pick the issues; each starts at `start-worker`.
 *
 * A turn ({@link drive}) is turn.mjs `driveTurn`'s: it owns the stop rules and the worker's teardown.
 */
import { issueRefs, openBlockers } from './blockers.mjs'
import { projectOf } from './config.mjs'
import { branchIssue } from './snapshot.mjs'
import { resumeUnblocked } from './unblock.mjs'
import { upkeep } from './upkeep.mjs'
import { deleteMergedBranch, prGraph } from './graphs/pr.mjs'
import { HANDED_OFF, inputFor, lostLeaseOf, task, TASK_QUEUES, TERMINAL } from './graphs/task.mjs'
import { prFor } from './phases/task.mjs'
import { iso, key, markerOf, setLabels, setMarker } from './issue-state.mjs'
import { effectivePosition, graphVersionDecision, withHistory } from './marker.mjs'
import { startsLeft } from './host.mjs'
import { held, slotsUsed } from './lease.mjs'
import { each, eachWorker, newCtx, staleLeases } from './tick-ctx.mjs'
import { holdOf } from './approval.mjs'
import { byPriorityThenAge, move, NEEDS_APPROVAL, Q, RUNNING } from './labels.mjs'
import { isRepair, trackBaseHealth } from './base-health.mjs'
import { driveTurn } from './turn.mjs'
import { DISPATCH_STEPS, driveDispatch } from './dispatch-engine.mjs'
import { dispatch } from './graphs/dispatch.mjs'
import { releasePrepare, releasePromote, runRelease } from './graphs/release.mjs'
import { trackPromotion } from './promotion.mjs'
import { rescue } from './graphs/rescue.mjs'
import { runRescue } from './rescue-engine.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {import('./tick-ctx.mjs').StepFn} StepFn
 * @typedef {import('./github.mjs').Issue} Issue
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 * @typedef {import('./graphs/task.mjs').Subject} Subject
 * @typedef {import('./graphs/task.mjs').Position} Position
 * @typedef {import('./graph/advance.mjs').Transition} Transition
 * @typedef {import('./turn.mjs').Turn} Turn
 */

/** @param {Deps} deps @param {Ctx} ctx @param {Subject} subject @returns {import('./graphs/task.mjs').TaskCtx} */
const taskCtx = (deps, ctx, subject) => ({ ...deps, tick: ctx, subject })

/** @param {import('./graph/define.mjs').Graph} g @param {string} name @returns {import('./graphs/task.mjs').TaskNode} */
function nodeIn(g, name) {
  const node = g.nodes.find((n) => n.name === name)
  if (!node) throw new Error(`${g.name} graph has no node "${name}"`)
  return /** @type {import('./graphs/task.mjs').TaskNode} */ (node)
}

/** The task graph's worker: it runs at `worker-running`, in a writable worktree. */
const TASK_WORKER = { node: 'worker-running', phase: 'task', readOnly: false }

/**
 * One issue's turn from `at` in graph `g` (the task graph unless given), through the turn driver (turn.mjs).
 *
 * @param {Deps} deps @param {Ctx} ctx @param {Subject} subject @param {Position} at
 * @param {import('./graph/define.mjs').Graph} [g]
 * @returns {Promise<Turn>}
 */
export const drive = (deps, ctx, subject, at, g = task) =>
  driveTurn(g, taskCtx(deps, ctx, subject), at, { worker: g === task ? TASK_WORKER : undefined })

/**
 * Where an issue rests in the task graph, from its labels and marker: the label wins (marker.mjs
 * `effectivePosition`), a node the PR graph now owns (v1's `ci-running` … `close-out`, a stage-era `submitted`)
 * is not the task graph's, and any other node the current graph version no longer has restarts at the entry (with
 * a `graph-changed` history note).
 *
 * @param {import('./github.mjs').Issue} issue @param {number} now
 * @returns {(Position & { note?: import('./marker.mjs').HistoryEntry }) | null} null: not in the task graph
 */
export function locate(issue, now) {
  const marker = issue.stateComment?.marker ?? null
  const pos = effectivePosition(issue.labels, marker, TASK_QUEUES)
  if (!pos || pos.graph !== task.name) return null
  if (pos.reset || !marker) return { node: task.entry.node, input: {} }
  if (!issue.labels.includes(Q.task) && HANDED_OFF.has(pos.node)) return null
  const v = graphVersionDecision(marker, {
    version: task.version,
    nodes: task.nodes.map((n) => n.name),
    entryNode: task.entry.node,
    at: iso(now),
  })
  if (v.action === 'restart') return { node: v.node, input: {}, note: v.note }
  return { node: pos.node, input: inputFor(pos.node, marker) }
}

/**
 * A marker whose node is gone from the graph: back to `q:task` at the entry, with the note in its history.
 * @param {Deps} deps @param {Ctx} ctx @param {string} slug @param {import('./github.mjs').Issue} issue
 * @param {import('./marker.mjs').HistoryEntry} note
 */
async function restart(deps, ctx, slug, issue, note) {
  const m = markerOf(issue)
  await setMarker(deps, slug, issue, {
    ...withHistory(m, note),
    graph: task.name,
    graphVersion: task.version,
    node: task.entry.node,
    status: 'waiting',
    host: null,
    start: null,
    input: null,
  })
  await setLabels(deps, slug, issue, move(issue.labels, Q.task))
  ctx.touched.add(key(slug, issue.number))
  deps.log('info', note.reason ?? 'graph changed; restarting', { repo: slug, issue: issue.number })
}

// ---- The Task-phase steps

/** @param {Deps} deps @param {Ctx} ctx */
async function reconcile(deps, ctx) {
  await eachWorker(
    deps,
    ctx,
    deps.store.workers().filter((w) => w.phase === 'task'),
    async (w) => {
      const snap = ctx.snaps.get(w.repo)
      const subject = { slug: w.repo, number: w.issue, snap, issue: snap?.issues.get(w.issue) }
      await drive(deps, ctx, subject, { node: 'worker-running', input: { branch: w.branch, attempt: w.attempt } })
    },
  )
}

/** Queues that mean a Task is still to run (or a triage, or a promotion): the PR graph leaves the PR alone. */
const BUSY = new Set([Q.task, Q.intake, Q.promote])

/**
 * The PR graph may assess this pair: its CI has settled and its issue has no Task queued or running (no lease, no
 * worker tracked or being started). `q:human` is allowed; `assess` only takes such an issue back to merge a green PR.
 * @param {Deps} deps @param {string} slug @param {import('./github.mjs').PullRequest} pr @param {import('./github.mjs').Issue} issue
 */
export const assessable = (deps, slug, pr, issue) =>
  pr.state === 'OPEN' &&
  pr.checks !== 'PENDING' &&
  pr.checks !== 'EXPECTED' &&
  !issue.labels.some((l) => BUSY.has(l) || l === RUNNING) &&
  !held(deps, slug, issue.number)

/** A GitHub or CVE advisory id. The bare words "CVE" and "advisory" are not one. */
const ADVISORY_ID = /\b(?:GHSA(?:-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})\b/i

/** An advisory issue: its title or body holds an advisory id. @param {Pick<Issue, 'title' | 'body'>} issue */
export const isAdvisory = (issue) => ADVISORY_ID.test(issue.title) || ADVISORY_ID.test(issue.body)

/**
 * The advisory issue a merged PR fixes by its branch name alone (`agent/<n>-…`), whether or not the PR says
 * `Closes #n` or cambium has a state comment there. Advisory issues only: any other PR may cover just part of the
 * issue its branch names.
 * @param {Snapshot} snap @param {import('./github.mjs').PullRequest} pr @param {string | undefined} base the integration branch
 */
function advisoryFixedBy(snap, pr, base) {
  if (pr.state !== 'MERGED' || !base || pr.base !== base) return null
  const n = branchIssue(pr.branch)
  if (n === null) return null
  const issue = snap.issues.get(n) ?? snap.unqueued?.find((i) => i.number === n)
  return issue && isAdvisory(issue) ? issue : null
}

/**
 * Watch's work list: every (PR, issue it closes) pair where cambium already owns the issue's state comment, and every
 * advisory issue with the PR that fixed it ({@link advisoryFixedBy}).
 * @param {Snapshot} snap @param {string} [base] the repo's integration branch
 */
export function watchPairs(snap, base) {
  /** @type {[import('./github.mjs').PullRequest, Issue][]} */
  const pairs = []
  for (const pr of snap.prs) {
    const advisory = advisoryFixedBy(snap, pr, base)
    if (advisory) pairs.push([pr, advisory])
    for (const n of pr.closes) {
      const issue = snap.issues.get(n)
      if (issue?.stateComment && issue !== advisory) pairs.push([pr, issue])
    }
  }
  return pairs
}

/**
 * Auto-merge armed on a PR a person must still approve (armed before the label, or by hand): GitHub would merge it
 * without asking anyone, so it is turned off, whatever its CI says. Also when graft cannot say.
 * @param {Deps} deps @param {string} slug @param {import('./github.mjs').PullRequest} pr @param {Issue} issue
 */
async function disarmHeld(deps, slug, pr, issue) {
  if (pr.state !== 'OPEN' || !pr.autoMerge) return
  if (!issue.labels.includes(NEEDS_APPROVAL) && holdOf(issue.stateComment?.marker)?.kind !== 'approval') return
  const said = await deps.github.approval(slug, pr.number).catch(() => null)
  if (said && (!said.held || said.approved)) return
  await deps.github.disarmPull(slug, pr.number)
  pr.autoMerge = false
  deps.log('info', `PR #${pr.number} waits for a person's approval: auto-merge turned off`, {
    repo: slug,
    issue: issue.number,
  })
}

/** @param {Deps} deps @param {Ctx} ctx */
async function watch(deps, ctx) {
  for (const [slug, snap] of ctx.snaps) {
    /** @type {Set<string>} */
    const deleted = new Set()
    await each(
      deps,
      watchPairs(snap, projectOf(deps.config, slug)?.baseBranch),
      async ([pr, issue]) => {
        await disarmHeld(deps, slug, pr, issue)
        if (ctx.touched.has(key(slug, issue.number))) return
        /** @type {Subject} */
        const subject = { slug, number: issue.number, snap, issue, pr, deleted }
        const entry = { node: prGraph.entry.node, input: {} }
        if (pr.state === 'MERGED') {
          if (issue.state === 'OPEN') await drive(deps, ctx, subject, entry, prGraph)
          else await deleteMergedBranch(taskCtx(deps, ctx, subject), pr)
          return
        }
        if (assessable(deps, slug, pr, issue)) await drive(deps, ctx, subject, entry, prGraph)
      },
      ([, issue]) => ({ repo: slug, issue: issue.number }),
    )
  }
}

/** @param {Deps} deps @param {Ctx} ctx */
async function sweep(deps, ctx) {
  for (const [slug, snap] of ctx.snaps)
    await each(
      deps,
      staleLeases(deps, ctx, slug, snap).filter((issue) => !issue.labels.includes(Q.intake)),
      async (issue) => {
        const subject = { slug, number: issue.number, snap, issue }
        const c = taskCtx(deps, ctx, subject)
        const at = locate(issue, ctx.now)
        const recover = (at && nodeIn(task, at.node).recover) || defaultRecover
        await drive(deps, ctx, subject, recover(c))
      },
      (issue) => ({ repo: slug, issue: issue.number }),
    )
}

/**
 * The `q:task` issues to start this tick: no `running`, no worker tracked, being started or still being cleaned up
 * after, no open blocker (blockers.mjs), by priority then age, up to the free slots counted from live task workers and starts, and what the
 * host has room for (host.mjs).
 *
 * The base's health gates it (base-health.mjs): a repo whose base is red starts only its repair issue, which
 * takes no slot (it is what frees the others); a repair issue on a green base is left for `trackBaseHealth` to
 * close.
 * @param {Deps} deps @param {Ctx} ctx
 */
export function taskCandidates(deps, ctx) {
  const { config } = deps
  const free = config.phases.task.cap - slotsUsed(deps, 'task')
  /** @type {{ slug: string, issue: Issue, snap: Snapshot }[]} */
  const candidates = []
  /** @type {{ slug: string, issue: Issue, snap: Snapshot }[]} */
  const repairs = []
  for (const [slug, snap] of ctx.snaps) {
    const health = snap.base?.state ?? 'unknown'
    for (const issue of snap.issues.values()) {
      if (
        issue.state !== 'OPEN' ||
        !issue.labels.includes(Q.task) ||
        issue.labels.includes(RUNNING) ||
        held(deps, slug, issue.number) ||
        deps.spawner.ending(slug, issue.number) ||
        openBlockers(issue).length
      )
        continue
      if (isRepair(issue)) {
        if (health !== 'green') repairs.push({ slug, issue, snap })
      } else if (health !== 'red') candidates.push({ slug, issue, snap })
    }
  }
  const order = byPriorityThenAge(config.priorityLabels)
  candidates.sort((a, b) => order(a.issue, b.issue))
  repairs.sort((a, b) => order(a.issue, b.issue))
  return [...repairs, ...candidates.slice(0, Math.max(0, free))].slice(0, startsLeft(deps, ctx))
}

/** @param {Deps} deps @param {Ctx} ctx */
async function scheduleTasks(deps, ctx) {
  await each(
    deps,
    taskCandidates(deps, ctx),
    async (c) => {
      const subject = { slug: c.slug, number: c.issue.number, snap: c.snap, issue: c.issue }
      await drive(deps, ctx, subject, { node: task.entry.node, input: {} })
    },
    (c) => ({ repo: c.slug, issue: c.issue.number }),
  )
}

/** A stale lease at a node without its own `recover`: requeue. @param {import('./graphs/task.mjs').TaskCtx} c */
const defaultRecover = (c) => ({ node: 'requeue', input: lostLeaseOf(c) })

/** @param {StepFn[]} steps @returns {StepFn} */
const inOrder =
  (...steps) =>
  async (deps, ctx) => {
    for (const step of steps) if (!deps.signal?.aborted) await step(deps, ctx)
  }

/**
 * The tick's graph-driven steps (tick.mjs orders them). Each folds in the Dispatch phase's part (dispatch-engine.mjs);
 * Watch also tracks promotions and the base's health.
 * @type {{ reconcile: StepFn, watch: StepFn, sweep: StepFn, schedule: StepFn, upkeep: StepFn }}
 */
export const GRAPH_STEPS = {
  reconcile: inOrder(reconcile, DISPATCH_STEPS.reconcile),
  watch: inOrder(resumeUnblocked, watch, trackPromotion, trackBaseHealth),
  sweep: inOrder(sweep, DISPATCH_STEPS.sweep),
  schedule: inOrder(scheduleTasks, DISPATCH_STEPS.schedule),
  upkeep,
}

// ---- `cambium run <graph> --issue <n> [--follow]`, `cambium run release-* --repo <slug> [--issue <pr>]`

/** Graphs `cambium run` knows, by name. */
export const GRAPHS = {
  [task.name]: task,
  [prGraph.name]: prGraph,
  [dispatch.name]: dispatch,
  [releasePrepare.name]: releasePrepare,
  [releasePromote.name]: releasePromote,
  [rescue.name]: rescue,
}

/**
 * The graphs for which `--issue` is optional: the release graphs (their subject is the repo's promotion PR), and
 * rescue (without it, a list of what is stuck).
 */
export const REPO_GRAPHS = new Set([releasePrepare.name, releasePromote.name, rescue.name])

export { prGraph }

/**
 * The graph runtime in the foreground for one issue. A `q:task` issue without a lease starts at the entry with a
 * foreground worker, whose exit is awaited; anything else resumes where its marker rests. Stops at the first wait
 * that is not ready, unless `follow`, which re-reads and polls again every `tickSeconds` until the graph ends.
 *
 * The dispatch graph runs the same way from `q:intake` ({@link runDispatch}); the release graphs take the repo,
 * with `number` (optional) naming the promotion PR (graphs/release.mjs `runRelease`).
 *
 * @param {Deps} deps
 * @param {{
 *   graph: string, slug: string, number?: number, follow?: boolean,
 *   out: (line: string) => void, sleep?: (ms: number) => Promise<void>, signal?: AbortSignal,
 * }} opts
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function runIssue(deps, { graph, slug, number, follow = false, out, sleep = delay, signal }) {
  if (!Object.hasOwn(GRAPHS, graph))
    return { ok: false, error: `unknown graph "${graph}"; known: ${Object.keys(GRAPHS).join(', ')}` }
  if (graph === rescue.name) return runRescue(deps, { slug, number, out, newCtx })
  if (REPO_GRAPHS.has(graph)) return runRelease(deps, newCtx(deps), { graph, slug, pr: number, out })
  if (!Number.isInteger(number) || number <= 0) return { ok: false, error: `the ${graph} graph needs --issue <n>` }
  if (graph === prGraph.name) return runPr(deps, { slug, number, follow, out, sleep, signal })
  if (graph === dispatch.name) return runDispatch(deps, { slug, number, follow, out, sleep, signal })
  /** @type {Set<number>} */
  const reaped = new Set()
  const source = snapshotSource(deps, slug, { follow, sleep, signal })
  let first = true
  for (;;) {
    const ctx = newCtx(deps)
    const snap = await source.read()
    ctx.snaps.set(slug, snap)
    const issue = snap.issues.get(number)
    if (issue?.state !== 'OPEN') {
      if (first) return { ok: false, error: `${slug}#${number} is not an open issue` }
      return report(out, slug, number, issue)
    }
    const worker = deps.store.worker(slug, number)
    const fresh = issue.labels.includes(Q.task) && !issue.labels.includes('running') && !worker
    const blockers = openBlockers(issue)
    if (fresh && blockers.length) {
      const held = `${slug}#${number} is blocked by ${issueRefs(blockers)}; no worker starts until they close`
      if (!follow) return first ? { ok: false, error: held } : report(out, slug, number, issue)
      if (first) out(held)
      first = false
      if (!signal?.aborted) await source.pause()
      if (signal?.aborted) return report(out, slug, number, issue)
      continue
    }
    const located = fresh
      ? { node: task.entry.node, input: {} }
      : worker
        ? { node: 'worker-running', input: { branch: worker.branch, attempt: worker.attempt } }
        : locate(issue, ctx.now)
    if (!located || TERMINAL.has(located.node)) {
      if (first)
        return {
          ok: false,
          error: `${slug}#${number} has nothing to run in the ${graph} graph${
            located ? '' : `; a submitted PR is the pr graph's: cambium run pr --issue ${number}`
          }`,
        }
      return report(out, slug, number, issue)
    }
    if (located.note) await restart(deps, ctx, slug, issue, located.note)
    /** @type {Subject} */
    const subject = { slug, number, snap, issue, foreground: true, reaped }
    const turn = located.note ? null : await drive(deps, ctx, subject, located)
    if (subject.started) {
      const s = subject.started
      out(`worker pid ${s.pid} in ${s.worktree}\n  stdout ${s.stdout}\n  stderr ${s.stderr}`)
      const code = await s.exited
      out(`worker exited ${code}`)
      reaped.add(s.pid)
      first = false
      continue
    }
    if (first && fresh && !follow)
      return { ok: false, error: `${slug}#${number} was not started; see its state comment` }
    first = false
    if (turn?.reason === 'end' || !follow || signal?.aborted) return report(out, slug, number, issue)
    await source.pause()
    if (signal?.aborted) return report(out, slug, number, issue)
  }
}

/**
 * `cambium run pr --issue N [--follow]`: the PR graph for the issue's agent PR, as Watch would run it: one turn
 * when its CI has settled and no Task is queued or running, else a report. `--follow` re-reads every `tickSeconds`
 * until the issue is closed.
 * @param {Deps} deps
 * @param {{ slug: string, number: number, follow: boolean, out: (line: string) => void, sleep: (ms: number) => Promise<void>, signal?: AbortSignal }} o
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function runPr(deps, { slug, number, follow, out, sleep, signal }) {
  const source = snapshotSource(deps, slug, { follow, sleep, signal })
  for (let first = true; ; first = false) {
    const ctx = newCtx(deps)
    const snap = await source.read()
    ctx.snaps.set(slug, snap)
    const issue = snap.issues.get(number)
    const pr = issue ? prFor(snap, { issue: number, branch: issue.stateComment?.marker.branch ?? null }) : null
    if (first && (!issue || !pr)) return { ok: false, error: `${slug}#${number} has no agent PR to assess` }
    if (issue && pr && issue.stateComment) {
      /** @type {Subject} */
      const subject = { slug, number, snap, issue, pr }
      const entry = { node: prGraph.entry.node, input: {} }
      if ((pr.state === 'MERGED' && issue.state === 'OPEN') || assessable(deps, slug, pr, issue)) {
        const turn = await drive(deps, ctx, subject, entry, prGraph)
        out(`PR #${pr.number}: ${turn.transitions.map((t) => String(t.to)).join(' → ') || 'assessed'}`)
      } else out(`PR #${pr.number}: not assessed (CI ${pr.checks ?? 'none'}, ${pr.state.toLowerCase()})`)
    }
    if (!follow || issue?.state !== 'OPEN' || signal?.aborted) return report(out, slug, number, issue)
    await source.pause()
    if (signal?.aborted) return report(out, slug, number, issue)
  }
}

/**
 * `cambium run dispatch --issue N [--follow]`: triage in the foreground. A `q:intake` issue without a lease starts
 * at `start-triage` with a foreground triage worker, whose exit is awaited; then `triaging` reads its verdict and
 * the graph ends (to-task, to-human, closed, or deferred). A tracked triage worker resumes at `triaging`.
 * `--follow` polls every `tickSeconds` until the graph ends (e.g. after a retried triage).
 * @param {Deps} deps
 * @param {{ slug: string, number: number, follow: boolean, out: (line: string) => void, sleep: (ms: number) => Promise<void>, signal?: AbortSignal }} o
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function runDispatch(deps, { slug, number, follow, out, sleep, signal }) {
  /** @type {Set<number>} */
  const reaped = new Set()
  const source = snapshotSource(deps, slug, { follow, sleep, signal })
  for (let first = true; ; first = false) {
    const ctx = newCtx(deps)
    const snap = await source.read()
    ctx.snaps.set(slug, snap)
    const issue = snap.issues.get(number)
    if (issue?.state !== 'OPEN') {
      if (first) return { ok: false, error: `${slug}#${number} is not an open issue` }
      return report(out, slug, number, issue)
    }
    const worker = deps.store.worker(slug, number)
    const fresh = issue.labels.includes(Q.intake) && !issue.labels.includes(RUNNING) && !worker
    const at = fresh
      ? { node: dispatch.entry.node, input: {} }
      : worker?.phase === 'dispatch'
        ? { node: 'triaging', input: { attempt: worker.attempt } }
        : null
    if (!at) {
      if (first)
        return {
          ok: false,
          error: `${slug}#${number} has nothing to run in the dispatch graph (not in ${Q.intake}, or its triage holds a lease with no worker here)`,
        }
      return report(out, slug, number, issue)
    }
    /** @type {Subject} */
    const subject = { slug, number, snap, issue, foreground: true, reaped }
    const turn = await driveDispatch(deps, ctx, subject, at)
    if (subject.started) {
      const s = subject.started
      out(`triage worker pid ${s.pid} in ${s.worktree}\n  stdout ${s.stdout}\n  stderr ${s.stderr}`)
      const code = await s.exited
      out(`triage worker exited ${code}`)
      reaped.add(s.pid)
      continue
    }
    if (first && fresh && !follow)
      return { ok: false, error: `${slug}#${number} was not started; see its state comment` }
    if (turn.reason === 'end' || !follow || signal?.aborted) return report(out, slug, number, issue)
    await source.pause()
    if (signal?.aborted) return report(out, slug, number, issue)
  }
}

/** How often a follower beside a live daemon looks for the daemon's next snapshot. */
export const FEED_POLL_MS = 2000

/**
 * Where `run … --follow` gets each turn's snapshot. Beside a live daemon (`deps.daemonFeed`: a fresh heartbeat and a
 * usable snapshots file, snapshot-file.mjs) it reads the daemon's snapshot and never GitHub: the first turn takes the
 * latest one, each later turn waits for one the daemon read after this follower's last turn (so it holds that
 * turn's writes). Without a daemon (or once its heartbeat goes stale, its file goes missing, or it has not read the
 * repo for three ticks) it reads GitHub itself every `tickSeconds`, as it always has. A run without `--follow` always
 * reads GitHub.
 * @param {Deps} deps @param {string} slug
 * @param {{ follow: boolean, sleep: (ms: number) => Promise<void>, signal?: AbortSignal }} o
 */
export function snapshotSource(deps, slug, { follow, sleep, signal }) {
  const feed = () => (follow && deps.daemonFeed ? deps.daemonFeed.latest(slug) : { live: false })
  const tickMs = deps.config.tickSeconds * 1000
  let first = true
  return {
    /** @returns {Promise<import('./github.mjs').Snapshot>} */
    async read() {
      // This follower's last turn has ended: a daemon snapshot must have been read after it.
      const since = first ? -Infinity : deps.clock.now()
      first = false
      for (let waited = 0; waited <= 3 * tickMs && !signal?.aborted; waited += FEED_POLL_MS) {
        const f = feed()
        if (!f.live) break
        if (f.snap && f.fetchedAt > since) return f.snap
        await sleep(FEED_POLL_MS)
      }
      return deps.github.read(slug)
    },
    /** Between turns: with a live daemon, {@link read} does the waiting. */
    async pause() {
      if (!feed().live) await sleep(tickMs)
    },
  }
}

/** @param {number} ms */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {(line: string) => void} out @param {string} slug @param {number} n
 * @param {import('./github.mjs').Issue | undefined} issue
 */
function report(out, slug, n, issue) {
  const m = issue?.state === 'OPEN' ? issue.stateComment?.marker : null
  const where = m ? `${m.node}${m.status === 'waiting' ? '' : ` (${m.status})`}` : 'closed'
  out(`${slug}#${n}: ${where} · labels ${issue?.labels.join(', ') || '(none)'}`)
  return { ok: true }
}
