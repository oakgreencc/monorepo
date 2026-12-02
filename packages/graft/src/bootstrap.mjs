// @ts-check
/**
 * Bootstrapping a linked worktree: put it on the policy base and run the
 * project's own setup, ONCE per worktree, whichever way the worktree arrived.
 *
 * Two ways in, one piece of work:
 *
 *   PostToolUse EnterWorktree   `graft hook sync-worktree` — the CLI makes the
 *                               worktree through the tool, and the hook runs
 *                               right after it.
 *   SessionStart                `graft hook bootstrap-worktree` — Claude Code
 *                               desktop makes its own worktree per session and
 *                               never calls EnterWorktree, so the session's
 *                               start is the first moment graft can act. Only
 *                               when `CLAUDE_CODE_ENTRYPOINT=claude-desktop`:
 *                               a CLI session behaves exactly as before.
 *
 * THE MARKER. `graft-bootstrapped`, in the worktree's own git dir (removed
 * with the worktree), written once the work has run. Either path finding it
 * does nothing, so a worktree is synced and set up exactly once, in either
 * order. Only a LINKED worktree has one: the main checkout is never
 * bootstrapped, and the EnterWorktree path keeps its old behaviour there.
 *
 * MOVING ONTO THE BASE. Desktop bases its worktree on `origin/HEAD`, which is
 * not the policy base in a develop → main flow, and ignores
 * `worktree.baseRef`. A fast-forward cannot fix that, so the SessionStart path
 * (`onto: true`) moves a worktree that cannot fast-forward onto the base when
 * it holds no commit of its own — every commit on it is on some origin ref, so
 * nothing is lost. A worktree with commits of its own is left as it is, with
 * the same loud warning sync-worktree gives.
 *
 * THE SETUP COMMAND. The policy's `worktreeSetup` (a shell command) runs at
 * the worktree root after the sync, with `GRAFT_WORKTREE` and
 * `GRAFT_MAIN_CHECKOUT` in its environment — fixtures, env files and
 * dependencies, without each repo wiring a second EnterWorktree hook.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { resolveContext } from './context.mjs'

/** The file, in the worktree's git dir, saying this worktree was bootstrapped. */
export const BOOTSTRAPPED = 'graft-bootstrapped'

/** Is this a Claude Code desktop session? */
export const isDesktopSession = (env = process.env) => env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop'

/** @param {(args: string[]) => string} git */
const markerPath = (git) => git(['rev-parse', '--path-format=absolute', '--git-path', BOOTSTRAPPED]).trim()

/** A linked worktree (not the main checkout)? */
export function isLinkedWorktree(/** @type {(args: string[]) => string} */ git) {
  try {
    const dir = git(['rev-parse', '--path-format=absolute', '--git-dir']).trim()
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()
    return dir !== common
  } catch {
    return false
  }
}

/** @param {(args: string[]) => string} git */
export function isBootstrapped(git) {
  try {
    return existsSync(markerPath(git))
  } catch {
    return false
  }
}

/** @param {(args: string[]) => string} git */
export function markBootstrapped(git) {
  writeFileSync(markerPath(git), `${new Date().toISOString()}\n`)
}

/** The main checkout's path, from `git worktree list`. */
function mainCheckout(/** @type {(args: string[]) => string} */ git) {
  try {
    const first = git(['worktree', 'list', '--porcelain']).split('\n')[0]
    return first.startsWith('worktree ') ? first.slice('worktree '.length) : null
  } catch {
    return null
  }
}

/**
 * Run the project's `worktreeSetup` at `root`. Null when there is none or it
 * passed; else what went wrong.
 *
 * @param {{ command: string | null | undefined, root: string, main: string | null, env?: NodeJS.ProcessEnv,
 *   spawn?: typeof spawnSync }} input
 */
export function runWorktreeSetup({ command, root, main, env = process.env, spawn = spawnSync }) {
  if (!command) return null
  const r = spawn('sh', ['-c', command], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...env, GRAFT_WORKTREE: root, GRAFT_MAIN_CHECKOUT: main ?? '' },
  })
  if (r.status === 0) return null
  const tail = `${r.stderr ?? ''}${r.stdout ?? ''}`.trim().split('\n').slice(-10).join('\n')
  const why = r.error ? r.error.message : r.signal ? `killed by ${r.signal}` : `exit ${r.status}`
  return `worktreeSetup \`${command}\` failed (${why}). Run it by hand at ${root}.${tail ? `\n${tail}` : ''}`
}

/**
 * Bootstrap the worktree at `cwd`, once. Returns the message, if any.
 *
 * @param {object} input
 * @param {string} input.cwd
 * @param {NodeJS.ProcessEnv} [input.env]
 * @param {boolean} [input.linkedOnly]   do nothing outside a linked worktree (default: sync it alone, as before)
 * @param {boolean} [input.onto]   move a worktree with no commits of its own onto the base when it cannot fast-forward
 * @param {(ctx: import('./context.mjs').Context, wt: string, opts: { onto: boolean }) => string | null} input.sync
 * @param {typeof runWorktreeSetup} [input.setup]
 */
export function bootstrap({
  cwd,
  env = process.env,
  onto = false,
  linkedOnly = false,
  sync,
  setup = runWorktreeSetup,
}) {
  const ctx = resolveContext({ cwd, env })
  // Not a linked worktree: no marker, no setup — the sync alone, as before.
  if (!ctx.root || !isLinkedWorktree(ctx.git)) return linkedOnly ? null : sync(ctx, cwd, { onto })
  if (isBootstrapped(ctx.git)) return null
  const synced = sync(ctx, cwd, { onto })
  let command = null
  try {
    // Read afresh: the sync may have moved the tree onto a base whose policy differs.
    command = resolveContext({ cwd, env }).config.worktreeSetup
  } catch {
    // An unreadable policy: doctor names it; there is no setup to run.
  }
  let ran = null
  try {
    ran = setup({ command, root: ctx.root, main: mainCheckout(ctx.git), env })
  } catch (err) {
    ran = `worktreeSetup \`${command}\` could not run: ${/** @type {Error} */ (err)?.message ?? err}.`
  }
  try {
    markBootstrapped(ctx.git)
  } catch {
    // No marker: the next session tries again, which is no worse.
  }
  return [synced, ran].filter(Boolean).join('\n\n') || null
}

/**
 * Whether the worktree at `cwd` is a desktop-made linked worktree graft has
 * not bootstrapped — for doctor. Null when that does not apply.
 *
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv }} input
 */
export function unbootstrappedDesktop({ cwd, env = process.env }) {
  if (!isDesktopSession(env)) return null
  const ctx = resolveContext({ cwd, env })
  if (!ctx.root || !isLinkedWorktree(ctx.git)) return null
  return !isBootstrapped(ctx.git)
}
