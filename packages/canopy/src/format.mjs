// @ts-check
// How the page writes times, counts and money. Each function uses nothing but its arguments and the others here,
// because page.mjs embeds their source in the page with `toString()`; tests call them directly.

/** A duration, rounded to the unit that reads best: 840ms, 42s, 17m, 3h 5m, 4d. `–` when unknown. */
export function dur(/** @type {number | null | undefined} */ ms) {
  if (ms == null || !isFinite(ms)) return '–'
  if (Math.abs(ms) < 1000) return Math.round(Math.abs(ms)) + 'ms'
  const s = Math.round(Math.abs(ms) / 1000)
  if (s < 90) return s + 's'
  const m = Math.round(s / 60)
  if (m < 90) return m + 'm'
  const hr = Math.floor(m / 60)
  return hr < 48 ? hr + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '') : Math.round(hr / 24) + 'd'
}

/** How long before `now` an ISO time was: `just now`, `5m ago`, or `–` with none. */
export function ago(/** @type {string | null | undefined} */ iso, /** @type {number} */ now) {
  if (!iso) return '–'
  return now - Date.parse(iso) < 1000 ? 'just now' : dur(now - Date.parse(iso)) + ' ago'
}

/** Past or future: "in 12m (14:05)" for a reset still to come, "5m ago" for one already due. */
export function until(/** @type {string} */ iso, /** @type {number} */ now) {
  const ms = Date.parse(iso) - now
  if (!isFinite(ms)) return 'at an unknown time'
  return ms > 0
    ? 'in ' +
        dur(ms) +
        ' (' +
        new Date(iso).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' }) +
        ')'
    : dur(-ms) + ' ago'
}

/** When a deferred issue comes up again: `due now`, `due in 2h`, or null with no time. */
export function due(/** @type {string | null | undefined} */ when, /** @type {number} */ now) {
  const t = Date.parse(when || '')
  if (!isFinite(t)) return null
  return t <= now ? 'due now' : 'due in ' + dur(t - now)
}

export function plural(/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) {
  return n + ' ' + (n === 1 ? one : many)
}

/** Dollars: cents under $10, whole dollars from there. `–` when unknown. */
export function usd(/** @type {number | null | undefined} */ n) {
  return n == null ? '–' : '$' + (n < 10 ? n.toFixed(2) : Math.round(n))
}

export function pct(/** @type {number} */ n, /** @type {number} */ total) {
  return Math.round((n / Math.max(1, total)) * 100) + '%'
}

/** One line of a long text, cut at 120 characters. */
export function preview(/** @type {unknown} */ v) {
  const t = String(v).replace(/\s+/g, ' ').trim()
  return t.length > 120 ? t.slice(0, 119) + '…' : t
}

/** Log paths sit under the user's home; ~ keeps them pasteable into a shell at a third of the width. */
export function homeless(/** @type {unknown} */ p) {
  return String(p).replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~')
}
