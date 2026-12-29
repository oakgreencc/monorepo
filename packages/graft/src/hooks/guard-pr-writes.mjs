// @ts-check
/**
 * PreToolUse/Bash hook — a PR is merged through `graft pr merge`, or not at all.
 *
 *   graft hook guard-pr-writes
 *
 * `graft pr merge <n>` is where the merge policy lives: the base must be one
 * the project lets agents merge into, the diff must touch nothing CODEOWNERS
 * protects, and the base must not be red (unless this PR is the fix). A merge
 * sent any other way — `graft api PUT …/pulls/<n>/merge`, `curl`, the GraphQL
 * `mergePullRequest` / `enablePullRequestAutoMerge` / `enqueuePullRequest`
 * mutations — would walk straight past all of it. So this hook refuses those
 * forms and names the verb. (`graft api` / `graft graphql` also refuse them
 * themselves — see raw-merge.mjs — so runners without this hook are covered;
 * the hook still catches `curl` and the like.)
 *
 * WHY A HOOK AND NOT A PERMISSION RULE. `permissions.deny` matches a command
 * string, and a merge can be spelled many ways; this matches the ENDPOINT
 * wherever it appears — in a chained command, a quoted argument, a `sh -c`
 * payload — and needs no network, so it never fails for want of one.
 *
 * WHY THE POLICY IS NOT HERE. In the harness graft was ported from, this hook
 * resolved the PR's base itself, which made a hook spend API calls and made the
 * policy reachable only through Claude Code. As a verb it applies to any agent
 * runner, and a maintainer grant with the `merge` scope can lift it there, in
 * the open, with the reason printed.
 *
 * WHAT PASSES. `GET …/pulls/<n>/merge` ("is it merged?") is a read.
 * `PUT …/update-branch` lands nothing on the base, and bringing a stale PR up
 * to date is routine under a strict required-check policy. `graft pr …` itself.
 *
 * Deliberately blunt about quoting: a merge endpoint named in a quoted argument
 * is still a merge. The cost is a false positive on a command that merely
 * mentions one, which is a denial with a readable reason.
 */

import { resolveContext } from '../context.mjs'
import { isSlug } from '../forest.mjs'
import { MERGE_MUTATIONS } from '../raw-merge.mjs'

/** A merge expressed as a REST path. The number is loose so `$N` is caught too. */
const PR_MERGE = /\/repos\/([^/\s'"`]+)\/([^/\s'"`]+)\/pulls\/([^/\s'"`]+)\/merge\b/g

/**
 * The GraphQL mutations that merge a PR, now or later. Matched as bare words,
 * not parsed: command text is shell-quoted, so a mention counts as a merge.
 */
const GRAPHQL_MERGE = new RegExp(`\\b(${MERGE_MUTATIONS.join('|')})\\b`)

/**
 * The HTTP method a path match belongs to: the LAST method token in a short
 * window before it. `null` — cannot tell — is treated as a write.
 */
function methodFor(command, index) {
  const before = command.slice(Math.max(0, index - 60), index)
  const found = before.match(/\b(GET|PUT|POST|PATCH|DELETE)\b/g)
  return found ? found[found.length - 1] : null
}

/**
 * Every merge write in a command that bypasses `graft pr`. Empty: no opinion.
 *
 * @param {string} command
 * @returns {{ kind: 'rest' | 'graphql', repo: string | null, number: string | null, field?: string }[]}
 */
export function findTargets(command) {
  const targets = []
  for (const m of command.matchAll(PR_MERGE)) {
    if (methodFor(command, m.index) === 'GET') continue // reading merge state
    targets.push({ kind: 'rest', repo: `${m[1]}/${m[2]}`, number: m[3] })
  }
  const field = GRAPHQL_MERGE.exec(command)?.[1]
  if (field) targets.push({ kind: 'graphql', repo: null, number: null, field })
  return /** @type {any} */ (targets)
}

/** What each GraphQL merge mutation does, for the denial. */
const GRAPHQL_HOW = {
  mergePullRequest: 'merges a PR through GraphQL',
  enablePullRequestAutoMerge: 'arms auto-merge through GraphQL',
  enqueuePullRequest: 'queues a PR for merge through GraphQL',
}

/**
 * Where it says agents never merge in the target's repository (the checkout's, when the call names none), for the
 * denial's wording. The merge is refused either way, so what cannot be read is `null`.
 *
 * @param {{ repo?: string | null }} target
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} where
 */
export function mergesOffFor(target, { cwd, env }) {
  try {
    return resolveContext({ cwd, env }).mergesOff({ repo: isSlug(target.repo) ? target.repo : null })
  } catch {
    return null
  }
}

/**
 * The denial text for a set of targets.
 *
 * @param {{ kind: string, repo?: string | null, number?: string | null, field?: string }[]} targets
 * @param {string} [subject]  what is refused — the hook's "command", the CLI's "call"
 * @param {string | null} [mergesOff]  where it says agents never merge here
 */
export function reasonFor(targets, subject = 'command', mergesOff = null) {
  const t = targets[0]
  const n = t.number && /^\d+$/.test(t.number) ? t.number : '<n>'
  const how =
    t.kind === 'graphql'
      ? (GRAPHQL_HOW[t.field ?? ''] ?? GRAPHQL_HOW.enablePullRequestAutoMerge)
      : `merges ${t.repo}#${t.number} through the REST API`
  if (mergesOff)
    return (
      `Blocked: this ${subject} ${how}, and agents never merge in this repository\n` +
      `(agentMerges is false in ${mergesOff}).\n\n` +
      'A person reviews and merges the PR on GitHub. Hand it over.'
    )
  return (
    `Blocked: this ${subject} ${how}, which skips the project's merge policy.\n\n` +
    'Merge through graft, which checks the base, the protected paths in the diff, and\n' +
    'whether the base is red — and says why when it refuses:\n\n' +
    `    graft pr merge ${n}             # [--method merge|squash|rebase]\n` +
    `    graft pr merge ${n} --auto      # arm auto-merge instead\n\n` +
    'If the policy refuses and a human agrees it should go in anyway, the override is a\n' +
    'maintainer grant with the `merge` scope — theirs to give, not a different spelling.'
  )
}

/** A PreToolUse guard (see hooks/index.mjs): its message denies the call. */
export const event = 'PreToolUse'

/**
 * A parser failure throws, and the host fails open: nothing has matched yet.
 * Once a merge write HAS matched, every path ends in a denial.
 *
 * @param {any} input
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 */
export function decide(input, { env } = {}) {
  const targets = findTargets(input?.tool_input?.command ?? '')
  if (!targets.length) return null
  try {
    return reasonFor(targets, 'command', mergesOffFor(targets[0], { cwd: input.cwd, env }))
  } catch (err) {
    return `Blocked: guard failed while checking this PR write: ${/** @type {Error} */ (err).message}`
  }
}
