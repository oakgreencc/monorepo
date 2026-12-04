// @ts-check
/**
 * Issue reads and writes: `readIssue`, `createIssue`, `commentOnIssue`,
 * `closeIssue`, `editIssueBody`, `assignIssue`, `labelIssue`, `blockIssue`,
 * `unblockIssue`. Each takes an
 * authenticated client (`createClient` in ./app.mjs) and nothing else that
 * talks to GitHub, so the tests drive them over a fake fetch.
 *
 * A read that cannot complete — 404, 403, a timeout, a body that is not an
 * issue — returns {@link UNREADABLE}, never `null`: "the issue has no labels"
 * and "I could not look" are opposite answers. The reason goes into the
 * caller's `failures`, one line, for the shell to print. A write that GitHub
 * refuses throws: there is no partial answer to render.
 *
 * Pull requests are issues to this API too: a comment or label on a PR goes
 * through here.
 */

import { createHash } from 'node:crypto'
import { PublishError } from '../errors.mjs'
import { oneLine } from './checks.mjs'

/** What a read returns when it could not look. Never `null`. */
export const UNREADABLE = Symbol('unreadable')

/** @typedef {{ what: string, error: string }} Failure */

/**
 * @typedef {object} Issue
 * @property {number} number
 * @property {string} title
 * @property {string} state                 `open` | `closed`
 * @property {string | null} stateReason    `completed` | `not_planned` | `duplicate` | `reopened` | null
 * @property {string[]} labels
 * @property {string[]} assignees           logins
 * @property {string | null} author
 * @property {string} body
 * @property {string} etag                  `bodyEtag(body)` — what `editIssueBody` checks before it writes
 * @property {string | null} url
 * @property {Comment[]} comments           every comment, oldest first
 * @property {string[]} blockedBy           `owner/repo#n` of each issue this one is blocked by
 * @property {string[]} blocking            `owner/repo#n` of each issue this one blocks
 * @property {boolean} pullRequest          GitHub serves pull requests from the issues endpoint too
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 * @property {string | null} closedAt
 */

/**
 * @typedef {object} Comment
 * @property {string | null} author         login
 * @property {string} body
 * @property {string | null} url
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 */

/**
 * The version tag `editIssueBody` guards on: sha256 of the body, hex.
 *
 * Not GitHub's `ETag`, on purpose: GitHub's ETag for an unchanged issue
 * differs per installation token, so one read never matches a later run's,
 * and `PATCH /issues/N` answers 400 to any `If-Match`, even the current one.
 * A hash of the body is stable across tokens and is exactly what a clobber
 * would change.
 *
 * @param {string} body
 */
export const bodyEtag = (body) => createHash('sha256').update(body, 'utf8').digest('hex')

/**
 * Label names from an issue (its `labels`) or a bare label list — GitHub
 * sends objects, some older payloads plain strings.
 *
 * @param {any} from
 * @returns {string[]}
 */
export function labelsOf(from) {
  const list = Array.isArray(from) ? from : (from?.labels ?? [])
  return list.map((/** @type {any} */ l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
}

/** @param {any} raw @returns {string[]} */
const loginsOf = (raw) => (raw?.assignees ?? []).map((/** @type {any} */ a) => a.login)

/**
 * @param {any} raw  a REST issue comment
 * @returns {Comment}
 */
const toComment = (raw) => ({
  author: raw.user?.login ?? null,
  body: raw.body ?? '',
  url: raw.html_url ?? null,
  createdAt: raw.created_at ?? null,
  updatedAt: raw.updated_at ?? null,
})

/**
 * An issue reference: `12`, `#12`, or `owner/repo#12` for another repo.
 *
 * @typedef {{ owner: string, repo: string, number: number }} IssueRef
 */

/**
 * `12` / `#12` (in `owner/repo`) or `other/repo#12` → the issue it names;
 * anything else → null.
 *
 * @param {string | undefined} arg
 * @param {{ owner: string, repo: string }} here
 * @returns {IssueRef | null}
 */
export function parseIssueRef(arg, here) {
  const m = /^(?:([\w.-]+)\/([\w.-]+))?#?(\d+)$/.exec(String(arg ?? '').trim())
  if (!m || (m[1] && !String(arg).includes('#'))) return null
  return { owner: m[1] ?? here.owner, repo: m[2] ?? here.repo, number: Number(m[3]) }
}

/** @param {IssueRef} ref */
export const refString = (ref) => `${ref.owner}/${ref.repo}#${ref.number}`

/**
 * `owner/repo#n` for an issue in a dependency list — from its
 * `repository_url`, else its `html_url`.
 *
 * @param {any} raw
 */
function refOf(raw) {
  const m =
    /\/repos\/([^/]+)\/([^/]+)$/.exec(raw?.repository_url ?? '') ??
    /github\.com\/([^/]+)\/([^/]+)\/issues\//.exec(raw?.html_url ?? '')
  return m ? `${m[1]}/${m[2]}#${raw.number}` : `#${raw?.number}`
}

/**
 * @param {any} raw  the REST issue object
 * @param {any[]} comments  its REST comments
 * @param {{ blockedBy: string[], blocking: string[] }} deps
 * @returns {Issue}
 */
function toIssue(raw, comments, deps) {
  return {
    number: raw.number,
    title: raw.title ?? '',
    state: raw.state,
    stateReason: raw.state_reason ?? null,
    labels: labelsOf(raw),
    assignees: loginsOf(raw),
    author: raw.user?.login ?? null,
    body: raw.body ?? '',
    etag: bodyEtag(raw.body ?? ''),
    url: raw.html_url ?? null,
    comments: comments.map(toComment),
    ...deps,
    pullRequest: Boolean(raw.pull_request),
    createdAt: raw.created_at ?? null,
    updatedAt: raw.updated_at ?? null,
    closedAt: raw.closed_at ?? null,
  }
}

/**
 * One issue with all its comments, or `UNREADABLE` — the issue or its
 * comments; half an issue is not returned.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, failures?: Failure[] }} input
 * @returns {Promise<Issue | typeof UNREADABLE>}
 */
export async function readIssue({ client, owner, repo, number, failures = [] }) {
  const what = `${owner}/${repo}#${number}`
  let raw
  try {
    raw = await client.api(`/repos/${owner}/${repo}/issues/${number}`)
  } catch (err) {
    failures.push({ what, error: oneLine(err) })
    return UNREADABLE
  }
  if (!raw || typeof raw !== 'object' || typeof raw.number !== 'number') {
    failures.push({ what, error: 'the response was not an issue' })
    return UNREADABLE
  }
  // Skip the request when GitHub says there are none.
  let comments = []
  if (raw.comments)
    try {
      comments = await client.paginate(`/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`)
    } catch (err) {
      failures.push({ what: `${what} comments`, error: oneLine(err) })
      return UNREADABLE
    }
  if (!Array.isArray(comments)) {
    failures.push({ what: `${what} comments`, error: 'the response was not a comment list' })
    return UNREADABLE
  }
  // Dependencies: skipped when the summary GitHub sends says there are none.
  const summary = raw.issue_dependencies_summary
  const deps = { blockedBy: /** @type {string[]} */ ([]), blocking: /** @type {string[]} */ ([]) }
  for (const [key, kind, total] of /** @type {const} */ ([
    ['blockedBy', 'blocked_by', 'total_blocked_by'],
    ['blocking', 'blocking', 'total_blocking'],
  ])) {
    if (summary && !summary[total]) continue
    let list
    try {
      list = await client.paginate(`/repos/${owner}/${repo}/issues/${number}/dependencies/${kind}?per_page=100`)
    } catch (err) {
      failures.push({ what: `${what} ${kind}`, error: oneLine(err) })
      return UNREADABLE
    }
    if (!Array.isArray(list)) {
      failures.push({ what: `${what} ${kind}`, error: 'the response was not an issue list' })
      return UNREADABLE
    }
    deps[key] = list.map(refOf)
  }
  return toIssue(raw, comments, deps)
}

/**
 * Throw before any request when `value` is blank — GitHub would accept an
 * empty comment body and file it.
 *
 * @param {string} value
 * @param {string} name
 */
function refuseEmpty(value, name) {
  if (!value?.trim()) throw new PublishError(`refusing: the ${name} is empty`)
}

/**
 * Open a new issue. Labels are written as given. Each `blockedBy` issue is
 * looked up before the issue is created, so a wrong number writes nothing;
 * the links are added right after.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, title: string, body: string,
 *   labels?: string[], blockedBy?: IssueRef[] }} input
 * @returns {Promise<{ number: number, url: string, blockedBy?: string[] }>}
 */
export async function createIssue({ client, owner, repo, title, body, labels = [], blockedBy = [] }) {
  refuseEmpty(title, 'title')
  refuseEmpty(body, 'body')
  const ids = []
  for (const ref of blockedBy) ids.push(await issueId(client, ref))
  const made = await client.json(`/repos/${owner}/${repo}/issues`, 'POST', { title, body, labels })
  if (!blockedBy.length) return { number: made.number, url: made.html_url }
  for (const [i, id] of ids.entries())
    try {
      await addBlockedBy(client, { owner, repo, number: made.number }, id)
    } catch (err) {
      throw new PublishError(
        `issue create: created ${owner}/${repo}#${made.number} (${made.html_url}), but could not mark it blocked ` +
          `by ${refString(blockedBy[i])}: ${oneLine(err)} — run graft issue block ${made.number} --by ${refString(blockedBy[i])}`,
      )
    }
  return { number: made.number, url: made.html_url, blockedBy: blockedBy.map(refString) }
}

/**
 * The REST id of an issue (not its number): what the dependency API takes.
 *
 * @param {import('./app.mjs').Client} client
 * @param {IssueRef} ref
 * @returns {Promise<number>}
 */
async function issueId(client, ref) {
  let raw
  try {
    raw = await client.api(`/repos/${ref.owner}/${ref.repo}/issues/${ref.number}`)
  } catch (err) {
    throw new PublishError(`refusing: cannot read ${refString(ref)}: ${oneLine(err)}`)
  }
  if (typeof raw?.id !== 'number') throw new PublishError(`refusing: ${refString(ref)} is not an issue`)
  return raw.id
}

/**
 * @param {import('./app.mjs').Client} client
 * @param {IssueRef} blocked
 * @param {number} id  the blocking issue's REST id
 */
const addBlockedBy = (client, blocked, id) =>
  client.json(`/repos/${blocked.owner}/${blocked.repo}/issues/${blocked.number}/dependencies/blocked_by`, 'POST', {
    issue_id: id,
  })

/**
 * The issues `number` is blocked by, as GitHub lists them.
 *
 * @param {import('./app.mjs').Client} client
 * @param {IssueRef} ref
 * @returns {Promise<any[]>}
 */
const blockedByList = (client, ref) =>
  client.paginate(`/repos/${ref.owner}/${ref.repo}/issues/${ref.number}/dependencies/blocked_by?per_page=100`)

/**
 * Mark issue `number` blocked by `by` (a GitHub issue dependency; `by` may be
 * in another repo). Already blocked by it is done, not an error.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, by: IssueRef }} input
 * @returns {Promise<{ number: number, blockedBy: string[] }>}
 */
export async function blockIssue({ client, owner, repo, number, by }) {
  const here = { owner, repo, number }
  if (refString(by) === refString(here)) throw new PublishError('refusing: an issue cannot block itself')
  const before = (await blockedByList(client, here)).map(refOf)
  if (before.includes(refString(by))) return { number, blockedBy: before }
  await addBlockedBy(client, here, await issueId(client, by))
  return { number, blockedBy: (await blockedByList(client, here)).map(refOf) }
}

/**
 * Remove the "blocked by `by`" link from issue `number`. Not blocked by it is
 * already where the caller wants it: done, not an error.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, by: IssueRef }} input
 * @returns {Promise<{ number: number, blockedBy: string[] }>}
 */
export async function unblockIssue({ client, owner, repo, number, by }) {
  const here = { owner, repo, number }
  const before = await blockedByList(client, here)
  const hit = before.find((raw) => refOf(raw) === refString(by))
  if (!hit) return { number, blockedBy: before.map(refOf) }
  await client.api(`/repos/${owner}/${repo}/issues/${number}/dependencies/blocked_by/${hit.id}`, { method: 'DELETE' })
  return { number, blockedBy: before.filter((raw) => raw !== hit).map(refOf) }
}

/**
 * Comment on an issue or pull request.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, body: string }} input
 * @returns {Promise<{ id: number, url: string }>}
 */
export async function commentOnIssue({ client, owner, repo, number, body }) {
  refuseEmpty(body, 'body')
  const made = await client.json(`/repos/${owner}/${repo}/issues/${number}/comments`, 'POST', { body })
  return { id: made.id, url: made.html_url }
}

/** The `state_reason`s a close may carry; the first is the default. */
export const CLOSE_REASONS = /** @type {const} */ (['completed', 'not_planned', 'duplicate'])

/**
 * Close an issue with the comment that says why: the comment first, then the
 * close, so an issue is never closed silently — a failed comment leaves it
 * open, a failed close leaves the reason on it for the retry.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, body: string, reason?: string }} input
 * @returns {Promise<{ number: number, state: string, stateReason: string | null, comment: { id: number, url: string } }>}
 */
export async function closeIssue({ client, owner, repo, number, body, reason = 'completed' }) {
  if (!CLOSE_REASONS.includes(/** @type {any} */ (reason)))
    throw new PublishError(`refusing: reason '${reason}' is not one of ${CLOSE_REASONS.join(', ')}`)
  refuseEmpty(body, 'body')
  const comment = await commentOnIssue({ client, owner, repo, number, body })
  const closed = await client.json(`/repos/${owner}/${repo}/issues/${number}`, 'PATCH', {
    state: 'closed',
    state_reason: reason,
  })
  return { number, state: closed?.state ?? 'closed', stateReason: closed?.state_reason ?? reason, comment }
}

/**
 * Replace an issue's body — only if it is still the body the caller read.
 *
 * `etag` is the `etag` a `readIssue` returned (see {@link bodyEtag}). The body
 * is re-read and a mismatch refuses: two sessions that each read, edit and
 * write back would otherwise have the second silently erase the first. The
 * residual race is the milliseconds between that re-read and the PATCH;
 * GitHub offers no conditional write to close it.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, body: string, etag: string }} input
 * @returns {Promise<{ number: number, url: string | null, etag: string }>}
 */
export async function editIssueBody({ client, owner, repo, number, body, etag }) {
  refuseEmpty(etag, 'etag')
  refuseEmpty(body, 'body')
  const path = `/repos/${owner}/${repo}/issues/${number}`
  const current = await client.api(path)
  const now = bodyEtag(current?.body ?? '')
  if (now !== etag)
    throw new PublishError(
      `refusing: ${owner}/${repo}#${number}'s body changed since it was read ` +
        `(etag ${etag.slice(0, 12)}, now ${now.slice(0, 12)}) — re-read it and re-apply the edit`,
    )
  const made = await client.json(path, 'PATCH', { body })
  return { number, url: made?.html_url ?? null, etag: bodyEtag(made?.body ?? body) }
}

/**
 * Assign `login`, keeping whoever is already assigned — through `PATCH` with
 * the full list. GitHub silently drops a login it cannot assign and still
 * answers 200, so the reply is checked and an absent login throws. (The App
 * itself cannot be an assignee: name a human, or a user with repo access.)
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, login: string }} input
 * @returns {Promise<{ number: number, assignees: string[] }>}
 */
export async function assignIssue({ client, owner, repo, number, login }) {
  refuseEmpty(login, 'login')
  const path = `/repos/${owner}/${repo}/issues/${number}`
  const before = loginsOf(await client.api(path))
  const assignees = loginsOf(await client.json(path, 'PATCH', { assignees: [...new Set([...before, login])] }))
  if (!assignees.includes(login))
    throw new PublishError(
      `assign: GitHub did not assign ${login} to ${owner}/${repo}#${number} — not a login with access to the repo?`,
    )
  return { number, assignees }
}

/**
 * Add and remove labels on an issue or pull request.
 *
 * An added label must already exist in the repo: GitHub creates an unknown
 * one on the fly, which is how a typo becomes a new label. A removed label
 * that is not on the issue is already where the caller wants it, so GitHub's
 * 404 "Label does not exist" counts as done.
 *
 * @param {{ client: import('./app.mjs').Client, owner: string, repo: string, number: number, add?: string[], remove?: string[] }} input
 * @returns {Promise<{ number: number, labels: string[] }>}
 */
export async function labelIssue({ client, owner, repo, number, add = [], remove = [] }) {
  if (!add.length && !remove.length) throw new PublishError('refusing: no labels to add or remove')
  const both = add.filter((l) => remove.includes(l))
  if (both.length) throw new PublishError(`refusing: ${both.join(', ')} both added and removed`)
  const base = `/repos/${owner}/${repo}`
  for (const name of add) {
    try {
      await client.api(`${base}/labels/${encodeURIComponent(name)}`)
    } catch (err) {
      if (/** @type {any} */ (err)?.status === 404)
        throw new PublishError(`refusing: label '${name}' does not exist in ${owner}/${repo}`)
      throw err
    }
  }
  /** @type {any} */
  let labels = null
  if (add.length) labels = await client.json(`${base}/issues/${number}/labels`, 'POST', { labels: add })
  for (const name of remove) {
    try {
      labels = await client.api(`${base}/issues/${number}/labels/${encodeURIComponent(name)}`, { method: 'DELETE' })
    } catch (err) {
      const e = /** @type {any} */ (err)
      if (e?.status !== 404 || !/Label does not exist/i.test(String(e?.message))) throw err
    }
  }
  // Every removal was already absent and nothing was added: say what is there.
  if (labels === null) labels = await client.api(`${base}/issues/${number}/labels`)
  return { number, labels: labelsOf(labels) }
}
