// @ts-check
/** What a finished worker leaves running, over real processes; and the rule that tells it from everybody else's. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { runCleanup } from '../src/cleanup.mjs'
import { resolveConfig } from '../src/config.mjs'
import { issueOfBranch, readConvention, resolveConvention } from '../src/convention.mjs'
import { exec as realExec } from '../src/github.mjs'
import { alive, classify, realWorktreeSys } from '../src/processes.mjs'
import { GRAFT_CLEAN, KILL_GRACE_MS, processSpawner, realProcs, stopOverdue } from '../src/workers.mjs'
import { harness } from './fakes.mjs'
import { tick } from '../src/tick.mjs'

const NO_LSOF = spawnSync('lsof', ['-v']).error ? 'lsof is not installed' : false

/** @param {() => boolean} ok @param {string} what */
async function until(ok, what) {
  for (let i = 0; i < 250 && !ok(); i++) await sleep(20)
  assert.ok(ok(), what)
}

/** @param {number} pid */
const quietKill = (pid) => {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
}

// ---- classify

const table = (/** @type {string[]} */ ...rows) => rows.join('\n')
const rule = (/** @type {string} */ t, /** @type {any} */ o) =>
  classify(t, { cwd: [], marked: [], except: new Set(), protect: [], ...o })

test('classify: an orphan working in the worktree is a leftover, with what it started', () => {
  const t = table('1 0 ?? /sbin/launchd', '10 1 ?? xcodebuild -runFirstLaunch', '11 10 ?? helper', '20 1 ?? other')
  assert.deepEqual(rule(t, { cwd: [10] }), { leftovers: [10, 11], others: [] })
  assert.deepEqual(rule(t, { cwd: [] }), { leftovers: [], others: [] })
})

test("classify: a terminal, an editor's child and a live Claude session are somebody else's, and spare the orphans there", () => {
  const t = table(
    '1 0 ?? /sbin/launchd',
    '10 1 ?? node dev-server.js',
    '20 1 ?? /Applications/Editor.app/Editor',
    '21 20 ?? tsserver',
    '30 1 ttys001 -zsh',
    '40 1 ?? /Users/x/.local/bin/claude --resume',
    '41 40 ?? /bin/zsh -c pnpm test',
  )
  for (const pid of [21, 30, 40, 41]) {
    const o = rule(t, { cwd: [10, pid] })
    assert.deepEqual(o.leftovers, [], `pid ${pid}`)
    assert.deepEqual(o.others, [10, pid])
  }
})

test("classify: the run's own processes go wherever they work; cambium, its parents and other sessions never", () => {
  const t = table(
    '1 0 ? /usr/lib/systemd/systemd',
    '5 1 ? node cambium start',
    '10 1 ? node server.js',
    '11 10 ? sh -c x',
    '40 1 ? claude -p',
    '41 40 ? node',
  )
  assert.deepEqual(rule(t, { marked: [10] }), { leftovers: [10, 11], others: [] })
  assert.deepEqual(rule(t, { cwd: [5], marked: [5, 10], protect: [5] }), { leftovers: [10, 11], others: [5] })
  assert.deepEqual(rule(t, { marked: [41] }).leftovers, [], 'under a session that is not the run’s')
  assert.deepEqual(rule(t, { marked: [40, 41] }).leftovers, [40, 41], 'a session the run started')
  assert.deepEqual(rule(t, { cwd: [10], except: new Set([10, 11]) }), { leftovers: [], others: [] }, 'an nx daemon')
})

// ---- a whole worker, over a real repo

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

/**
 * A repo whose worker leaves two processes behind, orphaned and in groups of their own: one works in the worktree
 * without the run's mark, the other elsewhere with it. Then the worker does what `$HOW` says.
 * @param {any} [cleanup]
 */
function setup(cleanup = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cambium-left-')))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ cambium: { install: false, cleanup } }))
  git(repo, ['add', '.'])
  git(repo, ['commit', '-q', '-m', 'init'])
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const pids = join(dir, 'pids')
  const script = join(dir, 'worker.cjs')
  writeFileSync(
    script,
    `#!${process.execPath}
const { spawn } = require('child_process')
const idle = ['-e', 'setInterval(()=>{},1e3)']
const { CAMBIUM_RUN, ...bare } = process.env
const o = { detached: true, stdio: 'ignore' }
const a = spawn(process.execPath, idle, { ...o, env: ${NO_LSOF ? 'process.env' : 'bare'} })
const b = spawn(process.execPath, idle, { ...o, cwd: '/' })
a.unref(); b.unref()
require('fs').writeFileSync(${JSON.stringify(pids)}, a.pid + ' ' + b.pid)
if (process.env.HOW === 'hang') setInterval(()=>{},1e3)
else process.exitCode = Number(process.env.HOW)
`,
  )
  chmodSync(script, 0o755)
  const config = resolveConfig({
    repos: [{ slug: 'o/r', path: repo }],
    paths: { home: join(dir, 'home') },
    worker: { command: script, fetch: false },
  })
  /** @type {string[]} */
  const logged = []
  /** A daemon's spawner; a second one is that daemon restarted. @param {any} [extra] */
  const spawner = (extra) =>
    processSpawner({
      config,
      log: (_l, msg) => logged.push(msg),
      exec: async (cmd, args, opts) => (cmd === 'graft' ? `${GRAFT_CLEAN}\n` : realExec(cmd, args, opts)),
      ...extra,
    })
  const left = () => (existsSync(pids) ? readFileSync(pids, 'utf8').split(' ').map(Number) : [])
  /** @param {string} how */
  const start = async (how) => {
    const s = await spawner().start({
      repo: config.repos[0],
      convention: readConvention(repo),
      issue: 5,
      attempt: 1,
      branch: 'agent/5-x',
      phase: 'task',
      maxTurns: 1,
      buildPrompt: () => 'p',
      env: { HOW: how },
    })
    // The worker is unref'd: hold the event loop open until it exits, as the daemon's tick timer does.
    const hold = setInterval(() => {}, 1e3)
    s.exited.then(() => clearInterval(hold))
    await until(() => left().length === 2, 'the worker started its processes')
    return s
  }
  const endSpec = (/** @type {import('../src/workers.mjs').Started} */ s) => ({
    repo: config.repos[0],
    worktree: s.worktree,
    branch: 'agent/5-x',
    issue: 5,
    readOnly: false,
    run: s.stdout,
  })
  return { dir, repo, config, spawner, start, endSpec, left, logged }
}

/** How a worker can end. @type {Record<string, { how: string, stop?: (pid: number) => void }>} */
const ENDINGS = {
  success: { how: '0' },
  failure: { how: '1' },
  kill: { how: 'hang', stop: (pid) => realProcs.kill(pid) },
  timeout: {
    how: 'hang',
    stop: (pid) => {
      const w = { repo: 'o/r', issue: 5, pid, startedAt: 0, killedReason: null }
      const deps = { procs: realProcs, store: { markKilled: () => {} }, log: () => {} }
      stopOverdue(deps, w, 1, 60_001)
      stopOverdue(deps, w, 1, 60_001 + KILL_GRACE_MS)
    },
  },
}

for (const [name, { how, stop }] of Object.entries(ENDINGS))
  test(`a worker's detached processes are gone, its worker-end commands ran and its worktree is removed after ${name}`, async (t) => {
    const x = setup({
      workerEnd: [
        'echo nope >&2; exit 4',
        'echo "$PWD|$CAMBIUM_CLEANUP|$CAMBIUM_REPO|$CAMBIUM_ISSUE" >> ../../../../ran',
      ],
    })
    const s = await x.start(how)
    const bystander = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { cwd: x.repo, stdio: 'ignore' })
    t.after(() => {
      for (const p of [...x.left(), s.pid, Number(bystander.pid)]) quietKill(p)
    })
    stop?.(s.pid)
    await s.exited
    // A timeout's and a kill's tree is already dead; after a plain exit both are orphans and still there.
    if (!stop) assert.ok(x.left().every(alive), 'they outlive the worker')

    // Another daemon than the one that started it.
    assert.deepEqual(await x.spawner().end(x.endSpec(s)), { removed: true, reason: null })
    assert.deepEqual(x.left().filter(alive), [])
    assert.ok(alive(Number(bystander.pid)), 'a process outside the worktree is not touched')
    assert.ok(!existsSync(s.worktree))
    assert.equal(readFileSync(join(x.dir, 'ran'), 'utf8'), `${s.worktree}|worker-end|o/r|5\n`)
    assert.ok(x.logged.some((m) => /cleanup \(worker-end\) `echo nope.* exited 4: nope/.test(m)))
  })

test('a worktree locked by a live Claude Code session: no process stopped, no command run, nothing removed or trimmed', async (t) => {
  const x = setup({
    workerEnd: ['touch ../../../../ran'],
    beforeRemove: ['touch ../../../../ran'],
    rebuildable: ['build'],
  })
  const s = await x.start('0')
  t.after(() => x.left().forEach(quietKill))
  await s.exited
  const start = spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], {
    encoding: 'utf8',
    env: { ...process.env, TZ: 'UTC' },
  }).stdout.trim()
  git(x.repo, ['worktree', 'lock', '--reason', `claude session s (pid ${process.pid} start ${start})`, s.worktree])
  writeFileSync(join(x.repo, '.git/info/exclude'), 'build/\n')
  mkdirSync(join(s.worktree, 'build'))
  writeFileSync(join(s.worktree, 'build/o'), 'o')
  const spawner = x.spawner()
  const { repo, worktree, branch, issue } = x.endSpec(s)
  const w = { repo, worktree, branch, issue }
  for (const r of [await spawner.end(x.endSpec(s)), await spawner.cleanup({ ...w, save: async () => 'x' })]) {
    assert.equal(r.removed, false)
    assert.match(String(r.reason), /^locked: claude session/)
  }
  assert.deepEqual(await spawner.trim(w), [])
  assert.ok(x.left().every(alive))
  assert.ok(existsSync(join(worktree, 'build/o')) && !existsSync(join(x.dir, 'ran')))
})

test("a tracked worker's worktree is refused; GC of an old worktree stops an orphan there", async (t) => {
  const x = setup()
  const s = await x.start('0')
  t.after(() => x.left().forEach(quietKill))
  await s.exited
  const { repo, worktree, branch } = x.endSpec(s)
  const live = await x.spawner({ live: () => [worktree] }).cleanup({ repo, worktree, branch })
  assert.deepEqual(live, { removed: false, reason: 'a cambium worker holds it' })
  const dry = await x.spawner().cleanup({ repo, worktree, branch, dryRun: true })
  assert.deepEqual(dry, { removed: true, reason: null })
  assert.ok(x.left().every(alive) && existsSync(worktree), 'a dry run stops nothing')

  assert.equal((await x.spawner().cleanup({ repo, worktree, branch })).removed, true)
  assert.ok(!existsSync(worktree))
  if (!NO_LSOF) assert.ok(!alive(x.left()[0]), 'the one working there')
})

test('a process somebody else runs in the worktree keeps it, and is not stopped', { skip: NO_LSOF }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cambium-person-')))
  // This test runner is its parent, and works elsewhere: not an orphan of the worktree.
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { cwd: dir, stdio: 'ignore' })
  t.after(() => quietKill(Number(child.pid)))
  await sleep(200)
  assert.deepEqual(await realWorktreeSys.occupants(dir, null, []), { leftovers: [], others: [child.pid] })
})

// ---- the commands

test('runCleanup: a hanging command is killed at its limit with what it started, and the next still runs', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cambium-clean-'))
  /** @type {string[]} */
  const logged = []
  const t0 = Date.now()
  await runCleanup(['sleep 60 & echo $! > pid; wait', 'touch after', 'sleep 60 & echo $! > bg'], {
    moment: 'worker-end',
    worktree: cwd,
    repo: 'o/r',
    issue: null,
    branch: '',
    log: (_l, msg) => logged.push(msg),
    limitMs: 500,
  })
  assert.ok(Date.now() - t0 < 10_000)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /cleanup \(worker-end\) `sleep 60.* killed after 0\.5 s/)
  assert.ok(existsSync(join(cwd, 'after')))
  for (const f of ['pid', 'bg']) {
    const pid = Number(readFileSync(join(cwd, f), 'utf8'))
    await until(() => !alive(pid), `${f} is gone`)
  }
})

test('the tick does not wait for a worker’s clean-up, and the issue is not started again before it is over', async () => {
  const h = harness({ issues: [{ number: 5, labels: ['q:task'] }] })
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 1)
  /** @type {(t: import('../src/workers.mjs').Teardown) => void} */
  let over = () => {}
  h.spawner.end = () => {
    h.spawner.endingIssues.add(5)
    return new Promise((res) => {
      over = res
    })
  }
  h.procs.live.clear() // it died without a PR
  h.clock.advance(30_000)
  await tick(h.deps)
  h.clock.advance(30_000)
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 1, 'its worktree is still being cleaned')
  h.spawner.endingIssues.clear()
  over({ removed: true, reason: null })
  h.clock.advance(30_000)
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 2)
})

test('convention: cleanup lists are checked; issueOfBranch reads the issue back from the branch template', () => {
  const c = resolveConvention({ cleanup: { workerEnd: ['a'], rebuildable: ['ios/build'] } }, '/r')
  assert.deepEqual(c.cleanup, { workerEnd: ['a'], beforeRemove: [], rebuildable: ['ios/build'] })
  for (const [cleanup, re] of /** @type {[unknown, RegExp][]} */ ([
    [['x'], /cleanup must be an object/],
    [{ after: [] }, /unknown key cleanup\.after/],
    [{ workerEnd: 'x' }, /cleanup\.workerEnd must be an array/],
    [{ rebuildable: ['../x'] }, /cleanup\.rebuildable\[0\] must be a relative path/],
    [{ rebuildable: ['./'] }, /cleanup\.rebuildable\[0\] must be a path below the root/],
  ]))
    assert.throws(() => resolveConvention({ cleanup }, '/r'), re)
  assert.equal(issueOfBranch('agent/{issue}-{slug}', 'agent/12-fix-3-things'), 12)
  assert.equal(issueOfBranch('bot/{slug}-{issue}', 'bot/fix-3-things-12'), 12)
  assert.equal(issueOfBranch('agent/{issue}-{slug}', 'worktree-12-x'), null)
})
