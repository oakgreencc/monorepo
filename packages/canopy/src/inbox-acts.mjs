// @ts-check
// What the person has done with each Inbox item, and the answer they are writing: one pure reducer, keyed by the
// issue. It uses nothing but its arguments (no imports, no module state) because page.mjs embeds its source in the
// page with `toString()`; tests call it directly.

/**
 * @typedef {{ kind: string, status: 'pending' | 'ok' | 'err', message: string, at: string, text: string }} Act
 *   The last action on an item. `at`: the server time of the view it was taken on. `text`: the draft as it was sent.
 * @typedef {{ draft: string, act: Act | null }} Entry
 * @typedef {Record<string, Entry>} Acts by issue, `owner/repo#n`
 * @typedef {{ type: 'type', key: string, text: string }
 *   | { type: 'send', key: string, kind: string, at: string }
 *   | { type: 'sent', key: string, message: string }
 *   | { type: 'failed', key: string, message: string }
 *   | { type: 'seen', items: { key: string, askedAt?: string | null }[] }} ActEvent
 */

/**
 * The next state; the same object when nothing changed, so a `send` that returns its input must not be sent.
 *
 * - `send`: ignored while the item's last action is still pending. An answer with no text is an error, not pending.
 * - `sent`: a sent answer clears the draft only if it was not edited since.
 * - `seen`: the items of a new view. An ask's version is when it was made (`askedAt`): an action taken on a view older
 *   than that was for an earlier ask, so it is dropped. A pending one is kept until it settles, and a draft always. An
 *   item's `updatedAt` is no version: the person's own answer moves it.
 *
 * @param {Acts} state @param {ActEvent} e @returns {Acts}
 */
export function inboxActs(state, e) {
  if (e.type === 'seen') {
    const over = e.items.filter(({ key, askedAt }) => {
      const act = state[key]?.act
      return act && act.status !== 'pending' && askedAt && Date.parse(askedAt) > Date.parse(act.at)
    })
    return over.length
      ? { ...state, ...Object.fromEntries(over.map(({ key }) => [key, { ...state[key], act: null }])) }
      : state
  }
  const { draft, act } = state[e.key] || { draft: '', act: null }
  const put = (/** @type {Partial<Entry>} */ change) => ({ ...state, [e.key]: { draft, act, ...change } })
  if (e.type === 'type') return put({ draft: e.text })
  if (e.type === 'send') {
    if (act?.status === 'pending') return state
    const sending = { kind: e.kind, at: e.at, text: e.kind === 'answer' ? draft : '' }
    return put({
      act:
        e.kind === 'answer' && !draft.trim()
          ? { ...sending, status: 'err', message: 'Write an answer first.' }
          : { ...sending, status: 'pending', message: 'Sending…' },
    })
  }
  if (!act) return state
  if (e.type === 'failed') return put({ act: { ...act, status: 'err', message: e.message } })
  return put({
    act: { ...act, status: 'ok', message: e.message },
    draft: act.kind === 'answer' && draft === act.text ? '' : draft,
  })
}
