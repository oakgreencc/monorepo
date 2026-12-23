// @ts-check
/**
 * The GitHub seam. The tick sees only {@link GitHub}, built by snapshot.mjs `snapshotGitHub` over a
 * {@link RawGitHub}: the transport fetches raw GitHub data, snapshot.mjs holds every rule that turns it into a
 * {@link Snapshot}. The default transport shells out to `graft` so the App identity, token cache and auth are
 * graft's (set `graft.app` in the config to act as the Clock's own App via `GRAFT_APP`).
 */
import { spawn } from 'node:child_process'
import { projectOf, settingsOf } from './config.mjs'
import { Q, QUEUE_LABELS, RUNNING } from './labels.mjs'
import { BASE_FIELDS } from './base-health.mjs'
import { bodyCloses, snapshotGitHub, UNQUEUED } from './snapshot.mjs'

/**
 * @typedef {{
 *   number: number, title: string, url: string, state: 'OPEN' | 'CLOSED', createdAt: string, body: string,
 *   labels: string[], stateComment: { id: number, marker: import('./marker.mjs').Marker, author?: string | null,
 *     body?: string, createdAt?: string | null, updatedAt?: string | null } | null,
 *   blockedBy: Blocker[], comments?: Comment[], updatedAt?: string | null,
 *   decideComment?: { id: number, marker: import('./graphs/decide.mjs').DecideMarker } | null,
 *   author?: string | null, commentCount?: number | null, closedAt?: string | null,
 * }} Issue
 *   `stateComment.author`: the login that wrote the state comment (cambium's); on an issue it also carries the
 *   comment's `body`, `createdAt` and `updatedAt`, for canopy's reading pane (queue-view.mjs `detailOf`).
 *   `comments`: the newest 20, oldest first, for human-reply detection (human-reply.mjs). `author`: who opened it.
 *   `commentCount`: all its comments, as GitHub counts them. `decideComment`: the `cambium:decide` marker of a decision
 *   on the issue (graphs/decide.mjs), from any author: drivers on other channels write as their own login.
 * @typedef {{ id?: number, author: string | null, bot: boolean, createdAt: string, body: string }} Comment
 *   `bot`: GitHub says the author is a `Bot` (an App). `id`: GitHub's database id (triage-inputs.mjs).
 * @typedef {{ number: number, state: 'OPEN' | 'CLOSED', closedAt: string | null, title?: string, url?: string }} Blocker
 *   An issue GitHub records as blocking this one (the "blocked by" relationship).
 * @typedef {{ name: string, url: string | null, summary: string }} FailingCheck
 * @typedef {{
 *   number: number, url: string, branch: string, state: 'OPEN' | 'MERGED' | 'CLOSED', headSha: string | null,
 *   branchExists: boolean, inMergeQueue: boolean, autoMerge: boolean,
 *   checks: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null, failing: FailingCheck[], closes: number[],
 *   mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null,
 *   reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null, createdAt: string | null,
 *   updatedAt?: string | null, mergedAt?: string | null, mergeState?: string | null, autoMergeAt?: string | null,
 *   title?: string, draft?: boolean, queue?: { position: number | null, state: string | null } | null,
 *   additions?: number | null, deletions?: number | null, files?: number | null, counts?: CheckCount[],
 *   base?: string | null, approvals?: number, codeOwnerRequests?: string[], checkNames?: string[],
 * }} PullRequest
 *   `title`, `draft`, `queue` (its merge-queue entry), the size and `counts` (check runs and statuses by state) are
 *   for canopy's board only (queue-view.mjs). `base`, `approvals` (latest reviews that approve),
 *   `codeOwnerRequests` (reviewers still asked for as code owners) and `checkNames` (the checks and statuses on the
 *   head) let a stalled merge name its blocker (merge-stall.mjs).
 * @typedef {{ state: string, count: number }} CheckCount
 *   `mergeable`: GitHub's conflict check against the base (UNKNOWN while it computes). `mergeState`: GitHub's
 *   `mergeStateStatus` (BLOCKED: a rule holds it, whatever its checks say). `autoMergeAt`: when auto-merge was armed. `reviewDecision`: null
 *   when the base requires no review.
 * @typedef {{
 *   number: number, url: string, title: string, state: 'OPEN' | 'MERGED' | 'CLOSED', createdAt: string,
 *   head: string, base: string, headSha: string | null, labels: string[], approved: boolean, autoMerge: boolean,
 *   stateComment: { id: number, marker: import('./marker.mjs').Marker } | null,
 * }} PromotionPr
 *   A promotion PR (`from` → `to`, or labelled `q:promote`). Its state comment is a PR (issue) comment, so it
 *   goes through the same marker read/write path as an issue's. `approved`: `reviewDecision` is APPROVED, or
 *   (no decision against it) a latest review approves and none requests changes.
 * @typedef {{
 *   from: string, to: string, aheadBy: number | null, merged: { number: number, title: string }[],
 *   prs: PromotionPr[], fresh?: boolean,
 * }} Release
 *   The repo's promotion state (when its `release` is on): how far `from` is ahead of `to` (null: `to` does not
 *   exist), the PRs merged into `from` since `to` (oldest first, from the last 100 commits ahead), and the
 *   promotion PRs: open ones from `from` to `to` plus any (open, merged or closed) still labelled `q:promote`.
 *   `fresh`: false when this tick did not read it and it is the last read's answer, kept (`release.readEveryMinutes`).
 * @typedef {{
 *   issues: Map<number, Issue>, prs: PullRequest[], release?: Release | null,
 *   base?: import('./base-health.mjs').BaseHealth,
 *   rateLimit?: { cost: number, remaining: number, resetAt: string } | null, unqueued?: Issue[],
 *   closed?: ClosedPull[], armed?: PullRequest[],
 * }} Snapshot
 *   `rateLimit`: the GraphQL budget after the snapshot read (read.mjs `read` pauses before it runs out).
 *   `unqueued`: open issues in no queue and without a lease, oldest first, at most {@link UNQUEUED}; read while
 *   `intake.adopt` is on, for adoption into `q:intake` (adopt.mjs). Not in `issues`.
 *   `closed`: the newest PRs closed without merging and the issues they would have closed, for the stranded
 *   items on canopy's board (queue-view.mjs).
 *   `armed`: open PRs that are not cambium's (no `agent/` branch) with auto-merge armed, for the stalled-merge
 *   warning (merge-stall.mjs). cambium never moves them.
 * @typedef {{
 *   requiredChecks: string[], approvals: number, codeOwners: boolean,
 *   rulesets: { id: number | null, name: string }[],
 * }} MergeRules
 *   What the base branch requires, from its rulesets (`/rules/branches/<base>`) and its branch protection when the
 *   token may read it: the required checks, the approving reviews, a code-owner review, and the rulesets that apply.
 * @typedef {{
 *   number: number, title: string, url: string, branch: string, closedAt: string | null,
 *   closes: { number: number, title: string, url: string, state: string, createdAt: string | null, updatedAt: string | null }[],
 * }} ClosedPull
 * @typedef {{
 *   held: boolean, approved: boolean, by: string | null, at: string | null, changesRequested: string | null,
 *   why: string | null,
 * }} Approval
 *   graft/src/human-approval.mjs `ApprovalState`: `at` is when `by` approved, `changesRequested` who asked for changes
 *   on this head, `why` why it is not approved.
 * @typedef {{ sha: string, behind: number, url: string | null }} GreenCommit
 *   `behind`: how many first-parent commits the ref's tip is past it. `url`: the green run.
 * @typedef {{
 *   status: 'ahead' | 'behind' | 'identical' | 'diverged', aheadBy: number, behindBy: number, files: number,
 *   commits: { sha: string, parents: string[], message: string }[],
 * }} Range
 *   `files`: how many files differ between the merge base and `head`. `commits`: oldest first, at most 250.
 *   `base`: the base branch's health, when the repo has a `requiredCheck`.
 * @typedef {{ changed: boolean, etags: Record<string, string | null>, errors: string[] }} Probe
 *   The cheap read before the snapshot ({@link probeRequests}): conditional REST GETs, each sent with the
 *   `If-None-Match` of its last answer. `changed`: any answer other than 304 (a 200, or an error, listed in
 *   `errors`). `etags`: each request's tag now (a 304 keeps the one sent; an error has none, so its request goes
 *   unconditional next time). Unchanged: nothing the snapshot reads has changed, except check results and
 *   `mergeable`, which bump no `updatedAt` (read.mjs `fullReadDue`). An authorized 304 costs no rate limit.
 * @typedef {{
 *   read(slug: string, opts?: { fresh?: boolean }): Promise<Snapshot>,
 *   probe?(slug: string, etags: Record<string, string | null>): Promise<Probe>,
 *   label(slug: string, number: number, change: { add: string[], remove: string[] }): Promise<void>,
 *   writeState(slug: string, number: number, commentId: number | null, body: string): Promise<number>,
 *   close(slug: string, number: number, body: string, opts?: { reason?: 'completed' | 'not_planned' | 'duplicate' }): Promise<void>,
 *   comment(slug: string, number: number, body: string): Promise<void>,
 *   createIssue(slug: string, issue: { title: string, body: string, labels: string[] }): Promise<{ number: number, url: string }>,
 *   deleteBranch(slug: string, branch: string): Promise<void>,
 *   openPull(slug: string, pr: { head: string, base: string, title: string, body: string }): Promise<{ number: number, url: string }>,
 *   editPull(slug: string, number: number, change: { title: string, body: string }): Promise<void>,
 *   closePull(slug: string, number: number, comment: string): Promise<void>,
 *   greenCommit(slug: string, ref: string, check: string | null, depth: number): Promise<GreenCommit | null>,
 *   compareRange(slug: string, base: string, head: string): Promise<Range>,
 *   branches(slug: string, prefix: string): Promise<string[]>,
 *   createBranch(slug: string, name: string, sha: string): Promise<void>,
 *   mergePull(slug: string, number: number): Promise<void>,
 *   approval(slug: string, number: number): Promise<Approval>,
 *   approvePull(slug: string, number: number, by: { login: string, head: string }): Promise<void>,
 *   disarmPull(slug: string, number: number): Promise<void>,
 *   behindBase(slug: string, number: number): Promise<{ behind: number, base: string }>,
 *   updatePull(slug: string, number: number): Promise<void>,
 *   linkIssue(slug: string, pr: number, issue: number): Promise<void>,
 *   addBlockedBy(slug: string, number: number, blocker: number): Promise<{ state: 'OPEN' | 'CLOSED' }>,
 *   closedPulls(slug: string): Promise<PullRequest[]>,
 *   readIssues(slug: string, numbers: number[]): Promise<Map<number, Issue>>,
 *   workflowRuns(slug: string, workflow: string, branch: string): Promise<import('./watch.mjs').WorkflowRun[]>,
 *   runFailure?(slug: string, runId: number): Promise<import('./watch.mjs').RunFailure>,
 *   mergeRules(slug: string, base: string): Promise<MergeRules>,
 *   mergeCommit(slug: string, number: number): Promise<string | null>,
 * }} GitHub
 *   `probe`: optional; without it every tick reads the full snapshot. `etags`: the last probe's, by request.
 *   `mergeRules`: what `base` requires before a merge ({@link MergeRules}); read only for a PR already stalled.
 *   `workflowRuns`: the newest completed push or schedule runs of `workflow` (file name or id) on `branch`, newest
 *   first (watch.mjs). `runFailure`: a run's failed jobs with their failed steps, and the tail of the first failed
 *   job's log (null when it cannot be read), for the issue a red watched workflow opens. `mergeCommit`: the commit a merged PR made on its base (null: not merged), for a workflow
 *   promotion signal (promotion.mjs).
 *   `greenCommit`: the newest commit on `ref`'s first-parent line, at most `depth` back, whose `check` concluded
 *   success (`check` null: the tip). `compareRange`: GitHub's compare of `base...head`. `branches`: the branch
 *   names starting with `prefix`. `createBranch`: a new branch at `sha`.
 *   `behindBase`: how many commits of its base the PR's head lacks, read live (not from the tick's snapshot), so a
 *   merge earlier in the same tick counts. `updatePull`: merge the base into the PR (`graft pr update`).
 *   `approval`: whether a person must approve the PR before it merges (`needs:approval`), and has: graft's verdict,
 *   the one its merge goes by. `approvePull`: record `login`'s approval of commit `head`. `disarmPull`: turn
 *   auto-merge off.
 *   `linkIssue`: put `Closes #<issue>` at the top of the PR's body, so the PR names the issue it closes.
 *   `addBlockedBy`: record GitHub's "blocked by" dependency of issue `number` on `blocker`; resolves the blocker's state.
 *   `closedPulls`: the newest {@link CLOSED_PULLS} `agent/*` PRs closed without merging (the rescue graph finds the
 *   issues they leave stranded). `readIssues`: these issues, whatever their labels or state; a number that is not
 *   an issue is left out.
 * @typedef {Omit<GitHub, 'read' | 'readIssues' | 'closedPulls'> & {
 *   snapshotData(slug: string, plan: import('./snapshot.mjs').ReadPlan, opts?: { fresh?: boolean }): Promise<{ data: any, fresh: boolean }>,
 *   issueData(slug: string, numbers: number[]): Promise<any>,
 *   closedPullData(slug: string): Promise<any[]>,
 * }} RawGitHub
 *   The transport under {@link GitHub}: the same writes and REST reads, and raw GraphQL answers where the GitHub
 *   reads snapshots. `snapshotData`: the answer to {@link SNAPSHOT_QUERY} for the parts `plan` asks for, every page
 *   of queued issues in one `issues` list; `fresh`: false when the release part is a kept earlier answer.
 *   `issueData`: the answer to {@link issuesQuery} (`i<n>` aliases; a number that is no issue is missing or not an
 *   `Issue`). `closedPullData`: the PR nodes of {@link CLOSED_PULLS_QUERY}.
 */

/**
 * List sizes in the snapshot, each sized by what reads it (snapshot.mjs): GitHub prices and times a query by its
 * nested `first`/`last`, so a list asks for no more than the scheduler reads (#240).
 * `ISSUES_FIRST`: the snapshot's first page of queued issues; {@link ISSUES_PAGE_QUERY} reads the rest. A smaller
 * page measured slower overall: the extra round trip costs more than the smaller query saves.
 * `CONTEXTS`: an open PR's checks and statuses, for `failing` and `checkNames` (the rollup `state` and the counts
 * cover every context). `REVIEWS`: an open PR's latest reviews and review requests, for `approvals` and
 * `codeOwnerRequests` (merge-stall.mjs), which name a reviewer or two.
 * `RECENT_COMMENTS`: an issue's newest comments, for replies and triage (`Issue.comments`) and for its state and
 * decide markers. `MARKER_COMMENTS`: an issue's oldest comments, where those markers sit (cambium writes each once,
 * then edits it), as many as the snapshot used to read for every issue, now read by {@link oldestCommentsQuery} only
 * for an issue with more than `RECENT_COMMENTS`: for any other, `recent` already holds them all.
 */
export const ISSUES_FIRST = 100
export const CONTEXTS = 25
export const REVIEWS = 10
export const MARKER_COMMENTS = 100
export const RECENT_COMMENTS = 20

/** An open PR's fields. */
const PR_FIELDS = `number url title headRefName baseRefName state headRefOid isDraft isInMergeQueue body mergeable mergeStateStatus reviewDecision createdAt updatedAt mergedAt
  additions deletions changedFiles
  headRef { id }
  autoMergeRequest { enabledAt }
  mergeQueueEntry { position state }
  latestReviews(first: ${REVIEWS}) { nodes { state } }
  reviewRequests(first: ${REVIEWS}) { nodes { asCodeOwner requestedReviewer { __typename ... on User { login } ... on Team { slug } } } }
  closingIssuesReferences(first: 5) { nodes { number } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: ${CONTEXTS}) {
    checkRunCountsByState { state count }
    statusContextCountsByState { state count }
    nodes {
    __typename
    ... on CheckRun { name conclusion detailsUrl title summary }
    ... on StatusContext { context state targetUrl description }
  } } } } } }`
/**
 * A merged PR's: what reads one (the PR graph's `merged`, deleting its branch, promotion, `lastMergeOf`, `prFor`)
 * wants its number, branch, the issues it closes and when it merged. Its checks, reviews and merge state are over,
 * and GitHub computes `mergeable`, the rollup and the reviews per PR: on 30 PRs they were half the query's time.
 */
const MERGED_PR_FIELDS = `number url title headRefName baseRefName state headRefOid isDraft body createdAt updatedAt mergedAt
  additions deletions changedFiles
  headRef { id }
  closingIssuesReferences(first: 5) { nodes { number } }`

/**
 * One query per repo per tick: the queued issues and the agent PRs with their checks; with `$release`, also the
 * promotion PRs and how far `$from` is ahead of `$to` (see {@link Release}). With `$tips`, the tips of `$from` and
 * `$to` (cheap): a change between release reads means a merge, and the next tick reads the release part.
 */
export const SNAPSHOT_QUERY = `query($owner: String!, $name: String!, $labels: [String!], $release: Boolean!, $tips: Boolean!, $from: String!, $to: String!, $health: Boolean!, $baseRef: String!, $check: String!, $adopt: Boolean!, $unqueued: String!) {
  unqueued: search(query: $unqueued, type: ISSUE, first: ${UNQUEUED}) @include(if: $adopt) { nodes { ... on Issue { ...I } } }
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    issues(labels: $labels, states: OPEN, first: ${ISSUES_FIRST}, orderBy: { field: CREATED_AT, direction: ASC }) { pageInfo { hasNextPage endCursor } nodes { ...I } }
    open: pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PR_FIELDS} } }
    merged: pullRequests(states: MERGED, first: 30, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${MERGED_PR_FIELDS} } }
    promoteRef: pullRequests(headRefName: $from, baseRefName: $to, states: OPEN, first: 10) @include(if: $release) { nodes { ...P } }
    promoteLabelled: pullRequests(labels: ["${Q.promote}"], first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) @include(if: $release) { nodes { ...P } }
    awaiting: issues(labels: ["${Q.promote}"], states: CLOSED, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) @include(if: $release) { nodes { ...I } }
    fromTip: ref(qualifiedName: $from) @include(if: $tips) { target { oid } }
    toTip: ref(qualifiedName: $to) @include(if: $tips) { target { oid } }
    toRef: ref(qualifiedName: $to) @include(if: $release) {
      compare(headRef: $from) {
        aheadBy
        commits(last: 100) { nodes { associatedPullRequests(first: 3) { nodes { number title baseRefName state } } } }
      }
    }
    stranding: pullRequests(states: CLOSED, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number title url state headRefName closedAt closingIssuesReferences(first: 5) { nodes { number title url state createdAt updatedAt } } }
    }
    ${BASE_FIELDS}
  }
}
fragment I on Issue {
  number title url state createdAt updatedAt closedAt body
  author { login }
  labels(first: 30) { nodes { name } }
  blockedBy(first: 20) { nodes { number title url state closedAt } }
  recent: comments(last: ${RECENT_COMMENTS}) { totalCount nodes { databaseId createdAt updatedAt body author { login __typename } } }
}
fragment P on PullRequest {
  number url title state createdAt headRefName baseRefName headRefOid reviewDecision
  autoMergeRequest { enabledAt }
  latestReviews(first: 20) { nodes { state } }
  labels(first: 30) { nodes { name } }
  comments(first: 100) { nodes { databaseId body author { login } } }
}`

/**
 * The search for open issues in no queue and without a lease, oldest first, minus those carrying `ignore` labels.
 * @param {string} slug @param {string[]} [ignore]
 */
export const unqueuedSearch = (slug, ignore = []) =>
  [
    `repo:${slug}`,
    'is:issue',
    'is:open',
    ...[...QUEUE_LABELS, RUNNING, ...ignore].map((l) => `-label:"${l}"`),
    'sort:created-asc',
  ].join(' ')

/** The issues `numbers`, by alias (snapshot.mjs `addIssues`). @param {number[]} numbers */
export const issuesQuery = (numbers) =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${numbers
    .map((n) => `i${n}: issueOrPullRequest(number: ${n}) { __typename ... on Issue { ...I } }`)
    .join(' ')} } }
${SNAPSHOT_QUERY.slice(SNAPSHOT_QUERY.indexOf('fragment I on Issue'), SNAPSHOT_QUERY.indexOf('fragment P on'))}`

/**
 * The probe's requests, by name: whether anything {@link SNAPSHOT_QUERY} reads may have changed. The newest-updated
 * issue or PR (the issues list holds both), whatever its state or labels, so one that left the queue (closed,
 * merged, unlabelled) or a new one (for adoption) counts; and the head of each branch the snapshot compares
 * (`base`, and the release's `from` and `to`).
 * @param {string} slug @param {{ base: string, from?: string, to?: string }} branches
 * @returns {Record<string, string>}
 */
export function probeRequests(slug, branches) {
  const ref = (/** @type {string} */ b) =>
    `/repos/${slug}/git/ref/heads/${b.split('/').map(encodeURIComponent).join('/')}`
  return {
    issues: `/repos/${slug}/issues?state=all&sort=updated&direction=desc&per_page=1`,
    base: ref(branches.base),
    ...(branches.from ? { from: ref(branches.from) } : {}),
    ...(branches.to ? { to: ref(branches.to) } : {}),
  }
}

/**
 * `graft api --include` output → the status and the `ETag`.
 * @param {string} text @returns {{ status: number, etag: string | null }}
 */
export function parseIncluded(text) {
  const [head] = String(text).split(/\r?\n\r?\n/, 1)
  const [line, ...headers] = head.split(/\r?\n/)
  const status = Number(/^HTTP\S*\s+(\d{3})/.exec(line)?.[1])
  if (!status) throw new Error(`probe: no status line in ${JSON.stringify(line?.slice(0, 80))}`)
  const etag = headers.find((h) => /^etag\s*:/i.test(h))
  return { status, etag: etag ? etag.slice(etag.indexOf(':') + 1).trim() : null }
}

/**
 * The oldest {@link MARKER_COMMENTS} comments of the issues `numbers`, by alias (`i<n>`): what the snapshot leaves
 * out of an issue with more comments than `recent` holds.
 * @param {number[]} numbers
 */
export const oldestCommentsQuery = (numbers) =>
  `query($owner: String!, $name: String!) { rateLimit { cost remaining resetAt } repository(owner: $owner, name: $name) { ${numbers
    .map(
      (n) =>
        `i${n}: issue(number: ${n}) { comments(first: ${MARKER_COMMENTS}) { nodes { databaseId createdAt updatedAt body author { login } } } }`,
    )
    .join(' ')} } }`

/** The queued issues after `$after`: the snapshot's first page holds {@link ISSUES_FIRST}, a busy repo has more. */
export const ISSUES_PAGE_QUERY = `query($owner: String!, $name: String!, $labels: [String!], $after: String) { rateLimit { cost remaining resetAt } repository(owner: $owner, name: $name) {
    issues(labels: $labels, states: OPEN, first: 100, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) { pageInfo { hasNextPage endCursor } nodes { ...I } }
} }
${SNAPSHOT_QUERY.slice(SNAPSHOT_QUERY.indexOf('fragment I on Issue'), SNAPSHOT_QUERY.indexOf('fragment P on'))}`

/** How many closed-unmerged PRs {@link CLOSED_PULLS_QUERY} reads, newest first. */
export const CLOSED_PULLS = 50

/** The newest closed (unmerged) PRs, for the rescue graph. */
export const CLOSED_PULLS_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
    closed: pullRequests(states: CLOSED, first: ${CLOSED_PULLS}, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PR_FIELDS} } }
} }
`

/** Pages read past the first: 10 × 100 more queued issues per repo is far past any real queue. */
const MAX_ISSUE_PAGES = 10

/** The fields of the snapshot's `$release` part, kept between release reads. */
const RELEASE_FIELDS = /** @type {const} */ (['promoteRef', 'promoteLabelled', 'awaiting', 'toRef'])

/** The tips of `from` and `to` in an answer, as one comparable string. @param {any} repo */
const tipsOf = (repo) => `${repo?.fromTip?.target?.oid ?? ''}:${repo?.toTip?.target?.oid ?? ''}`

/**
 * What a base requires, from the answers of `/rules/branches/<base>` (rules), the rulesets' own reads (for their
 * names) and the branch protection (null when unreadable). Pure.
 * @param {any[]} rules @param {Map<number, string>} names @param {any} protection @returns {MergeRules}
 */
export function mergeRulesOf(rules, names, protection) {
  /** @type {Set<string>} */
  const checks = new Set()
  let approvals = 0
  let codeOwners = false
  /** @type {Map<number, string>} */
  const rulesets = new Map()
  for (const r of rules ?? []) {
    const p = r?.parameters ?? {}
    if (r?.type === 'pull_request') {
      approvals = Math.max(approvals, Number(p.required_approving_review_count ?? 0))
      codeOwners ||= Boolean(p.require_code_owner_review)
    }
    if (r?.type === 'required_status_checks')
      for (const c of p.required_status_checks ?? []) if (c?.context) checks.add(c.context)
    if (typeof r?.ruleset_id === 'number')
      rulesets.set(r.ruleset_id, names.get(r.ruleset_id) ?? `ruleset ${r.ruleset_id}`)
  }
  const reviews = protection?.required_pull_request_reviews
  if (reviews) {
    approvals = Math.max(approvals, Number(reviews.required_approving_review_count ?? 0))
    codeOwners ||= Boolean(reviews.require_code_owner_reviews)
  }
  const status = protection?.required_status_checks
  for (const c of [...(status?.contexts ?? []), ...(status?.checks ?? []).map((/** @type {any} */ x) => x?.context)])
    if (typeof c === 'string') checks.add(c)
  return {
    requiredChecks: [...checks],
    approvals,
    codeOwners,
    rulesets: [...rulesets].map(([id, name]) => ({ id, name })),
  }
}

/**
 * Run a command, resolve its stdout; reject with its stderr on a non-zero exit.
 *
 * @typedef {(cmd: string, args: string[], opts?: { input?: string, cwd?: string, env?: NodeJS.ProcessEnv }) => Promise<string>} Exec
 * @type {Exec}
 */
export function exec(cmd, args, { input, cwd, env } = {}) {
  return new Promise((resolveOut, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolveOut(out) : reject(new Error(`${cmd} ${args[0]} exited ${code}: ${err.trim() || out.trim()}`)),
    )
    // A child that exits without reading stdin (EPIPE) is judged by its exit code, not by the write.
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

/**
 * The default {@link GitHub}: every call is one `graft` invocation.
 *
 * The `$release` part of a repo's snapshot (promotion: `from` ≠ `to`) is read every `release.readEveryMinutes`;
 * between reads the last answer is kept in memory and reused (its {@link Release} `fresh: false`). A read is
 * forced on the next tick when the tips of `from` or `to` moved (a merge), when cambium wrote to a promotion PR,
 * or by `read(slug, { fresh: true })`. A write to a kept `q:promote` issue drops it from the kept answer.
 *
 * The reads return raw data ({@link RawGitHub}); snapshot.mjs `snapshotGitHub` makes them a {@link GitHub}.
 *
 * @param {{ config: import('./config.mjs').Config, exec?: Exec, now?: () => number }} opts
 * @returns {GitHub}
 */
export function graftGitHub({ config, exec: run = exec, now = Date.now }) {
  const envOf = (/** @type {string} */ slug) => {
    const app = settingsOf(config, slug).graftApp
    return { ...process.env, ...(app ? { GRAFT_APP: app } : {}) }
  }
  const cwdOf = (/** @type {string} */ slug) => projectOf(config, slug)?.path
  const graft = (/** @type {string} */ slug, /** @type {string[]} */ args, input = undefined) =>
    run(config.graft.command, [...args, '--repo', slug], { input, cwd: cwdOf(slug), env: envOf(slug) })
  const json = async (/** @type {Promise<string>} */ p) => JSON.parse(await p)
  /** @type {Map<string, { at: number, tips: string, part: Record<string, any>, dirty: boolean }>} */
  const kept = new Map()
  /** A write to issue or PR `number`: a kept promotion PR → read next tick; a kept awaiting issue → drop it. */
  const touch = (/** @type {string} */ slug, /** @type {number} */ number) => {
    const k = kept.get(slug)
    if (!k) return
    const has = (/** @type {any} */ field) => (field?.nodes ?? []).some((/** @type {any} */ n) => n?.number === number)
    if (has(k.part.promoteRef) || has(k.part.promoteLabelled)) k.dirty = true
    if (has(k.part.awaiting))
      k.part.awaiting = {
        ...k.part.awaiting,
        nodes: k.part.awaiting.nodes.filter((/** @type {any} */ n) => n?.number !== number),
      }
  }
  /** A write to the promotion (a PR opened, merged, closed, edited, a branch made): read next tick. */
  const dirty = (/** @type {string} */ slug) => {
    const k = kept.get(slug)
    if (k) k.dirty = true
  }
  /**
   * Issue nodes with more comments than `recent` holds get their oldest as `comments` (where the markers sit), in
   * one more query; most issues have fewer, and then none is made. Resolves that query's `rateLimit`, if any.
   * @param {string} slug @param {any[]} nodes @returns {Promise<any>}
   */
  const addOldestComments = async (slug, nodes) => {
    const long = nodes.filter((n) => n && !n.comments && (n.recent?.totalCount ?? 0) > RECENT_COMMENTS)
    if (!long.length) return null
    const [owner, name] = slug.split('/')
    const numbers = [...new Set(long.map((n) => n.number))]
    const vars = JSON.stringify({ owner, name })
    const answer = await json(graft(slug, ['graphql', oldestCommentsQuery(numbers), '--vars', vars]))
    const repo = (answer?.data ?? answer)?.repository ?? {}
    for (const n of long) n.comments = repo[`i${n.number}`]?.comments ?? null
    return (answer?.data ?? answer)?.rateLimit ?? null
  }

  /** The answer to {@link issuesQuery}; a number that resolves to nothing fails the whole query: then one at a time. */
  const issueData = async (/** @type {string} */ slug, /** @type {number[]} */ numbers) => {
    const [owner, name] = slug.split('/')
    const ask = (/** @type {number[]} */ ns) =>
      json(graft(slug, ['graphql', issuesQuery(ns), '--vars', JSON.stringify({ owner, name })]))
    const data = await ask(numbers).catch(async () => {
      const one = await Promise.all(numbers.map((n) => ask([n]).catch(() => null)))
      return { repository: Object.assign({}, ...one.map((d) => d?.repository ?? {})) }
    })
    const repo = (data?.data ?? data)?.repository ?? {}
    await addOldestComments(
      slug,
      Object.values(repo).filter((n) => n?.__typename === 'Issue'),
    )
    return data
  }

  /** @type {RawGitHub} */
  const raw = {
    async snapshotData(slug, { release, health, adopt, ignoreLabels }, { fresh = false } = {}) {
      const [owner, name] = slug.split('/')
      const r = projectOf(config, slug)?.release
      // The release part is read every `readEveryMinutes`, else kept.
      const k = release ? kept.get(slug) : undefined
      const due = Boolean(r && release && (fresh || !k || k.dirty || now() - k.at >= r.readEveryMinutes * 60_000))
      const branches = release ?? { from: '', to: '' }
      const vars = JSON.stringify({
        owner,
        name,
        labels: QUEUE_LABELS,
        release: due,
        tips: Boolean(release),
        ...branches,
        health: Boolean(health),
        baseRef: health ? `refs/heads/${health.branch}` : '',
        check: health?.check ?? '',
        adopt,
        unqueued: adopt ? unqueuedSearch(slug, ignoreLabels) : '',
      })
      const data = await json(graft(slug, ['graphql', SNAPSHOT_QUERY, '--vars', vars]))
      const root = data?.data ?? data
      const answered = root?.repository
      // The snapshot's `rateLimit` covers every query of the read: their costs add up, the budget left is the last.
      const charge = (/** @type {any} */ rl) => {
        if (root && rl) root.rateLimit = { ...rl, cost: (root.rateLimit?.cost ?? 0) + (rl.cost ?? 0) }
      }
      // More than ISSUES_FIRST queued issues: follow the cursor, or the newest ones are never scheduled or watched.
      const issues = answered?.issues
      for (let page = 0, info = issues?.pageInfo; info?.hasNextPage && page < MAX_ISSUE_PAGES; page++) {
        const pageVars = JSON.stringify({ owner, name, labels: QUEUE_LABELS, after: info.endCursor })
        const next = await json(graft(slug, ['graphql', ISSUES_PAGE_QUERY, '--vars', pageVars]))
        const more = (next?.data ?? next)?.repository?.issues
        charge((next?.data ?? next)?.rateLimit)
        issues.nodes.push(...(more?.nodes ?? []))
        info = more?.pageInfo
      }
      charge(
        await addOldestComments(slug, [
          ...(answered?.issues?.nodes ?? []),
          ...(answered?.awaiting?.nodes ?? []),
          ...(root?.unqueued?.nodes ?? []),
        ]),
      )
      if (release && answered) {
        const tips = tipsOf(answered)
        if (due) {
          const part = Object.fromEntries(RELEASE_FIELDS.map((f) => [f, structuredClone(answered[f] ?? null)]))
          kept.set(slug, { at: now(), tips, part, dirty: false })
        } else if (k) {
          // `from` or `to` moved since the kept read: a merge. Read the release part on the next tick.
          if (tips !== k.tips) k.dirty = true
          Object.assign(answered, structuredClone(k.part))
        }
      }
      return { data, fresh: due }
    },
    issueData,
    async probe(slug, etags) {
      const repo = projectOf(config, slug)
      const r = repo?.release
      const release = r && r.from !== r.to ? r : null
      const requests = probeRequests(slug, {
        base: repo?.baseBranch ?? 'main',
        ...(release ? { from: release.from, to: release.to } : {}),
      })
      /** @type {Probe} */
      const out = { changed: false, etags: {}, errors: [] }
      await Promise.all(
        Object.entries(requests).map(async ([name, path]) => {
          const was = etags[name] ?? null
          const ask = ['api', 'GET', path, '--include', ...(was ? ['--header', `If-None-Match: ${was}`] : [])]
          try {
            const { status, etag } = parseIncluded(await graft(slug, ask))
            if (status === 304 && was) out.etags[name] = was
            else {
              out.changed = true
              out.etags[name] = status === 200 ? etag : null
            }
          } catch (err) {
            out.changed = true
            out.etags[name] = null
            out.errors.push(`${name}: ${/** @type {Error} */ (err)?.message ?? err}`)
          }
        }),
      )
      return out
    },
    async label(slug, number, { add, remove }) {
      if (!add.length && !remove.length) return
      touch(slug, number)
      await graft(slug, [
        'issue',
        'label',
        String(number),
        ...(add.length ? ['--add', add.join(',')] : []),
        ...(remove.length ? ['--remove', remove.join(',')] : []),
      ])
    },
    async writeState(slug, number, commentId, body) {
      touch(slug, number)
      if (commentId) {
        const path = `/repos/${slug}/issues/comments/${commentId}`
        await graft(slug, ['api', 'PATCH', path, '--body', JSON.stringify({ body })])
        return commentId
      }
      const made = await json(graft(slug, ['issue', 'comment', String(number), '--body-file', '-'], body))
      return made.id
    },
    async close(slug, number, body, { reason } = {}) {
      touch(slug, number)
      await graft(
        slug,
        ['issue', 'close', String(number), '--body-file', '-', ...(reason ? ['--reason', reason] : [])],
        body,
      )
    },
    async comment(slug, number, body) {
      touch(slug, number)
      await graft(slug, ['issue', 'comment', String(number), '--body-file', '-'], body)
    },
    async createIssue(slug, { title, body, labels }) {
      const args = [
        'issue',
        'create',
        '--title',
        title,
        '--body-file',
        '-',
        ...(labels.length ? ['--labels', labels.join(',')] : []),
      ]
      return json(graft(slug, args, body))
    },
    async deleteBranch(slug, branch) {
      await graft(slug, ['api', 'DELETE', `/repos/${slug}/git/refs/heads/${branch}`])
    },
    async openPull(slug, { head, base, title, body }) {
      dirty(slug)
      const path = `/repos/${slug}/pulls`
      const made = await json(graft(slug, ['api', 'POST', path, '--body', JSON.stringify({ head, base, title, body })]))
      return { number: made.number, url: made.html_url }
    },
    async greenCommit(slug, ref, check, depth) {
      let commit = await json(graft(slug, ['api', 'GET', `/repos/${slug}/commits/${encodeURIComponent(ref)}`]))
      for (let behind = 0; commit && behind < depth; behind++) {
        if (!check) return { sha: commit.sha, behind, url: null }
        const path = `/repos/${slug}/commits/${commit.sha}/check-runs?check_name=${encodeURIComponent(check)}&per_page=100`
        const runs = (await json(graft(slug, ['api', 'GET', path]))).check_runs ?? []
        const newest = runs
          .filter((/** @type {any} */ r) => r.name === check)
          .reduce((/** @type {any} */ a, /** @type {any} */ r) => (a && a.id >= r.id ? a : r), null)
        if (newest?.status === 'completed' && newest.conclusion === 'success')
          return { sha: commit.sha, behind, url: newest.html_url ?? null }
        const parent = commit.parents?.[0]?.sha
        commit = parent ? await json(graft(slug, ['api', 'GET', `/repos/${slug}/commits/${parent}`])) : null
      }
      return null
    },
    async compareRange(slug, base, head) {
      const path = `/repos/${slug}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`
      const c = await json(graft(slug, ['api', 'GET', path]))
      return {
        status: c.status,
        aheadBy: Number(c.ahead_by ?? 0),
        behindBy: Number(c.behind_by ?? 0),
        files: (c.files ?? []).length,
        commits: (c.commits ?? []).map((/** @type {any} */ x) => ({
          sha: x.sha,
          parents: (x.parents ?? []).map((/** @type {any} */ p) => p.sha),
          message: x.commit?.message ?? '',
        })),
      }
    },
    async branches(slug, prefix) {
      const path = `/repos/${slug}/git/matching-refs/heads/${prefix}`
      const refs = await json(graft(slug, ['api', 'GET', path, '--paginate']))
      return refs.map((/** @type {any} */ r) => String(r.ref).replace(/^refs\/heads\//, ''))
    },
    async createBranch(slug, name, sha) {
      dirty(slug)
      const body = JSON.stringify({ ref: `refs/heads/${name}`, sha })
      await graft(slug, ['api', 'POST', `/repos/${slug}/git/refs`, '--body', body])
    },
    async editPull(slug, number, { title, body }) {
      dirty(slug)
      await graft(slug, ['api', 'PATCH', `/repos/${slug}/pulls/${number}`, '--body', JSON.stringify({ title, body })])
    },
    async closePull(slug, number, comment) {
      dirty(slug)
      await graft(slug, ['issue', 'comment', String(number), '--body-file', '-'], comment)
      await graft(slug, ['api', 'PATCH', `/repos/${slug}/pulls/${number}`, '--body', '{"state":"closed"}'])
    },
    // Through graft's merge policy, as an agent's merge would: auto-merge, or a merge now when the PR is clean.
    async mergePull(slug, number) {
      touch(slug, number)
      await graft(slug, ['pr', 'merge', String(number), '--auto'])
    },
    async approval(slug, number) {
      return json(graft(slug, ['pr', 'approval', String(number)]))
    },
    async approvePull(slug, number, { login, head }) {
      touch(slug, number)
      await graft(slug, ['pr', 'approve', String(number), '--as', login, '--head', head])
    },
    async disarmPull(slug, number) {
      await graft(slug, ['pr', 'disarm', String(number)])
    },
    async behindBase(slug, number) {
      const pr = await json(graft(slug, ['api', 'GET', `/repos/${slug}/pulls/${number}`]))
      const base = pr.base.ref
      const cmp = await json(
        graft(slug, ['api', 'GET', `/repos/${slug}/compare/${encodeURIComponent(base)}...${pr.head.sha}`]),
      )
      return { behind: Number(cmp.behind_by ?? 0), base }
    },
    async updatePull(slug, number) {
      await graft(slug, ['pr', 'update', String(number)])
    },
    async workflowRuns(slug, workflow, branch) {
      const q = `branch=${encodeURIComponent(branch)}&status=completed&exclude_pull_requests=true&per_page=10`
      const path = `/repos/${slug}/actions/workflows/${encodeURIComponent(workflow)}/runs?${q}`
      const data = await json(graft(slug, ['api', 'GET', path]))
      return (data?.workflow_runs ?? [])
        .filter((/** @type {any} */ r) => r.event !== 'pull_request' && r.head_branch === branch)
        .map((/** @type {any} */ r) => ({
          id: r.id,
          url: r.html_url,
          sha: r.head_sha,
          conclusion: String(r.conclusion ?? ''),
          at: r.updated_at ?? r.created_at,
        }))
    },
    async runFailure(slug, runId) {
      const path = `/repos/${slug}/actions/runs/${runId}/jobs?filter=latest&per_page=100`
      const data = await json(graft(slug, ['api', 'GET', path]))
      const jobs = (data?.jobs ?? [])
        .filter((/** @type {any} */ j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')
        .map((/** @type {any} */ j) => ({
          id: j.id,
          name: String(j.name ?? ''),
          url: j.html_url ?? null,
          steps: (j.steps ?? [])
            .filter((/** @type {any} */ s) => s.conclusion === 'failure' || s.conclusion === 'timed_out')
            .map((/** @type {any} */ s) => String(s.name ?? '')),
        }))
      /** @type {string | null} */
      let log = null
      if (jobs[0])
        log = await graft(slug, ['api', 'GET', `/repos/${slug}/actions/jobs/${jobs[0].id}/logs`]).catch(() => null)
      return { jobs, log }
    },
    async mergeRules(slug, base) {
      const ref = encodeURIComponent(base)
      const rules = await json(graft(slug, ['api', 'GET', `/repos/${slug}/rules/branches/${ref}`]))
      const ids = [...new Set((rules ?? []).map((/** @type {any} */ r) => r?.ruleset_id).filter(Number.isInteger))]
      /** @type {Map<number, string>} */
      const names = new Map()
      for (const id of ids) {
        const set = await json(graft(slug, ['api', 'GET', `/repos/${slug}/rulesets/${id}`])).catch(() => null)
        if (set?.name) names.set(id, set.name)
      }
      // Branch protection needs admin to read; a token without it still has the rulesets.
      const path = `/repos/${slug}/branches/${ref}/protection`
      const protection = await json(graft(slug, ['api', 'GET', path])).catch(() => null)
      return mergeRulesOf(rules, names, protection)
    },
    async mergeCommit(slug, number) {
      const pr = await json(graft(slug, ['api', 'GET', `/repos/${slug}/pulls/${number}`]))
      return pr?.merged_at && pr.merge_commit_sha ? String(pr.merge_commit_sha) : null
    },
    async linkIssue(slug, pr, issue) {
      const path = `/repos/${slug}/pulls/${pr}`
      const { body } = await json(graft(slug, ['api', 'GET', path]))
      if (bodyCloses(body).includes(issue)) return
      const linked = `Closes #${issue}${body ? `\n\n${body}` : ''}`
      await graft(slug, ['api', 'PATCH', path, '--body', JSON.stringify({ body: linked })])
    },
    async closedPullData(slug) {
      const [owner, name] = slug.split('/')
      const data = await json(graft(slug, ['graphql', CLOSED_PULLS_QUERY, '--vars', JSON.stringify({ owner, name })]))
      return (data?.data ?? data)?.repository?.closed?.nodes ?? []
    },
    async addBlockedBy(slug, number, blocker) {
      // The dependencies API takes the blocker's database id, not its number.
      const b = await json(graft(slug, ['api', 'GET', `/repos/${slug}/issues/${blocker}`]))
      const path = `/repos/${slug}/issues/${number}/dependencies/blocked_by`
      await graft(slug, ['api', 'POST', path, '--body', JSON.stringify({ issue_id: b.id })])
      return { state: b.state === 'open' ? 'OPEN' : 'CLOSED' }
    },
  }
  return snapshotGitHub(raw, config)
}
