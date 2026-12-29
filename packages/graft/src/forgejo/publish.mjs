// @ts-check
/**
 * Publishing to a Forgejo repository: where the branch goes (the repository, or the signed-in user's fork of it),
 * the commit, and the pull request. The gates and hooks are the same as on GitHub (cli/publish.mjs calls this
 * where GitHub's calls would be); `git push` is never run.
 *
 * Forgejo creates the commit from a list of files. The endpoint takes no parent and no expected head, so:
 *   - a new branch is created first, at the exact upstream commit, and removed again if the commit fails;
 *   - an existing branch's head is read again right before the commit. Should it move in between, Forgejo still
 *     refuses any file whose content is not the one graft saw, so nobody's work is overwritten;
 *   - the commit that comes back must have that one parent and exactly the local tree, or the publish fails.
 */
import { PublishError } from '../errors.mjs'
import { planFiles } from './files.mjs'

/** @typedef {import('../publish/publish.mjs').Head} Head */

const READY_TRIES = 30
const same = (/** @type {string} */ a, /** @type {string} */ b) => a.toLowerCase() === b.toLowerCase()
const short = (/** @type {string} */ sha) => sha.slice(0, 7)

/** @param {any} client @param {string} full @param {string} branch @returns {Promise<string | null>} */
export async function branchSha(client, full, branch) {
  const b = await client.getOrNull(`/repos/${full}/branches/${encodeURIComponent(branch)}`)
  return b?.commit?.id ?? null
}

/**
 * Where the signed-in user's branches for `owner/repo` live: the repository itself when they can push to it, else
 * their fork, or `null` when there is no fork yet.
 *
 * @param {{ client: any, owner: string, repo: string }} input
 * @returns {Promise<{ upstream: any, user: string, home: string | null }>}
 */
export async function findHome({ client, owner, repo }) {
  const upstream = await client.api(`/repos/${owner}/${repo}`)
  const { login: user } = await client.api('/user')
  if (upstream.permissions?.push) return { upstream, user, home: upstream.full_name }
  const isFork = (/** @type {any} */ r) => r?.fork && r.parent && same(r.parent.full_name, upstream.full_name)
  const named = await client.getOrNull(`/repos/${user}/${upstream.name}`)
  if (isFork(named)) return { upstream, user, home: named.full_name }
  // A fork may have another name.
  const forks = await client.paginate(`/repos/${upstream.full_name}/forks?limit=50`)
  const mine = forks.find((/** @type {any} */ f) => same(f.owner?.login ?? '', user))
  return { upstream, user, home: mine?.full_name ?? null }
}

/**
 * @param {{ ctx: import('../context.mjs').Context, client: any, branch: string, base: string,
 *   report?: (line: string) => void, sleep?: (ms: number) => Promise<void> }} input
 */
export async function forgejoPublisher({
  ctx,
  client,
  branch,
  base,
  report = console.error,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const { git } = ctx
  const { owner, repo } = ctx.repo()
  const { url } = /** @type {import('./hosts.mjs').ForgejoRemote} */ (ctx.forgejo())
  const found = await findHome({ client, owner, repo })
  const { upstream, user } = found
  let home = found.home

  /** Fetch a branch by URL (the fork is not a remote) into `refs/remotes/`, and answer with its head. */
  const fetchHead = async (/** @type {string} */ full, /** @type {string} */ name) => {
    const sha = await branchSha(client, full, name)
    if (!sha) return null
    const remote = same(full, upstream.full_name) ? 'origin' : 'graft-fork'
    git(['fetch', `${url}/${full}.git`, `+refs/heads/${name}:refs/remotes/${remote}/${name}`])
    try {
      return { sha, tree: git(['rev-parse', '--verify', `${sha}^{tree}`]).trim(), branch: name }
    } catch {
      throw new PublishError(`${full}@${name} moved while graft was reading it. Nothing was published; try again.`)
    }
  }

  /** The branch's head, fetched, or `null` when there is no such branch yet. */
  const fetchBranch = async () => (home ? fetchHead(home, branch) : null)

  const ensureFork = async () => {
    if (home) return home
    let made
    try {
      made = await client.json(`/repos/${upstream.full_name}/forks`, 'POST', {})
    } catch (err) {
      if (/** @type {any} */ (err).status !== 409) throw err
      throw new PublishError(
        `could not fork ${upstream.full_name}: ${user} already has a repository named ${upstream.name} that is not ` +
          'a fork of it. Rename that one, or fork by hand under another name, then publish again.',
      )
    }
    home = /** @type {string} */ (made.full_name)
    report(`forked ${upstream.full_name} to ${home}`)
    // The answer is a 202: the fork's branches may still be on their way.
    for (let i = 0; i < READY_TRIES && !(await branchSha(client, home, upstream.default_branch)); i++) await sleep(1000)
    return home
  }

  /** The new branch starts at an upstream commit, so the fork must hold it; a fork that is behind is brought up. */
  const ensureCommit = async (/** @type {string} */ full, /** @type {string} */ sha) => {
    const holds = () => client.getOrNull(`/repos/${full}/git/commits/${sha}`)
    if (await holds()) return
    let why = ''
    try {
      await client.raw(`/repos/${full}/sync_fork/${encodeURIComponent(base)}`, { method: 'POST' })
      if (await holds()) return report(`brought ${full}@${base} up to ${upstream.full_name}`)
    } catch (err) {
      why = ` (${/** @type {Error} */ (err).message})`
    }
    throw new PublishError(
      `refusing to publish: the fork ${full} does not have ${short(sha)}, the head of ${upstream.full_name}@${base}, ` +
        `and could not be brought up to it${why}. Its own \`${base}\` has probably diverged.\n\n` +
        `Nothing was committed. Make \`${base}\` in the fork match upstream, or delete the fork, and publish again.`,
    )
  }

  const removeBranch = async (/** @type {string} */ full) => {
    await client.raw(`/repos/${full}/branches/${encodeURIComponent(branch)}`, { method: 'DELETE' })
  }

  return {
    /** `owner/repo` the branch lives in, once known. */
    home: () => home ?? `${user}/${upstream.name}`,

    /** The branch's head, or where it would start. Reads only. @returns {Promise<{ head: Head | null, baseHead: Head | null }>} */
    async resolveTarget() {
      const head = await fetchBranch()
      if (head) return { head, baseHead: null }
      const baseHead = await fetchHead(upstream.full_name, base)
      if (!baseHead) throw new PublishError(`base branch ${base} does not exist in ${upstream.full_name}`)
      return { head: null, baseHead }
    },

    /** The open pull request from the branch, or `null`. @returns {Promise<string | null>} */
    async openPr() {
      if (!home) return null
      const prs = await client.paginate(
        `/repos/${upstream.full_name}/pulls?state=open&head=${encodeURIComponent(branch)}&limit=50`,
      )
      const pr = prs.find(
        (/** @type {any} */ p) =>
          p.head?.ref === branch && same(p.head.repo?.full_name ?? '', /** @type {string} */ (home)),
      )
      return pr?.html_url ?? null
    },

    /** @param {{ title: string, body: string, draft: boolean }} input @returns {Promise<string>} */
    async createPr({ title, body, draft }) {
      const inFork = home && !same(home, upstream.full_name)
      const pr = await client.json(`/repos/${upstream.full_name}/pulls`, 'POST', {
        // Forgejo has no draft flag: the title's prefix is the draft state.
        title: draft && !/^(WIP:|\[WIP\])/i.test(title) ? `WIP: ${title}` : title,
        head: inFork ? `${user}:${branch}` : branch,
        base,
        body,
      })
      return pr.html_url
    },

    /**
     * Create the commit: `publishWorktree`'s `land` (publish/publish.mjs).
     * @param {{ head: Head | null, target: Head, tree: string, message: string }} input
     */
    async land({ head, target, tree, message }) {
      const files = planFiles({ git, base: target.sha, tree })
      const moved = (/** @type {string} */ why) =>
        new PublishError(
          `refusing to publish: ${home}@${branch} is at ${short(target.sha)}, ${why}. Nothing was published.\n\n` +
            `Bring the worktree up to it and publish again:\n\n  graft advance ${branch}\n`,
        )
      if (head) {
        const local = git(['rev-parse', 'HEAD']).trim()
        if (local !== head.sha)
          throw moved(`but this worktree is on ${short(local)}: the branch moved, or this is not its worktree`)
      }
      const full = await ensureFork()
      if (head) {
        if ((await branchSha(client, full, branch)) !== head.sha) throw moved('or was a moment ago: it just moved')
      } else {
        await ensureCommit(full, target.sha)
        await client.json(`/repos/${full}/branches`, 'POST', { new_branch_name: branch, old_ref_name: target.sha })
      }

      /** Undo the branch this publish created, if it is still where `at` says. Says what is left otherwise. */
      const undo = async (/** @type {string} */ at) => {
        if (head) return ''
        try {
          if ((await branchSha(client, full, branch)) !== at) return ` ${full}@${branch} was left as it is; look at it.`
          await removeBranch(full)
          return ` The new branch was removed.`
        } catch {
          return ` The new branch ${full}@${branch} could not be removed; delete it by hand.`
        }
      }

      let made
      try {
        made = await client.json(`/repos/${full}/contents`, 'POST', { branch, message, files })
      } catch (err) {
        const left = await undo(target.sha)
        throw new PublishError(
          `${full}@${branch}: Forgejo did not create the commit: ${/** @type {Error} */ (err).message}${left}`,
        )
      }
      const { sha, html_url, parents, tree: built } = made.commit
      const onHead = parents?.length === 1 && parents[0].sha === target.sha
      if (!onHead || built?.sha !== tree) {
        const what = onHead
          ? `Forgejo built tree ${short(built?.sha ?? '?')} from these changes, but the local tree is ${short(tree)}`
          : 'the branch moved while graft was publishing, so the commit landed on top of the newer head'
        throw new PublishError(
          `the publish is NOT what this worktree holds: ${what}. No pull request was opened.\n` +
            `Commit ${short(sha)} is on ${full}@${branch}; no file graft had not seen was overwritten.${onHead ? await undo(sha) : ''}`,
        )
      }
      return { sha, url: html_url, verified: null }
    },

    fetchBranch,
  }
}
