// @ts-check
/**
 * Fakes for the tick: a stateful GitHub (the raw transport under the real snapshot rules), a clock, a spawner and
 * a process table. Not a test file.
 */
import { resolveConfig, settingsOf } from '../src/config.mjs'
import { resolveConvention } from '../src/convention.mjs'
import { parseDecideMarker } from '../src/graphs/decide.mjs'
import { parseAnswer } from '../src/human-reply.mjs'
import { parseMarker } from '../src/marker.mjs'
import { snapshotGitHub } from '../src/snapshot.mjs'
import { openStore } from '../src/store.mjs'

export const SLUG = 'o/r'

export const T0 = Date.parse('2026-11-16T12:00:00Z')

/** The login the fake writes cambium's comments as, unless the config names a `botLogin`. */
export const BOT_LOGIN = 'cambium[bot]'

/**
 * @typedef {{ number: number, title?: string, state?: 'OPEN' | 'CLOSED', createdAt?: string, body?: string,
 *   labels?: string[], comment?: { id: number, body: string } | null,
 *   blockedBy?: import('../src/github.mjs').Blocker[], comments?: import('../src/github.mjs').Comment[] }} FakeIssue
 *   `blockedBy`: a blocker that is also an issue here reads with that issue's state, as on GitHub. `comment`: the
 *   state comment, written by the bot; `comments`: the other comments (the newest 20 are the issue's recent ones).
 * @typedef {Partial<import('../src/github.mjs').PullRequest> & { number: number, closes?: number[], behind?: number,
 *   approval?: { sha: string, by: string, at: string }, held?: boolean, changesBy?: string,
 *   labels?: string[], approved?: boolean, body?: string, comment?: { id: number, body: string } | null,
 *   comments?: import('../src/github.mjs').Comment[] }} FakePr
 *   `behind`: commits of its base the head lacks (`behindBase`); `updatePull` zeroes it and moves the head.
 *   `approval`: the approval graft would find, `{ sha, by, at }`; `held`: held though its issue has no label (an App
 *   took it off); `changesBy`: who requested changes on this head.
 *   `labels`, `comment` (its state comment), `comments`: a PR is an issue too. `approved`: one approving review
 *   (`approvals` counts them).
 */

/** A connection of GraphQL nodes. @template T @param {T[]} nodes */
const conn = (nodes) => ({ nodes })

/** A requested code-owner reviewer as GitHub names it, from the name the snapshot gives it. @param {string} name */
const reviewerNode = (name) => ({
  asCodeOwner: true,
  requestedReviewer: name.startsWith('@')
    ? { __typename: 'User', login: name.slice(1) }
    : name.startsWith('team ')
      ? { __typename: 'Team', slug: name.slice(5) }
      : null,
})

/**
 * A base-branch history node (base-health.mjs): `run` is the `check` run's [status, conclusion] in a suite for
 * `branch`, or null for none.
 * @param {string} oid @param {[string, string | null] | null} run @param {number} [pr] @param {string} [branch]
 */
export const baseCommit = (oid, run, pr = 0, branch = 'main') => ({
  oid,
  messageHeadline: `merge ${oid}`,
  associatedPullRequests: conn(pr ? [{ number: pr }] : []),
  checkSuites: conn(
    run
      ? [
          {
            branch: { name: branch },
            checkRuns: conn([{ status: run[0], conclusion: run[1], detailsUrl: `https://ci/${oid}` }]),
          },
        ]
      : [],
  ),
})

/**
 * The complete in-memory GitHub: a {@link import('../src/github.mjs').RawGitHub} over stored issues, PRs, refs and
 * runs, behind the same snapshot rules as prod (snapshot.mjs `snapshotGitHub`). Reads return everything stored as
 * raw GraphQL nodes; which of it the snapshot keeps is snapshot.mjs's to say. State comments are rendered and
 * re-parsed through the real marker code.
 * @param {{ issues?: FakeIssue[], prs?: FakePr[], config?: import('../src/config.mjs').Config }} [seed]
 */
export function fakeGitHub({
  issues = [],
  prs = [],
  config = resolveConfig({ repos: [{ slug: SLUG, path: '/repo' }] }),
} = {}) {
  const botLogin = settingsOf(config, SLUG).botLogin ?? BOT_LOGIN
  /** @type {Map<number, Required<FakeIssue>>} */
  const store = new Map()
  for (const i of issues)
    store.set(i.number, {
      title: `Issue ${i.number}`,
      state: 'OPEN',
      createdAt: new Date(T0 - (1000 - i.number) * 60_000).toISOString(),
      body: `Body of ${i.number}`,
      labels: [],
      comment: null,
      blockedBy: [],
      comments: [],
      ...i,
    })
  /** @param {FakePr} p @returns {FakePr & import('../src/github.mjs').PullRequest} */
  const newPull = (p) => ({
    url: `https://github.com/${SLUG}/pull/${p.number}`,
    branch: `agent/issue-${p.closes?.[0]}`,
    state: 'OPEN',
    headSha: 'sha1aaaaaaa',
    branchExists: true,
    inMergeQueue: false,
    autoMerge: true,
    checks: 'PENDING',
    failing: [],
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    createdAt: new Date(T0).toISOString(),
    labels: [],
    comment: null,
    comments: [],
    ...p,
    closes: [...(p.closes ?? [])],
  })
  const pulls = prs.map(newPull)
  /** @type {{ op: string, args: any[] }[]} */
  const calls = []
  let nextComment = 1000
  /** When set, the next `writeState` of a `cambium:decide` marker throws it (once): a crash before the write. @type {{ decideWrite: Error | null }} */
  const crash = { decideWrite: null }
  /** The time new comments and PRs are created at (tests that post comments set it to their clock). */
  const commentClock = { now: () => T0 }
  /** cambium's own comments: a decide marker is a comment of its own, as on GitHub (the state comment is apart). */
  const own = (
    /** @type {{ comments: import('../src/github.mjs').Comment[] }} */ i,
    /** @type {number | null} */ id,
    /** @type {string} */ body,
  ) => {
    const c = i.comments.find((x) => x.id === id)
    if (c) c.body = body
    else
      i.comments.push({
        id: id ?? nextComment++,
        author: BOT_LOGIN,
        bot: true,
        createdAt: new Date(commentClock.now()).toISOString(),
        body,
      })
    return /** @type {number} */ (c?.id ?? i.comments.at(-1)?.id)
  }
  /**
   * `missingLabels`: labels the repo lacks; adding one is refused as graft refuses it. `probe`: the probe throws it.
   * `probeErrors`: the probe requests that fail (a 502).
   * @type {{ readError: Error | null, labelError: Error | null, hang: boolean, mergeError: Error | null, approvalError: Error | null, updateError: Error | null, runsError: Error | null, rulesError: Error | null, probe: Error | null, probeErrors: Set<string>, missingLabels: Set<string> }}
   */
  const faults = {
    readError: null,
    labelError: null,
    hang: false,
    mergeError: null,
    approvalError: null,
    updateError: null,
    runsError: null,
    rulesError: null,
    probe: null,
    probeErrors: new Set(),
    missingLabels: new Set(),
  }
  /**
   * `history`: the base branch's commits, newest first, as GraphQL history nodes ({@link baseCommit}); null: the
   * base has none to read. `rateLimit`: the GraphQL budget the snapshot answer reports, or null.
   * @type {{ history: any[] | null, rateLimit: { cost: number, remaining: number, resetAt: string } | null }}
   */
  const health = { history: null, rateLimit: null }
  /**
   * The comparison of the promotion branches: how far `to` is behind `from` (null: `to` does not exist), and the
   * PRs merged into `from` on the commits between.
   * @type {{ aheadBy: number | null, merged: { number: number, title: string }[] }}
   */
  const release = { aheadBy: 0, merged: [] }
  /** Workflow runs by `<workflow>@<branch>`, newest first (watch.mjs). @type {Map<string, import("../src/watch.mjs").WorkflowRun[]>} */
  const runs = new Map()
  /** Failed jobs and log by run id (watch.mjs). @type {Map<number, import("../src/watch.mjs").RunFailure>} */
  const failures = new Map()
  /** Commits by `<base>...<head>`, oldest first as GitHub's compare lists them. @type {Map<string, { sha: string, message: string }[]>} */
  const compares = new Map()
  /** Whole compares by `<base>...<head>`, before `compares`. @type {Map<string, import("../src/github.mjs").Range>} */
  const ranges = new Map()
  /** The rules `mergeRules` reports, by base branch; a base not here has none. @type {Map<string, import("../src/github.mjs").MergeRules>} */
  const rules = new Map()
  /** The green commit `greenCommit` finds, by ref; a ref not here has none in reach. @type {Map<string, import("../src/github.mjs").GreenCommit>} */
  const greens = new Map()
  /** Branch heads by name (`branches`, `createBranch`, the head of a PR `openPull` opens). @type {Map<string, string>} */
  const refs = new Map()
  /** The probe requests' current ETags by name; none: the server sends no ETag, so every probe answers 200. @type {Record<string, string>} */
  const etags = {}
  /** The ETags each probe sent, in order. @type {Record<string, string | null>[]} */
  const probes = []
  let nextIssue = 9000

  /** An issue or PR by number: a PR is an issue too. @param {number} n */
  const target = (n) => store.get(n) ?? pulls.find((p) => p.number === n)

  /** @param {import('../src/github.mjs').Comment} c */
  const commentNode = (c) => ({
    databaseId: c.id,
    createdAt: c.createdAt,
    body: c.body,
    author: c.author ? { login: c.author, __typename: c.bot ? 'Bot' : 'User' } : null,
  })
  /** The state comment first (cambium writes it first), then the rest. @param {{ comment?: { id: number, body: string } | null, comments?: import('../src/github.mjs').Comment[] }} i */
  const commentsOf = (i) =>
    conn([
      ...(i.comment
        ? [{ databaseId: i.comment.id, body: i.comment.body, author: { login: botLogin, __typename: 'Bot' } }]
        : []),
      ...(i.comments ?? []).map(commentNode),
    ])
  const labelNodes = (/** @type {string[] | undefined} */ labels) => conn((labels ?? []).map((name) => ({ name })))

  /** A stored issue → its GraphQL node (the `I` fragment). @param {Required<FakeIssue>} i */
  const issueNode = (i) => ({
    __typename: 'Issue',
    number: i.number,
    title: i.title,
    url: `https://github.com/${SLUG}/issues/${i.number}`,
    state: i.state,
    createdAt: i.createdAt,
    updatedAt: null,
    body: i.body,
    labels: labelNodes(i.labels),
    blockedBy: conn(
      i.blockedBy.map((b) => {
        const s = store.get(b.number)
        return s ? { ...b, state: s.state, closedAt: s.state === 'CLOSED' ? b.closedAt : null } : { ...b }
      }),
    ),
    comments: commentsOf(i),
    recent: conn(i.comments.slice(-20).map(commentNode)),
  })

  /** A stored PR → its GraphQL node (`PR_FIELDS` and the `P` fragment). @param {ReturnType<typeof newPull>} p */
  const pullNode = (p) => {
    const failing = p.failing ?? []
    const passing = (p.checkNames ?? []).filter((n) => !failing.some((f) => f.name === n))
    const rollup =
      p.checks == null && !failing.length && !passing.length
        ? null
        : {
            state: p.checks ?? null,
            contexts: {
              checkRunCountsByState: p.counts ?? [],
              statusContextCountsByState: [],
              nodes: [
                ...failing.map((f) => ({
                  __typename: 'CheckRun',
                  name: f.name,
                  conclusion: 'FAILURE',
                  detailsUrl: f.url,
                  title: f.summary,
                })),
                ...passing.map((name) => ({
                  __typename: 'CheckRun',
                  name,
                  conclusion: 'SUCCESS',
                  detailsUrl: null,
                  title: '',
                })),
              ],
            },
          }
    return {
      __typename: 'PullRequest',
      number: p.number,
      url: p.url,
      title: p.title ?? '',
      headRefName: p.branch,
      baseRefName: p.base ?? null,
      state: p.state,
      headRefOid: p.headSha,
      isDraft: Boolean(p.draft),
      isInMergeQueue: p.inMergeQueue,
      body: p.body ?? '',
      mergeable: p.mergeable,
      mergeStateStatus: p.mergeState ?? null,
      reviewDecision: p.reviewDecision,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt ?? null,
      mergedAt: p.mergedAt ?? null,
      closedAt: null,
      additions: p.additions ?? null,
      deletions: p.deletions ?? null,
      changedFiles: p.files ?? null,
      headRef: p.branchExists ? { id: `ref-${p.number}` } : null,
      autoMergeRequest: p.autoMerge ? { enabledAt: p.autoMergeAt ?? null } : null,
      mergeQueueEntry: p.queue ?? null,
      latestReviews: conn(Array.from({ length: p.approvals ?? (p.approved ? 1 : 0) }, () => ({ state: 'APPROVED' }))),
      reviewRequests: conn((p.codeOwnerRequests ?? []).map(reviewerNode)),
      closingIssuesReferences: conn(
        p.closes.map((n) => {
          const i = store.get(n)
          return i
            ? {
                number: n,
                title: i.title,
                url: `https://github.com/${SLUG}/issues/${n}`,
                state: i.state,
                createdAt: i.createdAt,
                updatedAt: null,
              }
            : { number: n }
        }),
      ),
      labels: labelNodes(p.labels),
      comments: commentsOf(p),
      commits: conn([{ commit: { statusCheckRollup: rollup } }]),
    }
  }

  /** graft's verdict on a PR (graft/src/human-approval.mjs): `updatePull` appends `+base`, which an approval covers. */
  const approvalOf = (/** @type {number} */ number) => {
    const p = /** @type {ReturnType<typeof newPull>} */ (pulls.find((x) => x.number === number))
    const held =
      Boolean(p.held) ||
      p.closes.some((n) => store.get(n)?.state === 'OPEN' && store.get(n)?.labels.includes('needs:approval'))
    const covered = Boolean(p.approval && String(p.headSha).replace(/(\+base)+$/, '') === p.approval.sha)
    const approved = held && covered && !p.changesBy
    return {
      held,
      approved,
      by: approved ? (p.approval?.by ?? null) : null,
      at: approved ? (p.approval?.at ?? null) : null,
      changesRequested: held ? (p.changesBy ?? null) : null,
      why: held && !approved ? 'nobody has approved it yet' : null,
    }
  }

  /** @type {import('../src/github.mjs').RawGitHub} */
  const raw = {
    async snapshotData(slug, plan) {
      calls.push({ op: 'read', args: [slug] })
      if (faults.hang) await new Promise(() => {})
      if (faults.readError) throw faults.readError
      const allIssues = [...store.values()].map(issueNode)
      const allPulls = pulls.map(pullNode)
      const from = plan.release?.from
      return {
        fresh: true,
        data: {
          rateLimit: health.rateLimit,
          ...(plan.adopt ? { unqueued: conn(allIssues) } : {}),
          repository: {
            issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: allIssues },
            open: conn(allPulls),
            merged: conn(allPulls),
            stranding: conn(allPulls),
            ...(plan.release
              ? {
                  promoteRef: conn(allPulls),
                  promoteLabelled: conn(allPulls),
                  awaiting: conn(allIssues),
                  toRef:
                    release.aheadBy === null
                      ? null
                      : {
                          compare: {
                            aheadBy: release.aheadBy,
                            commits: conn(
                              release.merged.map((m) => ({
                                associatedPullRequests: conn([{ ...m, baseRefName: from, state: 'MERGED' }]),
                              })),
                            ),
                          },
                        },
                }
              : {}),
            ...(plan.health
              ? {
                  baseRef: health.history ? { target: { history: conn(health.history) } } : null,
                  repairs: conn(allIssues),
                }
              : {}),
          },
        },
      }
    },
    async issueData(slug, numbers) {
      calls.push({ op: 'readIssues', args: [slug, [...numbers]] })
      /** @type {Record<string, any>} */
      const repository = {}
      for (const n of numbers) {
        const i = store.get(n)
        if (i) repository[`i${n}`] = issueNode(i)
        else if (pulls.some((p) => p.number === n)) repository[`i${n}`] = { __typename: 'PullRequest' }
      }
      return { repository }
    },
    async closedPullData(slug) {
      calls.push({ op: 'closedPulls', args: [slug] })
      return pulls.map(pullNode)
    },
    async probe(_slug, sent) {
      probes.push({ ...sent })
      if (faults.probe) throw faults.probe
      const names = Object.keys(etags)
      // No ETags: every request answers 200, so every probe says changed.
      if (!names.length) return { changed: true, etags: {}, errors: [] }
      /** @type {import('../src/github.mjs').Probe} */
      const out = { changed: false, etags: {}, errors: [] }
      for (const name of names) {
        if (faults.probeErrors.has(name)) {
          out.changed = true
          out.etags[name] = null
          out.errors.push(`${name}: 502`)
        } else {
          if (sent[name] !== etags[name]) out.changed = true
          out.etags[name] = etags[name]
        }
      }
      return out
    },
    async label(slug, number, { add, remove }) {
      calls.push({ op: 'label', args: [slug, number, { add, remove }] })
      if (faults.labelError) throw faults.labelError
      const missing = add.find((l) => faults.missingLabels.has(l))
      if (missing) throw new Error(`graft issue exited 1: refusing: label '${missing}' does not exist in ${slug}`)
      const i = /** @type {{ labels: string[] }} */ (target(number))
      i.labels = [...i.labels.filter((l) => !remove.includes(l)), ...add.filter((l) => !i.labels.includes(l))]
    },
    async writeState(slug, number, commentId, body) {
      calls.push({ op: 'writeState', args: [slug, number, commentId, body] })
      const i =
        /** @type {{ comment: { id: number, body: string } | null, comments: import('../src/github.mjs').Comment[] }} */ (
          target(number)
        )
      // A decide marker or an answer is an ordinary comment of cambium's, not the state comment.
      if (parseDecideMarker(body) || parseAnswer(body)) {
        if (commentId && !i.comments.some((c) => c.id === commentId)) throw new Error(`no comment ${commentId}`)
        if (parseDecideMarker(body) && crash.decideWrite) {
          const err = crash.decideWrite
          crash.decideWrite = null
          throw err
        }
        return own(i, commentId, body)
      }
      if (commentId && i.comment?.id !== commentId) throw new Error(`no comment ${commentId}`)
      const id = commentId ?? nextComment++
      i.comment = { id, body }
      return id
    },
    async close(slug, number, body, opts) {
      calls.push({ op: 'close', args: opts ? [slug, number, body, opts] : [slug, number, body] })
      const i = /** @type {Required<FakeIssue>} */ (store.get(number))
      i.state = 'CLOSED'
    },
    async createIssue(slug, { title, body, labels }) {
      calls.push({ op: 'createIssue', args: [slug, { title, body, labels }] })
      const missing = labels.find((l) => faults.missingLabels.has(l))
      if (missing) throw new Error(`graft issue exited 1: refusing: label '${missing}' does not exist in ${slug}`)
      const number = nextIssue++
      store.set(number, {
        number,
        title,
        state: 'OPEN',
        createdAt: new Date(T0).toISOString(),
        body,
        labels: [...labels],
        comment: null,
        blockedBy: [],
        comments: [],
      })
      return { number, url: `https://github.com/${slug}/issues/${number}` }
    },
    async comment(slug, number, body) {
      calls.push({ op: 'comment', args: [slug, number, body] })
      if (/<!-- cambium:decide-post /.test(body) || /<!-- cambium:answer /.test(body))
        own(/** @type {Required<FakeIssue>} */ (store.get(number)), null, body)
    },
    async deleteBranch(slug, branch) {
      calls.push({ op: 'deleteBranch', args: [slug, branch] })
      refs.delete(branch)
      for (const p of pulls) if (p.branch === branch) p.branchExists = false
    },
    async openPull(slug, { head, base, title, body }) {
      calls.push({ op: 'openPull', args: [slug, { head, base, title, body }] })
      const number = Math.max(499, ...pulls.map((p) => p.number)) + 1
      pulls.push(
        newPull({
          number,
          branch: head,
          base,
          title,
          body,
          headSha: refs.get(head) ?? null,
          autoMerge: false,
          checks: null,
          createdAt: new Date(commentClock.now()).toISOString(),
        }),
      )
      return { number, url: `https://github.com/${slug}/pull/${number}` }
    },
    async editPull(slug, number, { title, body }) {
      calls.push({ op: 'editPull', args: [slug, number, { title, body }] })
      const p = pulls.find((x) => x.number === number)
      if (p) Object.assign(p, { title, body })
    },
    async closePull(slug, number, comment) {
      calls.push({ op: 'closePull', args: [slug, number, comment] })
      const p = pulls.find((x) => x.number === number)
      if (!p) return
      own(/** @type {any} */ (p), null, comment)
      p.state = 'CLOSED'
    },
    async greenCommit(slug, ref, check, depth) {
      calls.push({ op: 'greenCommit', args: [slug, ref, check, depth] })
      const g = greens.get(ref)
      return g ? { ...g } : null
    },
    async compareRange(slug, base, head) {
      calls.push({ op: 'compareRange', args: [slug, base, head] })
      const range = ranges.get(`${base}...${head}`)
      if (range) return structuredClone(range)
      const commits = compares.get(`${base}...${head}`)
      if (!commits) throw new Error(`no compare ${base}...${head}`)
      return {
        status: 'ahead',
        aheadBy: commits.length,
        behindBy: 0,
        files: 0,
        commits: commits.map((c) => ({ ...c, parents: [] })),
      }
    },
    async branches(slug, prefix) {
      calls.push({ op: 'branches', args: [slug, prefix] })
      return [...refs.keys()].filter((b) => b.startsWith(prefix))
    },
    async createBranch(slug, name, sha) {
      calls.push({ op: 'createBranch', args: [slug, name, sha] })
      refs.set(name, sha)
    },
    async mergePull(slug, number) {
      calls.push({ op: 'mergePull', args: [slug, number] })
      if (faults.mergeError) throw faults.mergeError
      const said = approvalOf(number)
      if (said.held && !said.approved)
        throw new Error(`graft pr exited 1: a person must approve #${number} before it merges: ${said.why}`)
      if (pulls.find((p) => p.number === number)?.draft) throw new Error(`graft pr exited 1: #${number} is a draft`)
    },
    async approval(slug, number) {
      calls.push({ op: 'approval', args: [slug, number] })
      if (faults.approvalError) throw faults.approvalError
      return approvalOf(number)
    },
    async approvePull(slug, number, { login, head }) {
      calls.push({ op: 'approvePull', args: [slug, number, { login, head }] })
      const p = /** @type {ReturnType<typeof newPull>} */ (pulls.find((x) => x.number === number))
      p.approval = { sha: head, by: login, at: new Date(commentClock.now()).toISOString() }
    },
    async disarmPull(slug, number) {
      calls.push({ op: 'disarmPull', args: [slug, number] })
      Object.assign(/** @type {object} */ (pulls.find((x) => x.number === number)), { autoMerge: false })
    },
    async workflowRuns(slug, workflow, branch) {
      calls.push({ op: 'workflowRuns', args: [slug, workflow, branch] })
      if (faults.runsError) throw faults.runsError
      return [...(runs.get(`${workflow}@${branch}`) ?? [])]
    },
    async runFailure(slug, runId) {
      calls.push({ op: 'runFailure', args: [slug, runId] })
      const f = failures.get(runId)
      if (!f) throw new Error(`no jobs for run ${runId}`)
      return f
    },
    async mergeRules(slug, base) {
      calls.push({ op: 'mergeRules', args: [slug, base] })
      if (faults.rulesError) throw faults.rulesError
      return rules.get(base) ?? { requiredChecks: [], approvals: 0, codeOwners: false, rulesets: [] }
    },
    async mergeCommit(slug, number) {
      calls.push({ op: 'mergeCommit', args: [slug, number] })
      const p = pulls.find((x) => x.number === number)
      return p?.state === 'MERGED' ? `merge-${number}` : null
    },
    async behindBase(slug, number) {
      calls.push({ op: 'behindBase', args: [slug, number] })
      const p = pulls.find((x) => x.number === number)
      return { behind: p?.behind ?? 0, base: 'develop' }
    },
    async updatePull(slug, number) {
      calls.push({ op: 'updatePull', args: [slug, number] })
      if (faults.updateError) throw faults.updateError
      const p = /** @type {ReturnType<typeof newPull>} */ (pulls.find((x) => x.number === number))
      Object.assign(p, { behind: 0, headSha: `${p.headSha}+base`, checks: 'PENDING' })
    },
    async addBlockedBy(slug, number, blocker) {
      calls.push({ op: 'addBlockedBy', args: [slug, number, blocker] })
      const b = store.get(blocker)
      if (!b) throw new Error(`no issue #${blocker}`)
      const i = /** @type {Required<FakeIssue>} */ (store.get(number))
      if (!i.blockedBy.some((x) => x.number === blocker))
        i.blockedBy.push({ number: blocker, state: b.state, closedAt: null })
      return { state: b.state }
    },
    async linkIssue(slug, pr, issue) {
      calls.push({ op: 'linkIssue', args: [slug, pr, issue] })
      const p = pulls.find((x) => x.number === pr)
      if (p && !p.closes.includes(issue)) p.closes.push(issue)
    },
  }
  return {
    github: snapshotGitHub(raw, config),
    raw,
    calls,
    faults,
    crash,
    commentClock,
    health,
    release,
    runs,
    failures,
    compares,
    ranges,
    rules,
    greens,
    refs,
    etags,
    probes,
    pulls,
    issue: (/** @type {number} */ n) => /** @type {Required<FakeIssue>} */ (store.get(n)),
    marker: (/** @type {number} */ n) => parseMarker(target(n)?.comment?.body),
    /** @param {FakePr} p */
    addPr(p) {
      pulls.push(newPull(p))
    },
    pr: (/** @type {number} */ n) => /** @type {ReturnType<typeof newPull>} */ (pulls.find((p) => p.number === n)),
  }
}

export function fakeClock(t = T0) {
  return {
    t,
    now() {
      return this.t
    },
    advance(/** @type {number} */ ms) {
      this.t += ms
    },
  }
}

export function fakeProcs() {
  const alive = new Set()
  /** @type {number[]} */
  const killed = []
  /** @type {number[]} */
  const terminated = []
  /** Pids that ignore SIGTERM (a wedged worker); every other pid exits on it, as Claude Code does. */
  const stubborn = new Set()
  return {
    alive: (/** @type {number} */ pid) => alive.has(pid),
    terminate(/** @type {number} */ pid) {
      terminated.push(pid)
      if (!stubborn.has(pid)) alive.delete(pid)
    },
    kill(/** @type {number} */ pid) {
      killed.push(pid)
      alive.delete(pid)
    },
    live: alive,
    killed,
    terminated,
    stubborn,
  }
}

/** @param {ReturnType<typeof fakeProcs>} procs */
export function fakeSpawner(procs) {
  let pid = 5000
  /** @type {(import('../src/workers.mjs').StartSpec & { prompt: string })[]} */
  const started = []
  /** @type {string[]} */
  const cleaned = []
  const s = {
    fail: /** @type {Error | null} */ (null),
    /** The target repo's raw `"cambium"` key; resolved (and validated) on every start. */
    pkgCambium: /** @type {unknown} */ (undefined),
    /** Set → cleanup keeps the worktree with this reason. */
    keep: /** @type {string | null} */ (null),
    started,
    cleaned,
    /** @param {import('../src/config.mjs').Repo} repo */
    convention(repo) {
      return resolveConvention(s.pkgCambium, repo.path)
    },
    /** @param {import('../src/workers.mjs').StartSpec} spec */
    async start(spec) {
      if (s.fail) throw s.fail
      const p = ++pid
      procs.live.add(p)
      const prompt = spec.buildPrompt('# AGENTS.md from the worktree')
      started.push({ ...spec, prompt })
      const base = `/logs/o__r/issue-${spec.issue}/a${spec.attempt}`
      return {
        pid: p,
        worktree: `${spec.convention.root}/${spec.branch.replace(/^[^/]+\//, '')}`,
        stdout: `${base}.out.log`,
        stderr: `${base}.err.log`,
        prompt: `${base}.prompt.md`,
        exited: Promise.resolve(0),
        reused: null,
      }
    },
    /** @param {{ worktree: string, readOnly: boolean }} w */
    async end(w) {
      if (s.keep && !w.readOnly) return { removed: false, reason: s.keep }
      cleaned.push(w.worktree)
      return { removed: true, reason: null }
    },
    /** Issues whose last task worker is still being cleaned up after. */
    endingIssues: /** @type {Set<number>} */ (new Set()),
    /** @param {string} _slug @param {number} issue */
    ending: (_slug, issue) => s.endingIssues.has(issue),
    stderrTail: 'Error: the last stderr line',
    tail: () => s.stderrTail,
    /** Worker stdout logs by path, for workers whose output cambium reads (triage). */
    logs: /** @type {Map<string, string>} */ (new Map()),
    /** @param {string} path */
    readLog: (path) => s.logs.get(path) ?? '',
  }
  return s
}

/**
 * A host's simulators and emulators. A test adds to `all` and sets `booted`; `down` are the ids shut down, in order.
 * @param {(Partial<import('../src/devices.mjs').Device> & { id: string })[]} [seed]
 */
export function fakeDevices(seed = []) {
  /** @param {Partial<import('../src/devices.mjs').Device> & { id: string }} d @returns {import('../src/devices.mjs').Device} */
  const device = (d) => ({ platform: 'ios', name: d.id, booted: true, run: null, ...d })
  const s = {
    all: seed.map(device),
    /** @type {string[]} */
    down: [],
    /** What each tool said this time. @type {import('../src/devices.mjs').Listing['tools']} */
    tools: {},
    /** Set → a shutdown fails with it. */
    fail: /** @type {Error | null} */ (null),
    /** @param {Partial<import('../src/devices.mjs').Device> & { id: string }} d */
    boot(d) {
      s.all = [...s.all.filter((x) => x.id !== d.id), device(d)]
    },
    booted: () => s.all.filter((d) => d.booted).map((d) => d.id),
    list: async () => ({ devices: structuredClone(s.all), tools: s.tools }),
    async shutdown(/** @type {import('../src/devices.mjs').Device} */ d) {
      if (s.fail) throw s.fail
      s.down.push(d.id)
      for (const x of s.all) if (x.id === d.id) x.booted = false
    },
  }
  return s
}

/**
 * @param {{ issues?: FakeIssue[], prs?: FakePr[], config?: any, store?: import('../src/store.mjs').Store }} [seed]
 */
export function harness({ issues, prs, config: raw = {}, store } = {}) {
  const config = resolveConfig({
    host: 'mac',
    stepTimeoutSeconds: 5,
    repos: [{ slug: SLUG, path: '/repo' }],
    paths: { home: '/nonexistent-cambium-home' },
    ...raw,
  })
  const gh = fakeGitHub({ issues, prs, config })
  const clock = fakeClock()
  const procs = fakeProcs()
  const spawner = fakeSpawner(procs)
  /** @type {import('../src/tick-ctx.mjs').Event[]} */
  const events = []
  /** @type {import('../src/heartbeat.mjs').HeartbeatState[]} */
  const beats = []
  /** This host's readings, all within the default limits; a test changes them in place. @type {import('../src/host.mjs').HostReading} */
  const host = { freeDiskGb: 100, freeMemoryPercent: 80, swapPercent: 0, loadPerCpu: 0.5, errors: [] }
  /** @type {import('../src/tick-ctx.mjs').Deps} */
  const deps = {
    config,
    clock,
    host: async () => structuredClone(host),
    github: gh.github,
    store: store ?? openStore(':memory:'),
    spawner,
    procs,
    log: (level, msg, where = {}) => events.push({ at: new Date(clock.now()).toISOString(), level, msg, ...where }),
    events: () => events,
    heartbeat: (s) => {
      beats.push(structuredClone(s))
    },
  }
  return { deps, gh, clock, procs, spawner, events, beats, config, host }
}

/** Task and PR graph nodes by the coarse stage a scenario asserts on. @type {Record<string, string>} */
const STAGE_OF = {
  'start-worker': 'queued',
  'worker-running': 'running',
  'ci-running': 'submitted',
  submit: 'submitted',
  merge: 'submitted',
  merging: 'submitted',
  'merge-queue': 'submitted',
  'to-human': 'human',
  'close-out': 'done',
}

/** The coarse stage a marker is at. @param {import('../src/marker.mjs').Marker | null | undefined} m */
export const stageOf = (m) => (m ? STAGE_OF[m.node] : undefined)

/**
 * `merge-queue` and `submit` (where the task graph ends) compare as `ci-running`: all mean a submitted PR.
 * @param {string | null | undefined} node
 */
const sameNode = (node) => (node === 'merge-queue' || node === 'submit' ? 'ci-running' : node)

/**
 * A marker's meaning, without what only one runtime writes (`graphVersion`, `enteredAt`, `input`) and the rendered
 * text around it.
 * @param {string} body
 */
export function semanticMarker(body) {
  const m = /** @type {Record<string, any>} */ (parseMarker(body))
  const { graphVersion: _version, enteredAt: _entered, input: _input, ...rest } = m
  // The task graph ends at `submit` (done, no lease): compared as a submitted PR waiting on CI.
  const submitted = rest.node === 'submit'
  return {
    ...rest,
    ...(submitted ? { status: 'waiting' } : {}),
    node: sameNode(rest.node),
    history: rest.history.map((/** @type {any} */ h) => ({ ...h, node: sameNode(h.node) })),
  }
}

/**
 * What a harness saw, for a differential test (langgraph.test.mjs): every GitHub call in order (label moves, markers compared
 * semantically, closes, branch deletions), worker starts with their prompts, kills, worktree teardowns, the
 * worker rows left, the log, and the heartbeats (without step timings, or `repos[].stall`, which only the tick's
 * upkeep fills).
 * @param {ReturnType<typeof harness>} h
 */
export function trace(h) {
  /** @type {unknown[]} */
  let workers
  try {
    workers = h.deps.store.workers()
  } catch {
    workers = ['(store closed)']
  }
  return {
    calls: h.gh.calls.map((c) =>
      c.op === 'writeState'
        ? { op: c.op, issue: c.args[1], comment: c.args[2], marker: semanticMarker(c.args[3]) }
        : { op: c.op, args: c.args },
    ),
    starts: h.spawner.started.map(({ issue, attempt, branch, phase, maxTurns, foreground, prompt }) => ({
      issue,
      attempt,
      branch,
      phase,
      maxTurns,
      foreground,
      prompt,
    })),
    killed: [...h.procs.killed],
    cleaned: [...h.spawner.cleaned],
    workers,
    events: h.events.map((e) => ({ ...e })),
    beats: h.beats.map((b) => ({
      ...b,
      steps: b.steps.map(({ ms: _ms, ...s }) => s),
      repos: b.repos.map(({ stall: _stall, ...r }) => r),
    })),
  }
}
