// @ts-check
/** @typedef {{ kind: string, status: 'pending' | 'ok' | 'err', message: string, at: string, text: string }} Act */
/** @typedef {Record<string, { draft: string, act: Act | null }>} Acts by issue, `owner/repo#n` */
/** @typedef {{ type: 'type', key: string, text: string } | { type: 'send', key: string, kind: string, at: string } | { type: 'sent' | 'failed', key: string, message: string } | { type: 'seen', items: { key: string, askedAt?: string | null }[] }} ActEvent */

/** Inlined into the page. Returns `state` itself when nothing changed: such a `send` must not be sent. @param {Acts} state @param {ActEvent} e @returns {Acts} */
export function inboxActs(state, e) {
  if (e.type === 'seen') {
    // An ask made after the view an action was taken on is a new one. updatedAt can't tell: an own answer moves it.
    const over = e.items.filter(({ key, askedAt }) => {
      const act = state[key]?.act
      return act && act.status !== 'pending' && askedAt && Date.parse(askedAt) > Date.parse(act.at)
    })
    return over.length
      ? { ...state, ...Object.fromEntries(over.map(({ key }) => [key, { ...state[key], act: null }])) }
      : state
  }
  const { draft, act } = state[e.key] || { draft: '', act: null }
  const put = (/** @type {Partial<Acts[string]>} */ change) => ({ ...state, [e.key]: { draft, act, ...change } })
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
