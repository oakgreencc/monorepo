// @ts-check
/** The tracking board's model: acuity, the waiting clock, actions per group, timeline lanes and Status figures. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  acuityOf,
  actionsOf,
  axisTicks,
  backlogAge,
  boardOrder,
  mergedPerDay,
  timelineModel,
  waitClock,
} from '../src/board-view.mjs'

const T = Date.parse('2026-12-07T12:00:00Z')
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString()

test('acuity follows priority:*, with anything else as none', () => {
  assert.equal(acuityOf({ priority: 'high' }), 'high')
  assert.equal(acuityOf({ priority: 'urgent' }), 'none')
  assert.equal(acuityOf({}), 'none')
})

test('the waiting clock turns amber after a week and red after four', () => {
  assert.deepEqual(
    [
      waitClock(iso(T - 30 * 6e4), T).text,
      waitClock(iso(T - 23 * 36e5), T).text,
      waitClock(iso(T - 9 * 864e5), T).text,
    ],
    ['30 m', '23 h', '9 d'],
  )
  assert.equal(waitClock(iso(T - 200 * 864e5), T).text, '28 w')
  assert.equal(waitClock(iso(T - 2 * 864e5), T).tone, '')
  assert.equal(waitClock(iso(T - 8 * 864e5), T).tone, 'amber')
  assert.equal(waitClock(iso(T - 30 * 864e5), T).tone, 'red')
  assert.match(waitClock(iso(T - 864e5), T, '2026-08-01T00:00:00Z').title, /opened 2026-08-01/)
  assert.equal(waitClock(null, T).text, '–')
})

test('board order: acuity first, then the longest wait', () => {
  const xs = [
    { n: 1, priority: null, at: iso(T - 9e8) },
    { n: 2, priority: 'high', at: iso(T - 1e6) },
    { n: 3, priority: 'high', at: iso(T - 5e8) },
    { n: 4, priority: 'critical', at: iso(T) },
  ]
  assert.deepEqual(
    boardOrder(xs).map((x) => x.n),
    [4, 3, 2, 1],
  )
})

test('each group offers what resolves it, the primary first', () => {
  const kinds = (/** @type {string} */ g, /** @type {any} */ it) => actionsOf(g, it).map((a) => a.kind)
  assert.deepEqual(kinds('comment', { labels: ['q:human'] }), ['compose', 'close'])
  assert.deepEqual(kinds('comment', { labels: ['q:human'], decideCommand: 'claude x' }), [
    'compose',
    'session',
    'close',
  ])
  assert.deepEqual(kinds('session', { labels: ['q:human'], brief: { command: 'c' } }), [
    'session',
    'compose',
    'requeue',
    'close',
  ])
  assert.deepEqual(kinds('chores', { labels: ['q:human'] }), ['done', 'compose', 'close'])
  assert.deepEqual(kinds('approvals', { labels: ['q:human'] }), ['approve', 'compose', 'close'])
  assert.deepEqual(kinds('stranded', { labels: [] }), ['requeue', 'close'])
  assert.ok(actionsOf('stranded', { labels: [] }).find((a) => a.kind === 'close')?.confirm)
})

test('timeline lanes place marks in the window and leave older ones out', () => {
  const from = T - 24 * 36e5
  const hist = {
    recordingSince: iso(T - 6 * 36e5),
    ticks: [
      { at: iso(T - 36e5), ok: true },
      { at: iso(T - 2 * 36e5), ok: false },
      { at: iso(T - 48 * 36e5), ok: true },
    ],
    workers: [
      { from: iso(T - 3 * 36e5), to: iso(T - 2 * 36e5), key: 'o/r#7', phase: 'task' },
      { from: iso(T - 600e3), to: null },
    ],
    merged: [{ at: iso(T - 12 * 36e5), key: 'o/r#5' }],
    asked: [
      { at: iso(T - 6 * 36e5), key: 'o/r#1' },
      { at: iso(T - 36e5), key: 'o/r#2' },
    ],
    events: [
      { at: iso(T - 36e5), level: 'error', message: 'boom' },
      { at: iso(T - 36e5), level: 'info', message: 'fine' },
    ],
    samples: [
      { at: iso(T - 4 * 36e5), readOk: true },
      { at: iso(T - 3 * 36e5), readOk: false },
      { at: iso(T - 2 * 36e5), readOk: true },
    ],
  }
  const m = timelineModel(hist, from, T)
  assert.deepEqual(m.counts, { merged: 1, workers: 2, asked: 1, errors: 1, failedTicks: 1 })
  assert.equal(m.recordedFrom, 0.75)
  const lane = (/** @type {string} */ id) => /** @type {any} */ (m.lanes.find((l) => l.id === id))
  assert.equal(lane('merged').marks[0].x, 0.5)
  assert.match(lane('merged').marks[0].title, /o\/r#5/)
  assert.equal(lane('github').spans.length, 1)
  assert.ok(lane('workers').spans[1].live)
  assert.equal(lane('merged').sampled, false)
  assert.equal(lane('ticks').sampled, true)
  assert.deepEqual(timelineModel(null, from, T).counts, { merged: 0, workers: 0, asked: 0, errors: 0, failedTicks: 0 })
})

test('axis ticks fall on the hour', () => {
  const t = axisTicks(Date.parse('2026-12-07T00:30:00Z'), Date.parse('2026-12-07T06:30:00Z'), 3)
  assert.equal(t.length, 2)
  assert.ok(t.every((x) => x.x > 0 && x.x < 1))
})

test('backlog age counts open work in the loop, not merged work', () => {
  const c = {
    intake: [{ createdAt: iso(T - 36e5) }],
    waiting: [{ createdAt: iso(T - 3 * 864e5) }],
    task: [],
    running: [],
    human: [{ createdAt: iso(T - 10 * 864e5) }, { createdAt: iso(T - 90 * 864e5) }],
    promote: [{ createdAt: iso(T - 90 * 864e5) }],
  }
  const a = backlogAge(c, T)
  assert.equal(a.total, 4)
  assert.deepEqual(
    a.parts.map((p) => p.n),
    [1, 1, 1, 1],
  )
})

test('merged per day dedupes history and the release queue', () => {
  const days = mergedPerDay(
    { merged: [{ at: iso(T - 36e5), key: 'o/r#1' }] },
    [
      { repo: 'o/r', number: 1, closedAt: iso(T - 36e5) },
      { repo: 'o/r', number: 2, closedAt: iso(T - 36e5) },
    ],
    T,
    7,
  )
  assert.equal(days.length, 7)
  assert.equal(
    days.reduce((a, d) => a + d.n, 0),
    2,
  )
})
