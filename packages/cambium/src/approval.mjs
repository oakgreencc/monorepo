// @ts-check
/**
 * Waiting on a person about a PR: its issue is labelled `needs:approval` and nobody has approved this head, or the PR
 * is still a draft. The PR graph (graphs/pr.mjs) puts the issue in `q:human` with a {@link Hold} on its marker, and
 * takes it on from there itself: approved or marked ready, it merges; told what to change, it is reworked.
 *
 * Whether an approval counts is graft's to say (`graft pr approval`, graft/src/human-approval.mjs); this module only
 * reads what a person's comment means.
 */
import { humanReplies, stateSince } from './human-reply.mjs'

/**
 * @typedef {{ kind: 'approval' | 'draft', pr: number, sha: string | null }} Hold
 *   `sha`: the head the person was asked about.
 * @typedef {import('./marker.mjs').Marker} Marker
 */

/** The hold an issue rests at, or null. @param {Marker | null | undefined} m @returns {Hold | null} */
export const holdOf = (m) => (m?.graph === 'pr' && m.node === 'to-human' && m.hold) || null

const YES = 'yes|yep|yeah|y|ok|okay|approved?|lgtm|looks good(?: to me)?|ship it|merge it|go ahead'
const POLITE = 'please|thanks|thank you|nice work|good work|great work|nice|great|perfect'
const PLAIN_YES = new RegExp(`^(?:${YES})(?:[\\s,.!]+(?:${YES}|${POLITE}))*[\\s.!]*$`, 'i')
const STARTS_YES = /^(?:yes|yep|approved?|lgtm|looks good|ship it|merge it)\b/i

/**
 * What a person's words on a held PR mean. `approve`: a yes and nothing else. `unclear`: starts with a yes and goes on;
 * it neither approves nor sends the PR back. `change`: anything else.
 * @param {string} text @returns {'approve' | 'unclear' | 'change'}
 */
export function meaningOf(text) {
  const said = text
    .replace(/<!--.*?-->/gs, '')
    .replace(/[👍✅]/gu, ' yes ')
    .replace(/[*_`]/g, '')
    .trim()
  return PLAIN_YES.test(said) ? 'approve' : STARTS_YES.test(said) ? 'unclear' : 'change'
}

/**
 * The comments since the hold began that say what to change, oldest first.
 * @param {import('./github.mjs').Issue} issue @param {string | null} botLogin
 */
export const changesAsked = (issue, botLogin) =>
  humanReplies(issue, { since: stateSince(issue.stateComment?.marker), botLogin }).filter(
    (c) => meaningOf(c.body) === 'change',
  )

/** What the person is asked, as an ask (ask.mjs). @param {Hold} hold @returns {import('./ask.mjs').AskT} */
export const holdAsk = ({ kind, pr, sha }) => ({
  kind: 'approve',
  interactive: false,
  question:
    kind === 'draft'
      ? `PR #${pr} is green but still a draft, so its worker left acceptance checks open. Mark it ready to let it merge, or say what is left to do.`
      : `PR #${pr} is green and waits for your approval before it merges (at ${sha?.slice(0, 7) ?? 'its head'}).`,
})

/** How to answer it, for the state comment. @param {Hold} hold @param {string} [ref] the issue's `owner/repo#n` */
export const holdAnswer = ({ kind, pr }, ref) =>
  kind === 'draft'
    ? `Mark PR #${pr} ready for review on GitHub to let it merge. A comment here saying what is left sends it back to a worker.`
    : `To approve: a GitHub review on PR #${pr}, or Approve in canopy${ref ? `, or in a session \`! cambium answer ${ref} "yes"\`` : ''}. A comment here saying what to change, or a review that requests changes, sends it back to a worker.`
