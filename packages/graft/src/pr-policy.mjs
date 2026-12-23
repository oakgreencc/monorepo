// @ts-check
/**
 * When an agent may merge a pull request itself — the decision behind
 * `graft pr merge`, as a pure function of facts read from GitHub.
 *
 * Five rules, base, protected and red base each with the incident that made it a rule in the harness graft
 * was ported from:
 *
 *   BASE        only into `mergeableBases` (default: the base branch agent PRs
 *               land on). A PR aimed at a promotion branch that runs no CI is
 *               a human's merge.
 *   PROTECTED   not when the diff touches a path CODEOWNERS protects on the
 *               BASE. Once agents merged their own green PRs, nothing stopped
 *               one weakening the CI gate and merging the change that weakened
 *               it; a merge guard that looked only at the base branch had no
 *               idea what the diff contained. CODEOWNERS with "require review
 *               from Code Owners" is the server-side boundary; this refuses
 *               first, by name, instead of letting the agent discover the rule
 *               from a failed merge. With ONE way through: when GitHub's own
 *               records prove a code owner approved every such path
 *               (src/code-owner-approval.mjs), the boundary would pass the
 *               merge, so the tripwire does too — and says so. Otherwise the
 *               human had to act twice on one decision: approve, then merge.
 *   DRAFT       never. A draft says its author is not done.
 *   APPROVAL    not when an issue it closes needs a person's approval
 *               (`needs:approval`), until one approved this head
 *               (src/human-approval.mjs). No grant lifts either.
 *   RED BASE    not onto a base whose required check is failing — stacking a
 *               change on a known break buries it. With ONE way out, because
 *               the rule once deadlocked a repo: the PR that fixed the break
 *               was refused because of the break. A PR whose head already
 *               CONTAINS the base's head and is green on it is direct evidence
 *               the break is fixed, and goes through.
 *
 * A maintainer grant with the `merge` scope lifts those three, and the lift is
 * printed, never silent; so is a code-owner approval. The grant lifts graft's
 * opinion only: GitHub's rulesets still apply. An `impossible` path in the diff is not liftable — no grant gives the
 * App a permission it does not hold.
 *
 * FAILURE POSTURE. A fact this cannot read about THE PR (its files, its
 * reviews) refuses: a merge whose contents cannot be seen cannot be cleared. A fact about the
 * BASE's health that cannot be read allows: refusing would block every merge
 * in the repo for the length of an outage, and a stop-the-line rule that
 * cannot be un-stuck is worse than the breakage it prevents.
 */

import { RUN_FAILED } from './github/checks.mjs'
import { approvalRefusal } from './human-approval.mjs'
import { dropUnchangedKeysAsync, judge } from './protected.mjs'

/**
 * @typedef {{ number: number, base: string, headSha: string, draft?: boolean }} PrFacts
 * @typedef {{ text: string, liftable: boolean }} Refusal
 * @typedef {{
 *   held?: () => Promise<import('./human-approval.mjs').ApprovalState>,
 *   files: () => Promise<string[]>,
 *   keyChanged?: (path: string, key: string) => Promise<boolean>,
 *   baseRed?: () => Promise<{ conclusion: string, url?: string } | false | null>,
 *   rescue?: () => Promise<{ ok: boolean, why?: string }>,
 *   approval?: (paths: string[]) => Promise<{ ok: boolean, why?: string, approvals?: Array<{ login: string, commit: string, onHead: boolean }>, stale?: string | null }>,
 * }} Lookups
 */

/**
 * @param {object} input
 * @param {PrFacts} input.pr
 * @param {string[]} input.allowedBases
 * @param {import('./protected.mjs').Policy} input.policy   as of the base
 * @param {string | null} [input.policyProblem]             the base's `.graft.json` did not parse
 * @param {string | null} input.requiredCheck
 * @param {boolean} input.granted                            an active `merge` grant
 * @param {Lookups} input.lookups
 * @returns {Promise<{ ok: boolean, refusals: Refusal[], lifted: Refusal[], notes: string[], held: boolean }>}
 *   `held`: an issue it closes needs a person's approval, given or not
 */
export async function mergeVerdict({
  pr,
  allowedBases,
  policy,
  policyProblem = null,
  requiredCheck,
  granted,
  lookups,
}) {
  /** @type {Refusal[]} */
  const found = []
  /** @type {string[]} */
  const notes = []
  const label = `#${pr.number}`

  // --- draft ------------------------------------------------------------------
  if (pr.draft)
    found.push({
      liftable: false,
      text: `${label} is a draft, and a draft is never merged. Once its acceptance checks are done: graft pr ready ${pr.number}`,
    })

  // --- a person's approval ------------------------------------------------------
  let held = false
  if (lookups.held) {
    try {
      const state = await lookups.held()
      held = state.held
      if (held && !state.approved) found.push({ liftable: false, text: approvalRefusal(state, pr.number) })
      else if (held) notes.push(`${label} needs a person's approval, and @${state.by} approved it.`)
    } catch (err) {
      found.push({
        liftable: false,
        text: `cannot read whether ${label} needs a person's approval, or has it (${/** @type {Error} */ (err).message}); not merging on a guess.`,
      })
    }
  }

  // --- base -----------------------------------------------------------------
  if (!allowedBases.includes(pr.base)) {
    const bases = allowedBases.map((b) => `\`${b}\``).join(', ')
    found.push({
      liftable: true,
      // No policy on the base at all (not even a broken one): the defaults
      // applied, and `allowedBases` is GitHub's default branch — not a rule
      // anyone wrote on this base. Say so, rather than cite a .graft.json.
      text:
        policy.configSource === null && !policyProblem && allowedBases.length
          ? `${label} targets \`${pr.base}\`, which has no graft policy yet (no .graft.json there), so the defaults apply: agents merge only into ${bases}, the repo's default branch.`
          : allowedBases.length
            ? `${label} targets \`${pr.base}\`; agents merge only into ${bases} (mergeableBases in .graft.json).`
            : `${label}: this project lets no agent merge (mergeableBases is empty in .graft.json).`,
    })
  }

  // --- protected paths --------------------------------------------------------
  let files = null
  try {
    files = await lookups.files()
  } catch (err) {
    found.push({
      liftable: false,
      text: `cannot read the files ${label} changes (${/** @type {Error} */ (err).message}); a merge whose contents cannot be seen cannot be cleared. A human merges it.`,
    })
  }
  if (policyProblem) {
    found.push({
      liftable: true,
      text:
        `the policy on \`${pr.base}\` does not parse (${policyProblem}), so ${label} was judged by the defaults — ` +
        'a policy nobody wrote. Fix .graft.json on the base first.',
    })
  }
  if (files) {
    const judged = judge({ paths: files, policies: [policy] })
    const impossible = judged.impossible
    // A key-protected file counts only when its key changed (see KEYED).
    const guarded = await dropUnchangedKeysAsync(judged.protected, lookups.keyChanged)
    if (impossible.length)
      found.push({
        liftable: false,
        text:
          `${label} changes ${impossible.map((h) => `\`${h.path}\``).join(', ')}, which the App cannot write ` +
          '(protected.impossible). A human merges it.',
      })
    if (guarded.length) {
      const approval = await ownerApproval(guarded, lookups)
      const count = `${guarded.length} protected path${guarded.length === 1 ? '' : 's'}`
      if (approval.ok) {
        // The note says which rule let it through: an approval on the head,
        // or one on an earlier commit that the base's ruleset keeps.
        const approvals = approval.approvals ?? []
        notes.push(
          approval.stale
            ? `${label} changes ${count}; ` +
                approvals
                  .map(
                    (a) =>
                      `@${a.login} approved ${a.onHead ? 'its current head' : `at ${a.commit.slice(0, 7)}, an earlier commit`}`,
                  )
                  .join('; ') +
                ` — allowed through because ${approval.stale}.`
            : `${label} changes ${count}, and code owner${approvals.length === 1 ? '' : 's'} ` +
                `${approvals.map((a) => `@${a.login}`).join(', ')} approved its current head — allowed through on that approval.`,
        )
      } else {
        const list = guarded.slice(0, 5).map((h) => `  ${h.path} — ${h.why}`)
        if (guarded.length > 5) list.push(`  … and ${guarded.length - 5} more`)
        found.push({
          liftable: true,
          text:
            `${label} changes ${count}:\n${list.join('\n')}\n` +
            "These are the code owners' to approve; hand the PR over rather than retrying." +
            `\n\nNo code-owner approval clears it: ${approval.why}.`,
        })
      }
    }
  }

  // --- stop the line ------------------------------------------------------------
  if (requiredCheck && lookups.baseRed) {
    let red = null
    try {
      red = await lookups.baseRed()
    } catch {
      red = null // unreadable base health allows — see FAILURE POSTURE
    }
    if (red) {
      let rescued = { ok: false, why: 'the rescue check is unavailable' }
      try {
        if (lookups.rescue) rescued = await lookups.rescue()
      } catch (err) {
        rescued = { ok: false, why: `that could not be checked: ${/** @type {Error} */ (err).message}` }
      }
      if (rescued.ok) {
        notes.push(
          `\`${pr.base}\` is red (\`${requiredCheck}\`: ${red.conclusion}), but ${label} contains its head and is green on it — allowed through as the fix.`,
        )
      } else {
        found.push({
          liftable: true,
          text:
            `\`${pr.base}\` is red — its \`${requiredCheck}\` check concluded \`${red.conclusion}\`${red.url ? ` (${red.url})` : ''}.\n` +
            `Merging onto a known break buries it, and ${label} is not the cure: ${rescued.why}.\n\n` +
            'If this PR DOES fix the break, that is reachable from here:\n' +
            `  1. graft pr update ${pr.number}      # put the broken head underneath this branch\n` +
            `  2. let its own \`${requiredCheck}\` check finish green on the updated head\n` +
            `  3. graft pr merge ${pr.number}       # a branch that carries the break and passes goes through`,
        })
      }
    }
  }

  const blocking = found.filter((r) => !r.liftable || !granted)
  const lifted = granted ? found.filter((r) => r.liftable) : []
  return { ok: blocking.length === 0, refusals: blocking, lifted, notes, held }
}

/**
 * Whether a code owner's approval, as GitHub records it, clears the guarded
 * paths. A path protected only by graft's own policy (`protected.extra`, the
 * self-protected files) or owned by no individual has no approval GitHub
 * would count, so it is never cleared this way — a `merge` grant still lifts it.
 *
 * @param {import('./protected.mjs').Protection[]} guarded
 * @param {Lookups} lookups
 * @returns {Promise<{ ok: boolean, why?: string, approvals?: Array<{ login: string, commit: string, onHead: boolean }>, stale?: string | null }>}
 */
async function ownerApproval(guarded, lookups) {
  const unowned = guarded.find((h) => !h.owners.length)
  if (unowned)
    return {
      ok: false,
      why: `${unowned.path} is protected by graft's own policy (${unowned.why}), not by a CODEOWNERS owner whose approval GitHub counts`,
    }
  if (!lookups.approval) return { ok: false, why: 'approvals were not checked' }
  try {
    return await lookups.approval(guarded.map((h) => h.path))
  } catch (err) {
    return { ok: false, why: `that could not be checked: ${/** @type {Error} */ (err).message}` }
  }
}

/**
 * The rescue facts, read: does `headSha` contain the base's head, and is its
 * required check green? Pure over an injected `get`.
 *
 * @param {{ get: (path: string) => Promise<any>, owner: string, repo: string, base: string, headSha: string, check: string }} input
 */
export async function rescueFacts({ get, owner, repo, base, headSha, check }) {
  const short = headSha.slice(0, 7)
  const cmp = await get(`/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${headSha}`)
  if (cmp?.behind_by !== 0) {
    const behind = typeof cmp?.behind_by === 'number' ? ` — ${cmp.behind_by} commit(s) behind` : ''
    return { ok: false, why: `${short} does not contain \`${base}\`'s current head${behind}` }
  }
  const run = (await get(checkRunsPath({ owner, repo, ref: headSha, check })))?.check_runs?.[0]
  if (run?.status !== 'completed') return { ok: false, why: `its \`${check}\` check has not completed on ${short}` }
  if (run.conclusion !== 'success')
    return { ok: false, why: `its \`${check}\` check on ${short} concluded \`${run.conclusion}\`` }
  return { ok: true }
}

/**
 * Is `base` red? `false` green, `null` unknown, else the failing run. Only a
 * real failure is red: a cancelled, stale or action_required run says
 * nothing about the code, so it is unknown and does not refuse a merge.
 *
 * @param {{ get: (path: string) => Promise<any>, owner: string, repo: string, base: string, check: string }} input
 */
export async function baseHealth({ get, owner, repo, base, check }) {
  const run = (await get(checkRunsPath({ owner, repo, ref: base, check })))?.check_runs?.[0]
  if (run?.status !== 'completed') return null
  if (['success', 'neutral', 'skipped'].includes(run.conclusion)) return false
  if (!RUN_FAILED.has(run.conclusion)) return null
  return { conclusion: run.conclusion, url: run.html_url }
}

// `filter=latest` collapses re-runs to the one that counts, so an old green
// cannot outvote a newer red on the same commit.
const checkRunsPath = ({ owner, repo, ref, check }) =>
  `/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}/check-runs?check_name=${encodeURIComponent(check)}&filter=latest&per_page=100`
