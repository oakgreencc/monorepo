// @ts-check
/**
 * The shapes of the queues canopy shows, as cambium's queue view (queues.json, cambium queue-view.mjs) carries them,
 * and how per-repo boards combine into one. The column rule is cambium's (`@oakgreencc/cambium/labels`).
 */
import { COLUMNS, columnOf } from '@oakgreencc/cambium/labels'

export { COLUMNS, columnOf }

/**
 * @typedef {{ repo: string, number: number, title: string, url: string, createdAt: string | null,
 *   updatedAt: string | null, labels: string[], why: string | null, priority: string | null, wait?: Wait | null,
 *   brief?: { path: string, command: string }, decide?: import('./decide.mjs').DecideSummary,
 *   decideCommand?: string, closedAt?: string, approval?: boolean, askedAt?: string }} Item
 *   `approval`: cambium waits for a person's approval of its PR, so Approve records one (actions.mjs).
 *   `closedAt`: when a closed `promote` issue closed (its merge), when the queue view carries it.
 *   `brief`: added by the server (server.mjs `briefOf`) to a `q:human` item cambium wrote a session brief for.
 *   `decide`: how far a decision has got, from cambium's queue view (cambium queue-view.mjs `decideOf`): on an
 *   `ask:decide` item or one with a `cambium:decide` marker; GitHub's answer never carries it.
 *   `decideCommand`: added by the server (server.mjs `decideCommandOf`) to a `q:human` decision item.
 * @typedef {{ kind: 'deferred' | 'blocked', reason: string | null, until: string | null,
 *   blockers: { number: number, title: string, url: string }[],
 *   on?: { workflow: string, branch: string, sha: string | null } }} Wait
 *   Why a `waiting` issue is parked: cambium's defer reason and recheck time (`until`, deferred only) from its state
 *   comment, its open `blockedBy` issues, and `on`: the GitHub Actions run a defer waits on (its `wakeOn`), if any.
 * @typedef {{ passed: number, failed: number, pending: number }} CheckCounts
 *   Checks on the PR's head commit, check runs and commit statuses together; skipped and neutral count as passed.
 * @typedef {{ repo: string, number: number, title: string, url: string, branch: string, head?: string | null, draft: boolean,
 *   checks: string | null, tally: CheckCounts | null, inMergeQueue: boolean, autoMerge: boolean,
 *   queue: { position: number | null, state: string | null } | null, mergeState: string | null,
 *   additions: number | null, deletions: number | null, files: number | null,
 *   closes: number[], createdAt: string | null, updatedAt: string | null }} Pr
 * @typedef {{ intake: Item[], waiting: Item[], task: Item[], running: Item[], human: Item[], promote: Item[] }} Columns
 *   `intake`: awaiting triage. `waiting`: deferred by triage (`wait:deferred`), or held by an open
 *   `blockedBy` issue, whatever queue its labels name (cambium queue-view.mjs `isBlocked`).
 * @typedef {Item & { pr: { number: number, title: string, url: string, branch: string, closedAt: string | null } }} Stranded
 *   An open issue with no queue label whose `agent/*` PR was closed unmerged and nothing open replaces it:
 *   it left the Release Queue, and cambium will not pick it up again.
 * @typedef {{ columns: Columns, prs: Pr[], stranded: Stranded[] }} Queues
 */

export const emptyColumns = () =>
  /** @type {Columns} */ ({ intake: [], waiting: [], task: [], running: [], human: [], promote: [] })

/**
 * @typedef {{ slug: string, ok: boolean, error: string | null, fetchedAt: string | null } & Queues} RepoQueues
 * @typedef {{ repos: { slug: string, ok: boolean, error: string | null, fetchedAt: string | null }[], columns: Columns, prs: Pr[], stranded: Stranded[], fetchedAt: string | null, cached: boolean }} QueueView
 */

/**
 * Merge per-repo results into one set of columns, keeping each repo's status.
 *
 * @param {RepoQueues[]} repos
 * @returns {QueueView}
 */
export function combine(repos, cached = false) {
  const columns = emptyColumns()
  for (const r of repos) for (const c of COLUMNS) columns[c].push(...(r.columns[c] ?? []))
  const times = repos
    .map((r) => r.fetchedAt)
    .filter(Boolean)
    .sort()
  return {
    repos: repos.map(({ slug, ok, error, fetchedAt }) => ({ slug, ok, error, fetchedAt })),
    columns,
    prs: repos.flatMap((r) => r.prs),
    stranded: repos.flatMap((r) => r.stranded ?? []),
    fetchedAt: times[0] ?? null,
    cached,
  }
}
