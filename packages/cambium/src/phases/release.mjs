// @ts-check
/** When the day's release is due; the release-prepare graph (graphs/release.mjs) runs it. */

/** @param {number} now @param {number | null} lastRun @param {string} time host-local HH:MM */
export function releaseDue(now, lastRun, time) {
  const [h, m] = time.split(':').map(Number)
  const slot = new Date(now)
  slot.setHours(h, m, 0, 0)
  return now >= slot.getTime() && (lastRun === null || lastRun < slot.getTime())
}
