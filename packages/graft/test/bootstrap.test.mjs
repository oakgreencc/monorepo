// @ts-check
/**
 * Bootstrapping a linked worktree (#199): Claude Code desktop makes its
 * worktree without EnterWorktree, on `origin/HEAD` and a `claude/<slug>`
 * branch. The SessionStart hook does what the EnterWorktree hook does — sync
 * onto the policy base, run `worktreeSetup` — once per worktree, in either
 * order, and only in a desktop session.
 *
 * Real git, the bare-repo fake standing in for GitHub: origin has `develop`
 * (the policy base) and `main` (origin/HEAD's branch for desktop), diverged.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BOOTSTRAPPED, isDesktopSession, runWorktreeSetup, unbootstrappedDesktop } from '../src/bootstrap.mjs'
import { run as cli } from '../src/cli/worktree.mjs'
import { bootstrapSession } from '../src/hooks/bootstrap-worktree.mjs'
import { sync } from '../src/hooks/sync-worktree.mjs'
import { advance, publishWorktree, resolveBranch } from '../src/publish/publish.mjs'
import { claudeHooks, mergeSettings, missingBootstrap } from '../src/setup/settings.mjs'
import { localOnly, statusLines } from '../src/status.mjs'
import { GIT_ENV, commitOn, gitIn, must, run, scenario } from './fixtures.mjs'

// Context's own git calls run under process.env: mask the developer's config.
Object.assign(process.env, GIT_ENV)

const DESKTOP = { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }
const CLI = { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'cli' }
const SLUG = 'claude/brave-otter'

/**
 * origin: develop holds the policy (`baseBranch: develop`, a `worktreeSetup`
 * that logs each run outside the worktree), main forks from it and gains a
 * commit, develop gains another. The clone's develop is at the fork.
 *
 * @param {{ setup?: boolean }} [opts]
 */
function desktopRepo({ setup = true } = {}) {
  const s = scenario()
  const log = join(s.root, 'setup.log')
  const policy = { baseBranch: 'develop', ...(setup ? { worktreeSetup: `echo "$GRAFT_WORKTREE" >> '${log}'` } : {}) }
  commitOn(s.bare, 'develop', { '.graft.json': JSON.stringify(policy) }, { message: 'policy' })
  const fork = commitOn(s.bare, 'main', { 'm.txt': 'release\n' }, { from: 'develop', message: 'release' })
  const develop = commitOn(s.bare, 'develop', { 'd.txt': 'next\n' }, { message: 'next' })
  run(s.wt, ['fetch', '-q', 'origin'])
  run(s.wt, ['merge', '-q', '--ff-only', 'origin/develop~1'])
  const runs = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])
  return { ...s, fork, develop, runs }
}

/** A worktree as desktop makes it: `.claude/worktrees/<name>` on `claude/<slug>` at `ref`. */
function desktopWorktree(/** @type {ReturnType<typeof scenario>} */ s, ref = 'origin/main') {
  const lwt = join(s.wt, '.claude', 'worktrees', 'brave-otter')
  run(s.wt, ['worktree', 'add', '-q', '-b', SLUG, lwt, ref])
  writeFileSync(join(s.wt, '.git', 'info', 'exclude'), '.claude/\n')
  return lwt
}

const head = (/** @type {string} */ dir) => run(dir, ['rev-parse', 'HEAD']).trim()
const entered = (/** @type {string} */ wt) => ({
  tool_input: {},
  tool_response: `Created worktree at ${wt} on branch x`,
  cwd: '/',
})

test('desktop: SessionStart moves a fresh worktree from origin/main onto the policy base and runs worktreeSetup once', () => {
  const s = desktopRepo()
  try {
    const lwt = desktopWorktree(s)
    const msg = bootstrapSession({ cwd: lwt }, { env: DESKTOP })
    assert.match(String(msg), /Worktree moved .* onto origin\/develop/)
    assert.equal(head(lwt), s.develop)
    assert.equal(run(lwt, ['symbolic-ref', '--short', 'HEAD']).trim(), SLUG)
    assert.deepEqual(s.runs(), [realpathSync(lwt)])
    assert.ok(existsSync(run(lwt, ['rev-parse', '--path-format=absolute', '--git-path', BOOTSTRAPPED]).trim()))

    // A resumed session, then an EnterWorktree hook for the same worktree: nothing more.
    assert.equal(bootstrapSession({ cwd: lwt }, { env: DESKTOP }), null)
    assert.equal(sync(entered(lwt)), null)
    assert.deepEqual(s.runs(), [realpathSync(lwt)])
  } finally {
    s.cleanup()
  }
})

test('CLI: EnterWorktree bootstraps first; a later SessionStart is a no-op; sync and setup run once', () => {
  const s = desktopRepo()
  try {
    const lwt = join(s.root, 'lwt')
    run(s.wt, ['worktree', 'add', '-q', '-b', 'worktree-x', lwt, 'HEAD'])
    assert.match(String(sync(entered(lwt))), /Worktree fast-forwarded .* \(origin\/develop\)/)
    assert.equal(head(lwt), s.develop)
    assert.deepEqual(s.runs(), [realpathSync(lwt)])

    assert.equal(bootstrapSession({ cwd: lwt }, { env: DESKTOP }), null)
    assert.equal(sync(entered(lwt)), null)
    assert.deepEqual(s.runs(), [realpathSync(lwt)])
  } finally {
    s.cleanup()
  }
})

test('desktop: a worktree with a commit of its own is not moved, and says so', () => {
  const s = desktopRepo()
  try {
    const lwt = desktopWorktree(s)
    writeFileSync(join(lwt, 'mine.txt'), 'mine\n')
    run(lwt, ['add', 'mine.txt'])
    run(lwt, ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'mine'])
    const mine = head(lwt)
    assert.match(String(bootstrapSession({ cwd: lwt }, { env: DESKTOP })), /diverged\. Left untouched/)
    assert.equal(head(lwt), mine)
  } finally {
    s.cleanup()
  }
})

test('not desktop: SessionStart does nothing — no sync, no setup, no marker', () => {
  const s = desktopRepo()
  try {
    const lwt = desktopWorktree(s)
    const before = head(lwt)
    for (const env of [CLI, { ...process.env, CLAUDE_CODE_ENTRYPOINT: undefined }])
      assert.equal(bootstrapSession({ cwd: lwt }, { env }), null)
    assert.equal(head(lwt), before)
    assert.deepEqual(s.runs(), [])
    assert.equal(unbootstrappedDesktop({ cwd: lwt, env: DESKTOP }), true)
    assert.equal(unbootstrappedDesktop({ cwd: lwt, env: CLI }), null)
    // The main checkout is never bootstrapped, desktop or not.
    assert.equal(bootstrapSession({ cwd: s.wt }, { env: DESKTOP }), null)
    assert.equal(unbootstrappedDesktop({ cwd: s.wt, env: DESKTOP }), null)
    assert.equal(isDesktopSession(DESKTOP), true)
    assert.equal(isDesktopSession(CLI), false)
  } finally {
    s.cleanup()
  }
})

test('no worktreeSetup key: nothing runs, and the worktree is still synced and marked', () => {
  const s = desktopRepo({ setup: false })
  try {
    const lwt = desktopWorktree(s)
    assert.match(String(bootstrapSession({ cwd: lwt }, { env: DESKTOP })), /onto origin\/develop/)
    assert.deepEqual(s.runs(), [])
    assert.equal(unbootstrappedDesktop({ cwd: lwt, env: DESKTOP }), false)

    let spawned = false
    const spawn = /** @type {any} */ (() => (spawned = true))
    assert.equal(runWorktreeSetup({ command: null, root: lwt, main: s.wt, spawn }), null)
    assert.equal(spawned, false)
  } finally {
    s.cleanup()
  }
})

test('a failing worktreeSetup is reported, with its output, and not retried', () => {
  const s = scenario()
  try {
    assert.match(
      String(runWorktreeSetup({ command: 'echo boom >&2; exit 3', root: s.wt, main: null })),
      /worktreeSetup `echo boom >&2; exit 3` failed \(exit 3\)[\s\S]*boom/,
    )
  } finally {
    s.cleanup()
  }
})

test('graft status and worktree done work on a desktop claude/<slug> branch', async () => {
  const s = desktopRepo()
  try {
    const lwt = desktopWorktree(s)
    bootstrapSession({ cwd: lwt }, { env: DESKTOP })
    const git = gitIn(lwt)
    writeFileSync(join(lwt, 'a.txt'), 'changed\n')
    const base = must(await resolveBranch({ client: s.client, owner: 'o', repo: 'r', branch: 'develop' }))
    const out = await publishWorktree({
      git,
      client: s.client,
      owner: 'o',
      repo: 'r',
      branch: 'agent/x',
      head: null,
      base,
      message: 'feat: x',
      paths: ['a.txt'],
    })
    run(lwt, ['fetch', '-q', 'origin', 'agent/x'])
    must(advance({ git, target: out.commit.sha }).advanced)

    const status = await localOnly({ git, client: s.client, owner: 'o', repo: 'r', base: 'develop', branch: 'agent/x' })
    assert.equal(status.local, SLUG)
    assert.ok(statusLines(status).includes('nothing local that GitHub does not have'), statusLines(status).join('\n'))

    const lines = /** @type {string[]} */ ([])
    const code = await cli(['done', 'agent/x', '-C', lwt, '--repo', 'o/r'], {
      client: s.client,
      say: (l) => lines.push(l),
    })
    assert.equal(code, 0, lines.join('\n'))
    assert.ok(
      lines.some((l) => l.startsWith(`Rewound ${SLUG} `)),
      lines.join('\n'),
    )
    // Rewound to where desktop created it: ExitWorktree-style counting finds nothing.
    assert.equal(head(lwt), s.fork)
  } finally {
    s.cleanup()
  }
})

test('setup project wires bootstrap-worktree at SessionStart; doctor flags it missing', () => {
  const hooks = claudeHooks()
  const start = hooks.SessionStart.flatMap((g) => g.hooks.map((h) => h.command))
  assert.ok(start.includes('graft hook bootstrap-worktree'))
  const wired = mergeSettings({}, { hooks })
  assert.equal(missingBootstrap(wired), null)
  assert.equal(missingBootstrap(mergeSettings(wired, { hooks })), null) // idempotent
  const without = structuredClone(wired)
  for (const g of without.hooks.SessionStart)
    g.hooks = g.hooks.filter((/** @type {any} */ h) => !h.command.includes('bootstrap-worktree'))
  assert.match(String(missingBootstrap(without)), /graft hook bootstrap-worktree at SessionStart/)
})
