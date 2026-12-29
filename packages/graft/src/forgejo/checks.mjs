// @ts-check
/**
 * Forgejo commit statuses, as the check runs `graft ci wait` judges (github/checks.mjs). Forgejo's CI reports
 * through statuses alone; the newest one for a context is its state.
 */
import { branchSha, findHome } from './publish.mjs'

/** Forgejo status → a check run's conclusion. `pending` has none. @type {Record<string, string>} */
const CONCLUSIONS = { success: 'success', failure: 'failure', error: 'failure', warning: 'neutral', skipped: 'skipped' }

/** @param {any} s a Forgejo CommitStatus @param {string} url the host's */
export const asCheckRun = (s, url) => ({
  id: s.id,
  name: s.context,
  status: s.status === 'pending' ? 'in_progress' : 'completed',
  conclusion: s.status === 'pending' ? null : (CONCLUSIONS[s.status] ?? String(s.status)),
  html_url: s.target_url?.startsWith('/') ? `${url}${s.target_url}` : s.target_url || null,
})

/**
 * The statuses on `ref`: a commit, a branch of the repository, or a branch of the user's fork, whose pull request's
 * statuses are on the repository itself.
 *
 * @param {{ client: any, url: string, owner: string, repo: string, ref: string }} input
 */
export async function checkRuns({ client, url, owner, repo, ref }) {
  let sha = /^[0-9a-f]{40}$/.test(ref) ? ref : await branchSha(client, `${owner}/${repo}`, ref)
  if (!sha) {
    const { home } = await findHome({ client, owner, repo })
    sha = home && (await branchSha(client, home, ref))
  }
  if (!sha) throw new Error(`no branch ${ref} in ${owner}/${repo}, nor in a fork of it`)
  const statuses = await client.paginate(`/repos/${owner}/${repo}/commits/${sha}/statuses?limit=50`)
  return statuses.map((/** @type {any} */ s) => asCheckRun(s, url))
}
