// @ts-check
/**
 * SessionStart hook — bootstrap a Claude Code desktop worktree.
 *
 *   graft hook bootstrap-worktree
 *
 * Claude Code desktop makes a worktree per session (`.claude/worktrees/<name>`,
 * on a `claude/<slug>` branch) without calling EnterWorktree, so
 * `graft hook sync-worktree` never fires there. This does the same work at
 * session start (bootstrap.mjs): sync onto the policy base, run the project's
 * `worktreeSetup`, write the marker. It also moves a worktree desktop based on
 * `origin/HEAD` onto the policy base when it holds no commits of its own.
 *
 * Only when `CLAUDE_CODE_ENTRYPOINT=claude-desktop`, and only in a linked
 * worktree without the marker: a CLI session, the main checkout and a worktree
 * EnterWorktree already bootstrapped are all left alone.
 */
import { bootstrap } from '../bootstrap.mjs'
import { isDesktopSession } from '../worktree-state.mjs'
import { syncOnto } from './sync-worktree.mjs'

/**
 * @param {any} event
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {string | null}
 */
export function bootstrapSession(event, { env = process.env } = {}) {
  if (!isDesktopSession(env)) return null
  const cwd = event?.cwd
  if (typeof cwd !== 'string' || !cwd) return null
  // Only a linked worktree is bootstrapped from here; the main checkout is the human's.
  return bootstrap({ cwd, env, onto: true, linkedOnly: true, sync: syncOnto })
}

/** A notice (see hooks/index.mjs): shown at session start, never blocks. */
export const event = 'SessionStart'

/** @param {any} input  @param {{ env: NodeJS.ProcessEnv }} opts */
export const decide = (input, { env }) => bootstrapSession(input, { env })
