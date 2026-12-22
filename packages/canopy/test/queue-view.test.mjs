// @ts-check
/** The Queue tab's model: work in hand, agent PRs, the figures and cost. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  activeWork,
  costChipOf,
  costFigure,
  inFlight,
  isMulti,
  liveIn,
  mergeStateOf,
  needsYou,
  oldestOpened,
  progressOf,
  prTally,
  queueFigures,
  stages,
  tallyOf,
  waitOf,
  wallClock,
} from '../src/queue-view.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

test('needsYou and inFlight count the inbox and the loop', () => {
  const gh = viewState().github
  assert.equal(needsYou(gh), 4)
  assert.equal(inFlight(gh), 7)
  assert.equal(needsYou({ columns: { human: [] } }), 0, 'no stranded or flagged lists is none')
  assert.equal(isMulti(gh), false)
  assert.equal(isMulti({ repos: [{ slug: 'a/b' }, { slug: 'c/d' }] }), true)
})

test('activeWork: triage apart from task workers; a worker GitHub does not show running is an orphan', () => {
  const s = viewState()
  const a = activeWork(s)
  assert.deepEqual(
    a.triage.map((i) => [i.number, !!i.orphan]),
    [
      [13, false],
      [99, true],
    ],
    'q:intake running, then the dispatch worker with no running label',
  )
  assert.deepEqual(
    a.running.map((i) => i.number),
    [12],
  )
  assert.equal(a.triage[1].title, 'not labelled running on GitHub')
  assert.deepEqual(a.caps, { task: 2, dispatch: 1 })
  assert.equal(liveIn(a.running, a.workers, 'task'), 1)
  assert.equal(liveIn(a.triage, a.workers, 'dispatch'), 0, 'the dispatch worker is dead')
  s.heartbeat.data = null
  assert.deepEqual(activeWork(s).caps, {})
})

test('wallClock: elapsed grows by the heartbeat age while the worker lives; warn past 80%, err at the cap', () => {
  assert.deepEqual(wallClock({ alive: true, elapsedMs: 40_000, wallClockMs: 100_000 }, 10_000), {
    elapsed: 50_000,
    frac: 0.5,
    pct: 50,
    tone: '',
  })
  assert.equal(wallClock({ alive: true, elapsedMs: 81_000, wallClockMs: 100_000 }, 0).tone, 'warn')
  assert.deepEqual(wallClock({ alive: false, elapsedMs: 200_000, wallClockMs: 100_000 }, 10_000), {
    elapsed: 200_000,
    frac: 1,
    pct: 100,
    tone: 'err',
  })
  assert.equal(wallClock({ alive: true, elapsedMs: 5 }, 0).frac, 0, 'no cap, no fraction')
})

test('stages and tallyOf: where each agent PR is on its way in, and its checks in words', () => {
  const [queued, failing, draft] = viewState().github.prs
  assert.deepEqual(stages(queued), [
    ['checks', 'done'],
    ['queue #2', 'now'],
    ['merged', 'todo'],
  ])
  assert.deepEqual(stages(failing), [
    ['checks', 'fail'],
    ['queue', 'fail'],
    ['merged', 'todo'],
  ])
  assert.deepEqual(stages(draft).slice(0, 2), [
    ['checks', 'todo'],
    ['queue', 'todo'],
  ])
  assert.deepEqual(stages({ ...draft, draft: false })[0], ['checks', 'now'], 'a ready PR waits on checks')
  const conflicting = { ...queued, inMergeQueue: false, queue: null, mergeState: 'DIRTY' }
  for (const autoMerge of [false, true]) {
    assert.deepEqual(
      stages({ ...conflicting, autoMerge }),
      [
        ['checks', 'done'],
        ['queue', 'fail'],
        ['merged', 'todo'],
      ],
      `conflicts fail the queue stage though checks pass (auto-merge ${autoMerge ? 'armed' : 'off'})`,
    )
  }
  assert.deepEqual(
    stages({ ...conflicting, mergeState: 'CLEAN', autoMerge: true })[1],
    ['queue', 'todo'],
    'arming auto-merge does not move a PR along',
  )
  assert.deepEqual(tallyOf(queued), [['ok', '3 of 3 checks pass']])
  assert.deepEqual(tallyOf(failing), [
    [null, '1 of 3 checks pass'],
    ['muted', '1 running'],
    ['err', '1 failing'],
  ])
  assert.deepEqual(tallyOf(draft), [['faint', 'no checks reported']])
  assert.deepEqual(tallyOf({ checks: 'PENDING', tally: { passed: 0, failed: 0, pending: 2 } }), [
    ['muted', '2 checks running'],
  ])
  assert.deepEqual(tallyOf({ checks: 'ERROR', tally: null }), [['err', 'checks errored']])
  assert.deepEqual(viewState().github.prs.map(mergeStateOf), [
    null,
    ['err', 'merge conflicts'],
    ['warn', 'behind base'],
  ])
  assert.deepEqual(prTally(viewState().github.prs), { green: 1, red: 1 })
})

test('waitOf: a deferred issue says when it is due; a blocked one lists its blockers; long reasons are cut', () => {
  const deferred = waitOf(viewState().github.columns.waiting[0], T0)
  assert.deepEqual(
    [deferred.kind, deferred.blocked, deferred.when, deferred.reason],
    ['deferred', false, 'due in 2h', 'later'],
  )
  const long = 'x'.repeat(250)
  const blocked = waitOf({ wait: { kind: 'blocked', reason: long, until: null, blockers: [{ number: 1 }] } }, T0)
  assert.deepEqual([blocked.blocked, blocked.when, blocked.blockers.length], [true, null, 1])
  assert.equal(blocked.reason, `${'x'.repeat(200)}…`)
  assert.equal(blocked.reasonFull, long)
  assert.deepEqual(waitOf({}, T0).kind, 'deferred', 'no wait says deferred')
})

test('waitOf: a deferred issue waiting on a run names the workflow, branch and commit', () => {
  const on = { workflow: 'cd.yml', branch: 'develop', sha: 'd274baa7c0ffee' }
  const w = waitOf({ wait: { kind: 'deferred', reason: 'cd', until: null, blockers: [], on } }, T0)
  assert.equal(w.on, 'cd.yml on develop @ d274baa7c')
  assert.equal(waitOf({ wait: { kind: 'deferred', reason: 'x', until: null, blockers: [] } }, T0).on, null)
})

test('queueFigures: every issue in the loop by stage, and the last day by node', () => {
  const s = viewState()
  const m = queueFigures(s, activeWork(s), 1, T0)
  assert.deepEqual(
    m.cells.map((c) => [c.k, c.n, c.sub]),
    [
      ['intake', 1, 'oldest 40h'],
      ['waiting', 1, 'oldest 41h'],
      ['task', 2, 'oldest 5h'],
      ['running', 3, '1 of 2 slots'],
      ['human', 2, 'oldest 4h'],
      ['promote', 1, 'oldest 7h'],
    ],
  )
  assert.equal(m.cells[0].title, `Oldest issue here was opened ${iso(T0 - 40 * 3_600_000)}`)
  assert.deepEqual([m.total, m.totalText], [10, '10 issues'])
  assert.deepEqual(m.parts[0], { label: 'Intake', n: 1, c: 'var(--flow-1)' })
  const day = /** @type {any} */ (m.day)
  assert.equal(day.sub, '7 issues active · where each ended up')
  assert.deepEqual(
    day.rows.map((/** @type {any} */ r) => [r.node, r.n, r.width]),
    [
      ['worker-running', 2, '100%'],
      ['to-human', 1, '50%'],
      [null, 1, '50%'],
      ['a', 1, '50%'],
      ['b', 1, '50%'],
    ],
    'the top five',
  )
  assert.equal(day.rows[2].title, 'no cambium step: 1 of 7')
  assert.deepEqual([day.rest, day.cost, day.errored], [1, '$4.25', '1 run with a failed span'])
  s.traces = null
  assert.deepEqual(queueFigures(s, activeWork(s), 1, T0).day, {
    note: 'Tracing is off, so there is no throughput to show.',
  })
  s.traces = { status: 'missing', message: 'no trace file' }
  assert.deepEqual(queueFigures(s, activeWork(s), 1, T0).day, { note: 'no trace file' })
  assert.equal(oldestOpened([{ createdAt: null }, { createdAt: iso(T0) }]), T0)
})

test('costFigure and costChipOf: spend per day by phase; an issue’s spend with its phases', () => {
  const m = /** @type {any} */ (costFigure(viewState().cost, 10))
  assert.equal(m.sub, 'last 2 days by phase · $22')
  assert.equal(m.days[1].title, '2026-11-16: $17 (task $15, rescue $2.00)')
  assert.deepEqual(m.days[1].segs, [
    { c: 'var(--warn)', px: 3 },
    { c: 'var(--flow-3)', px: 27 },
  ])
  assert.equal(m.days[0].total, '$5.00')
  assert.equal(m.label, 'Cost per day: 2026-11-15 $5.00, 2026-11-16 $17')
  assert.equal(
    costFigure({ days: [{ day: '2026-11-16', triage: 0, task: 0, rescue: 0, total: 0 }] }, null).days?.[0].total,
    null,
  )
  assert.deepEqual(costChipOf({ usd: 14, task: 14, flagged: true }), {
    text: '$14',
    title: 'Spent on this issue so far: task $14. Task spend is over the threshold with no merged PR.',
    flagged: true,
  })
  assert.equal(costChipOf({ usd: 0 }), null)
})

test('progressOf: a work card’s trail, failed spans, run cost and last activity', () => {
  assert.equal(progressOf(undefined, T0), null)
  const p = progressOf(
    { graph: 'task', trail: ['start-worker', 'worker-running'], errors: 2, costUsd: 1.25, end: T0 - 60_000 },
    T0,
  )
  assert.deepEqual(p, {
    trail: ['start-worker', 'worker-running'],
    trailTitle: 'task graph: start-worker › worker-running',
    errors: '2 failed spans',
    cost: '$1.25',
    active: 'active 60s ago',
    activeTitle: iso(T0 - 60_000),
  })
  assert.equal(progressOf({ trail: [], end: T0 }, T0)?.trail, null)
})
