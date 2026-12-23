// @ts-check
/** Worktree garbage collection over real git repositories; `graft status` and `ps` are faked. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.mjs'
import { exec as realExec } from '../src/github.mjs'
import { collectGarbage, describe, gcReport, gcRunner, inside, lastActivity, parseWorktrees } from '../src/gc.mjs'
import { GRAFT_CLEAN, processSpawner } from '../src/workers.mjs'
import { lockHolds, sessionLock } from '../src/worktree-lock.mjs'
import { harness } from './fakes.mjs'
import { tick } from '../src/tick.mjs'

const DAY = 24 * 60 * 60_000
const T0 = Date.now()

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...args], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

/** A clone of a bare origin with one commit on main. */
function repoWithOrigin() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cambium-gc-')))
  const origin = join(dir, 'origin.git')
  const repo = join(dir, 'repo')
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  spawnSync('git', ['init', '-q', '-b', 'main', repo])
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  writeFileSync(join(repo, '.gitignore'), '.claude/\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'init'])
  git(repo, ['remote', 'add', 'origin', origin])
  git(repo, ['push', '-q', 'origin', 'main'])
  git(repo, ['fetch', '-q', 'origin'])
  return { dir, repo }
}

/** @param {string} repo @param {string} name */
function addWorktree(repo, name) {
  const wt = join(repo, '.claude/worktrees', name)
  git(repo, ['worktree', 'add', '-q', '-b', `worktree-${name}`, wt, 'origin/main'])
  return wt
}

/** Every mtime lastActivity reads, set to `at`. @param {string} wt @param {number} at */
function touch(wt, at) {
  const gd = readFileSync(join(wt, '.git'), 'utf8').replace('gitdir: ', '').trim()
  const s = at / 1000
  for (const p of [wt, join(gd, 'HEAD'), join(gd, 'index'), join(gd, 'logs/HEAD'), join(wt, 'a.txt')])
    if (existsSync(p)) utimesSync(p, s, s)
}

/**
 * @param {string} repo @param {string} home
 * @param {{ clean: Set<string>, alive?: Set<number>, lstart?: string, workers?: string[], now?: number,
 *   others?: number[], graft?: (wt: string) => string | null, issues?: Record<number, string>,
 *   log?: (msg: string) => void }} o
 */
function gcDeps(repo, home, o) {
  const config = resolveConfig({ repos: [{ slug: 'o/r', path: repo }], paths: { home } })
  /** @type {import('../src/github.mjs').Exec} */
  const exec = async (cmd, args, opts) => {
    if (cmd === 'graft') {
      const wt = args[args.indexOf('-C') + 1]
      const report = o.graft?.(wt)
      if (report) return report
      return `o/r\n${o.clean.has(wt) ? GRAFT_CLEAN : '1 uncommitted path'}\n`
    }
    if (cmd === 'ps') return `${o.lstart ?? ''}\n`
    return realExec(cmd, args, opts)
  }
  const procs = { alive: (/** @type {number} */ pid) => o.alive?.has(pid) ?? false }
  /** @type {Map<string, string>} */
  const kv = new Map()
  /** @type {number[]} */
  const lookups = []
  return {
    config,
    lookups,
    github: {
      readIssues: async (/** @type {string} */ _slug, /** @type {number[]} */ ns) => {
        lookups.push(...ns)
        if (!o.issues) throw new Error('502 Bad Gateway')
        return new Map(ns.map((n) => [n, /** @type {any} */ ({ number: n, state: o.issues?.[n] })]))
      },
    },
    store: {
      get: (/** @type {string} */ k) => kv.get(k) ?? null,
      set: (/** @type {string} */ k, /** @type {string} */ v) => void kv.set(k, v),
      workers: () => (o.workers ?? []).map((worktree) => /** @type {any} */ ({ repo: 'o/r', worktree })),
    },
    sizeOf: async () => 5e9,
    spawner: processSpawner({
      config,
      exec,
      procs,
      log: (_l, msg) => o.log?.(msg),
      // No lsof over the host's processes, no signals: nothing works in these temp worktrees.
      sys: {
        occupants: async () => ({ leftovers: [], others: o.others ?? [] }),
        stop: async () => {},
        stopNxDaemon: () => null,
        erase: (dir) => rmSync(dir, { recursive: true, force: true }),
      },
    }),
    procs,
    now: () => o.now ?? T0 + 30 * DAY,
    exec,
    stamp: () => 'STAMP',
  }
}

test('parseWorktrees: paths, branches, detached heads, locks with and without reasons, prunable', () => {
  const out = [
    'worktree /r\nHEAD aaa\nbranch refs/heads/main\n',
    'worktree /r/.claude/worktrees/x y\nHEAD bbb\nbranch refs/heads/worktree-x\nlocked claude session x (pid 7 start Wed Nov 18 05:33:58 2026)\n',
    'worktree /r/.claude/worktrees/d\nHEAD ccc\ndetached\nlocked\nprunable gitdir file points to non-existent location\n',
  ].join('\n')
  assert.deepEqual(parseWorktrees(out), [
    { path: '/r', head: 'aaa', branch: 'main', locked: null, prunable: false },
    {
      path: '/r/.claude/worktrees/x y',
      head: 'bbb',
      branch: 'worktree-x',
      locked: 'claude session x (pid 7 start Wed Nov 18 05:33:58 2026)',
      prunable: false,
    },
    { path: '/r/.claude/worktrees/d', head: 'ccc', branch: null, locked: '', prunable: true },
  ])
})

test('sessionLock and inside', () => {
  assert.deepEqual(sessionLock('claude session a-b (pid 12 start Tue Nov 17 03:04:06 2026)'), {
    pid: 12,
    start: 'Tue Nov 17 03:04:06 2026',
  })
  assert.equal(sessionLock('holding this one'), null)
  assert.ok(inside('/r/wt', '/r/wt/a'))
  assert.ok(!inside('/r/wt', '/r/wt'))
  assert.ok(!inside('/r/wt', '/r/other'))
})

test('lockHolds: no lock, a human lock, a live session, a dead pid, a reused pid, an unreadable start', async () => {
  const reason = 'claude session s (pid 7 start Wed Nov 18 05:33:58 2026)'
  /** @param {boolean} alive @param {string} lstart */
  const deps = (alive, lstart) =>
    /** @type {any} */ ({ procs: { alive: () => alive }, exec: async () => `${lstart}    \n` })
  assert.equal(await lockHolds(deps(true, ''), null), false)
  assert.equal(await lockHolds(deps(false, ''), ''), true)
  assert.equal(await lockHolds(deps(false, ''), 'keep me'), true)
  assert.equal(await lockHolds(deps(true, 'Wed Nov 18  5:33:58 2026'), reason), true)
  assert.equal(await lockHolds(deps(false, 'Wed Nov 18 05:33:58 2026'), reason), false)
  assert.equal(await lockHolds(deps(true, 'Thu Nov 19 01:00:00 2026'), reason), false)
  assert.equal(await lockHolds(deps(true, 'garbage'), reason), true)
})

test('lastActivity: the newest of the worktree, its git files and its dirty paths', async () => {
  const { repo } = repoWithOrigin()
  const wt = addWorktree(repo, 'act')
  touch(wt, T0 - 10 * DAY)
  const run = (/** @type {string[]} */ a) => realExec('git', ['-C', wt, ...a])
  const quiet = await lastActivity(run, wt)
  assert.ok(quiet < T0 - DAY, 'only old mtimes')
  writeFileSync(join(wt, 'new.txt'), 'n')
  utimesSync(wt, (T0 - 10 * DAY) / 1000, (T0 - 10 * DAY) / 1000)
  assert.ok((await lastActivity(run, wt)) > T0 - DAY, 'the untracked file counts')
})

test('collectGarbage: removes complete, archives stale, keeps recent work, skips workers, locks and the active', async () => {
  const { dir, repo } = repoWithOrigin()
  const home = join(dir, 'home')
  const now = T0 + 30 * DAY
  const done = addWorktree(repo, 'done')
  const stale = addWorktree(repo, 'stale')
  writeFileSync(join(stale, 'a.txt'), 'changed\n')
  writeFileSync(join(stale, 'scratch.md'), 'notes\n')
  writeFileSync(join(stale, 'b.txt'), 'b\n')
  git(stale, ['add', 'b.txt'])
  git(stale, ['commit', '-q', '-m', 'local only'])
  writeFileSync(join(stale, 'a.txt'), 'changed\n')
  const recent = addWorktree(repo, 'recent')
  writeFileSync(join(recent, 'a.txt'), 'wip\n')
  const active = addWorktree(repo, 'active')
  const worker = addWorktree(repo, 'worker')
  const human = addWorktree(repo, 'human')
  git(repo, ['worktree', 'lock', '--reason', 'keep me', human])
  const live = addWorktree(repo, 'live')
  git(repo, ['worktree', 'lock', '--reason', 'claude session live (pid 11 start Wed Nov 18 05:33:58 2026)', live])
  const dead = addWorktree(repo, 'dead')
  git(repo, ['worktree', 'lock', '--reason', 'claude session dead (pid 12 start Wed Nov 18 05:33:58 2026)', dead])
  const gone = addWorktree(repo, 'gone')
  rmSync(gone, { recursive: true, force: true })
  for (const wt of [done, stale, worker, human, live, dead]) touch(wt, T0)
  touch(recent, now - 5 * DAY)
  touch(active, now - 60_000)

  const clean = new Set([done, active, worker, human, live, dead])
  const deps = gcDeps(repo, home, {
    clean,
    alive: new Set([11]),
    lstart: 'Wed Nov 18 05:33:58 2026',
    workers: [worker],
    now,
  })

  const dry = await collectGarbage(deps, { dryRun: true })
  const byName = (/** @type {import('../src/gc.mjs').Outcome[]} */ out) =>
    Object.fromEntries(out.map((o) => [o.worktree.split('/').at(-1), o.action]))
  const expected = {
    done: 'removed',
    stale: 'archived',
    recent: 'kept',
    active: 'skipped',
    worker: 'skipped',
    human: 'skipped',
    live: 'skipped',
    dead: 'removed',
    gone: 'pruned',
  }
  assert.deepEqual(byName(dry), expected)
  for (const wt of [done, stale, dead]) assert.ok(existsSync(wt), `dry run left ${wt}`)

  const out = await collectGarbage(deps)
  assert.deepEqual(byName(out), expected)
  for (const wt of [done, stale, dead]) assert.ok(!existsSync(wt), `${wt} removed`)
  for (const wt of [recent, active, worker, human, live]) assert.ok(existsSync(wt), `${wt} kept`)
  const listed = git(repo, ['worktree', 'list', '--porcelain'])
  assert.ok(!listed.includes('/gone'), 'pruned')
  const branches = git(repo, ['branch', '--format=%(refname:short)'])
  for (const b of ['worktree-done', 'worktree-stale', 'worktree-dead']) assert.ok(!branches.includes(b), `${b} deleted`)

  const archived = /** @type {string} */ (out.find((o) => o.action === 'archived')?.archive)
  assert.equal(archived, join(home, 'gc', 'o__r', 'stale-STAMP'))
  assert.match(readFileSync(join(archived, 'changes.patch'), 'utf8'), /\+changed/)
  assert.equal(readFileSync(join(archived, 'untracked', 'scratch.md'), 'utf8'), 'notes\n')
  const info = JSON.parse(readFileSync(join(archived, 'worktree.json'), 'utf8'))
  assert.equal(info.branch, 'worktree-stale')
  assert.equal(info.commits, 1)
  assert.match(info.reason, /^stale: idle (29|30)d; 1 uncommitted path$/)
  git(repo, ['fetch', '-q', join(archived, 'commits.bundle'), 'HEAD:restored'])
  assert.equal(git(repo, ['show', 'restored:b.txt']), 'b\n')

  assert.match(describe(out.find((o) => o.action === 'archived') ?? out[0]), /^archived .*stale.*\n {9}archive /)
  assert.deepEqual(await collectGarbage(deps, { repo: 'x/y' }), [])
})

// ---- finished: issue closed, PR merged, untracked files left

const HOUR = 60 * 60_000
const REPORT = (/** @type {string} */ branch, pr = 'merged', local = '1 uncommitted path') =>
  `o/r\nHEAD abc\nPR #9 (${branch} → main): ${pr}  https://x/9\nlocal only (not on GitHub): ${local}\n`

/** An issue's worktree on its agent branch, idle for two hours. @param {string} repo @param {number} n */
function issueWorktree(repo, n) {
  const wt = join(repo, '.claude/worktrees', `${n}-x`)
  git(repo, ['worktree', 'add', '-q', '-b', `agent/${n}-x`, wt, 'origin/main'])
  return { wt, idle: () => touchAll(wt, T0 - 2 * HOUR) }
}

/** {@link touch}, and every untracked file. @param {string} wt @param {number} at */
function touchAll(wt, at) {
  for (const f of git(wt, ['ls-files', '-z', '-o', '--exclude-standard']).split('\0').filter(Boolean))
    utimesSync(join(wt, f), at / 1000, at / 1000)
  touch(wt, at)
}

test('finished: issue closed, PR merged, only untracked files: archived and removed in the first sweep after the grace time', async () => {
  const { dir, repo } = repoWithOrigin()
  const home = join(dir, 'home')
  const { wt, idle } = issueWorktree(repo, 7)
  writeFileSync(join(wt, '.x7-pr.md'), 'pr body\n')
  const opts = { clean: new Set(), now: T0, graft: () => REPORT('agent/7-x'), issues: { 7: 'CLOSED' } }

  touchAll(wt, T0 - 30 * 60_000)
  assert.equal((await collectGarbage(gcDeps(repo, home, opts)))[0].action, 'skipped', 'within the grace time')

  idle()
  const [dry] = await collectGarbage(gcDeps(repo, home, opts), { dryRun: true })
  assert.equal(dry.action, 'archived')
  assert.ok(existsSync(wt) && !existsSync(join(home, 'gc')), 'a dry run deletes and writes nothing')

  const [o] = await collectGarbage(gcDeps(repo, home, opts))
  assert.equal(o.action, 'archived')
  assert.match(String(o.reason), /^finished: #7 is closed, PR #9 merged/)
  assert.equal(readFileSync(join(String(o.archive), 'untracked', '.x7-pr.md'), 'utf8'), 'pr body\n')
  assert.ok(!existsSync(wt))
  assert.ok(!git(repo, ['branch']).includes('agent/7-x'))
})

test('not finished: tracked changes, unpublished commits, an open issue, an unmerged or reopened PR keep the staleDays rule', async () => {
  const { dir, repo } = repoWithOrigin()
  const { wt, idle } = issueWorktree(repo, 7)
  writeFileSync(join(wt, 'notes.md'), 'n\n')
  idle()
  const first = async (/** @type {any} */ over) => {
    const base = { clean: new Set(), now: T0, graft: () => REPORT('agent/7-x'), issues: { 7: 'CLOSED' } }
    const deps = gcDeps(repo, join(dir, 'home'), { ...base, ...over })
    return { ...(await collectGarbage(deps))[0], lookups: deps.lookups }
  }
  const kept = async (/** @type {any} */ over, /** @type {RegExp} */ why) => {
    const o = await first(over)
    assert.equal(o.action, 'kept')
    assert.match(String(o.reason), why)
    assert.ok(existsSync(join(wt, 'notes.md')))
    return o
  }
  await kept({ issues: { 7: 'OPEN' } }, /1 uncommitted path/)
  await kept({ graft: () => REPORT('agent/7-x', 'closed') }, /1 uncommitted path/)
  await kept({ graft: () => REPORT('agent/8-other') }, /1 uncommitted path/)
  await kept({ graft: () => REPORT('agent/7-x', 'merged', '1 uncommitted path, 1 commit') }, /1 commit/)
  const both = REPORT('agent/7-x').replace('local only', 'PR #12 (agent/7-x → main): open  https://x/12\nlocal only')
  await kept({ graft: () => both }, /1 uncommitted path/)
  // No answer is not an answer: kept with that reason, whatever its age, and asked again by the next sweep.
  assert.deepEqual((await kept({ issues: undefined }, /GitHub lookup of #7 failed: 502/)).lookups, [7])
  const noGraft = () => {
    throw new Error('fetch failed')
  }
  await kept({ graft: noGraft }, /graft status failed: fetch failed/)
  await kept({ graft: noGraft, now: T0 + 30 * DAY }, /graft status failed/)

  writeFileSync(join(wt, 'a.txt'), 'changed\n')
  idle()
  assert.deepEqual((await kept({}, /1 uncommitted path/)).lookups, [], 'a tracked change: GitHub is not even asked')
  const stale = await first({ now: T0 + 15 * DAY })
  assert.equal(stale.action, 'archived')
  assert.match(readFileSync(join(String(stale.archive), 'changes.patch'), 'utf8'), /\+changed/)
})

test('a failed archive keeps the worktree and leaves no half archive', async () => {
  const { dir, repo } = repoWithOrigin()
  const home = join(dir, 'home')
  const wt = addWorktree(repo, 'stale')
  writeFileSync(join(wt, 'a.txt'), 'changed\n')
  touch(wt, T0)
  const deps = gcDeps(repo, home, { clean: new Set() })
  const exec = deps.exec
  deps.exec = async (cmd, args, opts) => {
    if (args.includes('diff')) throw new Error('No space left on device')
    return exec(cmd, args, opts)
  }
  const [o] = await collectGarbage(deps)
  assert.equal(o.action, 'kept')
  assert.match(String(o.reason), /could not archive it: No space left/)
  assert.equal(readFileSync(join(wt, 'a.txt'), 'utf8'), 'changed\n')
  assert.ok(!existsSync(join(home, 'gc', 'o__r', 'stale-STAMP')))
})

test('an archived patch keeps bytes that are not UTF-8', async () => {
  const { dir, repo } = repoWithOrigin()
  const wt = addWorktree(repo, 'latin')
  writeFileSync(join(wt, 'a.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
  touch(wt, T0)
  const [o] = await collectGarbage(gcDeps(repo, join(dir, 'home'), { clean: new Set() }))
  git(repo, ['apply', join(String(o.archive), 'changes.patch')])
  assert.deepEqual([...readFileSync(join(repo, 'a.txt'))], [0x63, 0x61, 0x66, 0xe9, 0x0a])
})

test('a worktree somebody works in is kept, stale or complete', async () => {
  const { dir, repo } = repoWithOrigin()
  const done = addWorktree(repo, 'done')
  const stale = addWorktree(repo, 'stale')
  writeFileSync(join(stale, 'a.txt'), 'changed\n')
  for (const wt of [done, stale]) touch(wt, T0)
  const deps = gcDeps(repo, join(dir, 'home'), { clean: new Set([done]), others: [321] })
  for (const dryRun of [true, false])
    for (const o of await collectGarbage(deps, { dryRun }))
      assert.deepEqual([o.action, o.reason], ['kept', 'in use by pid 321'])
  assert.ok(existsSync(done) && existsSync(stale))
})

// ---- the repo's cleanup lists

/** @param {string} repo @param {any} cleanup */
const declare = (repo, cleanup) => writeFileSync(join(repo, 'package.json'), JSON.stringify({ cambium: { cleanup } }))

test('beforeRemove runs in the worktree before it goes; a failure is logged and blocks nothing; a dry run runs none', async () => {
  const { dir, repo } = repoWithOrigin()
  const out = join(dir, 'out')
  declare(repo, {
    beforeRemove: ['echo boom >&2; exit 3', `echo "$PWD $CAMBIUM_CLEANUP $CAMBIUM_REPO $CAMBIUM_ISSUE" >> '${out}'`],
  })
  const { wt, idle } = issueWorktree(repo, 7)
  idle()
  /** @type {string[]} */
  const logged = []
  const deps = gcDeps(repo, join(dir, 'home'), { clean: new Set([wt]), now: T0, log: (m) => logged.push(m) })
  assert.equal((await collectGarbage(deps, { dryRun: true }))[0].action, 'removed')
  assert.ok(!existsSync(out) && existsSync(wt))
  assert.equal((await collectGarbage(deps))[0].action, 'removed')
  assert.equal(readFileSync(out, 'utf8'), `${wt} before-remove o/r 7\n`)
  assert.ok(logged.some((m) => /cleanup \(before-remove\) `echo boom.* exited 3: boom/.test(m)))
  assert.ok(!existsSync(wt))
})

/** @param {string} wt */
function buildOutput(wt) {
  mkdirSync(join(wt, 'build'), { recursive: true })
  writeFileSync(join(wt, 'build/app.o'), 'o')
  writeFileSync(join(wt, 'secret.env'), 'KEY=1')
}

test('low disk: declared, git-ignored output goes from idle worktrees before any worktree does', async () => {
  const { dir, repo } = repoWithOrigin()
  writeFileSync(join(repo, '.gitignore'), '.claude/\nbuild/\nsecret.env\n')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src/kept.txt'), 'tracked')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'ignore'])
  git(repo, ['push', '-q', 'origin', 'main'])
  git(repo, ['fetch', '-q', 'origin'])
  const names = ['done', 'idle', 'active', 'worker', 'live']
  const [done, idle, active, worker, live] = names.map((n) => addWorktree(repo, n))
  git(repo, ['worktree', 'lock', '--reason', 'claude session live (pid 11 start Wed Nov 18 05:33:58 2026)', live])
  for (const wt of [done, idle, active, worker, live]) buildOutput(wt)
  writeFileSync(join(idle, 'src/new.txt'), 'untracked, not ignored')
  for (const wt of [done, idle, worker, live]) touchAll(wt, T0 - 2 * HOUR)
  const opts = {
    clean: new Set([done, active, worker, live]),
    alive: new Set([11]),
    lstart: 'Wed Nov 18 05:33:58 2026',
    workers: [worker],
    now: T0,
  }
  const run = (/** @type {any} */ o) => collectGarbage(gcDeps(repo, join(dir, 'home'), opts), o)
  const seen = (/** @type {import('../src/gc.mjs').Outcome[]} */ out) => {
    const lines = out.map((o) => `${o.action} ${o.worktree.split('/').at(-1)}`)
    // git lists them in its own order: compare what was trimmed, then the rest.
    const trims = lines.findLastIndex((l) => l.startsWith('trimmed')) + 1
    return [...lines.slice(0, trims).sort(), ...lines.slice(trims).sort()]
  }
  const expected = [
    'trimmed done',
    'trimmed idle',
    'kept idle',
    'removed done',
    'skipped active',
    'skipped live',
    'skipped worker',
  ]

  assert.deepEqual(
    seen(await run({ lowDisk: true, dryRun: true })),
    expected.filter((l) => !l.startsWith('trimmed')),
    'nothing declared, nothing trimmed',
  )
  declare(repo, { rebuildable: ['build', 'src'] })
  assert.deepEqual(seen(await run({ lowDisk: true, dryRun: true })), expected)
  assert.ok(existsSync(join(idle, 'build/app.o')))

  const out = await run({ lowDisk: true })
  assert.deepEqual(seen(out), expected, 'the trim is not activity: `done` goes in the same sweep')
  assert.equal(out.find((o) => o.worktree === idle)?.reason, 'low disk: build/')
  assert.ok(!existsSync(join(idle, 'build')))
  for (const f of ['src/kept.txt', 'src/new.txt', 'secret.env']) assert.ok(existsSync(join(idle, f)), `${f} stays`)
  for (const wt of [active, worker, live]) assert.ok(existsSync(join(wt, 'build/app.o')), `${wt} untouched`)
})

test('gcRunner: one run at a time; what changed is logged', async () => {
  const { dir, repo } = repoWithOrigin()
  const done = addWorktree(repo, 'done')
  touch(done, T0)
  /** @type {string[]} */
  const logged = []
  const kept = addWorktree(repo, 'kept')
  writeFileSync(join(kept, 'a.txt'), 'wip\n')
  touch(kept, T0)
  const deps = gcDeps(repo, join(dir, 'home'), { clean: new Set([done]), now: T0 + DAY })
  assert.equal(gcReport(deps.store), null)
  const run = gcRunner(deps, (_l, msg) => logged.push(msg))
  const first = run()
  assert.equal(await run(), null)
  assert.equal((await first)?.[0]?.action, 'removed')
  assert.match(logged[0], /^gc: removed .*done/)
  assert.deepEqual(gcReport(deps.store), {
    at: new Date(T0 + DAY).toISOString(),
    lowDisk: false,
    kept: [{ repo: 'o/r', worktree: kept, reason: '1 uncommitted path', bytes: 5e9 }],
  })
  const broken = gcRunner(/** @type {any} */ ({ config: { repos: [{}] } }), (_l, msg) => logged.push(msg))
  assert.deepEqual(await broken(), [])
  assert.match(logged.at(-1) ?? '', /^gc: /)
})

test('tick: the gc step starts a sweep every gc.everyMinutes, not while paused, never when 0', async () => {
  const h = harness()
  let runs = 0
  h.deps.gc = async () => {
    runs++
  }
  await tick(h.deps)
  await tick(h.deps)
  assert.equal(runs, 1)
  h.clock.advance(61 * 60_000)
  await tick(h.deps)
  assert.equal(runs, 2)
  assert.ok(h.beats.at(-1)?.steps.some((s) => s.name === 'gc' && s.ok))
  h.clock.advance(61 * 60_000)
  h.deps.store.setMode('paused')
  await tick(h.deps)
  assert.equal(runs, 2)
  h.deps.store.setMode('running')
  h.config.gc.everyMinutes = 0
  h.clock.advance(61 * 60_000)
  await tick(h.deps)
  assert.equal(runs, 2)
})

test('gcRunner: a low-disk sweep asked for during another one follows it, once, and never overlaps', async () => {
  const { dir, repo } = repoWithOrigin()
  const deps = gcDeps(repo, join(dir, 'home'), { clean: new Set() })
  let now = 0
  let most = 0
  let sweeps = 0
  const { convention } = deps.spawner
  deps.exec = async () => {
    most = Math.max(most, ++now)
    await new Promise((res) => setTimeout(res, 20))
    now--
    return ''
  }
  deps.spawner = {
    ...deps.spawner,
    convention: (r) => {
      sweeps++
      return convention(r)
    },
  }
  const run = gcRunner(deps, () => {})
  const first = run()
  for (let i = 0; i < 3; i++) assert.equal(await run({ lowDisk: true }), null)
  await first
  for (let i = 0; i < 50 && !gcReport(deps.store)?.lowDisk; i++) await new Promise((res) => setTimeout(res, 10))
  assert.equal(gcReport(deps.store)?.lowDisk, true)
  assert.equal(most, 1)
  assert.equal(sweeps, 3, 'one pass, then the low-disk sweep with its two')
})

test('tick: low disk starts a sweep at once, whatever everyMinutes, and not on every tick', async () => {
  const h = harness({ config: { gc: { everyMinutes: 0 } } })
  /** @type {unknown[]} */
  const runs = []
  h.deps.gc = async (o) => runs.push(o)
  await tick(h.deps)
  assert.deepEqual(runs, [])
  h.host.freeDiskGb = 19
  for (let i = 0; i < 5; i++) {
    await tick(h.deps)
    h.clock.advance(30_000)
  }
  assert.deepEqual(runs, [{ lowDisk: true }])
  assert.ok(h.events.some((e) => /19 GB free, under gc\.minFreeDiskGb \(20\)/.test(e.msg)))
  h.clock.advance(15 * 60_000)
  await tick(h.deps)
  assert.equal(runs.length, 2, 'still low: again after a while')
  h.config.gc.minFreeDiskGb = 0
  h.clock.advance(DAY)
  await tick(h.deps)
  assert.equal(runs.length, 2, 'switched off')
})

test('config: gc defaults and validation', () => {
  assert.deepEqual(resolveConfig({}).gc, { everyMinutes: 60, graceMinutes: 60, staleDays: 14, minFreeDiskGb: 20 })
  assert.equal(resolveConfig({ gc: { staleDays: 3 } }).gc.staleDays, 3)
  assert.throws(() => resolveConfig({ gc: { everyMinutes: -1 } }), /gc\.everyMinutes/)
  assert.throws(() => resolveConfig({ gc: { staleDays: '7' } }), /gc\.staleDays/)
  assert.throws(() => resolveConfig({ gc: { minFreeDiskGb: -1 } }), /gc\.minFreeDiskGb/)
  assert.equal(resolveConfig({ gc: { minFreeDiskGb: 0 } }).gc.minFreeDiskGb, 0)
})

test('exec: a child that exits without reading its stdin is judged by its exit code, not EPIPE', async () => {
  const input = 'x'.repeat(4 * 1024 * 1024)
  assert.equal(await realExec('true', [], { input }), '')
  await assert.rejects(realExec('false', [], { input }), /false undefined exited 1/)
})
