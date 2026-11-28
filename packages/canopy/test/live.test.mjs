// @ts-check
/** The Live tab's model: where every piece of work is in cambium's graphs right now. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { liveModel } from '../src/live.mjs'

const T = 1_800_000_000_000
const MIN = 60_000

const task = {
  name: 'task',
  entry: { node: 'start-worker' },
  nodes: [
    { name: 'start-worker' },
    { name: 'worker-running', running: true },
    { name: 'requeue' },
    { name: 'to-human' },
  ],
}
const decide = {
  name: 'decide',
  entry: { node: 'open' },
  nodes: [{ name: 'open' }, { name: 'ask-round' }, { name: 'await-answers' }],
}
const rescue = { name: 'rescue', entry: { node: 'start-rescue' }, nodes: [{ name: 'start-rescue' }] }
const R = 'o/r'

const flow = {
  graphs: {
    task: {
      moves: [
        { from: null, to: 'start-worker', at: T - 3 * 60 * MIN },
        { from: 'start-worker', to: 'worker-running', at: T - 50 * MIN },
        { from: 'worker-running', to: 'requeue', at: T - 10 * MIN },
      ],
    },
    decide: { moves: [{ from: 'open', to: 'ask-round', at: T - 5 * MIN }] },
  },
  at: {
    [`${R}#1`]: { graph: 'task', node: 'requeue', at: T - 10 * MIN },
    [`${R}#2`]: { graph: 'task', node: 'to-human', at: T - 90 * MIN },
    [`${R}#3`]: { graph: 'task', node: 'to-human', at: T - 30 * MIN },
    [`${R}#4`]: { graph: 'decide', node: 'ask-round', at: T - 5 * MIN },
    [`${R}#9`]: { graph: 'task', node: 'to-human', at: T - MIN }, // left the loop
  },
}
const inLoop = new Set([`${R}#1`, `${R}#2`, `${R}#3`, `${R}#4`, `${R}#5`])

test('a live worker sits at its graph’s running node, not where its trace last stepped', () => {
  const m = liveModel(
    [task, decide, rescue],
    flow,
    [{ repo: R, issue: 1, phase: 'task', alive: true, attempt: 2 }],
    inLoop,
    T,
  )
  const t = m.graphs.find((g) => g.name === 'task')
  assert.deepEqual(
    t?.live['worker-running']?.map((w) => [w.key, w.attempt]),
    [[`${R}#1`, 2]],
  )
  assert.equal(t?.resting.requeue, undefined)
  assert.equal(m.liveN, 1)
})

test('resting issues are still in the loop, at their newest step, newest first', () => {
  const m = liveModel([task, decide, rescue], flow, [], inLoop, T)
  const t = m.graphs.find((g) => g.name === 'task')
  assert.deepEqual(
    t?.resting['to-human']?.map((r) => r.key),
    [`${R}#3`, `${R}#2`],
  )
  assert.equal(t?.restingN, 3)
  assert.equal(m.restingN, 4)
})

test('a graph with no running node places its worker at the traced step; dead workers are skipped', () => {
  const workers = [
    { repo: R, issue: 4, phase: 'decide', alive: true },
    { repo: R, issue: 2, phase: 'task', alive: false },
  ]
  const m = liveModel([task, decide, rescue], flow, workers, inLoop, T)
  assert.deepEqual(
    m.graphs.find((g) => g.name === 'decide')?.live['ask-round']?.map((w) => w.key),
    [`${R}#4`],
  )
  assert.equal(m.liveN, 1)
})

test('a worker no graph can place is reported, not dropped', () => {
  const m = liveModel([task], null, [{ repo: R, issue: 5, phase: 'mystery', alive: true }], inLoop, T)
  assert.deepEqual(m.unplaced, [`${R}#5`])
})

test('recent moves warm their edges and nodes; the hour count and order follow the work', () => {
  const m = liveModel([task, decide, rescue], flow, [{ repo: R, issue: 1, phase: 'task' }], inLoop, T, {
    recentMs: 30 * MIN,
  })
  const t = m.graphs.find((g) => g.name === 'task')
  assert.deepEqual(t?.edges, { 'worker-running>requeue': T - 10 * MIN })
  assert.deepEqual(t?.nodes, { requeue: T - 10 * MIN })
  assert.equal(t?.hourN, 2)
  assert.equal(t?.lastAt, T - 10 * MIN)
  assert.deepEqual(
    m.graphs.map((g) => g.name),
    ['task', 'decide'],
  )
  assert.deepEqual(m.quiet, ['rescue'])
})

test('with tracing off only live workers are placed', () => {
  const m = liveModel([task, decide], null, [{ repo: R, issue: 1, phase: 'task' }], inLoop, T)
  assert.deepEqual(
    m.graphs.map((g) => g.name),
    ['task'],
  )
  assert.equal(m.restingN, 0)
  assert.equal(m.hourN, 0)
})
