// @ts-check
import { parseMarker } from '@oakgreencc/cambium/marker'

/**
 * One issue, for the Inbox reading pane: its body and its thread, as cambium's queue view carries it (cambium
 * queue-view.mjs `detailOf`, read by snapshot.mjs). canopy reads no issue from GitHub itself.
 *
 * @typedef {{ author: string | null, body: string, createdAt: string | null, updatedAt: string | null, url: string }} Comment
 * @typedef {{ repo: string, number: number, title: string, url: string, state: string, author: string | null,
 *   body: string, createdAt: string | null, updatedAt: string | null, labels: string[],
 *   status: Comment | null, ask: Ask | null, comments: Comment[], earlier: number }} IssueDetail
 *   `status` is cambium's state comment, `ask` what it asks the person ({@link askOf}), `comments` the newest
 *   others (oldest first), `earlier` how many others are not included.
 * @typedef {{ kind: 'decide' | 'verify' | 'chore' | 'approve' | null, question: string,
 *   options: { label: string, detail: string }[], recommendation: string | null }} Ask
 *   `kind: null`: cambium wrote no typed ask, and `question` is the reason it handed the issue to a person.
 */

const ASK_KINDS = ['decide', 'verify', 'chore', 'approve']
const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '')

const toPerson = (/** @type {any} */ m) => m?.node === 'to-human' && m.status !== 'done'

/** When cambium handed the issue to the person (its `stateSince`), else null. A comment on the issue does not move it. */
export function askedAt(/** @type {string | null | undefined} */ body) {
  const m = /** @type {any} */ (parseMarker(body))
  if (!toPerson(m)) return null
  const times = [m.enteredAt, m.history?.at(-1)?.at].filter((t) => Number.isFinite(Date.parse(t)))
  return times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null
}

/**
 * What the state comment asks the person, or null when it asks nothing: its marker must stand at `to-human` and not
 * be done. cambium's typed ask (cambium ask.mjs) when the marker carries one; else the hand-off's reason, which says
 * what the person must decide or supply, without the note triage adds when it drops an invalid ask.
 * @param {string | null | undefined} body the state comment @returns {Ask | null}
 */
export function askOf(body) {
  const m = /** @type {any} */ (parseMarker(body))
  if (!toPerson(m)) return null
  const a = m.ask
  if (a && str(a.question))
    return {
      kind: ASK_KINDS.includes(a.kind) ? a.kind : null,
      question: str(a.question),
      options: (Array.isArray(a.options) ? a.options : [])
        .filter((/** @type {any} */ o) => o && str(o.label))
        .map((/** @type {any} */ o) => ({ label: str(o.label), detail: str(o.detail) })),
      recommendation: str(a.recommendation) || null,
    }
  const reason = str(m.history?.at(-1)?.reason).replace(/\s*\(triage's ask was invalid and was dropped:[\s\S]*$/, '')
  return reason ? { kind: null, question: reason, options: [], recommendation: null } : null
}
