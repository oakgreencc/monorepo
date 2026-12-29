// @ts-check
/**
 * The receipt that ties a green validation run to the base it was green ON.
 *
 * ---------------------------------------------------------------------------
 * THE HOLE THIS CLOSES.
 *
 * An agent validates its worktree, reads a green, and publishes. But a publish
 * lands file CONTENTS onto whatever the base is at that moment. If the base
 * moved in between, CI runs `new base + the agent's files` — a combination
 * nothing has executed. In the harness this was ported from, a PR went green
 * locally on 140 suites and red on the runner over 40 tests that had never run
 * in the worktree, because the base was five commits further on.
 *
 * Discipline cannot close that window: with several agents merging through the
 * day, the base can move between an agent's last validation and its publish.
 * So `graft validate` records what it was green on, and `graft publish` refuses
 * when it is about to build on something else.
 *
 * ---------------------------------------------------------------------------
 * JUDGED AGAINST THE COMMIT THE PUBLISH BUILDS ON: the branch's head when the
 * branch exists, else the base's; for `graft merge`, the commit merged in. The
 * green counts when the validated worktree held that commit. So the receipt
 * records what the worktree sat on (`headSha`, plus `mergeSha` in the middle
 * of a merge), and not only `origin/<base>` at validation (`baseSha`): validate
 * fetches, so `baseSha` can be a commit the worktree did not have.
 *
 * ---------------------------------------------------------------------------
 * WHERE. `<git-dir>/graft/validated-base.json`: the per-worktree git dir, so the
 * receipt is per worktree (the unit validated and published), never tracked,
 * and needs no `.gitignore` line.
 *
 * BOUND TO ITS WORKTREE. The receipt also records the worktree's root
 * (`worktree`). A receipt read in any other tree (a git dir reused by a later
 * worktree of the same name, a `.git` directory copied along with a checkout)
 * vouches for content that is not here: it is deleted and read as none.
 *
 * NOT A SECURITY CONTROL. An agent can write this file. What it buys is that
 * the ordinary path — validate, then publish — carries its own evidence, so a
 * drifted base cannot be published through by accident.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isForeign, judgeReceipt, prune, receiptPath } from '../worktree-state.mjs'

// Where the receipt lives, and how one from another worktree is judged: worktree-state.mjs.
export { judgeReceipt, receiptPath } from '../worktree-state.mjs'

/** @typedef {import('../worktree-state.mjs').Receipt} Receipt */

/**
 * Record a green run. Never throws: a receipt that cannot be written must not
 * turn a green run red; the cost is a refusal at publish time, which is safe.
 *
 * @param {{ gitDir: string, ref: string, baseSha: string | null, headSha?: string | null, mergeSha?: string | null, worktree?: string | null, command?: string, validatedAt?: string }} input
 * @returns {Receipt | null}
 */
export function writeReceipt({
  gitDir,
  ref,
  baseSha,
  headSha = null,
  mergeSha = null,
  worktree = null,
  command,
  validatedAt = new Date().toISOString(),
}) {
  if (!baseSha) return null
  const path = receiptPath(gitDir)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const receipt = {
      ref,
      baseSha,
      ...(headSha ? { headSha } : {}),
      ...(mergeSha ? { mergeSha } : {}),
      ...(worktree ? { worktree } : {}),
      ...(command ? { command } : {}),
      validatedAt,
    }
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`)
    return receipt
  } catch {
    return null
  }
}

/**
 * The receipt this worktree may trust, or null. A foreign one is pruned.
 *
 * @param {{ gitDir: string, worktree?: string | null }} input
 * @returns {Receipt | null}
 */
export function readReceipt({ gitDir, worktree = null }) {
  const judged = judgeReceipt({ gitDir, worktree })
  if (judged.state === 'foreign') {
    prune(judged.path)
    return null
  }
  return judged.state === 'ok' ? judged.receipt : null
}

/**
 * After a publish, the commit it made holds this worktree's own content, so a
 * receipt that was good for the publish is good for that commit too. Without
 * this, the publish would make its own receipt stale for the next one.
 *
 * @param {{ gitDir: string, worktree?: string | null, headSha: string }} input
 */
export function carryReceipt({ gitDir, worktree = null, headSha }) {
  const receipt = readReceipt({ gitDir, worktree })
  if (receipt) writeReceipt({ ...receipt, gitDir, headSha, mergeSha: null })
}

/**
 * The commit a publish builds on, as the judge needs it.
 *
 * @typedef {object} Target
 * @property {string} sha
 * @property {boolean} contained   the validated worktree already held this commit
 * @property {string | null} [worktree]   the root of the worktree publishing
 */

/** @typedef {'none' | 'foreign' | 'behind-base' | 'stale' | 'valid'} Verdict */

/**
 * What a receipt says about publishing onto `target`:
 *
 *   none         no receipt: "unknown", which is not "stale"
 *   foreign      recorded in another worktree: vouches for nothing here
 *   behind-base  validate knew of this very commit, but ran on a worktree without it
 *   stale        the target is a commit the validation never saw
 *   valid        what was validated holds the target
 *
 * `none` and `foreign` do not block: this catches a validated-then-drifted
 * tree; it does not make local validation mandatory (the pre-push hook and CI
 * do that). A project that wants it mandatory lists `pre-push` in
 * `hooks.required` instead.
 *
 * @param {Partial<Receipt> | null} receipt
 * @param {Target} target
 * @returns {Verdict}
 */
export function judge(receipt, target) {
  if (!receipt?.baseSha) return 'none'
  if (isForeign(receipt, target.worktree)) return 'foreign'
  if (target.contained) return 'valid'
  if (receipt.baseSha !== target.sha) return 'stale'
  // A receipt that names no HEAD can only be taken at its word.
  return receipt.headSha ? 'behind-base' : 'valid'
}

/**
 * The refusal for a `behind-base` or `stale` verdict.
 *
 * @param {{ verdict: 'behind-base' | 'stale', receipt: Partial<Receipt>, sha: string, branch: string | null }} input
 *   `branch`: the branch whose head `sha` is, or null when `sha` is the commit a merge brings in
 */
export function refusalMessage({ verdict, receipt, sha, branch }) {
  const short = (/** @type {string | undefined} */ s) => (s ?? '').slice(0, 12)
  const ref = branch ? `origin/${branch}` : 'the commit being merged in'
  const head = receipt.headSha && receipt.headSha !== receipt.baseSha ? ` on HEAD ${short(receipt.headSha)}` : ''
  const why =
    verdict === 'stale' && branch
      ? `validation ran against a different ${ref} than this publish is building on.`
      : `validation ran on a worktree that does not contain ${ref}.`
  const fix = branch
    ? 'Bring the worktree up to it (keeps uncommitted work) and validate again:\n\n' +
      `    graft advance ${branch}\n` +
      '    graft validate\n\n'
    : 'Validate the merged worktree:\n\n    graft validate\n\n'
  return (
    `refusing to publish: ${why}\n\n` +
    `  validated against  ${short(receipt.baseSha)}  (${receipt.ref})${head}  (at ${receipt.validatedAt})\n` +
    `  publishing onto    ${short(sha)}  (${ref})\n\n` +
    'What CI tests is `that commit + your files` — a combination nothing has executed.\n\n' +
    fix +
    'If the commits in between provably cannot affect this change, pass --stale-base-ok.\n' +
    'That is reported in the output, so the decision is visible rather than silent.'
  )
}
