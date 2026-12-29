// @ts-check
/**
 * Where graft keeps per-worktree and per-session state, and the checks that
 * go with it. The one module that asks git where a worktree's git dirs are.
 *
 * ---------------------------------------------------------------------------
 * THE STATE, AND WHERE IT LIVES.
 *
 *   entered-at       `<git-dir>/graft-entered-at`   the commit the worktree was
 *                                                   created on (worktree.mjs)
 *   bootstrapped     `<git-dir>/graft-bootstrapped` the worktree was synced and
 *                                                   set up once (bootstrap.mjs)
 *   validated-base   `<git-dir>/graft/validated-base.json`
 *                                                   the receipt of a green run,
 *                                                   bound to its worktree root
 *                                                   (gates/validated-base.mjs)
 *   maintainer       `<git-common-dir>/graft/maintainer/<session>.json`
 *                                                   one grant per session, shared
 *                                                   by every worktree of the
 *                                                   clone (maintainer.mjs)
 *
 * `<git-dir>` is the worktree's own git dir (`.git/worktrees/<name>` for a
 * linked worktree), removed with it. `<git-common-dir>` is the clone's `.git`.
 * None of it is tracked, and none needs a `.gitignore` line.
 *
 * ---------------------------------------------------------------------------
 * BINDING. Per-worktree state is bound by where it lives, and the receipt also
 * by the root it names: one read in another tree is FOREIGN, vouches for
 * nothing, and is pruned. Grants are bound to the session they name
 * (maintainer.mjs judges them). State in the worktree itself (IN_TREE_STATE)
 * is never read: finding it means a `.claude/` was copied in from elsewhere.
 */

import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** @typedef {(args: string[]) => string} Git */

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

/** `CLAUDE_CODE_ENTRYPOINT` in a Claude Code desktop session. */
export const DESKTOP_ENTRYPOINT = 'claude-desktop'

/** Is this a Claude Code desktop session? */
export const isDesktopSession = (env = process.env) => env.CLAUDE_CODE_ENTRYPOINT === DESKTOP_ENTRYPOINT

// ---------------------------------------------------------------------------
// The worktree's git dirs
// ---------------------------------------------------------------------------

/** The worktree's own git dir, absolute. @param {Git} git */
export const gitDir = (git) => git(['rev-parse', '--absolute-git-dir']).trim()

/**
 * The clone's common git dir, absolute: a relative answer is resolved against
 * `base` (the directory `git` runs in).
 *
 * @param {Git} git  @param {string} base
 */
export function gitCommonDir(git, base) {
  const d = git(['rev-parse', '--git-common-dir']).trim()
  return isAbsolute(d) ? d : resolve(base, d)
}

/** A linked worktree (not the main checkout)? False when git cannot say. @param {Git} git */
export function isLinkedWorktree(git) {
  try {
    const [dir, common] = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])
      .trim()
      .split('\n')
    return dir !== common
  } catch {
    return false
  }
}

/**
 * The main checkout of a clone, from its git common dir: the directory holding
 * `.git`, or null for a bare clone.
 *
 * @param {string} common
 */
export const mainCheckout = (common) => (basename(common) === '.git' ? dirname(common) : null)

// ---------------------------------------------------------------------------
// Per-worktree state, in the worktree's git dir
// ---------------------------------------------------------------------------

/** The file holding the commit the worktree was created on. */
export const ENTERED_AT = 'graft-entered-at'

/** The file saying the worktree was bootstrapped. */
export const BOOTSTRAPPED = 'graft-bootstrapped'

/** @param {Git} git  @param {string} name */
const inGitDir = (git, name) => git(['rev-parse', '--path-format=absolute', '--git-path', name]).trim()

/** @param {Git} git */
export const enteredAtPath = (git) => inGitDir(git, ENTERED_AT)

/** @param {Git} git */
export const bootstrappedPath = (git) => inGitDir(git, BOOTSTRAPPED)

/** The validated-base receipt's path inside a worktree's git dir. @param {string} dir */
export const receiptPath = (dir) => join(dir, 'graft', 'validated-base.json')

// ---------------------------------------------------------------------------
// Per-session state, in the clone's common git dir
// ---------------------------------------------------------------------------

/** The maintainer grants directory for a clone. @param {string} common */
export const grantsDir = (common) => join(common, 'graft', 'maintainer')

/** The maintainer grants' audit log for a clone. @param {string} common */
export const grantsLogPath = (common) => join(common, 'graft', 'maintainer.log')

// ---------------------------------------------------------------------------
// Foreign state: detection and pruning
// ---------------------------------------------------------------------------

/**
 * Session state older graft versions (or another harness) kept inside the
 * worktree. graft never reads it. Claude Code desktop copies a checkout's
 * gitignored `.claude/` into each new session worktree, so finding one here
 * means it came from another tree.
 */
export const IN_TREE_STATE = Object.freeze([
  '.claude/maintainer-mode',
  '.claude/maintainer-mode.log',
  '.claude/ready-grant',
  '.claude/ready-grant.log',
  '.claude/ci-validated-base.json',
])

/** @param {string} p */
export const present = (p) => {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}

/** The IN_TREE_STATE paths present under `root`. @param {string} root */
export const inheritedInTree = (root) => IN_TREE_STATE.filter((p) => present(join(root, p)))

/**
 * @typedef {{ ref: string, baseSha: string, headSha?: string, mergeSha?: string, worktree?: string, command?: string, validatedAt: string }} Receipt
 */

/**
 * Does the receipt name another worktree? One from before the binding names none, and is trusted as before.
 * @param {Partial<Receipt>} receipt  @param {string | null} [worktree]
 */
export const isForeign = (receipt, worktree) => Boolean(worktree && receipt.worktree && receipt.worktree !== worktree)

/**
 * The receipt on disk, judged for `worktree`: `ok`, `none`, or `foreign` (it
 * names another worktree). Never throws, never writes.
 *
 * @param {{ gitDir: string, worktree?: string | null }} input
 * @returns {{ state: 'none' } | { state: 'ok', receipt: Receipt } | { state: 'foreign', receipt: Receipt, path: string }}
 */
export function judgeReceipt({ gitDir: dir, worktree = null }) {
  const path = receiptPath(dir)
  if (!existsSync(path)) return { state: 'none' }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { state: 'none' }
  }
  if (!parsed?.baseSha) return { state: 'none' }
  if (isForeign(parsed, worktree)) return { state: 'foreign', receipt: parsed, path }
  return { state: 'ok', receipt: parsed }
}

/** Delete a foreign state file. Unremovable is still ignored. @param {string} path */
export function prune(path) {
  try {
    unlinkSync(path)
  } catch {
    // Left on disk, still read as none.
  }
}
