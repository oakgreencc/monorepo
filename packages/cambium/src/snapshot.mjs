// @ts-check
/**
 * The snapshot rules, above the GitHub transport. A {@link import('./github.mjs').RawGitHub} answers with raw
 * GitHub data (GraphQL nodes); this module turns that into the {@link import('./github.mjs').Snapshot} the tick
 * reads: which issues are read, the agent PRs and the `armed` others, the `unqueued` adoption candidates, the
 * red-base repairs, the release part, and the pairing of PRs with the issues they close.
 *
 * Every filter here repeats the one the real query asks GitHub for (labels, states, branches), so an answer is
 * judged the same whether GitHub filtered it or an in-memory transport returned everything it holds. Prod
 * (`graftGitHub`) and the tests (`test/fakes.mjs`) both build snapshots through {@link snapshotGitHub}.
 */
import { projectOf, settingsOf } from './config.mjs'
import { parseMarker } from './marker.mjs'
import { Q, QUEUE_LABELS, RUNNING } from './labels.mjs'
import { baseHealthOf, REPAIR_LABEL } from './base-health.mjs'
import { parseDecideMarker } from './graphs/decide.mjs'

/** @typedef {import('./github.mjs').Issue} Issue */
/** @typedef {import('./github.mjs').PullRequest} PullRequest */
/** @typedef {import('./github.mjs').PromotionPr} PromotionPr */
/** @typedef {import('./github.mjs').Release} Release */
/** @typedef {import('./github.mjs').Snapshot} Snapshot */
/** @typedef {import('./github.mjs').ClosedPull} ClosedPull */

/** How many open issues in no queue one snapshot reads (oldest first): adoption takes them a page at a time. */
export const UNQUEUED = 20

/**
 * What a repo's snapshot reads, from the config: the transport asks for these parts, the rules judge the answer.
 * @typedef {{
 *   release: { from: string, to: string } | null, health: { branch: string, check: string } | null,
 *   adopt: boolean, ignoreLabels: string[], botLogin: string | null,
 * }} ReadPlan
 *   `release`: the promotion branches, whenever `from` ≠ `to` (on or off: the `q:promote` issues need the
 *   comparison, promotion.mjs). `health`: the base and its `requiredCheck` (base-health.mjs). `adopt`: read the
 *   unqueued issues (adopt.mjs), minus those with `ignoreLabels`. `botLogin`: when set, only that login's markers count.
 */

/** @param {import('./config.mjs').Config} config @param {string} slug @returns {ReadPlan} */
export function readPlan(config, slug) {
  const repo = projectOf(config, slug)
  const r = repo?.release
  return {
    release: r && r.from !== r.to ? { from: r.from, to: r.to } : null,
    health: repo?.requiredCheck ? { branch: repo.baseBranch, check: repo.requiredCheck } : null,
    adopt: config.intake.adopt,
    ignoreLabels: config.intake.ignoreLabels,
    botLogin: settingsOf(config, slug).botLogin,
  }
}

/** GitHub's closing keywords before a same-repo `#n` (graft's closing-refs.mjs, without cross-repo refs). */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s+#(\d+)\b/gi

/**
 * The issues a PR body says it closes. GitHub links these (`closingIssuesReferences`) only for a PR into the
 * DEFAULT branch, so a repo whose agents target another base (sektorapp: `develop`) gets nothing from GitHub;
 * cambium reads the body itself.
 * @param {string | null | undefined} body @returns {number[]}
 */
export function bodyCloses(body) {
  return [...new Set([...(body ?? '').matchAll(CLOSING)].map((m) => Number(m[1])))]
}

/** The issue an agent branch names: `agent/<n>-<slug>` or `agent/issue-<n>`. @param {string} branch */
export const branchIssue = (branch) => {
  const m = /^agent\/(?:issue-)?(\d+)(?:-|$)/.exec(branch)
  return m ? Number(m[1]) : null
}

/** cambium's PRs: an `agent/` branch. @param {string | null | undefined} branch */
const isAgent = (branch) => Boolean(branch?.startsWith('agent/'))

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

/** @param {any} n @returns {string[]} */
const labelsOf = (n) => (n?.labels?.nodes ?? []).map((/** @type {any} */ l) => l.name)

/** @param {any} field a GraphQL connection @returns {any[]} */
const nodesOf = (field) => (field?.nodes ?? []).filter(Boolean)

/**
 * The comments a marker is looked for in, oldest first: `comments` (a PR's; an issue's oldest, read only when it has
 * more than `recent` holds: github.mjs `MARKER_COMMENTS`), then those of `recent` (the newest) not among them.
 * @param {any} n an issue or PR node with `comments`, maybe `recent` @returns {any[]}
 */
function markerComments(n) {
  const oldest = nodesOf(n.comments)
  const seen = new Set(oldest.map((c) => c.databaseId))
  return [...oldest, ...nodesOf(n.recent).filter((c) => c.databaseId != null && !seen.has(c.databaseId))]
}

/**
 * The first comment holding a marker (from `botLogin` only, when set). Issues and PRs alike; `full` (issues) keeps
 * its body and times too, for canopy's reading pane.
 * @param {any} n an issue or PR node with `comments`, maybe `recent` @param {string | null} botLogin
 * @param {{ full?: boolean }} [opts]
 * @returns {{ id: number, marker: import('./marker.mjs').Marker, author: string | null, body?: string,
 *   createdAt?: string | null, updatedAt?: string | null } | null}
 */
function stateCommentOf(n, botLogin, { full = false } = {}) {
  const comment = markerComments(n).find(
    (/** @type {any} */ c) => parseMarker(c.body) && (!botLogin || c.author?.login === botLogin),
  )
  if (!comment) return null
  const found = {
    id: comment.databaseId,
    marker: /** @type {any} */ (parseMarker(comment.body)),
    author: comment.author?.login ?? null,
  }
  return full
    ? { ...found, body: comment.body ?? '', createdAt: comment.createdAt ?? null, updatedAt: comment.updatedAt ?? null }
    : found
}

/**
 * The last comment holding a `cambium:decide` marker. @param {any} n an issue node with `comments`
 * @returns {{ id: number, marker: import('./graphs/decide.mjs').DecideMarker } | null}
 */
function decideCommentOf(n) {
  const comment = markerComments(n).findLast((/** @type {any} */ c) => parseDecideMarker(c?.body))
  return comment ? { id: comment.databaseId, marker: /** @type {any} */ (parseDecideMarker(comment.body)) } : null
}

/** An issue node → {@link Issue}. @param {any} n @param {string | null} botLogin @returns {Issue} */
function toIssue(n, botLogin) {
  return {
    number: n.number,
    title: n.title ?? '',
    url: n.url ?? '',
    state: n.state,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt ?? null,
    body: n.body ?? '',
    ...(n.closedAt ? { closedAt: n.closedAt } : {}),
    author: n.author?.login ?? null,
    commentCount: [n.recent?.totalCount, n.comments?.totalCount].find((c) => typeof c === 'number') ?? null,
    labels: labelsOf(n),
    stateComment: stateCommentOf(n, botLogin, { full: true }),
    decideComment: decideCommentOf(n),
    blockedBy: nodesOf(n.blockedBy).map((/** @type {any} */ b) => ({
      number: b.number,
      state: b.state === 'OPEN' ? 'OPEN' : 'CLOSED',
      closedAt: b.closedAt ?? null,
      ...(b.title !== undefined ? { title: b.title ?? '' } : {}),
      ...(b.url !== undefined ? { url: b.url ?? '' } : {}),
    })),
    comments: nodesOf(n.recent).map((/** @type {any} */ c) => ({
      ...(c.databaseId ? { id: c.databaseId } : {}),
      author: c.author?.login ?? null,
      bot: c.author?.__typename === 'Bot',
      createdAt: c.createdAt ?? '',
      body: c.body ?? '',
    })),
  }
}

/** A requested reviewer as GitHub's merge box names it: `@login`, or `team <slug>`. @param {any} r */
const reviewerName = (r) => (r?.login ? `@${r.login}` : r?.slug ? `team ${r.slug}` : 'a code owner')

/** A PR node → {@link PullRequest}. @param {any} p @returns {PullRequest} */
function toPull(p) {
  const rollup = p.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null
  const contexts = nodesOf(rollup?.contexts)
  const failing = contexts
    .filter((/** @type {any} */ c) => FAILED.has(c.__typename === 'StatusContext' ? c.state : c.conclusion))
    .map((/** @type {any} */ c) => ({
      name: c.name ?? c.context,
      url: c.detailsUrl ?? c.targetUrl ?? null,
      summary: String(c.title ?? c.description ?? '') + (c.summary ? `\n${String(c.summary).slice(0, 800)}` : ''),
    }))
  return {
    number: p.number,
    url: p.url,
    branch: p.headRefName,
    state: p.state,
    headSha: p.headRefOid ?? null,
    branchExists: Boolean(p.headRef),
    inMergeQueue: Boolean(p.isInMergeQueue),
    autoMerge: Boolean(p.autoMergeRequest),
    autoMergeAt: p.autoMergeRequest?.enabledAt ?? null,
    checks: rollup?.state ?? null,
    failing,
    closes: [
      ...new Set([
        ...nodesOf(p.closingIssuesReferences).map((/** @type {any} */ n) => n.number),
        ...bodyCloses(p.body),
      ]),
    ],
    mergeable: p.mergeable ?? null,
    mergeState: p.mergeStateStatus ?? null,
    reviewDecision: p.reviewDecision ?? null,
    createdAt: p.createdAt ?? null,
    updatedAt: p.updatedAt ?? null,
    mergedAt: p.mergedAt ?? null,
    title: p.title ?? '',
    draft: Boolean(p.isDraft),
    queue: p.mergeQueueEntry
      ? { position: p.mergeQueueEntry.position ?? null, state: p.mergeQueueEntry.state ?? null }
      : null,
    additions: p.additions ?? null,
    deletions: p.deletions ?? null,
    files: p.changedFiles ?? null,
    counts: [
      ...(rollup?.contexts?.checkRunCountsByState ?? []),
      ...(rollup?.contexts?.statusContextCountsByState ?? []),
    ],
    base: p.baseRefName ?? null,
    approvals: nodesOf(p.latestReviews).filter((/** @type {any} */ r) => r.state === 'APPROVED').length,
    codeOwnerRequests: nodesOf(p.reviewRequests)
      .filter((/** @type {any} */ r) => r.asCodeOwner)
      .map((/** @type {any} */ r) => reviewerName(r.requestedReviewer)),
    checkNames: contexts
      .map((/** @type {any} */ c) => c.name ?? c.context)
      .filter((/** @type {any} */ n) => typeof n === 'string'),
  }
}

/** A promotion PR node → {@link PromotionPr}. @param {any} p @param {string | null} botLogin @returns {PromotionPr} */
function toPromotionPr(p, botLogin) {
  const reviews = nodesOf(p.latestReviews).map((/** @type {any} */ r) => r.state)
  return {
    number: p.number,
    url: p.url ?? '',
    title: p.title ?? '',
    state: p.state,
    createdAt: p.createdAt,
    head: p.headRefName,
    base: p.baseRefName,
    headSha: p.headRefOid ?? null,
    labels: labelsOf(p),
    approved:
      p.reviewDecision === 'APPROVED' ||
      (p.reviewDecision !== 'CHANGES_REQUESTED' &&
        reviews.includes('APPROVED') &&
        !reviews.includes('CHANGES_REQUESTED')),
    autoMerge: Boolean(p.autoMergeRequest),
    stateComment: stateCommentOf(p, botLogin),
  }
}

/**
 * The `$release` part of the answer → {@link Release}: open PRs from `from` into `to`, any PR still labelled
 * `q:promote`, and the PRs merged into `from` among the commits `from` is ahead by.
 * @param {any} repo @param {{ from: string, to: string }} branches @param {string | null} botLogin
 * @returns {Release}
 */
function releaseOf(repo, { from, to }, botLogin) {
  /** @type {Map<number, PromotionPr>} */
  const prs = new Map()
  const byRef = nodesOf(repo.promoteRef).filter(
    (p) => p.headRefName === from && p.baseRefName === to && p.state === 'OPEN',
  )
  const labelled = nodesOf(repo.promoteLabelled).filter((p) => labelsOf(p).includes(Q.promote))
  for (const p of [...byRef, ...labelled]) if (!prs.has(p.number)) prs.set(p.number, toPromotionPr(p, botLogin))
  const compare = repo.toRef?.compare ?? null
  /** @type {Map<number, { number: number, title: string }>} */
  const merged = new Map()
  for (const c of nodesOf(compare?.commits))
    for (const p of nodesOf(c.associatedPullRequests))
      if (p.baseRefName === from && p.state === 'MERGED' && !merged.has(p.number))
        merged.set(p.number, { number: p.number, title: p.title ?? '' })
  return {
    from,
    to,
    aheadBy: compare ? (compare.aheadBy ?? 0) : null,
    merged: [...merged.values()],
    prs: [...prs.values()],
    fresh: true,
  }
}

/** The `stranding` part (or the closed PRs) → {@link ClosedPull}s: closed without merging. @param {any[]} nodes */
const strandedOf = (nodes) =>
  nodes
    .filter((p) => p.state === 'CLOSED')
    .map((p) => ({
      number: p.number,
      title: p.title ?? '',
      url: p.url ?? '',
      branch: p.headRefName ?? '',
      closedAt: p.closedAt ?? null,
      closes: nodesOf(p.closingIssuesReferences).map((/** @type {any} */ i) => ({
        number: i.number,
        title: i.title ?? '',
        url: i.url ?? '',
        state: i.state,
        createdAt: i.createdAt ?? null,
        updatedAt: i.updatedAt ?? null,
      })),
    }))

/** Open with a red-base label: the repair issues (base-health.mjs). @param {any} repo @returns {number[]} */
const repairsOf = (repo) =>
  nodesOf(repo.repairs)
    .filter((n) => n.state === 'OPEN' && labelsOf(n).includes(REPAIR_LABEL))
    .map((n) => n.number)

/** In a queue: open, with a `q:*` label. @param {any} n */
const queued = (n) => n.state === 'OPEN' && labelsOf(n).some((l) => QUEUE_LABELS.includes(/** @type {any} */ (l)))

/** Waiting for promotion: closed, labelled `q:promote`. @param {any} n */
const awaiting = (n) => n.state === 'CLOSED' && labelsOf(n).includes(Q.promote)

/**
 * GraphQL `data` (the answer to the snapshot query) → {@link Snapshot}. Issues: open ones in a queue, and closed
 * ones awaiting promotion. PRs: open and merged; only `agent/*` ones go to `prs`, other open PRs with auto-merge
 * armed go to `armed`. `unqueued`: open issues in no queue, without a lease or an ignored label, oldest first.
 *
 * @param {any} data
 * @param {Partial<Pick<ReadPlan, 'botLogin' | 'release' | 'health' | 'ignoreLabels'>>} [opts]
 *   `botLogin`: when set, only that login's markers count. `release`, `health`: the parts the query asked about.
 * @returns {Snapshot}
 */
export function normalize(data, { botLogin = null, release = null, health = null, ignoreLabels = [] } = {}) {
  const root = data?.data ?? data
  const repo = root?.repository
  if (!repo) throw new Error('snapshot: no repository in the answer')
  /** @type {Map<number, Issue>} */
  const issues = new Map()
  const read = [...nodesOf(repo.issues).filter(queued), ...nodesOf(repo.awaiting).filter(awaiting)]
  for (const n of read) if (!issues.has(n.number)) issues.set(n.number, toIssue(n, botLogin))
  /** @type {PullRequest[]} */
  const prs = []
  /** @type {PullRequest[]} */
  const armed = []
  const seen = new Set()
  const pulls = [
    ...nodesOf(repo.open).filter((p) => p.state === 'OPEN'),
    ...nodesOf(repo.merged).filter((p) => p.state === 'MERGED'),
  ]
  for (const p of pulls) {
    if (!p.headRefName || seen.has(p.number)) continue
    seen.add(p.number)
    if (isAgent(p.headRefName)) prs.push(toPull(p))
    else if (p.state === 'OPEN' && p.autoMergeRequest) armed.push(toPull(p))
  }
  const skip = new Set([...QUEUE_LABELS, RUNNING, ...ignoreLabels])
  // The search is a root field of the query, beside `repository`.
  const unqueued = root.unqueued
    ? nodesOf(root.unqueued)
        .filter((n) => n.number && n.state === 'OPEN' && !issues.has(n.number))
        .filter((n) => !labelsOf(n).some((l) => skip.has(l)))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .slice(0, UNQUEUED)
        .map((n) => toIssue(n, botLogin))
    : null
  return {
    issues,
    prs,
    ...(unqueued ? { unqueued } : {}),
    ...(repo.stranding ? { closed: strandedOf(nodesOf(repo.stranding)) } : {}),
    ...(repo.open ? { armed } : {}),
    ...(release ? { release: releaseOf(repo, release, botLogin) } : {}),
    ...(health ? { base: { ...baseHealthOf(repo, health), repairs: repairsOf(repo) } } : {}),
  }
}

/**
 * The issues the snapshot has not read that PRs name: the ones they close, and for an open PR that closes none, the
 * one its branch names (the reaper pairs those). @param {Snapshot} snap @returns {number[]}
 */
export const unreadCloses = (snap) => {
  const named = snap.prs.flatMap((p) =>
    p.closes.length || p.state !== 'OPEN' ? p.closes : [branchIssue(p.branch)].filter((n) => n !== null),
  )
  return [...new Set(named.filter((n) => !snap.issues.has(n)))]
}

/**
 * Add the answer to the issues query (`i<n>` aliases) to the snapshot; a number that is not an issue (a PR, or
 * gone) is dropped from every PR's `closes`.
 * @param {Snapshot} snap @param {any} data @param {number[]} asked @param {string | null} [botLogin]
 */
export function addIssues(snap, data, asked, botLogin = null) {
  const repo = (data?.data ?? data)?.repository ?? {}
  for (const n of asked) {
    const node = repo[`i${n}`]
    if (node?.__typename === 'Issue') snap.issues.set(n, toIssue(node, botLogin))
  }
  for (const p of snap.prs) p.closes = p.closes.filter((n) => snap.issues.has(n))
  return snap
}

/** Closed PR nodes → the `agent/*` ones closed without merging. @param {any[]} nodes @returns {PullRequest[]} */
export const closedPullsOf = (nodes) => nodes.filter((p) => p?.state === 'CLOSED' && isAgent(p.headRefName)).map(toPull)

/**
 * The {@link import('./github.mjs').GitHub} the tick sees, over a raw transport: the reads run the snapshot rules,
 * every other call goes straight through.
 * @param {import('./github.mjs').RawGitHub} raw @param {import('./config.mjs').Config} config
 * @returns {import('./github.mjs').GitHub}
 */
export function snapshotGitHub(raw, config) {
  const { snapshotData, issueData, closedPullData, ...rest } = raw
  return {
    ...rest,
    async read(slug, { fresh = false } = {}) {
      const plan = readPlan(config, slug)
      const answer = await snapshotData(slug, plan, { fresh })
      const snap = normalize(answer.data, plan)
      snap.rateLimit = (answer.data?.data ?? answer.data)?.rateLimit ?? null
      if (snap.release) snap.release.fresh = answer.fresh
      const unread = unreadCloses(snap)
      if (!unread.length) return snap
      // Issues named only in PR bodies or branches (in no queue): one more read, for those.
      return addIssues(snap, await issueData(slug, unread), unread, plan.botLogin)
    },
    async readIssues(slug, numbers) {
      if (!numbers.length) return new Map()
      const data = await issueData(slug, numbers)
      return addIssues({ issues: new Map(), prs: [] }, data, numbers, readPlan(config, slug).botLogin).issues
    },
    async closedPulls(slug) {
      return closedPullsOf(await closedPullData(slug))
    },
  }
}
