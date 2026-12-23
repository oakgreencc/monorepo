// @ts-check
/**
 * The queue view: each repo's board as canopy shows it (columns, agent PRs, stranded issues), built from the tick's
 * snapshots and written next to the heartbeat (`paths.queues`), so canopy reads it instead of querying GitHub itself.
 * The shapes are canopy's (`packages/canopy/src/queues.mjs`, `Queues`); canopy checks `version` before it reads one.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { openBlockers } from './blockers.mjs'
import { holdOf } from './approval.mjs'
import { columnOf, Q, queueOf, WAIT } from './labels.mjs'

export const QUEUES_VERSION = 1

/**
 * @typedef {import('./github.mjs').Snapshot} Snapshot
 * @typedef {import('./github.mjs').Issue} Issue
 * @typedef {import('./labels.mjs').Column} Column
 * @typedef {{
 *   repo: string, number: number, title: string, url: string, createdAt: string | null, updatedAt: string | null,
 *   labels: string[], why: string | null, priority: string | null, wait?: Wait, decide?: DecideSummary,
 *   closedAt?: string, approval?: true,
 * }} Item
 *   `closedAt`: on a closed Promote issue, when it closed (its merge). `decide`: on an `ask:decide` issue, or one with a `cambium:decide` marker; absent on any other.
 *   `approval`: cambium waits for a person's approval of its PR (approval.mjs), so canopy's Approve records one rather
 *   than merging.
 * @typedef {{ kind: 'deferred' | 'blocked', reason: string | null, until: string | null,
 *   blockers: { number: number, title: string, url: string }[],
 *   on?: { workflow: string, branch: string, sha: string | null } }} Wait
 * @typedef {{ status: 'none' | 'leased' | 'paused' | 'done', node: string | null, round: number,
 *   holder: string | null, outcome: 'answered' | 'abandoned' | null, answerUrl: string | null,
 *   lens: 'product' | 'technical' | null, at: string | null, error: string | null }} DecideSummary
 *   How far a decision has got, from its `cambium:decide` marker (graphs/decide.mjs, read with `parseDecideMarker` by
 *   the snapshot). `status: 'none'`: no marker yet, not started. `node`: where it stands (paused: the wait it left), null once done. `round`: rounds of questions asked so far.
 *   `holder`: who holds the lease. `lens`: the marker's, else the ask's in the state comment, else null.
 * @typedef {{ author: string | null, body: string, createdAt: string | null, updatedAt: string | null, url: string }} DetailComment
 * @typedef {{ repo: string, number: number, title: string, url: string, state: string, author: string | null,
 *   body: string, createdAt: string | null, updatedAt: string | null, labels: string[],
 *   status: DetailComment | null, comments: DetailComment[], earlier: number }} Detail
 *   One issue as canopy's Inbox reading pane shows it (canopy's `IssueDetail`): `status` is cambium's state comment,
 *   `comments` the newest others (oldest first, at most {@link DETAIL_COMMENTS}), `earlier` how many others are left
 *   out.
 * @typedef {{
 *   slug: string, ok: boolean, error: string | null, fetchedAt: string | null,
 *   columns: Record<Column, Item[]>, prs: any[], stranded: any[], details?: Detail[],
 * }} RepoView
 *   `fetchedAt`: when cambium read this repo's snapshot. A repo it could not read this tick keeps its last view, with
 *   `ok: false` and the error. `details`: the open issues on the board (any column but Promote) and the stranded ones
 *   the snapshot holds, with their body and thread, so canopy's reading pane needs no GitHub read of its own.
 * @typedef {{ version: number, writtenAt: string, tickSeconds: number, repos: RepoView[] }} QueuesFile
 */

/** @returns {Record<Column, Item[]>} */
const emptyColumns = () => ({ intake: [], waiting: [], task: [], running: [], human: [], promote: [] })

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const PENDING = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'EXPECTED'])

/**
 * Check counts by state → passed, failed and pending; null when there are none. A completed check run with no
 * conclusion yet (`COMPLETED`) is left out rather than guessed at. canopy counts GitHub's rollup with it too.
 * @param {{ state: string, count: number }[] | undefined} rows */
export function tallyOf(rows) {
  if (!rows?.length) return null
  const t = { passed: 0, failed: 0, pending: 0 }
  for (const { state, count } of rows) {
    if (!count || state === 'COMPLETED') continue
    if (PASSED.has(state)) t.passed += count
    else if (PENDING.has(state)) t.pending += count
    else t.failed += count
  }
  return t
}

/**
 * The decide summary of an issue, or null when it is no decision (no `ask:decide` label and no marker).
 * @param {Issue} i @returns {DecideSummary | null}
 */
export function decideOf(i) {
  const m = i.decideComment?.marker ?? null
  if (!m && !i.labels.includes('ask:decide')) return null
  if (!m) {
    const lens = /** @type {any} */ (i.stateComment?.marker)?.ask?.lens
    return {
      status: 'none',
      node: null,
      round: 0,
      holder: null,
      outcome: null,
      answerUrl: null,
      lens: lens === 'product' || lens === 'technical' ? lens : null,
      at: null,
      error: null,
    }
  }
  return {
    status: m.status,
    node: m.status === 'done' ? null : m.status === 'paused' ? (m.input.paused ?? m.node) : m.node,
    round: m.input.rounds.length,
    holder: m.input.lease?.holder ?? null,
    outcome: m.outcome ?? null,
    answerUrl: m.input.answerUrl ?? null,
    lens: m.input.lens,
    at: m.at ?? null,
    error: m.error ?? null,
  }
}

/**
 * Held by an open "blocked by" issue (blockers.mjs): in a queue, or out of them with a state comment (its PR is
 * open), and no worker running. Whatever queue it rests in, it waits for its blockers and not for a slot or a person.
 * @param {Issue} i
 */
export const isBlocked = (i) =>
  i.state === 'OPEN' &&
  openBlockers(i).length > 0 &&
  (queueOf(i.labels) !== null || i.stateComment !== null) &&
  !['running', 'promote'].includes(columnOf(i.labels) ?? '')

/** The board column of an issue: `waiting` while {@link isBlocked}, else what its labels say. @param {Issue} i */
const placeOf = (i) => {
  if (i.state === 'CLOSED') return i.labels.includes(Q.promote) ? 'promote' : null
  return isBlocked(i) ? 'waiting' : columnOf(i.labels)
}

const labelValue = (/** @type {string[]} */ labels, /** @type {string} */ prefix) =>
  labels.find((l) => l.startsWith(prefix))?.slice(prefix.length) ?? null

/** @param {string} repo @param {Issue} i @param {Column} col @returns {Item} */
function itemOf(repo, i, col) {
  const item = /** @type {Item} */ ({
    repo,
    number: i.number,
    title: i.title,
    url: i.url || `https://github.com/${repo}/issues/${i.number}`,
    createdAt: i.createdAt ?? null,
    updatedAt: i.updatedAt ?? null,
    labels: i.labels,
    why: labelValue(i.labels, 'why:'),
    priority: labelValue(i.labels, 'priority:'),
  })
  if (col === 'promote' && i.closedAt) item.closedAt = i.closedAt
  const decide = decideOf(i)
  if (decide) item.decide = decide
  if (holdOf(i.stateComment?.marker)?.kind === 'approval') item.approval = true
  if (col !== 'waiting') return item
  const marker = /** @type {any} */ (i.stateComment?.marker ?? null)
  const kind = i.labels.includes(WAIT.blocked) || isBlocked(i) ? 'blocked' : 'deferred'
  // Triage's reason in q:intake; elsewhere what the last run left (the first line).
  const reason = i.labels.includes(Q.intake) ? marker?.deferReason : marker?.lastFailure?.split('\n')[0]
  item.wait = {
    kind,
    reason: typeof reason === 'string' ? reason : null,
    until: kind === 'deferred' && typeof marker?.deferUntil === 'string' ? marker.deferUntil : null,
    ...(kind === 'deferred' && marker?.wakeOn?.workflow
      ? { on: { workflow: marker.wakeOn.workflow, branch: marker.wakeOn.branch, sha: marker.wakeOn.sha ?? null } }
      : {}),
    blockers: i.blockedBy
      .filter((b) => b.state === 'OPEN')
      .map((b) => ({
        number: b.number,
        title: b.title ?? '',
        url: b.url || `https://github.com/${repo}/issues/${b.number}`,
      })),
  }
  return item
}

/** Comments a detail carries below the body; older ones are left to GitHub. */
export const DETAIL_COMMENTS = 10

/**
 * An issue of the snapshot → what canopy's reading pane shows of it: the body, cambium's state comment, and the newest
 * other comments (the snapshot's `recent`, without the state comment).
 * @param {string} repo @param {Issue} i @returns {Detail}
 */
export function detailOf(repo, i) {
  const url = i.url || `https://github.com/${repo}/issues/${i.number}`
  const sc = i.stateComment
  const status = sc
    ? {
        author: sc.author ?? null,
        body: sc.body ?? '',
        createdAt: sc.createdAt ?? null,
        updatedAt: sc.updatedAt ?? null,
        url: sc.id ? `${url}#issuecomment-${sc.id}` : url,
      }
    : null
  const others = (i.comments ?? []).filter((c) => !sc || c.id !== sc.id)
  const comments = others.slice(-DETAIL_COMMENTS).map((c) => ({
    author: c.author,
    body: c.body,
    createdAt: c.createdAt || null,
    updatedAt: null,
    url: c.id ? `${url}#issuecomment-${c.id}` : url,
  }))
  const total = Math.max((i.commentCount ?? 0) - (status ? 1 : 0), others.length)
  return {
    repo,
    number: i.number,
    title: i.title,
    url,
    state: i.state,
    author: i.author ?? null,
    body: i.body ?? '',
    createdAt: i.createdAt ?? null,
    updatedAt: i.updatedAt ?? null,
    labels: i.labels,
    status,
    comments,
    earlier: Math.max(0, total - comments.length),
  }
}

/**
 * One repo's snapshot → its board. Open queued issues by column, blocked ones in `waiting` ({@link isBlocked}; a closed one only in Promote, while it keeps
 * `q:promote`), the open `agent/*` PRs, and the open issues in no queue whose `agent/*` PR closed unmerged with no
 * open PR to replace it.
 * @param {string} repo @param {Snapshot} snap
 * @returns {Required<Pick<RepoView, 'columns' | 'prs' | 'stranded' | 'details'>>}
 */
export function boardOf(repo, snap) {
  const columns = emptyColumns()
  for (const i of snap.issues.values()) {
    const col = placeOf(i)
    if (col) columns[col].push(itemOf(repo, i, col))
  }
  const prs = snap.prs
    .filter((p) => p.state === 'OPEN')
    .map((p) => ({
      repo,
      number: p.number,
      title: p.title ?? '',
      url: p.url || `https://github.com/${repo}/pull/${p.number}`,
      branch: p.branch,
      head: p.headSha,
      draft: Boolean(p.draft),
      checks: p.checks,
      tally: tallyOf(p.counts),
      inMergeQueue: p.inMergeQueue,
      autoMerge: p.autoMerge,
      queue: p.queue ?? null,
      mergeState: p.mergeState ?? null,
      additions: p.additions ?? null,
      deletions: p.deletions ?? null,
      files: p.files ?? null,
      closes: p.closes,
      createdAt: p.createdAt ?? null,
      updatedAt: p.updatedAt ?? null,
    }))
  const covered = new Set(prs.flatMap((p) => p.closes))
  const stranded = []
  for (const p of snap.closed ?? []) {
    if (!p.branch.startsWith('agent/')) continue
    for (const n of p.closes) {
      if (n.state !== 'OPEN' || covered.has(n.number)) continue
      // An issue the snapshot holds is one cambium read for a queue or a PR; only one in no queue is stranded.
      const known = snap.issues.get(n.number)
      if (known && placeOf(known)) continue
      covered.add(n.number)
      const labels = known?.labels ?? []
      stranded.push({
        repo,
        number: n.number,
        title: n.title,
        url: n.url || `https://github.com/${repo}/issues/${n.number}`,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        labels,
        why: null,
        priority: labelValue(labels, 'priority:'),
        pr: {
          number: p.number,
          title: p.title,
          url: p.url || `https://github.com/${repo}/pull/${p.number}`,
          branch: p.branch,
          closedAt: p.closedAt,
        },
      })
    }
  }
  const shown = new Set([
    ...Object.entries(columns).flatMap(([col, items]) => (col === 'promote' ? [] : items.map((i) => i.number))),
    ...stranded.map((s) => s.number),
  ])
  const details = [...shown].flatMap((n) => {
    const i = snap.issues.get(n)
    return i ? [detailOf(repo, i)] : []
  })
  return { columns, prs, stranded, details }
}

/**
 * The queue view for this tick. A repo not read this tick keeps its board from `prev` (the last file written), marked
 * not ok with the reason; with none to keep, its board is empty.
 * @param {{ repos: string[], snaps: Map<string, Snapshot>, readErrors: Map<string, string>, now: number,
 *   tickSeconds: number, prev?: QueuesFile | null }} o
 * @returns {QueuesFile}
 */
export function queueView({ repos, snaps, readErrors, now, tickSeconds, prev = null }) {
  const at = new Date(now).toISOString()
  return {
    version: QUEUES_VERSION,
    writtenAt: at,
    tickSeconds,
    repos: repos.map((slug) => {
      const snap = snaps.get(slug)
      if (snap) return { slug, ok: true, error: null, fetchedAt: at, ...boardOf(slug, snap) }
      const error = readErrors.get(slug) ?? 'not read this tick'
      const last = prev?.repos?.find((r) => r.slug === slug)
      return last
        ? { ...last, ok: false, error }
        : { slug, ok: false, error, fetchedAt: null, columns: emptyColumns(), prs: [], stranded: [], details: [] }
    }),
  }
}

/** Write the queue view atomically: a temp file renamed over the old one. @param {string} path @param {QueuesFile} view */
export function writeQueues(path, view) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(view)}\n`)
  renameSync(tmp, path)
}
