// @ts-check
/**
 * `needs:approval`: an issue label that says a person must approve the issue's PR before it merges.
 *
 * `graft pr merge` asks {@link approvalState} before it merges anything, so the rule holds wherever a merge starts:
 * cambium's PR graph, canopy, an agent at a shell. Everything is read from GitHub:
 *
 *   HELD       an open issue the PR closes (its body, GitHub's own links, its commit trailers) carries the label, or
 *              carried it and no person took it off: a label an App removed still holds.
 *   APPROVED   a person with write access approved, by a GitHub review or by a comment `graft pr approve` recorded
 *              for them (canopy's Approve and `cambium answer` go through it). A bot's review, and any other comment
 *              an App posts, is not a person's.
 *   THE HEAD   an approval names the commit the person saw. It covers that commit, and a head that only merged the
 *              base in since ({@link covers}). Anything else, or anything that cannot be told apart, asks again.
 *
 * FAILURE POSTURE. A fact that cannot be read throws, and the merge is refused: this is the one gate that exists
 * because a person said "wait for me".
 *
 * An agent holding the App's key can write what the App can write, so the recorded comment is a tripwire, as
 * maintainer mode is: `graft pr approve` refuses scheduler workers, the guard-protected hook refuses it to agents,
 * and `graft issue` / `api` / `graphql` refuse to post the marker ({@link refuseForgedApproval}).
 */
import { readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseClosingRefs } from './closing-refs.mjs'
import { PublishError } from './errors.mjs'
import { appDir, isNotFound } from './github/app.mjs'
import { labelsOf } from './github/issues.mjs'

export const APPROVAL_LABEL = 'needs:approval'

/** Only at the start of a comment: one that quotes somebody's text further down approves nothing. */
const MARKER = /^\s*<!-- graft:approval (\{.*?\}) -->/s

/** @typedef {{ pr: number, head: string, by: string }} Approval */

/** The comment that records `by`'s approval of `head`. @param {Approval} a */
export const renderApproval = (a) =>
  `<!-- graft:approval ${JSON.stringify(a)} -->\n**@${a.by}** approved #${a.pr} at \`${a.head.slice(0, 7)}\`. _Recorded for them by \`graft pr approve\`._`

/** @param {string | null | undefined} body @returns {Approval | null} */
export function parseApproval(body) {
  try {
    const a = JSON.parse(MARKER.exec(body ?? '')?.[1] ?? 'null')
    return Number.isInteger(a?.pr) && typeof a.head === 'string' && typeof a.by === 'string' ? a : null
  } catch {
    return null
  }
}

/**
 * Refuse a write that would post an approval marker any way but `graft pr approve`. `payload` is the text to post,
 * or a parsed JSON body or variables, whose every string is looked at.
 * @param {unknown} payload
 */
export function refuseForgedApproval(payload) {
  if (typeof payload === 'string') {
    if (/^\s*<!--\s*graft:approval\b/.test(payload))
      throw new PublishError(
        "refusing: that comment records a person's approval, and only `graft pr approve`, run by that person, writes one.",
      )
  } else if (payload && typeof payload === 'object') for (const v of Object.values(payload)) refuseForgedApproval(v)
}

/**
 * The bot logins of the Apps this machine holds keys for: whose recorded approvals count.
 * @param {NodeJS.ProcessEnv} [env] @returns {string[]}
 */
export function appBots(env = process.env) {
  let slugs = env.GRAFT_APP ? [env.GRAFT_APP] : []
  try {
    slugs = [...slugs, ...readdirSync(dirname(appDir('_', env)))]
  } catch {
    // No App directory: the key came from the environment.
  }
  return slugs.map((s) => `${s}[bot]`)
}

/** @param {any} user a REST user */
const isPerson = (user) => Boolean(user?.login) && user.type === 'User' && !user.login.endsWith('[bot]')

/**
 * @typedef {{ client: import('./github/app.mjs').Client, owner: string, repo: string }} Repo
 * @typedef {{ number: number, body?: string | null, base: { ref: string }, head: { sha: string },
 *   user?: { login?: string, type?: string } | null }} Pull   the REST pull request
 * @typedef {{
 *   held: boolean, issues: number[], head: string, approved: boolean, by: string | null, at: string | null,
 *   changesRequested: string | null, why: string | null,
 * }} ApprovalState
 *   `issues`: the open issues that hold it. `by`, `at`: who approved, and when. `changesRequested`: who asked for
 *   changes on this head. `why`: why it is not approved.
 */

/** The same-repo issues merging `pr` closes, as far as any reader of it could say. @param {Repo & { pr: Pull }} input */
async function closedIssues({ client, owner, repo, pr }) {
  const linked = await client.graphql(
    'query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$n){closingIssuesReferences(first:50){nodes{number repository{nameWithOwner}}}}}}',
    { owner, repo, n: pr.number },
  )
  const nodes = linked?.repository?.pullRequest?.closingIssuesReferences?.nodes
  if (!Array.isArray(nodes)) throw new Error(`the issues #${pr.number} closes could not be read`)
  const commits = await client.paginate(`/repos/${owner}/${repo}/pulls/${pr.number}/commits?per_page=100`)
  const here = `${owner}/${repo}`.toLowerCase()
  const refs = [pr.body ?? '', ...commits.map((/** @type {any} */ c) => c.commit?.message ?? '')]
    .flatMap((text) => parseClosingRefs(text))
    .concat(nodes.map((/** @type {any} */ n) => `${n.repository.nameWithOwner}#${n.number}`))
  const numbers = refs
    .map((r) => r.split('#'))
    .filter(([where]) => !where || where.toLowerCase() === here)
    .map(([, n]) => Number(n))
  return [...new Set(numbers)]
}

/**
 * Whether issue `number` holds its PR: open, and labelled; or the label was on it and the last to take it off was
 * not a person.
 * @param {Repo & { number: number }} input
 */
async function holds({ client, owner, repo, number }) {
  const path = `/repos/${owner}/${repo}/issues/${number}`
  const issue = await client.getOrNull(path)
  if (!issue || issue.pull_request || issue.state !== 'open') return false
  if (labelsOf(issue).includes(APPROVAL_LABEL)) return true
  const events = await client.paginate(`${path}/events?per_page=100`)
  const last = events.findLast(
    (/** @type {any} */ e) => /^(un)?labeled$/.test(e.event) && e.label?.name === APPROVAL_LABEL,
  )
  return Boolean(last) && !(last.event === 'unlabeled' && isPerson(last.actor))
}

/** Whether `login` is a person who can write to the repo. @param {Repo & { login: string }} input */
export async function canApprove({ client, owner, repo, login }) {
  const p = await client.getOrNull(`/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`)
  return isPerson(p?.user) && ['admin', 'write'].includes(p.permission)
}

/** The added and removed lines of a file's patch, or null when GitHub sent none (binary, or too large). */
const changedLines = (/** @type {any} */ f) =>
  typeof f.patch === 'string'
    ? f.patch
        .split('\n')
        .filter((/** @type {string} */ l) => /^[+-]/.test(l))
        .join('\n')
    : null

/** GitHub lists at most this many files in a comparison: at the limit, some may be missing. */
const COMPARE_FILES = 300

/**
 * Whether an approval of commit `approved` covers `head`: the same commit, or one that only merged the base in.
 *
 * Commit metadata cannot say that (a merge commit can carry any tree), so the content does: `head` is a merge whose
 * second parent is on the base, it contains `approved`, and what changed from `approved` to `head` is, file by file
 * and line by line, what the base brought. A conflict somebody resolved, or work slipped into the merge, differs.
 * A file GitHub sends no lines for must be byte-identical to the base's, and not one the PR itself changes.
 *
 * @param {Repo & { base: string, approved: string, head: string }} input
 */
export async function covers({ client, owner, repo, base, approved, head }) {
  if (approved === head) return true
  const compare = (/** @type {string} */ a, /** @type {string} */ b) =>
    client.api(`/repos/${owner}/${repo}/compare/${encodeURIComponent(a)}...${b}`)
  try {
    const { parents } = await client.api(`/repos/${owner}/${repo}/commits/${head}`)
    if (parents?.length !== 2) return false
    const merged = parents[1].sha
    if ((await compare(base, merged)).ahead_by !== 0) return false
    const since = await compare(approved, head)
    if (since.behind_by !== 0) return false
    const brought = await compare(approved, merged)
    const files = since.files
    const theirs = new Map((brought.files ?? []).map((/** @type {any} */ f) => [f.filename, f]))
    if (!files || !brought.files || Math.max(files.length, theirs.size) >= COMPARE_FILES) return false
    if (files.length !== theirs.size) return false
    /** @type {string[]} */
    const unseen = []
    for (const f of files) {
      const t = theirs.get(f.filename)
      if (!t || t.status !== f.status || t.previous_filename !== f.previous_filename) return false
      const lines = changedLines(f)
      if (lines !== changedLines(t)) return false
      if (lines !== null) continue
      if (f.sha !== t.sha) return false
      unseen.push(f.filename, ...(f.previous_filename ? [f.previous_filename] : []))
    }
    if (!unseen.length) return true
    const own = (await compare(base, approved)).files
    if (!own || own.length >= COMPARE_FILES) return false
    const touched = new Set(own.flatMap((/** @type {any} */ f) => [f.filename, f.previous_filename]))
    return !unseen.some((name) => touched.has(name))
  } catch (err) {
    // A commit GitHub no longer has: the branch was rewritten since.
    if (isNotFound(err)) return false
    throw err
  }
}

/**
 * Whether a person must approve `pr` before it merges, and whether one has. Throws when it cannot tell.
 * @param {Repo & { pr: Pull, bots?: string[] }} input   `bots`: whose recorded approvals count ({@link appBots})
 * @returns {Promise<ApprovalState>}
 */
export async function approvalState({ client, owner, repo, pr, bots = appBots() }) {
  const at = { client, owner, repo }
  const head = pr.head.sha
  /** @type {ApprovalState} */
  const state = {
    held: false,
    issues: [],
    head,
    approved: false,
    by: null,
    at: null,
    changesRequested: null,
    why: null,
  }
  for (const number of await closedIssues({ ...at, pr })) if (await holds({ ...at, number })) state.issues.push(number)
  if (!state.issues.length) return state
  state.held = true

  const trusted = new Set([...bots, ...(pr.user?.type === 'Bot' ? [pr.user.login] : [])].map((l) => l?.toLowerCase()))
  /** @type {{ login: string, verdict: string, commit: string, at: string }[]} */
  const said = []
  for (const r of await client.paginate(`/repos/${owner}/${repo}/pulls/${pr.number}/reviews?per_page=100`))
    if (isPerson(r.user) && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state))
      said.push({ login: r.user.login, verdict: r.state, commit: r.commit_id ?? '', at: r.submitted_at ?? '' })
  for (const number of state.issues)
    for (const c of await client.paginate(`/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`)) {
      const a = trusted.has(c.user?.login?.toLowerCase()) ? parseApproval(c.body) : null
      if (a?.pr === pr.number) said.push({ login: a.by, verdict: 'APPROVED', commit: a.head, at: c.created_at ?? '' })
    }

  // Each person's last word is the one that counts.
  /** @type {Map<string, (typeof said)[number]>} */
  const latest = new Map()
  for (const s of said.sort((a, b) => a.at.localeCompare(b.at))) latest.set(s.login.toLowerCase(), s)
  state.why = 'nobody has approved it yet'
  /** @type {(typeof said)[number] | null} */
  let approval = null
  for (const s of latest.values()) {
    if (s.verdict === 'DISMISSED') continue
    if (!(await canApprove({ ...at, login: s.login }))) {
      state.why = `@${s.login} has no write access to ${owner}/${repo}`
      continue
    }
    if (!(await covers({ ...at, base: pr.base.ref, approved: s.commit, head }))) {
      if (s.verdict === 'APPROVED')
        state.why = `@${s.login} approved ${s.commit.slice(0, 7)}, and ${head.slice(0, 7)} has more than its base merged in since`
      continue
    }
    if (s.verdict === 'APPROVED') approval = s
    else state.changesRequested = s.login
  }
  if (state.changesRequested) state.why = `@${state.changesRequested} requested changes`
  else if (approval) Object.assign(state, { approved: true, by: approval.login, at: approval.at, why: null })
  return state
}

/** The refusal for a PR that is held and not approved. @param {ApprovalState} s @param {number} number */
export const approvalRefusal = (s, number) =>
  `a person must approve #${number} before it merges: ${s.issues.map((n) => `#${n}`).join(', ')} needs approval (\`${APPROVAL_LABEL}\`), and ${s.why}.\n` +
  "They approve with a GitHub review, canopy's Approve, or `cambium answer`. An agent cannot, and taking the label off does not help."
