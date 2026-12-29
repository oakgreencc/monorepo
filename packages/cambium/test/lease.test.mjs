// @ts-check
/**
 * Worker leases (lease.mjs): a start that outlives its step is one worker and no lost attempt, in the task and the
 * dispatch phase; a start whose owner died or that took too long is recovered, and finishes to nothing; an abandoned
 * step goes no further; workers survive a restart, also from a store without leases.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { defineGraph, defineNode, defineWait, END } from '../src/graph/index.mjs'
import { START_LIMIT_MS } from '../src/lease.mjs'
import { openStore } from '../src/store.mjs'
import { runStep, tick } from '../src/tick.mjs'
import { each, newCtx } from '../src/tick-ctx.mjs'
import { driveTurn } from '../src/turn.mjs'
import { harness, SLUG } from './fakes.mjs'

const PHASES = /** @type {const} */ ([
  { phase: 'task', queue: 'q:task', running: 'worker-running' },
  { phase: 'dispatch', queue: 'q:intake', running: 'triaging' },
])

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

/**
 * Issues `numbers` in the phase's queue, and a spawner whose starts wait for `open()` (or fail with `open(err)`).
 * @param {typeof PHASES[number]} p @param {number[]} [numbers]
 */
function slow(p, numbers = [1]) {
  const h = harness({
    issues: numbers.map((number) => ({ number, labels: [p.queue] })),
    config: { stepTimeoutSeconds: 0.05, phases: { dispatch: { cap: 1 }, task: { cap: 1 } } },
  })
  const start = h.spawner.start
  /** @type {((err?: Error) => void)[]} */
  const gates = []
  h.spawner.start = async (spec) => {
    await new Promise((resolve, reject) => gates.push((err) => (err ? reject(err) : resolve(undefined))))
    return start(spec)
  }
  return { ...h, gates }
}

/** Another daemon takes over: this process's leases now belong to a dead pid. @param {ReturnType<typeof slow>} h */
const daemonDied = (h) => {
  h.deps.pid = 999_999
}

const writes = (/** @type {ReturnType<typeof slow>} */ h) => h.gh.calls.filter((c) => c.op !== 'read').length

for (const p of PHASES) {
  test(`${p.phase}: a start slower than its step ends with one worker and no attempt charged`, async () => {
    const h = slow(p, [1, 2])
    const first = await tick(h.deps)
    assert.match(String(first.steps.find((s) => s.name === 'schedule')?.error), /exceeded/)
    for (let i = 0; i < 4; i++) {
      h.clock.advance(30_000)
      await tick(h.deps)
    }
    assert.equal(h.gates.length, 1, 'no second start, for this issue or over the cap')
    assert.equal(h.deps.store.lease(SLUG, 1)?.state, 'starting')
    h.gates[0]()
    await settle()
    await tick(h.deps)

    assert.deepEqual(
      h.deps.store.workers().map((w) => [w.issue, w.attempt]),
      [[1, 1]],
    )
    assert.equal(h.spawner.started.length, 1)
    const w = h.deps.store.workers()[0]
    assert.deepEqual([h.deps.store.lease(SLUG, 1)?.state, h.deps.store.lease(SLUG, 1)?.pid], ['running', w.pid])
    assert.deepEqual(h.gh.issue(1).labels.sort(), [p.queue, 'running'].sort())
    assert.equal(h.gh.marker(1)?.node, p.running)
    assert.equal(h.gh.marker(1)?.attempt, 1)
    assert.deepEqual(h.gh.marker(1)?.history, [])
  })

  test(`${p.phase}: the lease is stored before the claim, and dropped when the claim fails`, async () => {
    const h = slow(p)
    /** @type {unknown[]} */
    const seen = []
    h.deps.github.writeState = async () => {
      const { state, ownerPid, since, token } = /** @type {any} */ (h.deps.store.lease(SLUG, 1))
      seen.push({ state, ownerPid, since, token: typeof token })
      throw new Error('502')
    }
    await tick(h.deps)
    assert.deepEqual(seen, [{ state: 'starting', ownerPid: process.pid, since: h.clock.now(), token: 'string' }])
    assert.equal(h.deps.store.lease(SLUG, 1), null)
  })

  test(`${p.phase}: a daemon crash between claim and spawn is recovered on the next tick`, async () => {
    const h = slow(p)
    await tick(h.deps)
    assert.ok(h.gh.issue(1).labels.includes('running'))
    daemonDied(h)
    await tick(h.deps)
    assert.equal(h.gh.marker(1)?.history.at(-1)?.outcome, 'lost')
    assert.equal(h.gh.marker(1)?.attempt, 2)
    assert.equal(h.gates.length, 2, 'and started again')
  })

  test(`${p.phase}: a start whose lease was taken over stops its child and writes nothing`, async () => {
    const h = slow(p)
    await tick(h.deps)
    h.clock.advance(START_LIMIT_MS - 1)
    await tick(h.deps)
    assert.equal(h.gates.length, 1, 'not too old yet')
    h.clock.advance(1)
    await tick(h.deps)
    assert.equal(h.gates.length, 2, 'too old: recovered and started again')
    const lease = h.deps.store.lease(SLUG, 1)
    const before = [writes(h), h.gh.issue(1).labels.join(), h.gh.issue(1).comment?.body]

    h.gates[0]()
    await settle()
    assert.deepEqual(h.procs.killed, [5001], 'its own child')
    assert.deepEqual(h.deps.store.workers(), [])
    assert.deepEqual(h.deps.store.lease(SLUG, 1), lease, "the winner's lease is untouched")
    assert.deepEqual([writes(h), h.gh.issue(1).labels.join(), h.gh.issue(1).comment?.body], before)
    assert.ok(h.events.some((e) => /pid 5001 stopped/.test(e.msg) && e.issue === 1))

    h.gates[1]()
    await settle()
    assert.deepEqual(
      h.deps.store.workers().map((w) => w.pid),
      [5002],
    )
  })

  test(`${p.phase}: a taken-over start that fails writes nothing either`, async () => {
    const h = slow(p)
    await tick(h.deps)
    h.clock.advance(START_LIMIT_MS)
    await tick(h.deps)
    const before = writes(h)
    h.gates[0](new Error('no worktree'))
    await settle()
    assert.equal(writes(h), before)
    assert.equal(h.deps.store.lease(SLUG, 1)?.state, 'starting')
  })

  test(`${p.phase}: a start that fails after its step was abandoned costs one attempt`, async () => {
    const h = slow(p)
    await tick(h.deps)
    h.gates[0](new Error('no worktree'))
    await settle()
    h.deps.store.setMode('draining')
    await tick(h.deps)
    await tick(h.deps)
    assert.equal(h.gh.marker(1)?.attempt, 2)
    assert.equal(h.gh.marker(1)?.history.length, 1)
    assert.ok(!h.gh.issue(1).labels.includes('running'))
  })

  test(`${p.phase}: a live worker is adopted after a restart, also from a store without leases`, async () => {
    for (const old of [false, true]) {
      const db = join(mkdtempSync(join(tmpdir(), 'cambium-')), 'c.db')
      const h = harness({
        issues: [{ number: 1, labels: [p.queue] }],
        store: openStore(db),
        config: { phases: { dispatch: { cap: 1 } } },
      })
      await tick(h.deps)
      const { pid } = h.deps.store.workers()[0]
      h.deps.store.close()
      if (old) {
        const raw = new DatabaseSync(db)
        raw.exec('DROP TABLE leases')
        raw.close()
      }
      h.deps.store = openStore(db)
      h.deps.pid = 999_999
      const before = h.gh.calls.filter((c) => c.op !== 'read').length
      await tick(h.deps)
      assert.equal(h.spawner.started.length, 1)
      assert.equal(h.gh.calls.filter((c) => c.op !== 'read').length, before)
      assert.equal(h.deps.store.workers()[0].pid, pid)
      assert.deepEqual([h.deps.store.lease(SLUG, 1)?.state, h.deps.store.lease(SLUG, 1)?.pid], ['running', pid])
    }
  })
}

test('a finished worker leaves an `ending` lease until its cleanup is done', async () => {
  const h = harness({ issues: [{ number: 1, labels: ['q:task'] }] })
  await tick(h.deps)
  /** @type {(v: { removed: boolean, reason: null }) => void} */
  let finish = () => {}
  h.spawner.end = () => new Promise((resolve) => (finish = resolve))
  h.procs.live.clear()
  h.gh.addPr({ number: 10, closes: [1] })
  await tick(h.deps)
  assert.deepEqual(h.deps.store.workers(), [])
  assert.equal(h.deps.store.lease(SLUG, 1)?.state, 'ending')
  finish({ removed: true, reason: null })
  await settle()
  assert.equal(h.deps.store.lease(SLUG, 1), null)
})

test("an ended worker's cleanup does not drop the lease of the start after it", () => {
  const s = openStore(':memory:')
  const at = { repo: SLUG, issue: 1, phase: 'task' }
  assert.ok(s.takeLease({ ...at, token: 'a', ownerPid: 1, since: 1 }))
  assert.ok(!s.takeLease({ ...at, token: 'b', ownerPid: 1, since: 1 }), 'a start holds it')
  const row = {
    ...at,
    pid: 7,
    worktree: '/w',
    branch: 'b',
    attempt: 1,
    startedAt: 1,
    host: 'mac',
    stdout: '',
    stderr: '',
  }
  assert.ok(!s.addWorker(row, 'b'))
  assert.deepEqual(s.workers(), [])
  assert.ok(s.addWorker(row, 'a'))
  assert.ok(!s.takeLease({ ...at, token: 'b', ownerPid: 1, since: 1 }), 'a worker holds it')
  const ended = String(s.removeWorker(SLUG, 1, 2))
  assert.deepEqual([s.lease(SLUG, 1)?.state, s.lease(SLUG, 1)?.since], ['ending', 2])
  assert.ok(s.takeLease({ ...at, token: 'b', ownerPid: 1, since: 3 }))
  assert.ok(!s.dropLease(SLUG, 1, ended))
  assert.equal(s.lease(SLUG, 1)?.token, 'b')
})

test('an abandoned step takes no further graph node and no further item, and keeps its worker row', async () => {
  const h = harness({ issues: [], config: { stepTimeoutSeconds: 0.02 } })
  /** @type {string[]} */
  const ran = []
  /** @type {(v?: unknown) => void} */
  let open = () => {}
  const gate = new Promise((resolve) => (open = resolve))
  const Any = z.any()
  const node = (/** @type {string} */ name) =>
    defineNode({ name, input: Any, output: Any, run: async () => void ran.push(name) ?? {} })
  const graph = defineGraph({
    name: 'toy',
    version: 1,
    entry: { node: 'start', input: () => ({}) },
    nodes: [
      node('start'),
      defineWait({
        name: 'run',
        input: Any,
        output: Any,
        poll: async () => {
          ran.push('run')
          await gate
          return { ready: true, output: {} }
        },
      }),
      node('write'),
    ],
    edges: [
      ['start', 'run'],
      ['run', 'write'],
      ['write', END],
    ],
  })
  h.deps.store.addWorker({
    repo: SLUG,
    issue: 1,
    phase: 'toy',
    pid: 1,
    worktree: '/w',
    branch: 'b',
    attempt: 1,
    startedAt: 1,
    host: 'mac',
    stdout: '',
    stderr: '',
  })
  /** @type {AbortSignal | undefined} */
  let signal
  /** @type {import('../src/turn.mjs').Turn[]} */
  const turns = []
  const ctx = newCtx(h.deps)
  await runStep(h.deps, ctx, 'toy', async (deps) => {
    signal = deps.signal
    await each(
      deps,
      [1, 2],
      async (number) => {
        const c = { ...deps, tick: ctx, subject: { slug: SLUG, number } }
        const worker = { node: 'run', phase: 'toy', readOnly: true }
        turns.push(await driveTurn(graph, c, { node: 'run', input: {} }, { worker }))
      },
      (issue) => ({ issue }),
    )
  })
  assert.equal(signal?.aborted, true)
  open()
  await settle()
  assert.deepEqual(ran, ['run'])
  assert.deepEqual(
    turns.map((t) => [t.reason, t.node]),
    [['aborted', 'write']],
  )
  assert.ok(h.deps.store.worker(SLUG, 1), 'its transition was not written: the next tick reconciles it')

  await runStep(h.deps, ctx, 'quick', async (deps) => {
    signal = deps.signal
  })
  assert.equal(signal?.aborted, false, 'a step within its limit is not aborted')
})

test('an abandoned schedule step starts no worker after the one it was starting', async () => {
  const h = slow(PHASES[0], [1, 2])
  h.config.phases.task.cap = 2
  await tick(h.deps)
  h.deps.store.setMode('draining')
  h.gates[0]()
  await settle()
  await tick(h.deps)
  assert.equal(h.gates.length, 1)
  assert.deepEqual(h.gh.issue(2).labels, ['q:task'])
})
