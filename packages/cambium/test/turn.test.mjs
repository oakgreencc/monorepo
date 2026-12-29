// @ts-check
/**
 * The turn driver (turn.mjs) against a small toy graph: each stop rule once (wait, pollOnEntry wait, entry gate, END),
 * a wait's `enter`, and the worker's teardown once the turn leaves its running node. The real graphs' tests rely on
 * these rules rather than restating them.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { defineGraph, defineNode, defineWait, END } from '../src/graph/index.mjs'
import { driveTurn, releaseWorker } from '../src/turn.mjs'

const Any = z.any()
const SLUG = 'o/toy'

/**
 * start → run (the worker's wait) → hold (wait) | check (pollOnEntry wait) | start (back to the entry) | done → END.
 * `run` is ready once `ctx.toy.done`, with `ctx.toy.go` choosing the edge; `check` once `ctx.toy.checked`.
 */
function toy() {
  /** @type {{ ran: string[], entered: Array<[string, unknown]>, polled: string[], done: boolean, go: string, checked: boolean }} */
  const state = { ran: [], entered: [], polled: [], done: false, go: 'end', checked: false }
  /** @param {string} name @param {{ enter?: boolean, pollOnEntry?: boolean, ready: () => unknown }} o */
  const wait = (name, o) => ({
    ...defineWait({
      name,
      input: Any,
      output: Any,
      poll: () => {
        state.polled.push(name)
        const out = o.ready()
        return out === null ? { ready: false } : { ready: true, output: out }
      },
    }),
    ...(o.pollOnEntry && { pollOnEntry: true }),
    ...(o.enter && {
      /** @param {unknown} input */
      enter: async (input) => {
        state.entered.push([name, input])
      },
    }),
  })
  /** @param {string} name */
  const step = (name) =>
    defineNode({
      name,
      input: Any,
      output: Any,
      run: () => {
        state.ran.push(name)
        return { at: name }
      },
    })
  const graph = defineGraph({
    name: 'toy',
    version: 1,
    entry: { node: 'start', input: () => ({}) },
    nodes: [
      step('start'),
      wait('run', { enter: true, ready: () => (state.done ? { go: state.go } : null) }),
      wait('hold', { enter: true, ready: () => null }),
      wait('check', { enter: true, pollOnEntry: true, ready: () => (state.checked ? {} : null) }),
      step('done'),
    ],
    edges: [
      ['start', 'run'],
      ['run', 'hold', (/** @type {any} */ o) => o.go === 'wait'],
      ['run', 'check', (/** @type {any} */ o) => o.go === 'poll'],
      ['run', 'start', (/** @type {any} */ o) => o.go === 'loop'],
      ['run', 'done'],
      ['hold', 'done'],
      ['check', 'done'],
      ['done', END],
    ],
  })
  return { graph, state }
}

/** Deps with one tracked worker for the subject (phase `toy`). */
function deps(phase = 'toy') {
  const row = { repo: SLUG, issue: 1, phase, worktree: '/wt/1', branch: 'agent/1', stdout: '/logs/1.out.log' }
  /** @type {Map<string, any>} */
  const workers = new Map([[`${SLUG}#1`, row]])
  /** @type {any[]} */
  const cleaned = []
  /** @type {any[]} */
  const logs = []
  const d = {
    config: { repos: [{ slug: SLUG }] },
    clock: { now: () => 0 },
    store: {
      /** @param {string} s @param {number} n */
      worker: (s, n) => workers.get(`${s}#${n}`) ?? null,
      /** @param {string} s @param {number} n */
      removeWorker: (s, n) => (workers.delete(`${s}#${n}`) ? 'token' : null),
      dropLease: () => true,
    },
    spawner: {
      /** @param {any} o */
      end: async (o) => {
        cleaned.push(o)
        return { removed: true }
      },
    },
    /** @param {...any} a */
    log: (...a) => logs.push(a),
  }
  return { deps: /** @type {any} */ (d), workers, cleaned, logs }
}

const WORKER = { node: 'run', phase: 'toy', readOnly: true }
const ctxOf = (/** @type {any} */ d) => ({ ...d, subject: { slug: SLUG, number: 1 } })
const path = (/** @type {import('../src/turn.mjs').Turn} */ t) => t.transitions.map((x) => x.to)

test('entering a wait stops the turn without polling it, and writes its enter', async () => {
  const { graph, state } = toy()
  const { deps: d, workers } = deps()
  const turn = await driveTurn(graph, ctxOf(d), { node: 'start', input: {} }, { worker: WORKER })
  assert.deepEqual(path(turn), ['run'])
  assert.equal(turn.reason, 'waiting')
  assert.equal(turn.node, 'run')
  assert.deepEqual(state.polled, [])
  assert.deepEqual(state.entered, [['run', { at: 'start' }]])
  assert.equal(workers.size, 1, 'the worker is kept: the turn never left its node')
})

test('a wait that is not ready stops the turn where it is, and the worker stays', async () => {
  const { graph, state } = toy()
  const { deps: d, workers, cleaned } = deps()
  const turn = await driveTurn(graph, ctxOf(d), { node: 'run', input: {} }, { worker: WORKER })
  assert.deepEqual(turn.transitions, [])
  assert.equal(turn.reason, 'waiting')
  assert.equal(turn.node, 'run')
  assert.deepEqual(state.polled, ['run'])
  assert.equal(workers.size, 1)
  assert.deepEqual(cleaned, [])
})

test('a pollOnEntry wait is polled in the same turn: held, the turn waits there; ready, it goes on', async () => {
  const held = toy()
  held.state.done = true
  held.state.go = 'poll'
  const turn = await driveTurn(held.graph, ctxOf(deps().deps), { node: 'run', input: {} })
  assert.deepEqual(path(turn), ['check'])
  assert.equal(turn.reason, 'waiting')
  assert.equal(turn.node, 'check')
  assert.deepEqual(held.state.polled, ['run', 'check'])
  assert.deepEqual(held.state.entered, [['check', { go: 'poll' }]])

  const ready = toy()
  Object.assign(ready.state, { done: true, go: 'poll', checked: true })
  const on = await driveTurn(ready.graph, ctxOf(deps().deps), { node: 'run', input: {} })
  assert.deepEqual(path(on), ['check', 'done', END])
  assert.equal(on.reason, 'end')
})

test('reaching the entry node again gates the turn: only a scheduler admits entries', async () => {
  const { graph, state } = toy()
  Object.assign(state, { done: true, go: 'loop' })
  const turn = await driveTurn(graph, ctxOf(deps().deps), { node: 'run', input: {} })
  assert.deepEqual(path(turn), ['start'])
  assert.equal(turn.reason, 'gated')
  assert.equal(turn.node, 'start')
  assert.deepEqual(state.ran, [], 'the entry node did not run')
})

test('END ends the turn; no enter is written for it', async () => {
  const { graph, state } = toy()
  Object.assign(state, { done: true, go: 'end' })
  const turn = await driveTurn(graph, ctxOf(deps().deps), { node: 'run', input: {} })
  assert.deepEqual(path(turn), ['done', END])
  assert.equal(turn.reason, 'end')
  assert.equal(turn.node, END)
  assert.deepEqual(state.entered, [])
})

test('the worker is torn down once the turn leaves its running node, even into another wait', async () => {
  const { graph, state } = toy()
  Object.assign(state, { done: true, go: 'wait' })
  const { deps: d, workers, cleaned } = deps()
  const turn = await driveTurn(graph, ctxOf(d), { node: 'run', input: {} }, { worker: WORKER })
  assert.deepEqual(path(turn), ['hold'])
  assert.equal(turn.reason, 'waiting')
  assert.equal(workers.size, 0)
  assert.deepEqual(cleaned, [
    { repo: { slug: SLUG }, worktree: '/wt/1', branch: 'agent/1', issue: 1, readOnly: true, run: '/logs/1.out.log' },
  ])
})

test('a failed enter write fails the turn before the worker is torn down', async () => {
  const { graph, state } = toy()
  Object.assign(state, { done: true, go: 'wait' })
  const boom = {
    ...graph,
    nodes: graph.nodes.map((n) => (n.name === 'hold' ? { ...n, enter: () => Promise.reject(new Error('boom')) } : n)),
  }
  const { deps: d, workers } = deps()
  await assert.rejects(driveTurn(boom, ctxOf(d), { node: 'run', input: {} }, { worker: WORKER }), /boom/)
  assert.equal(workers.size, 1)
})

test("releaseWorker leaves another phase's worker alone, and keeps a worktree the spawner would not remove", async () => {
  const other = deps('task')
  releaseWorker(other.deps, { slug: SLUG, number: 1 }, { phase: 'toy', readOnly: true })
  assert.equal(other.workers.size, 1)
  assert.deepEqual(other.cleaned, [])

  const kept = deps('task')
  kept.deps.spawner.end = async () => ({ removed: false, reason: 'unpushed commits' })
  releaseWorker(kept.deps, { slug: SLUG, number: 1 }, { phase: 'task', readOnly: false })
  assert.equal(kept.workers.size, 0)
  await new Promise((res) => setImmediate(res)) // its clean-up is not awaited
  assert.equal(kept.logs[0][0], 'warn')
  assert.match(kept.logs[0][1], /kept worktree \/wt\/1: unpushed commits/)
})
