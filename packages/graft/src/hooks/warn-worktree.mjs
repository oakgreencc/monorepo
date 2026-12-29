// @ts-check
/**
 * Stop hook, Claude desktop sessions only: warn while the session's worktree
 * holds work GitHub does not have.
 *
 *   graft hook warn-worktree
 *
 * In the CLI, the finish step is `ExitWorktree remove` and its PreToolUse hook
 * (finish-worktree.mjs). The desktop app never calls ExitWorktree: it archives
 * the session and deletes the worktree itself. So there, the only moment left
 * to say "this would be lost" is while the session still runs. `Stop` fires
 * at the end of every turn, and its message is shown to the human.
 *
 * Read-only: it asks `graft status`'s question (src/status.mjs) and nothing
 * else. No rewind, no fetch, no main-checkout sync, and it never blocks the
 * stop.
 *
 * No output at all when:
 *   - CLAUDE_CODE_ENTRYPOINT is not `claude-desktop` (the CLI keeps its path);
 *   - the cwd is not in a linked worktree (the main checkout is never deleted);
 *   - GitHub holds everything;
 *   - the check cannot run (no network, no App, no repo) or takes longer than
 *     DEADLINE_MS: a slow answer must not hold up every turn.
 */
import { resolveContext } from '../context.mjs'
import { localOnly, statusLines } from '../status.mjs'
import { DESKTOP_ENTRYPOINT, isDesktopSession, isLinkedWorktree } from '../worktree-state.mjs'

export const ENTRYPOINT = DESKTOP_ENTRYPOINT

/** Past this, no opinion. The settings' hook timeout sits above it. */
export const DEADLINE_MS = 8000

/**
 * What GitHub lacks in the worktree at `cwd`: `localOnly`'s answer, or null
 * (not a linked worktree, or nothing local).
 *
 * @param {string} cwd
 * @param {{ env?: NodeJS.ProcessEnv, repo?: string | null, client?: import('../github/app.mjs').Client | null }} [opts]
 *   `repo` and `client` stand in for the remote and the minted App client (tests)
 */
export async function check(cwd, { env = process.env, repo: named = null, client: given = null } = {}) {
  const ctx = resolveContext({ cwd, env, repo: named, client: given })
  if (!ctx.root) return null
  if (!isLinkedWorktree(ctx.git)) return null // the main checkout
  if (ctx.forgejo()) return null // graft status does not work on Forgejo
  const { owner, repo } = ctx.repo()
  const client = await ctx.client()
  const base = await ctx.baseBranch()
  const status = await localOnly({ git: ctx.git, client, owner, repo, base })
  return status.dirty.length || status.unpublished.length ? status : null
}

/**
 * @param {any} event
 * @param {{ env?: NodeJS.ProcessEnv, inspect?: typeof check, deadline?: number }} [deps]
 * @returns {Promise<string | null>}
 */
export async function warn(event, { env = process.env, inspect = check, deadline = DEADLINE_MS } = {}) {
  if (!isDesktopSession(env)) return null
  const cwd = event?.cwd
  if (typeof cwd !== 'string' || !cwd) return null
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), deadline)
    timer.unref?.()
  })
  let status
  try {
    status = await Promise.race([inspect(cwd, { env }), late])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  if (!status) return null
  return [
    `graft: this worktree (${cwd}) holds work GitHub does not have. The desktop app deletes the worktree when it archives this session: publish it (graft publish) first.`,
    ...statusLines(/** @type {Awaited<ReturnType<typeof localOnly>>} */ (status)),
  ].join('\n')
}

/** A Stop notice (see hooks/index.mjs): its message is shown, never blocks. */
export const event = 'Stop'

/** @param {any} input  @param {{ env: NodeJS.ProcessEnv }} opts */
export const decide = (input, { env }) => warn(input, { env })
