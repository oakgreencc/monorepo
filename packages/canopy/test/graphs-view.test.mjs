// @ts-check
/** The Graphs and Live tabs' model: who is in the loop and where, the drawer, the replay, a node's card. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  countHere,
  drawerItems,
  edgeId,
  hereNow,
  liveFlagTip,
  liveNodeLabel,
  liveWhen,
  loopIssues,
  nodeTip,
  onlyEnds,
  replayBar,
  replaySchedule,
  traceFlow,
  trafficOf,
} from '../src/graphs-view.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

const R = 'oakgreencc/monorepo'
const MIN = 60_000
const TASK = {
  name: 'task',
  version: 2,
  about: 'Turns a q:task issue into a published PR.',
  entry: { queue: 'q:task', node: 'start-worker' },
  nodes: [
    { name: 'start-worker', kind: 'step', queue: 'q:task', running: false, about: 'Claims the issue.' },
    { name: 'worker-running', kind: 'wait', queue: 'q:task', running: true, about: null },
    { name: 'to-human', kind: 'step', queue: 'q:human', running: false, about: null },
  ],
  edges: [
    { from: 'start-worker', to: 'worker-running', when: 'started' },
    { from: 'start-worker', to: 'to-human', when: null },
    { from: 'worker-running', to: null, when: 'merged' },
    { from: 'to-human', to: null, when: null },
  ],
}
const GF = {
  total: 3,
  edges: [
    { from: null, to: 'start-worker', n: 2 },
    { from: 'start-worker', to: 'worker-running', n: 4 },
  ],
  nodes: { 'worker-running': { visits: 4, errors: 1, medianMs: 45_000, lastAt: T0 - 2 * MIN } },
  moves: [
    { from: null, to: 'start-worker', at: T0 - 12 * 3_600_000 },
    { from: 'start-worker', to: 'worker-running', at: T0 - MIN, error: true },
  ],
}
const FLOW = {
  sinceMs: 24 * 3_600_000,
  graphs: { task: GF },
  at: {
    [`${R}#12`]: { graph: 'task', node: 'worker-running', at: T0 - MIN },
    [`${R}#3`]: { graph: 'task', node: 'worker-running', at: T0 - 5 * MIN },
    [`${R}#2`]: { graph: 'other', node: 'x', at: T0 },
    [`${R}#999`]: { graph: 'task', node: 'to-human', at: T0 },
  },
}

test('loopIssues: every issue still in the loop, an agent PR’s issue named by its PR', () => {
  const m = loopIssues(viewState().github)
  assert.deepEqual([...m.keys()].sort(), [2, 3, 4, 40, 41, 5, 7, 8, 12, 13].map((n) => `${R}#${n}`).sort())
  const gh = viewState().github
  gh.prs.push({ repo: R, number: 50, title: 'feat: z', closes: [77] })
  assert.deepEqual(loopIssues(gh).get(`${R}#77`), {
    repo: R,
    number: 77,
    title: 'feat: z',
    url: `https://github.com/${R}/issues/77`,
  })
})

test('hereNow and countHere: per node, issues in the loop that last stepped there, newest first', () => {
  const inLoop = new Set([`${R}#12`, `${R}#3`, `${R}#2`])
  const by = hereNow(FLOW, 'task', inLoop)
  assert.deepEqual(by, {
    'worker-running': [
      { key: `${R}#12`, at: T0 - MIN },
      { key: `${R}#3`, at: T0 - 5 * MIN },
    ],
  })
  assert.equal(countHere(by), 2)
  assert.deepEqual(hereNow(null, 'task', inLoop), {})
})

test('edgeId, onlyEnds, trafficOf and traceFlow', () => {
  assert.equal(traceFlow({ traces: { status: 'ok', flow: FLOW } }), FLOW)
  assert.equal(traceFlow({ traces: { status: 'missing', flow: FLOW } }), null)
  assert.equal(traceFlow({ traces: null }), null)
  assert.equal(edgeId(null, 'a'), '>a')
  assert.equal(edgeId('a', null), 'a>')
  assert.equal(onlyEnds(TASK, 'to-human'), true)
  assert.equal(onlyEnds(TASK, 'start-worker'), false)
  const t = trafficOf(GF)
  assert.equal(t.by.get('start-worker>worker-running'), 4)
  assert.equal(t.max, 4)
  assert.equal(trafficOf(null).max, 1)
})

test('drawerItems: name, size, issues here and moves today', () => {
  const [it] = drawerItems([TASK], FLOW, new Set([`${R}#12`]))
  assert.deepEqual(it, {
    name: 'task',
    version: 'v2',
    about: TASK.about,
    size: '3 nodes · 1 wait',
    here: 1,
    moves: '3 moves today',
  })
  assert.deepEqual(drawerItems([{ ...TASK, version: null, about: null }], null, new Set())[0], {
    name: 'task',
    version: null,
    about: null,
    size: '3 nodes · 1 wait',
    here: null,
    moves: null,
  })
})

test('replaySchedule: real moves at their place in the loop, else a walk along every edge from the entry', () => {
  const real = replaySchedule(GF, FLOW, TASK, T0, 24_000)
  assert.equal(real.mode, 'replay')
  assert.deepEqual(
    real.moves.map((m) => Math.round(m.phase)),
    [12_000, 23_983],
  )
  const walk = replaySchedule(null, FLOW, TASK, T0, 24_000)
  assert.equal(walk.mode, 'paths')
  assert.deepEqual(
    walk.moves.map((m) => [m.from, m.to, m.phase]),
    [
      [null, 'start-worker', 0],
      ['start-worker', 'worker-running', 650],
      ['start-worker', 'to-human', 1300],
      ['worker-running', null, 1950],
      ['to-human', null, 2600],
    ],
  )
  assert.equal(walk.loop, 5 * 650 + 1600)
})

test('replayBar: ticks along the window, or why there is nothing to replay', () => {
  const m = replayBar({ ...GF, total: 2 }, FLOW, null, T0)
  assert.deepEqual(m.ticks, [
    { err: false, left: '50.00%' },
    { err: true, left: '99.93%' },
  ])
  assert.deepEqual([m.span, m.shown], ['24h', '2 moves'])
  assert.equal(replayBar({ ...GF, total: 9 }, FLOW, null, T0).shown, 'the newest 2 of 9 moves')
  assert.equal(
    replayBar(null, null, 'No trace file', T0).why,
    'No trace file, so there are no real moves to replay. Showing every path an issue can take instead.',
  )
  assert.equal(replayBar(null, null, null, T0).why?.startsWith('Tracing is off, so'), true)
  assert.equal(
    replayBar(null, FLOW, null, T0).why,
    'No moves through this graph were traced in the last 24h. Showing every path an issue can take instead.',
  )
})

test('nodeTip: a node’s card, and the entry’s', () => {
  const issues = loopIssues(viewState().github)
  const here = [
    { key: `${R}#12`, at: T0 - MIN },
    { key: `${R}#404`, at: T0 - 2 * MIN },
  ]
  const m = nodeTip(TASK, GF, FLOW, 'worker-running', here, issues, T0)
  assert.deepEqual(
    [m.name, m.kind, m.isEntry, m.queue, m.running, m.window],
    ['worker-running', 'wait', false, 'q:task', true, 'Last 24h'],
  )
  assert.deepEqual(m.visits, {
    note: null,
    n: 4,
    word: 'visits',
    errors: 1,
    median: { text: '45s', word: 'median wait', title: 'Median time an issue waited here' },
    last: { text: 'last 2m ago', at: iso(T0 - 2 * MIN) },
  })
  assert.deepEqual(
    m.here.map((x) => [x.n, x.title, x.url]),
    [
      ['#12 ', 'Issue 12', `https://github.com/${R}/issues/12`],
      ['#404 ', R, null],
    ],
  )
  assert.deepEqual(m.outs, [{ to: null, when: 'merged', n: null }])
  assert.deepEqual(m.ins, [{ from: 'start-worker', entry: null, when: 'started', n: 4 }])
  const start = nodeTip(TASK, GF, FLOW, 'start-worker', [], issues, T0)
  assert.deepEqual(start.ins, [{ from: null, entry: 'q:task', when: null, n: 2 }])
  assert.deepEqual(start.visits, { note: 'No visits in the last 24h.' })
  assert.deepEqual(nodeTip(TASK, null, null, 'to-human', [], issues, T0).visits, {
    note: 'Tracing is off, so there are no visits to count.',
  })
  assert.deepEqual(nodeTip(TASK, GF, FLOW, '\u0000start', [], issues, T0), {
    entry: true,
    node: 'start-worker',
    queue: 'q:task',
    window: 'Last 24h',
    n: 2,
    word: 'entries',
  })
  const many = Array.from({ length: 8 }, (_, i) => ({ key: `${R}#${i + 1}`, at: T0 }))
  const crowd = nodeTip(TASK, GF, FLOW, 'to-human', many, issues, T0)
  assert.deepEqual([crowd.here.length, crowd.hereN, crowd.more], [6, 8, '2 more'])
})

test('liveWhen, liveNodeLabel and liveFlagTip: the Live tab’s words', () => {
  assert.equal(liveWhen({ hourN: 3, lastAt: T0 }, T0), '3 moves in the last hour')
  assert.equal(liveWhen({ hourN: 0, lastAt: T0 - 2 * 3_600_000 }, T0), 'last move 2h ago')
  assert.equal(liveWhen({ hourN: 0, lastAt: null }, T0), 'no moves traced')
  const rest = [1, 2, 3, 4].map((n) => ({ key: `${R}#${n}` }))
  assert.equal(
    liveNodeLabel('worker-running', [{ key: `${R}#12` }], rest, T0 - MIN, T0),
    'worker-running · 1 issue being worked here now: #12 · 4 resting here (last step), newest #1, #2, #3 · last move 60s ago',
  )
  assert.equal(liveNodeLabel('x', [], [], undefined, T0), 'x')
  const w = { key: `${R}#12`, attempt: 2, startedAt: iso(T0 - 5 * MIN) }
  assert.equal(liveFlagTip(w, { title: 'Fix it' }, T0), `${R}#12: Fix it · attempt 2 · started 5m ago`)
  assert.equal(liveFlagTip({ ...w, attempt: null, startedAt: null }, { title: 'x', orphan: true }, T0), `${R}#12`)
})
