// @ts-check
/**
 * `graft pr` — the pull-request writes that carry policy.
 *
 *   graft pr merge <n> [--method merge|squash|rebase] [--auto] [--repo o/r]
 *   graft pr update <n> [--repo o/r]
 *   graft pr ready|draft <n>            mark it ready for review, or a draft (a draft never merges)
 *   graft pr approval <n>               whether a person must approve it, and has, as JSON
 *   graft pr approve <n> --as <login> --head <sha>   record that person's approval of that commit
 *   graft pr disarm <n>                 turn auto-merge off
 *
 * `merge` applies src/pr-policy.mjs before it asks GitHub to merge; the raw
 * API forms are refused by `graft hook guard-pr-writes` so this is the one way
 * in. `--auto` arms auto-merge instead — a deferred merge is still a merge,
 * and it is judged the same way, at arm time: arming it before a code owner's
 * approval exists is refused like the merge. (Its green therefore ages until
 * the merge lands; the base's own post-merge CI is the backstop.) A PR that is
 * already mergeable, which GitHub will not arm, is merged on the spot.
 *
 * A PR held for a person's approval (`needs:approval`, src/human-approval.mjs)
 * is never armed: auto-merge would land whatever is pushed after the approval.
 * `--auto` merges it now, pinned to the approved head, when GitHub calls it
 * clean, and says so when it does not.
 *
 * Where agents never merge (`agentMerges: false`, in the repository's policy or
 * this machine's forest.json), `merge` is refused before any of that, and no
 * grant lifts it.
 *
 * `update` brings a PR up to date with its base (`update-branch`). It lands
 * nothing on the base, so it carries no policy — and it is the first step of
 * the red-base rescue, so it must stay reachable while the line is stopped.
 *
 * A merge run from inside the PR's own worktree finishes that worktree right
 * away (`graft worktree done`), so `ExitWorktree remove` passes afterwards
 * (src/cli/worktree.mjs `finishAfterMerge` explains why the hook is too late).
 *
 * Opening a PR is `graft publish … --pr "<title>"`: a PR without a commit is
 * nothing.
 */

import { codeOwnerApproval, stalePolicy, strict } from '../code-owner-approval.mjs'
import { machineMergesOff, mergeableBases } from '../config.mjs'
import { flag, has, positionals } from '../context.mjs'
import { allows, grantAdvice } from '../maintainer.mjs'
import { APPROVAL_LABEL, approvalState, canApprove, covers, renderApproval } from '../human-approval.mjs'
import { commentOnIssue } from '../github/issues.mjs'
import { baseHealth, mergeVerdict, rescueFacts } from '../pr-policy.mjs'
import { keyDiffers, mergesOffIn, policyFrom, snapshot } from '../protected.mjs'
import { PublishError } from '../errors.mjs'
import { COMMON_VALUE_FLAGS, contextFrom } from './common.mjs'
import { SUBVERBS } from './verbs.mjs'
import { finishAfterMerge } from './worktree.mjs'

const USAGE = `usage: graft pr merge <n> [--method merge|squash|rebase] [--auto] [--repo <owner/repo>]
       graft pr update|ready|draft|approval|disarm <n> [--repo <owner/repo>]
       graft pr approve <n> --as <login> --head <sha> [--repo <owner/repo>]`

const SUBS = SUBVERBS.pr
const METHODS = ['merge', 'squash', 'rebase']

/**
 * A file's text on `ref` through the contents API, or `null` when absent.
 *
 * @param {import('../github/app.mjs').Client} client
 */
async function fileAt(client, owner, repo, path, ref) {
  const f = await client.getOrNull(`/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`)
  return f && typeof f.content === 'string' ? Buffer.from(f.content, 'base64').toString('utf8') : null
}

/**
 * The protection policy as GitHub will enforce it: CODEOWNERS and `.graft.json`
 * read from the BASE branch, not the worktree (which is what an agent could
 * have edited) and not a local `origin/<base>` (which may be stale). Nothing
 * in it comes from the worktree — not even when the base has no `.graft.json`.
 */
export async function policyOnBase({ client, owner, repo, base }) {
  return policyFrom(await snapshot((p) => fileAt(client, owner, repo, p, base)))
}

/**
 * Where it says agents never merge this PR, or `null`: this machine's forest.json, or the policy on GitHub of the PR's
 * base, the repository's default branch, or a branch either names as `baseBranch`. A PR into a branch with no policy
 * of its own (a promotion branch) is still the repository's. The worktree only adds a branch to look at.
 *
 * @param {{ ctx: import('../context.mjs').Context, client: import('../github/app.mjs').Client, owner: string, repo: string, pr: any, policy: import('../protected.mjs').Policy }} input
 *   `policy`: the PR base's, already read
 */
async function mergesOffOnGitHub({ ctx, client, owner, repo, pr, policy }) {
  // GitHub follows a renamed repository; forest.json may hold either name.
  for (const slug of new Set([`${owner}/${repo}`, pr.base.repo?.full_name ?? `${owner}/${repo}`])) {
    const machine = machineMergesOff(slug, ctx.env)
    if (machine) return machine
  }
  const branches = new Set([pr.base.ref, await ctx.baseBranch(), await ctx.defaultBranch()])
  // A Set's iteration also visits what is added on the way.
  for (const base of branches) {
    const p = base === pr.base.ref ? policy : await policyOnBase({ client, owner, repo, base })
    const off = mergesOffIn(p, base)
    if (off) return off
    if (p.config.baseBranch) branches.add(p.config.baseBranch)
  }
  return null
}

/**
 * Has a code owner approved `paths` in a way GitHub counts? CODEOWNERS is the
 * base's (from `policyOnBase`), never the worktree's. The stale-approval rule
 * is the base's ruleset, read live; unreadable is the strict, same-head rule.
 *
 * @param {{ client: import('../github/app.mjs').Client, owner: string, repo: string, base: string, number: number, head: string, paths: string[], codeowners: string }} input
 */
export async function approvalOnBase({ client, owner, repo, base, number, head, paths, codeowners }) {
  let policy
  try {
    policy = stalePolicy(
      await client.paginate(`/repos/${owner}/${repo}/rules/branches/${encodeURIComponent(base)}?per_page=100`),
      base,
    )
  } catch (err) {
    const s = strict(base)
    policy = { ...s, basis: `${s.basis} (${/** @type {Error} */ (err).message})` }
  }
  const reviews = await client.paginate(`/repos/${owner}/${repo}/pulls/${number}/reviews?per_page=100`)
  return codeOwnerApproval({ paths, codeowners, head, reviews, policy })
}

/** The GraphQL mutations behind `ready`, `draft` and `disarm`, and what each prints. */
const SWITCHES = /** @type {Record<string, { field: string, done: string }>} */ ({
  ready: { field: 'markPullRequestReadyForReview', done: 'is ready for review' },
  draft: { field: 'convertPullRequestToDraft', done: 'is a draft: nothing merges it until `graft pr ready`' },
  disarm: { field: 'disablePullRequestAutoMerge', done: 'has auto-merge off' },
})

/**
 * Record `--as`'s approval of `--head` on the issues that hold the PR. Refused when it would not count, so the
 * person hears it now: no write access, or a head that has new work since the one they saw.
 *
 * @param {{ client: import('../github/app.mjs').Client, owner: string, repo: string, pr: any, argv: string[] }} input
 */
async function approve({ client, owner, repo, pr, argv }) {
  // cambium's workers carry this; a person's shell, canopy and the daemon do not.
  if (process.env.CAMBIUM_PHASE)
    throw new PublishError("refusing: a cambium worker cannot approve a PR. Approving is a person's to do.")
  const by = flag(argv, '--as')
  const head = flag(argv, '--head')
  if (!by || !head || !/^[0-9a-f]{40}$/.test(head)) throw new PublishError(USAGE)
  const at = { client, owner, repo }
  const name = `${owner}/${repo}#${pr.number}`
  const { issues } = await approvalState({ ...at, pr })
  if (!issues.length)
    throw new PublishError(
      `${name} closes no open issue held by \`${APPROVAL_LABEL}\`: there is no approval to record.`,
    )
  if (!(await canApprove({ ...at, login: by })))
    throw new PublishError(
      `@${by} is not a person with write access to ${owner}/${repo}: their approval does not count.`,
    )
  if (!(await covers({ ...at, base: pr.base.ref, approved: head, head: pr.head.sha })))
    throw new PublishError(
      `${name} has changed since ${head.slice(0, 7)}: its head is ${pr.head.sha.slice(0, 7)}. Look at that, then approve it.`,
    )
  const body = renderApproval({ pr: pr.number, head, by })
  for (const number of issues) await commentOnIssue({ ...at, number, body })
  console.log(`recorded @${by}'s approval of ${name} at ${head.slice(0, 7)}`)
}

/**
 * GitHub's word on whether the PR can merge now. It is computed on demand, so `unknown` is asked again twice.
 * @param {import('../github/app.mjs').Client} client @param {string} path @param {any} pr
 */
async function mergeableState(client, path, pr) {
  let state = pr.mergeable_state
  for (let i = 0; state === 'unknown' && i < 2; i++) {
    await new Promise((done) => setTimeout(done, 2_000))
    state = (await client.api(path)).mergeable_state
  }
  return state
}

/**
 * @param {string[]} argv
 * @param {{ client?: import('../github/app.mjs').Client }} [deps]
 */
export async function run(argv, { client: given } = {}) {
  const [sub, numberArg] = positionals(argv, [...COMMON_VALUE_FLAGS, '--method', '--as', '--head'])
  const number = Number(numberArg)
  if (!SUBS.includes(sub) || !Number.isInteger(number) || number <= 0) throw new PublishError(USAGE)
  const ctx = contextFrom(argv, { needRoot: false, client: given, onForgejo: `graft pr ${sub}` })
  const { owner, repo, full } = ctx.repo()
  const client = await ctx.client()
  const pr = await client.api(`/repos/${owner}/${repo}/pulls/${number}`)
  if (pr.state !== 'open') throw new PublishError(`${full}#${number} is ${pr.merged ? 'already merged' : pr.state}.`)

  if (sub === 'update') {
    await client.json(`/repos/${owner}/${repo}/pulls/${number}/update-branch`, 'PUT', {
      expected_head_sha: pr.head.sha,
    })
    console.log(
      `updating ${full}#${number} from ${pr.base.ref} (GitHub merges it asynchronously; CI re-runs on the new head)`,
    )
    return
  }

  if (Object.hasOwn(SWITCHES, sub)) {
    const { field, done } = SWITCHES[sub]
    await client.graphql(`mutation($id:ID!){${field}(input:{pullRequestId:$id}){clientMutationId}}`, { id: pr.node_id })
    console.log(`${full}#${number} ${done}`)
    return
  }
  if (sub === 'approval') {
    console.log(JSON.stringify(await approvalState({ client, owner, repo, pr }), null, 2))
    return
  }
  if (sub === 'approve') return approve({ client, owner, repo, pr, argv })

  const method = flag(argv, '--method') ?? 'merge'
  if (!METHODS.includes(method)) throw new PublishError(`--method must be one of ${METHODS.join(', ')}`)

  const base = pr.base.ref
  const policy = await policyOnBase({ client, owner, repo, base })
  const mergesOff = await mergesOffOnGitHub({ ctx, client, owner, repo, pr, policy })
  if (mergesOff)
    throw new PublishError(
      `refusing to merge ${full}#${number}: agents never merge in this repository (agentMerges is false in ${mergesOff}).\n\n` +
        'A person reviews and merges it on GitHub. Hand the PR over; nothing an agent can run changes this.',
    )
  const baseConfig = policy.config
  const check = baseConfig.requiredCheck
  const get = (path) => client.api(path)
  const grant = ctx.grant()
  const granted = allows(grant, 'merge')

  const out = await mergeVerdict({
    pr: { number, base, headSha: pr.head.sha, draft: pr.draft },
    // The base's own `baseBranch`, else GitHub's default — never the worktree's.
    allowedBases: mergeableBases(baseConfig, baseConfig.baseBranch ?? (await ctx.defaultBranch())),
    policy,
    policyProblem: policy.configProblem,
    requiredCheck: check,
    granted,
    lookups: {
      held: () => approvalState({ client, owner, repo, pr }),
      files: async () =>
        (await client.paginate(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`)).map((f) => f.filename),
      keyChanged: async (path, key) =>
        keyDiffers(
          await fileAt(client, owner, repo, path, base),
          await fileAt(client, owner, repo, path, pr.head.sha),
          key,
        ),
      baseRed: check ? () => baseHealth({ get, owner, repo, base, check }) : undefined,
      rescue: check ? () => rescueFacts({ get, owner, repo, base, headSha: pr.head.sha, check }) : undefined,
      approval: (paths) =>
        approvalOnBase({
          client,
          owner,
          repo,
          base,
          number,
          head: pr.head.sha,
          paths,
          codeowners: policy.codeowners.text,
        }),
    },
  })

  if (!out.ok) {
    const liftable = out.refusals.every((r) => r.liftable)
    throw new PublishError(
      `refusing to merge ${full}#${number}:\n\n${out.refusals.map((r) => r.text).join('\n\n')}\n\n` +
        (liftable ? grantAdvice(grant, 'merge') : 'No grant lifts this.'),
    )
  }
  for (const r of out.lifted)
    console.log(
      `maintainer grant (merge) lifts: ${r.text.split('\n')[0]} — "${/** @type {any} */ (grant).grant.reason}"`,
    )
  for (const n of out.notes) console.log(n)

  if (has(argv, '--auto') && out.held) {
    const state = await mergeableState(client, `/repos/${owner}/${repo}/pulls/${number}`, pr)
    if (!['clean', 'has_hooks'].includes(state))
      throw new PublishError(
        `${full}#${number} is approved, but GitHub does not call it ready to merge (${state}). Auto-merge is not armed on a PR held ` +
          'for approval, since it would land commits nobody saw: run this again once its checks are green.',
      )
  } else if (has(argv, '--auto')) {
    try {
      await client.graphql(
        'mutation($id:ID!,$m:PullRequestMergeMethod!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$m}){clientMutationId}}',
        { id: pr.node_id, m: method.toUpperCase() },
      )
      console.log(`auto-merge armed on ${full}#${number} (${method}) — lands when its required checks pass`)
      return
    } catch (err) {
      // GitHub will not arm auto-merge on a PR that can merge right now
      // ("Pull request is in clean status"): nothing is left to wait for, so
      // it merges now — judged by the same verdict as above.
      if (!/is in clean status/.test(String(/** @type {Error} */ (err)?.message))) throw err
      console.log(`${full}#${number} is already mergeable — merging now instead of arming auto-merge`)
    }
  }
  // `sha` pins the head the policy judged: a push in between is refused (409).
  let merged
  try {
    merged = await client.json(`/repos/${owner}/${repo}/pulls/${number}/merge`, 'PUT', {
      merge_method: method,
      sha: pr.head.sha,
    })
  } catch (err) {
    // A base with a merge queue takes no direct merge. The queue pins the head too: a push takes the PR out of it.
    if (!out.held || !/merge queue/i.test(String(/** @type {Error} */ (err)?.message))) throw err
    await client.graphql(
      'mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){clientMutationId}}',
      { id: pr.node_id, head: pr.head.sha },
    )
    console.log(`queued ${full}#${number} for merge into ${base} at ${pr.head.sha.slice(0, 7)}`)
    return
  }
  console.log(`merged ${full}#${number} into ${base}: ${merged.sha?.slice(0, 7) ?? '?'} (${method})`)
  await finishAfterMerge({
    git: ctx.git,
    root: ctx.root ?? null,
    headSha: pr.head.sha,
    branch: pr.head.ref,
    argv,
    client,
  })
}
