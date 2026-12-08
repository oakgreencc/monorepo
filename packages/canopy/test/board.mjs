// @ts-check
/**
 * Tests only: a GraphQL answer in the shape of the fixtures (fixtures.mjs `graphqlAnswer`) → one repo's board, the
 * shape cambium's queue view carries (cambium queue-view.mjs `boardOf`). canopy itself reads no GitHub; this turns the
 * fixtures into what cambium would have written.
 */
import { columnOf, Q, WAIT } from '@oakgreencc/cambium/labels'
import { parseMarker } from '@oakgreencc/cambium/marker'
import { tallyOf as countChecks } from '@oakgreencc/cambium/queue-view'
import { combine, emptyColumns } from '../src/queues.mjs'

/**
 * @typedef {import('../src/queues.mjs').Pr} Pr
 * @typedef {import('../src/queues.mjs').Wait} Wait
 * @typedef {import('../src/queues.mjs').Stranded} Stranded
 * @typedef {import('../src/queues.mjs').CheckCounts} CheckCounts
 * @typedef {import('../src/queues.mjs').Queues} Queues
 */

/**
 * GraphQL answer (`data`, or `{ data }`) → columns and `agent/*` PRs.
 *
 * @param {any} answer
 * @param {string} repo
 * @returns {Queues}
 */
export function group(answer, repo) {
  const r = (answer?.data ?? answer)?.repository
  if (!r) throw new Error(`${repo}: no repository in the GraphQL answer`)
  const columns = emptyColumns()
  /** @type {Map<number, any>} */
  const markers = new Map()
  for (const n of r.waiting?.nodes ?? []) {
    const m = (n?.comments?.nodes ?? []).map((/** @type {any} */ c) => parseMarker(c?.body)).find(Boolean)
    if (m) markers.set(n.number, m)
  }
  // Open issues first; a closed one counts only in Promote.
  const awaiting = (r.awaiting?.nodes ?? []).filter(
    (/** @type {any} */ n) => n && !(r.issues?.nodes ?? []).some((/** @type {any} */ o) => o?.number === n.number),
  )
  for (const n of [...(r.issues?.nodes ?? []), ...awaiting.map((/** @type {any} */ n) => ({ ...n, closed: true }))]) {
    const labels = (n?.labels?.nodes ?? []).map((/** @type {any} */ l) => l.name)
    const col = n.closed ? (labels.includes(Q.promote) ? 'promote' : null) : columnOf(labels)
    if (!col) continue
    columns[col].push({
      repo,
      number: n.number,
      title: n.title ?? '',
      url: n.url ?? `https://github.com/${repo}/issues/${n.number}`,
      createdAt: n.createdAt ?? null,
      updatedAt: n.updatedAt ?? null,
      labels,
      why: labels.find((/** @type {string} */ l) => l.startsWith('why:'))?.slice(4) ?? null,
      priority: labels.find((/** @type {string} */ l) => l.startsWith('priority:'))?.slice(9) ?? null,
      ...(col === 'waiting' ? { wait: waitOf(n, labels, markers.get(n.number), repo) } : {}),
      ...(n.closed && n.closedAt ? { closedAt: n.closedAt } : {}),
    })
  }
  /** @type {Pr[]} */
  const prs = (r.pullRequests?.nodes ?? [])
    .filter((/** @type {any} */ p) => p?.headRefName?.startsWith('agent/'))
    .map((/** @type {any} */ p) => ({
      repo,
      number: p.number,
      title: p.title ?? '',
      url: p.url ?? `https://github.com/${repo}/pull/${p.number}`,
      branch: p.headRefName,
      draft: Boolean(p.isDraft),
      checks: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
      tally: tallyOf(p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts),
      inMergeQueue: Boolean(p.isInMergeQueue),
      autoMerge: Boolean(p.autoMergeRequest),
      queue: p.mergeQueueEntry
        ? { position: p.mergeQueueEntry.position ?? null, state: p.mergeQueueEntry.state ?? null }
        : null,
      mergeState: p.mergeStateStatus ?? null,
      additions: p.additions ?? null,
      deletions: p.deletions ?? null,
      files: p.changedFiles ?? null,
      closes: (p.closingIssuesReferences?.nodes ?? []).map((/** @type {any} */ i) => i.number),
      createdAt: p.createdAt ?? null,
      updatedAt: p.updatedAt ?? null,
    }))
  return { columns, prs, stranded: strandedOf(r.closed?.nodes ?? [], prs, repo) }
}

/**
 * Why a parked issue waits: `wait:blocked` wins (the open `blockedBy` issues), else deferred until the marker's
 * `deferUntil`.
 * @param {any} n @param {string[]} labels @param {any} marker @param {string} repo @returns {Wait}
 */
function waitOf(n, labels, marker, repo) {
  const blockers = (n.blockedBy?.nodes ?? [])
    .filter((/** @type {any} */ b) => b && b.state === 'OPEN')
    .map((/** @type {any} */ b) => ({
      number: b.number,
      title: b.title ?? '',
      url: b.url ?? `https://github.com/${repo}/issues/${b.number}`,
    }))
  const kind = labels.includes(WAIT.blocked) ? 'blocked' : 'deferred'
  return {
    kind,
    reason: typeof marker?.deferReason === 'string' ? marker.deferReason : null,
    until: kind === 'deferred' && typeof marker?.deferUntil === 'string' ? marker.deferUntil : null,
    blockers,
  }
}

/**
 * A rollup's per-state counts (check runs and commit statuses together) → passed, failed and still pending, by
 * cambium's count (queue-view.mjs `tallyOf`); null when GitHub sent no counts.
 *
 * @param {any} contexts
 * @returns {CheckCounts | null}
 */
export const tallyOf = (contexts) =>
  countChecks([...(contexts?.checkRunCountsByState ?? []), ...(contexts?.statusContextCountsByState ?? [])])

/**
 * Closed unmerged `agent/*` PRs (newest first) → the open, unqueued issues they would have closed,
 * once each, skipping any an open agent PR still closes.
 *
 * @param {any[]} closed
 * @param {Pr[]} open
 * @param {string} repo
 * @returns {Stranded[]}
 */
export function strandedOf(closed, open, repo) {
  const covered = new Set(open.flatMap((p) => p.closes))
  /** @type {Stranded[]} */
  const out = []
  for (const p of closed) {
    if (!p?.headRefName?.startsWith('agent/')) continue
    for (const n of p.closingIssuesReferences?.nodes ?? []) {
      if (n?.state !== 'OPEN' || covered.has(n.number)) continue
      const labels = (n.labels?.nodes ?? []).map((/** @type {any} */ l) => l.name)
      if (columnOf(labels)) continue
      covered.add(n.number)
      out.push({
        repo,
        number: n.number,
        title: n.title ?? '',
        url: n.url ?? `https://github.com/${repo}/issues/${n.number}`,
        createdAt: n.createdAt ?? null,
        updatedAt: n.updatedAt ?? null,
        labels,
        why: null,
        priority: labels.find((/** @type {string} */ l) => l.startsWith('priority:'))?.slice(9) ?? null,
        pr: {
          number: p.number,
          title: p.title ?? '',
          url: p.url ?? `https://github.com/${repo}/pull/${p.number}`,
          branch: p.headRefName,
          closedAt: p.closedAt ?? null,
        },
      })
    }
  }
  return out
}

/**
 * A queue source over fixture answers, as cambium's reader (snapshot.mjs `cambiumQueues`) answers: every repo read at
 * `fetchedAt`. `answer(slug)` is the GraphQL answer for a repo; one that throws makes the repo not ok.
 * @param {(slug: string) => any} answer @param {{ fetchedAt?: string | null }} [opts]
 */
export function boardQueues(answer, { fetchedAt = '2026-04-01T11:59:50.000Z' } = {}) {
  /** The slugs of each `get`. @type {string[][]} */
  const seen = []
  return {
    seen,
    /** @param {string[]} slugs */
    async get(slugs) {
      seen.push(slugs)
      const repos = slugs.map((slug) => {
        try {
          return { slug, ok: true, error: null, fetchedAt, ...group(answer(slug), slug) }
        } catch (err) {
          const error = /** @type {Error} */ (err).message
          return { slug, ok: false, error, fetchedAt: null, columns: emptyColumns(), prs: [], stranded: [] }
        }
      })
      return { ...combine(repos, true), source: 'cambium', problem: null }
    },
  }
}
