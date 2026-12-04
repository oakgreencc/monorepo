// @ts-check
/**
 * worktree-state.mjs: where graft's per-worktree and per-session state lives,
 * the linked-worktree and desktop-session checks, and foreign-state judging —
 * against a real clone with a linked worktree. warn-worktree and
 * finish-worktree are driven through the same checks.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isBootstrapped, markBootstrapped } from '../src/bootstrap.mjs'
import { resolveContext } from '../src/context.mjs'
import { readReceipt, writeReceipt } from '../src/gates/validated-base.mjs'
import { finish } from '../src/hooks/finish-worktree.mjs'
import { check, warn } from '../src/hooks/warn-worktree.mjs'
import { enteredAt, recordEntry } from '../src/worktree.mjs'
import {
  BOOTSTRAPPED,
  ENTERED_AT,
  bootstrappedPath,
  enteredAtPath,
  gitCommonDir,
  gitDir,
  grantsDir,
  grantsLogPath,
  inheritedInTree,
  isDesktopSession,
  isLinkedWorktree,
  judgeReceipt,
  mainCheckout,
  receiptPath,
} from '../src/worktree-state.mjs'
import { gitIn, run, scenario } from './fixtures.mjs'

const DESKTOP = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }

/** A clone (`wt`, the main checkout) with a linked worktree (`lwt`). */
function withLinked() {
  const s = scenario()
  const lwt = join(s.root, 'lwt')
  run(s.wt, ['worktree', 'add', '-q', '-b', 'linked', lwt, 'HEAD'])
  return { ...s, wt: realpathSync(s.wt), lwt: realpathSync(lwt) }
}

test('worktree-state: git dirs, the linked check and every state path, main checkout vs linked worktree', () => {
  const s = withLinked()
  try {
    const main = gitIn(s.wt)
    const linked = gitIn(s.lwt)
    const common = realpathSync(join(s.wt, '.git'))

    assert.equal(isLinkedWorktree(main), false)
    assert.equal(isLinkedWorktree(linked), true)
    assert.equal(
      isLinkedWorktree(() => {
        throw new Error('no repo')
      }),
      false,
      'git cannot say: not linked',
    )

    assert.equal(realpathSync(gitDir(main)), common)
    assert.equal(realpathSync(gitDir(linked)), join(common, 'worktrees', 'lwt'))
    assert.equal(realpathSync(gitCommonDir(main, s.wt)), common)
    assert.equal(realpathSync(gitCommonDir(linked, s.lwt)), common)
    assert.equal(mainCheckout(common), s.wt)

    // Per-worktree state sits in the worktree's own git dir.
    const own = join(common, 'worktrees', 'lwt')
    const at = (/** @type {string} */ p) => join(realpathSync(dirname(p)), basename(p))
    assert.equal(at(enteredAtPath(linked)), join(own, ENTERED_AT))
    assert.equal(at(bootstrappedPath(linked)), join(own, BOOTSTRAPPED))
    assert.equal(receiptPath(gitDir(linked)), join(gitDir(linked), 'graft', 'validated-base.json'))
    assert.equal(at(enteredAtPath(main)), join(common, ENTERED_AT))

    // Per-session state is shared by the clone.
    assert.equal(grantsDir(gitCommonDir(linked, s.lwt)), grantsDir(gitCommonDir(main, s.wt)))
    assert.match(grantsLogPath(common), /\/graft\/maintainer\.log$/)

    // The Context answers from the same module.
    const ctx = resolveContext({ cwd: s.lwt, env: {} })
    assert.equal(ctx.gitDir(), gitDir(linked))
    assert.equal(realpathSync(ctx.gitCommonDir()), common)
  } finally {
    s.cleanup()
  }
})

test('worktree-state: entered-at and the bootstrap marker are per worktree', () => {
  const s = withLinked()
  try {
    const main = gitIn(s.wt)
    const linked = gitIn(s.lwt)
    const head = run(s.lwt, ['rev-parse', 'HEAD']).trim()

    recordEntry(linked, head)
    assert.ok(existsSync(enteredAtPath(linked)))
    assert.equal(existsSync(enteredAtPath(main)), false, 'the main checkout keeps no record of the linked one')
    assert.equal(enteredAt(linked, null), head)

    assert.equal(isBootstrapped(linked), false)
    markBootstrapped(linked)
    assert.equal(isBootstrapped(linked), true)
    assert.equal(isBootstrapped(main), false)
    assert.ok(existsSync(bootstrappedPath(linked)))
  } finally {
    s.cleanup()
  }
})

test('worktree-state: a receipt bound to another worktree is foreign, and reading it prunes it', () => {
  const s = withLinked()
  try {
    const dir = gitDir(gitIn(s.lwt))
    writeReceipt({ gitDir: dir, ref: 'origin/develop', baseSha: 'a'.repeat(40), worktree: s.wt })
    assert.equal(judgeReceipt({ gitDir: dir, worktree: s.lwt }).state, 'foreign')
    assert.equal(judgeReceipt({ gitDir: dir, worktree: s.wt }).state, 'ok')
    assert.equal(readReceipt({ gitDir: dir, worktree: s.lwt }), null)
    assert.equal(existsSync(receiptPath(dir)), false, 'pruned')
    assert.equal(judgeReceipt({ gitDir: dir, worktree: s.lwt }).state, 'none')
  } finally {
    s.cleanup()
  }
})

test('worktree-state: in-tree state copied into a worktree is found', () => {
  const s = withLinked()
  try {
    assert.deepEqual(inheritedInTree(s.lwt), [])
    mkdirSync(join(s.lwt, '.claude'), { recursive: true })
    writeFileSync(join(s.lwt, '.claude', 'maintainer-mode'), '{}')
    assert.deepEqual(inheritedInTree(s.lwt), ['.claude/maintainer-mode'])
  } finally {
    s.cleanup()
  }
})

test('worktree-state: the desktop-session check', () => {
  assert.equal(isDesktopSession(DESKTOP), true)
  assert.equal(isDesktopSession({ CLAUDE_CODE_ENTRYPOINT: 'cli' }), false)
  assert.equal(isDesktopSession({}), false)
})

test('warn-worktree through worktree-state: only a desktop session in a linked worktree is checked', async () => {
  const s = withLinked()
  try {
    /** @type {string[]} */
    const asked = []
    const inspect = async (/** @type {string} */ cwd) => {
      asked.push(cwd)
      return null
    }
    // The main checkout: check returns before it needs a repo or a client.
    assert.equal(await check(s.wt, { env: {} }), null)
    // A linked worktree goes past the check (and on to GitHub, which this has no client for).
    await assert.rejects(check(s.lwt, { env: {} }))
    // Not desktop: never inspected.
    assert.equal(await warn({ cwd: s.lwt }, { env: {}, inspect }), null)
    assert.deepEqual(asked, [])
    await warn({ cwd: s.lwt }, { env: DESKTOP, inspect })
    assert.deepEqual(asked, [s.lwt])
  } finally {
    s.cleanup()
  }
})

test('finish-worktree through worktree-state: the main checkout has no opinion; a linked worktree runs done', async () => {
  const s = withLinked()
  try {
    const remove = (/** @type {string} */ cwd) => ({ cwd, tool_input: { action: 'remove' } })
    // The real `done` refuses the main checkout, which is no opinion here.
    assert.equal(await finish(remove(s.wt)), null)
    // In a linked worktree, `done` runs; its refusal denies the remove.
    /** @type {string[][]} */
    const calls = []
    const done = async (/** @type {string[]} */ argv, /** @type {any} */ { say }) => {
      calls.push(argv)
      say('local only (not on GitHub): 1 commit')
      return 1
    }
    assert.match(String(await finish(remove(s.lwt), { done })), /holds work GitHub does not have[\s\S]*1 commit/)
    assert.deepEqual(calls, [['done', '-C', s.lwt]])
  } finally {
    s.cleanup()
  }
})
