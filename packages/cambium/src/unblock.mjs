// @ts-check
/**
 * Resume what waited on a blocker, the first tick after its last "blocked by" issue closes. Runs at the start of
 * Watch. An issue held in the PR graph needs nothing here (`assess` sees it is unblocked); this step takes the two
 * that rest in a queue:
 *
 * - `q:human` + `why:budget`, parked before the last blocker closed: its budget went on a blocker, so it gets a fresh
 *   one (attempt 1, no reworks). Any other reason to be in `q:human`, a hand-off included, is still the person's.
 * - `q:task` with an open PR: whether the PR still needs a worker is for CI to say, without the blocker.
 *
 * One whose open PR is red, or has CI running, goes to the PR graph, which updates a branch that is behind its base
 * before it sends any rework. Otherwise Schedule starts a worker. The marker enters a new state here, after the
 * blocker closed, so one unblocking resumes an issue once.
 */
import { isLiveDecision } from './graphs/decide.mjs'
import { issueRefs, unblockedSince } from './blockers.mjs'
import { landAt, task } from './graphs/task.mjs'
import { prGraph } from './graphs/pr.mjs'
import { iso, key, markerOf } from './issue-state.mjs'
import { Q, RUNNING, WHY } from './labels.mjs'
import { withHistory } from './marker.mjs'
import { linkIssue, prFor } from './phases/task.mjs'
import { each } from './tick-ctx.mjs'
import { held } from './lease.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./tick-ctx.mjs').Ctx} Ctx
 * @typedef {import('./github.mjs').Issue} Issue
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 */

/** In `q:human` only because its attempts or reworks were spent. @param {Issue} issue */
function budgetSpent(issue) {
  const m = issue.stateComment?.marker
  const reasons = issue.labels.filter((l) => l.startsWith('why:') || l.startsWith('ask:'))
  return (
    issue.labels.includes(Q.human) &&
    reasons.length === 1 &&
    reasons[0] === WHY.budget &&
    m?.node === 'to-human' &&
    m.history.at(-1)?.outcome !== 'handed-off' &&
    !isLiveDecision(issue.decideComment?.marker)
  )
}

/** @param {Deps} deps @param {Ctx} ctx */
export async function resumeUnblocked(deps, ctx) {
  for (const [slug, snap] of ctx.snaps)
    await each(
      deps,
      [...snap.issues.values()].filter((i) => {
        const entered = i.stateComment?.marker.enteredAt
        return (
          i.state === 'OPEN' &&
          !!entered &&
          unblockedSince(i.blockedBy, entered) &&
          !i.labels.includes(RUNNING) &&
          !held(deps, slug, i.number) &&
          !ctx.touched.has(key(slug, i.number)) &&
          (i.labels.includes(Q.task) || budgetSpent(i))
        )
      }),
      (issue) => resume(deps, ctx, slug, snap, issue),
      (issue) => ({ repo: slug, issue: issue.number }),
    )
}

/** @param {Deps} deps @param {Ctx} ctx @param {string} slug @param {Snapshot} snap @param {Issue} issue */
async function resume(deps, ctx, slug, snap, issue) {
  const m = markerOf(issue)
  const spent = issue.labels.includes(Q.human)
  const pr = prFor(snap, { issue: issue.number, branch: m.branch })
  if (pr?.state === 'MERGED') return // Watch closes the issue out.
  // A green PR in q:task was sent to a worker for something CI does not show; one without CI has no verdict to wait for.
  let judged = pr?.state === 'OPEN' && pr.checks !== null && (spent || pr.checks !== 'SUCCESS')
  if (judged && pr) {
    // Watch finds a PR's issue by its closing references: without one the PR graph would never see it.
    await linkIssue(deps, slug, pr, issue.number)
    judged = pr.closes.includes(issue.number)
  }
  if (!judged && !spent) return // Already where Schedule takes it.

  const reason = `unblocked: ${issueRefs(issue.blockedBy.map((b) => b.number))} closed`
  const marker = {
    ...withHistory(m, { at: iso(ctx.now), attempt: m.attempt, outcome: 'unblocked', reason }),
    phase: /** @type {const} */ ('task'),
    attempt: 1,
    // A rework still queued never ran: the PR graph charges it again if the PR still needs it.
    reworks: spent ? 0 : Math.max(0, (m.reworks ?? 0) - 1),
    host: null,
    start: null,
    input: null,
  }
  const c = { ...deps, tick: ctx, subject: { slug, number: issue.number, snap, issue } }
  if (judged && pr) await landAt(prGraph, c, prGraph.entry.node, { ...marker, pr: pr.number, branch: pr.branch })
  else await landAt(task, c, task.entry.node, marker)
  deps.log('info', `${reason}; ${judged ? `assessing PR #${pr?.number}` : `back to ${Q.task}`}`, {
    repo: slug,
    issue: issue.number,
  })
}
