// @ts-check
/**
 * cambium's queue view (`paths.queues`, default `~/.oakgreen/cambium/queues.json`): the board cambium builds from the
 * snapshot it reads every tick, and the issues on it with their body and thread. It is canopy's only source for the
 * queues and the Inbox reading pane: canopy makes no GitHub reads of its own. When the file is old (cambium is down),
 * canopy still shows it, and says how old.
 */
import { readFile } from 'node:fs/promises'
import { STALE_TICKS } from './heartbeat.mjs'
import { askedAt, askOf } from './issue.mjs'
import { combine, COLUMNS, emptyColumns } from './queues.mjs'

export const SUPPORTED_QUEUES_VERSION = 1
const DEFAULT_TICK_SECONDS = 30

/**
 * @typedef {import('./queues.mjs').RepoQueues} RepoQueues
 * @typedef {import('./issue.mjs').IssueDetail} IssueDetail
 * @typedef {{ ok: true, repos: Map<string, RepoQueues>, details: Map<string, Map<number, IssueDetail>>,
 *   writtenAt: string, ageMs: number, staleAfterMs: number, stale: string | null }
 *   | { ok: false, reason: string }} QueuesRead
 *   `ok: false`: the file cannot be read at all, and `reason` says why in a line the page shows. `stale`: set when the
 *   file is older than {@link STALE_TICKS} ticks, saying how old.
 * @typedef {import('./queues.mjs').QueueView & { source: 'cambium', problem: string | null }} SourcedView
 *   `problem`: why the queues are missing or old (no file, another version, cambium stopped), or null.
 * @typedef {{ issue: IssueDetail | null, fetchedAt: string | null, error: string | null }} IssueRead
 *   `fetchedAt`: when cambium read the issue. `error` set with an `issue`: cambium's last read of the repo failed or
 *   is old, and this is the last copy it has.
 */

const arr = (/** @type {unknown} */ v) => (Array.isArray(v) ? v : [])

/** One repo of the file, with every part the page reads present. @param {any} r @param {Map<number, IssueDetail>} details @returns {RepoQueues} */
function repoOf(r, details) {
  const columns = emptyColumns()
  for (const c of COLUMNS) columns[c] = arr(r?.columns?.[c])
  columns.human = columns.human.map((i) => {
    const at = askedAt(details.get(i.number)?.status?.body)
    return at ? { ...i, askedAt: at } : i
  })
  return {
    slug: String(r.slug),
    ok: r.ok !== false,
    error: typeof r.error === 'string' ? r.error : null,
    fetchedAt: typeof r.fetchedAt === 'string' ? r.fetchedAt : null,
    columns,
    prs: arr(r.prs),
    stranded: arr(r.stranded),
  }
}

/** A repo's issue details, by number, each with what its state comment asks (issue.mjs `askOf`). @param {any} r @returns {Map<number, IssueDetail>} */
function detailsOf(r) {
  /** @type {Map<number, IssueDetail>} */
  const out = new Map()
  for (const d of arr(r?.details))
    if (Number.isInteger(d?.number))
      out.set(d.number, {
        ...d,
        repo: String(r.slug),
        body: typeof d.body === 'string' ? d.body : '',
        labels: arr(d.labels),
        comments: arr(d.comments),
        status: d.status ?? null,
        ask: askOf(d.status?.body),
        earlier: Number(d.earlier) || 0,
      })
  return out
}

/**
 * Read and judge cambium's queue view. Never throws.
 *
 * @param {string} path
 * @param {{ now?: number, read?: (p: string) => Promise<string> }} [opts]
 * @returns {Promise<QueuesRead>}
 */
export async function readQueuesFile(path, { now = Date.now(), read = (p) => readFile(p, 'utf8') } = {}) {
  let raw
  try {
    raw = JSON.parse(await read(path))
  } catch (err) {
    const code = /** @type {any} */ (err)?.code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? `no queue view at ${path}: cambium has not written one. Is cambium running?`
          : `cannot read ${path}: ${/** @type {Error} */ (err).message}`,
    }
  }
  if (raw?.version !== SUPPORTED_QUEUES_VERSION)
    return {
      ok: false,
      reason: `${path} is version ${JSON.stringify(raw?.version ?? null)}, canopy reads ${SUPPORTED_QUEUES_VERSION}: update cambium and canopy together`,
    }
  const tickSeconds = Number(raw.tickSeconds) > 0 ? Number(raw.tickSeconds) : DEFAULT_TICK_SECONDS
  const staleAfterMs = STALE_TICKS * tickSeconds * 1000
  const written = Date.parse(raw.writtenAt ?? '')
  if (!Number.isFinite(written)) return { ok: false, reason: `${path} does not say when it was written` }
  const ageMs = Math.max(0, now - written)
  /** @type {Map<string, RepoQueues>} */
  const repos = new Map()
  /** @type {Map<string, Map<number, IssueDetail>>} */
  const details = new Map()
  for (const r of arr(raw.repos))
    if (typeof r?.slug === 'string') {
      const read = detailsOf(r)
      details.set(r.slug, read)
      repos.set(r.slug, repoOf(r, read))
    }
  return {
    ok: true,
    repos,
    details,
    writtenAt: new Date(written).toISOString(),
    ageMs,
    staleAfterMs,
    stale:
      ageMs > staleAfterMs
        ? `cambium's queue view is ${Math.round(ageMs / 1000)}s old, past the ${STALE_TICKS} ticks of ${tickSeconds}s allowed: is cambium running? Showing it as cambium last wrote it.`
        : null,
  }
}

/** A repo the page cannot show: no board, and why. @param {string} slug @param {string} error @returns {RepoQueues} */
const unread = (slug, error) => ({
  slug,
  ok: false,
  error,
  fetchedAt: null,
  columns: emptyColumns(),
  prs: [],
  stranded: [],
})

/**
 * The queues and the reading pane's issues, from cambium's queue view and nothing else.
 *
 * @param {{ path: string, now?: () => number, read?: (p: string) => Promise<string> }} opts
 */
export function cambiumQueues({ path, now = Date.now, read }) {
  const load = () => readQueuesFile(path, { now: now(), ...(read ? { read } : {}) })
  return {
    /** @param {string[]} slugs @returns {Promise<SourcedView>} */
    async get(slugs) {
      const file = await load()
      if (!file.ok)
        return { ...combine(slugs.map((s) => unread(s, file.reason))), source: 'cambium', problem: file.reason }
      const missing = slugs.filter((s) => !file.repos.has(s))
      const parts = slugs.map(
        (s) =>
          file.repos.get(s) ??
          unread(s, `cambium's queue view does not list ${s}: is it in cambium's config (forest.json "projects")?`),
      )
      const problem =
        file.stale ??
        (missing.length
          ? `cambium's queue view does not list ${missing.join(', ')}, so canopy has no board for it.`
          : null)
      return { ...combine(parts, true), source: 'cambium', problem }
    },
    /**
     * One issue for the reading pane, as cambium last read it; `issue: null` when the queue view has no copy of it.
     * Throws when the file cannot be read at all.
     * @param {string} slug @param {number} number @returns {Promise<IssueRead>}
     */
    async issue(slug, number) {
      const file = await load()
      if (!file.ok) throw new Error(file.reason)
      const repo = file.repos.get(slug)
      const issue = file.details.get(slug)?.get(number) ?? null
      if (!repo || !issue) return { issue: null, fetchedAt: null, error: null }
      return {
        issue,
        fetchedAt: repo.fetchedAt,
        error: repo.ok ? file.stale : `cambium's last read of ${slug} failed: ${repo.error}`,
      }
    },
  }
}
