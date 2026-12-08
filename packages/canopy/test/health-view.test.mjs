// @ts-check
/** The Health tab's model and the chrome around every tab: header, banners, badges. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bannersOf,
  eventRows,
  headerOf,
  healthOf,
  repoRows,
  summaryOf,
  tabsOf,
  workerRows,
} from '../src/health-view.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

/** @param {(s: any) => void} edit */
const withState = (edit) => {
  const s = viewState()
  edit(s)
  return s
}

test('healthOf: the worst of heartbeat, failed step, killed worker, red workflow, then stale, mode, paused', () => {
  const s = viewState()
  assert.deepEqual(healthOf(s), ['err', 'reconcile failed in the last tick'])
  const d = s.heartbeat.data
  d.steps = d.steps.filter((/** @type {any} */ st) => st.ok)
  assert.deepEqual(healthOf(s), ['err', 'a worker was killed'])
  d.workers = []
  assert.deepEqual(healthOf(s), ['err', 'ci red'])
  d.repos[0].watch = []
  s.heartbeat.stale = true
  assert.deepEqual(healthOf(s), ['warn', 'no recent tick'])
  s.heartbeat.stale = false
  d.mode = 'draining'
  assert.deepEqual(healthOf(s), ['warn', 'cambium is draining'])
  d.mode = 'running'
  assert.deepEqual(healthOf(s), ['warn', 'reads paused for oakgreencc/other'])
  d.repos = d.repos.filter((/** @type {any} */ r) => !r.pausedUntil)
  assert.deepEqual(healthOf(s), ['warn', 'GitHub read failed for o/third'], 'a read cambium could not make')
  d.repos = []
  s.github.repos = [{ slug: 'o/gql', ok: false, error: 'GraphQL 502', fetchedAt: null }]
  assert.deepEqual(
    healthOf(s),
    ['warn', 'GitHub read failed for o/gql'],
    'a repo cambium could not read, in its queue view',
  )
  s.github.repos = []
  assert.deepEqual(healthOf(s), ['warn', '1 error in the last 15 min: bad'])
  d.events = d.events.map((/** @type {any} */ e) => ({ ...e, at: iso(T0 - 16 * 60_000) }))
  assert.deepEqual(healthOf(s), ['ok', 'healthy'], 'an older error is history')
  assert.deepEqual(healthOf(withState((x) => (x.heartbeat = { status: 'missing', data: null }))), [
    'err',
    'no readable heartbeat',
  ])
})

test('headerOf: mode, host, the last and next tick, and who read the queues', () => {
  const m = headerOf(viewState(), T0)
  assert.deepEqual(m.cambium, {
    mode: 'running',
    tone: 'ok',
    host: 'mac · pid 81234',
    tick: 'tick 42 · 2s ago · took 812ms',
    stale: false,
    next: 'next in 30s',
  })
  assert.equal(m.read, 'queues read by cambium 3s ago')
  assert.match(
    String(m.readTitle),
    /^Queues and issues from cambium's queue view, written every tick \(read .*\)\. canopy reads nothing from GitHub itself\.$/,
  )
  assert.doesNotMatch(String(m.readTitle), /re-read from GitHub/)
  const none = headerOf(
    withState((s) => Object.assign(s.github, { fetchedAt: null })),
    T0,
  )
  assert.equal(none.read, 'cambium has not read the queues yet')
  assert.equal(
    headerOf(
      withState((s) => (s.heartbeat.stale = true)),
      T0,
    ).cambium?.next,
    null,
    'no next tick once stale',
  )
  assert.equal(
    headerOf(
      withState((s) => (s.heartbeat.data = null)),
      T0,
    ).cambium,
    null,
  )
})

test('a repo backing off after server errors: a calm banner and a paused row with its end time, budget kept', () => {
  const s = viewState()
  const other = s.heartbeat.data.repos[1]
  Object.assign(other, {
    error: 'GitHub server errors (2 in a row); reads paused until ' + other.pausedUntil,
    pausedFor: 'errors',
    rateLimit: { remaining: 4000, cost: 3, resetAt: null },
  })
  const b = bannersOf(s, T0).find((x) => x.lead === 'Reads paused for oakgreencc/other: ')
  assert.equal(b?.tone, '')
  assert.match(
    String(b?.parts[0]),
    /^GitHub keeps answering with server errors, so cambium backs off and reads again in 12m \(\d\d:\d\d\)\.$/,
  )
  const row = repoRows(s.heartbeat.data, T0)[1]
  assert.equal(row.read.word, 'paused')
  assert.match(row.read.title, /server errors \(2 in a row\); reads paused until/)
  assert.equal(row.budget.text, '4,000 left')
})

test('bannersOf: a paused read is calm, a failed one warns, a red workflow links its run and watch issue', () => {
  const b = bannersOf(viewState(), T0)
  assert.deepEqual(
    b.map((x) => [x.tone, x.lead]),
    [
      ['err', 'ci is red on main in oakgreencc/monorepo: '],
      ['', 'Reads paused for oakgreencc/other: '],
      ['warn', 'cambium could not read o/third: '],
      ['', null],
    ],
  )
  assert.match(
    String(b[1].parts[0]),
    /^the GraphQL budget is spent, so cambium waits for it to reset in 12m \(\d\d:\d\d\)\. Nothing is failing\.$/,
  )
  assert.deepEqual(b[0].parts, [
    { url: 'https://github.com/x/runs/1', text: 'the newest run' },
    ' concluded failure',
    ' · ',
    { url: 'https://github.com/oakgreencc/monorepo/issues/77', text: 'watch issue #77' },
  ])
  assert.deepEqual(b[2].parts, ['no reason given'])
  assert.deepEqual(b[3].parts, ['a note'])
})

test("bannersOf: the heartbeat, cambium's queue view and a failed GitHub read", () => {
  const s = withState((x) => {
    x.heartbeat = { status: 'unknown-version', message: 'v9', data: null }
    x.github.problem = 'no queue view'
    x.github.repos = [
      { slug: 'a/b', ok: false, error: 'rate limited', fetchedAt: iso(T0 - 5 * 60_000) },
      { slug: 'c/d', ok: false, error: 'boom' },
    ]
    x.notes = []
  })
  assert.deepEqual(bannersOf(s, T0), [
    { tone: 'err', lead: 'Heartbeat version mismatch: ', parts: ['v9'] },
    { tone: 'warn', lead: "cambium's queue view: ", parts: ['no queue view'], queues: true },
    {
      tone: 'err',
      lead: 'GitHub read failed for a/b: ',
      parts: ['rate limited', '. Showing what it returned 5m ago.'],
    },
  ])
  const noProblem = withState((x) => {
    x.github.repos = [{ slug: 'c/d', ok: false, error: 'boom', fetchedAt: null }]
    x.notes = []
  })
  assert.deepEqual(
    bannersOf(noProblem, T0).find((b) => /c\/d/.test(String(b.lead))),
    { tone: 'err', lead: 'GitHub read failed for c/d: ', parts: ['boom', ". Its issues and PRs aren't shown."] },
  )
  const stale = withState((x) => Object.assign(x.heartbeat, { stale: true, message: 'last tick 5m ago' }))
  assert.deepEqual(bannersOf(stale, T0)[0], {
    tone: 'warn',
    lead: 'cambium may have stopped: ',
    parts: ['last tick 5m ago'],
  })
})

test('summaryOf: each step, failed steps’ errors, and the counts with the task slots in use', () => {
  const m = summaryOf(viewState().heartbeat.data)
  assert.deepEqual(m.steps, [
    { name: 'read', tone: 'ok', title: '', took: '640ms' },
    { name: 'reconcile', tone: 'err', title: 'timed out', took: '20s' },
  ])
  assert.deepEqual(m.errors, ['reconcile: timed out'])
  assert.deepEqual(m.stats.at(-1), { label: 'workers', v: 2, extra: '(1 of 2 task slots in use, dispatch cap 1)' })
  assert.deepEqual(m.stats[0], { label: 'intake', v: 1, extra: null })
})

test('repoRows: each repo’s read, GraphQL budget and watched workflows', () => {
  const [mono, paused, failed] = repoRows(viewState().heartbeat.data, T0)
  assert.deepEqual(mono.read, { tone: 'ok', word: 'read', title: null })
  assert.equal(mono.budget.text, '4,321 left')
  assert.match(String(mono.budget.reset), /^ · resets in 20m/)
  assert.equal(mono.budget.title, 'Each read costs 3')
  assert.deepEqual(mono.watch[0], {
    tone: 'err',
    word: 'red',
    title: 'newest run: failure',
    name: 'ci @ main',
    url: 'https://github.com/x/runs/1',
    issue: { url: 'https://github.com/oakgreencc/monorepo/issues/77', text: '#77' },
    checked: ' · checked 60s ago',
    error: null,
  })
  assert.deepEqual(
    [mono.watch[1].tone, mono.watch[1].word, mono.watch[1].title, mono.watch[1].error],
    ['', 'unknown', 'no completed run read yet', 'not found'],
    'an unknown state reads as unknown',
  )
  assert.deepEqual(paused.read, { tone: 'warn', word: 'paused', title: 'GraphQL budget spent' })
  assert.match(paused.budget.text, /^spent · resets in 12m/)
  assert.deepEqual(failed.read, { tone: 'err', word: 'read failed', title: '' })
  assert.deepEqual(failed.budget, { text: 'not reported', reset: null, title: null, faint: true })
})

test('workerRows and eventRows: wall clock against the cap, logs under ~, newest event first', () => {
  const [live, dead] = workerRows(viewState().heartbeat.data, 2000)
  assert.equal(live.pct, 83)
  assert.equal(live.tone, 'warn', 'past 80% of the wall clock')
  assert.equal(live.elapsed, '50m')
  assert.deepEqual(live.logs, [{ path: '/Users/someone/logs/a2.out.log', short: '~/logs/a2.out.log' }])
  assert.equal(live.url, 'https://github.com/oakgreencc/monorepo/issues/12')
  assert.deepEqual([dead.pct, dead.tone, dead.killed, dead.branch, dead.alive], [100, 'err', 'wall clock', '–', false])
  const ev = eventRows(viewState().heartbeat.data)
  assert.deepEqual(
    ev.map((e) => [e.tone, e.where, e.msg]),
    [
      ['faint', 'monorepo#12 ', 'started task worker'],
      ['err', null, 'bad'],
    ],
  )
})

test('tabsOf: every badge from one payload', () => {
  const m = tabsOf(viewState())
  assert.equal(m.human, 4, 'two q:human, one stranded, one over budget')
  assert.equal(m.queued, 7, 'intake, task, running and promote, and one parked')
  assert.deepEqual(m.health, ['err', 'reconcile failed in the last tick'])
  assert.deepEqual(m.traces, { n: 3, attn: true, why: '3 runs traced, 1 with a failed span' })
  assert.deepEqual(m.live, { n: 1, why: '1 worker running now' })
  assert.deepEqual(m.intake, { n: 2, attn: true, why: '2 sources configured, asc overdue' })
  const off = tabsOf(
    withState((s) => Object.assign(s, { traces: null, intake: null, heartbeat: { status: 'missing', data: null } })),
  )
  assert.deepEqual(off.traces, { n: '–', attn: false, why: 'tracing is off' })
  assert.deepEqual(off.live, { n: '–', why: 'no heartbeat' })
})
