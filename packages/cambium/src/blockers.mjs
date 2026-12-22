// @ts-check
/**
 * GitHub "blocked by" links, as every graph reads them. An issue with an open blocker is held: Schedule starts no
 * worker for it (graph-engine.mjs), a failure while it is blocked is not charged (graphs/task.mjs `requeue`), and its
 * PR gets no rework (graphs/pr.mjs `assess`). Once the last blocker closes it resumes by itself (unblock.mjs).
 *
 * Nothing is stored about being blocked: the links and their `closedAt` say it, against the time a marker entered
 * its state. So an issue an older cambium parked while blocked resumes too, and each unblocking counts once.
 */

/**
 * @typedef {import('./github.mjs').Issue} Issue
 * @typedef {import('./github.mjs').Blocker} Blocker
 */

/** The open issues among `issue`'s GitHub `blockedBy` links. @param {Pick<Issue, 'blockedBy'>} issue */
export const openBlockers = (issue) => (issue.blockedBy ?? []).filter((b) => b.state === 'OPEN').map((b) => b.number)

/** `#1, #2`. @param {number[]} numbers */
export const issueRefs = (numbers) => numbers.map((n) => `#${n}`).join(', ')

/**
 * All blockers closed, at least one after `since` (no `since`: whenever).
 * @param {Blocker[]} blockers @param {string | null | undefined} since
 */
export const unblockedSince = (blockers, since) =>
  blockers.length > 0 &&
  blockers.every((b) => b.state === 'CLOSED') &&
  blockers.some((b) => !since || (!!b.closedAt && Date.parse(b.closedAt) > Date.parse(since)))

/** When the last blocker to close did, epoch ms; 0 with none closed. @param {Issue} issue */
export const lastUnblockedAt = (issue) =>
  Math.max(0, ...(issue.blockedBy ?? []).map((b) => Date.parse(b.closedAt ?? '') || 0))

/**
 * {@link openBlockers}, with the links read from GitHub now: a worker links the blocker it found while it runs, and
 * the tick's snapshot may be older than that. The issue in the snapshot takes the fresh links, so later steps of the
 * tick see them. A failed read throws: nothing is charged on a guess, and the next tick asks again.
 * @param {{ github: import('./github.mjs').GitHub }} deps @param {string} slug @param {Issue} issue
 */
export async function freshOpenBlockers(deps, slug, issue) {
  const now = (await deps.github.readIssues(slug, [issue.number])).get(issue.number)
  if (now) issue.blockedBy = now.blockedBy
  return openBlockers(issue)
}
