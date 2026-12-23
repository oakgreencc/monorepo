// @ts-check
/** The census: one count of the loop, one verdict. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as mod from '../src/census.mjs'
import { census, DEFS } from '../src/census.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

/** A healthy state: no failed step, no failing read, no recent error. @param {(s: any) => void} [edit] */
const calm = (edit) => {
  const s = viewState()
  const d = s.heartbeat.data
  d.steps = d.steps.filter((/** @type {any} */ x) => x.ok)
  d.repos = d.repos.filter((/** @type {any} */ r) => r.ok)
  d.events = d.events.filter((/** @type {any} */ e) => e.level !== 'error')
  s.cost = { days: [{ total: 1 }, { total: 2.5 }], flagUsd: 10 }
  if (edit) edit(s)
  return s
}

test('census: one definition of each figure', () => {
  const c = census(calm(), T0)
  assert.deepEqual(c.needsYou, { n: 4, oldestAt: iso(T0 - 9 * 3_600_000) }, 'q:human + stranded + over budget')
  assert.deepEqual(c.working, { n: 1, cap: 2 }, 'live workers against the task cap')
  assert.deepEqual(c.ready, { n: 3 }, 'intake + task, not waiting or running')
  assert.deepEqual(c.parked, { n: 1 })
  assert.deepEqual(c.review, { n: 3 })
  assert.deepEqual(c.release, { n: 1, oldestAt: iso(T0 - 7 * 60_000) })
  assert.deepEqual(c.ci, { passing: 0, failing: 1, unknown: 1, total: 2 })
  assert.deepEqual(c.github, { ok: true, failing: [], lastErrorAt: null, lastError: null })
  assert.deepEqual(c.tracing, { on: false, lastSpanAt: null })
  assert.deepEqual(c.spend, { today: 2.5, week: 3.5 })
  assert.equal(c.verdict.tone, 'working')
  assert.match(c.verdict.text, /^Working — 1 worker, 3 ready$/)
})

test('census verdict: down, warn, working, waiting, idle', () => {
  assert.equal(
    census(
      calm((s) => (s.heartbeat = { status: 'missing', data: null, message: 'x' })),
      T0,
    ).verdict.tone,
    'down',
  )
  assert.equal(
    census(
      calm((s) => (s.heartbeat.stale = true)),
      T0,
    ).verdict.tone,
    'down',
  )
  const failed = census(viewState(), T0).verdict
  assert.equal(failed.tone, 'warn')
  assert.match(failed.text, /reconcile failed/)
  const read = census(
    calm((s) => (s.github.repos = [{ slug: 'o/a', ok: false, error: 'GraphQL: 502' }])),
    T0,
  )
  assert.equal(read.verdict.tone, 'warn')
  assert.deepEqual(read.github.failing, ['o/a'])
  assert.equal(read.github.lastError, 'o/a: GraphQL: 502')
  const cambiumRead = census(
    calm((s) => s.heartbeat.data.repos.push({ slug: 'o/b', ok: false, error: 'boom', pausedUntil: null, watch: [] })),
    T0,
  )
  assert.deepEqual(cambiumRead.github.failing, ['o/b'])
  const paused = census(
    calm((s) => s.heartbeat.data.repos.push({ slug: 'o/c', ok: false, error: 'x', pausedUntil: iso(T0), watch: [] })),
    T0,
  )
  assert.equal(paused.github.ok, true, 'a paused read is not a failure')
  const recent = calm((s) =>
    s.heartbeat.data.events.push({ at: iso(T0 - 60_000), level: 'error', msg: 'GraphQL timeout' }),
  )
  assert.equal(census(recent, T0).verdict.tone, 'warn')
  assert.equal(census(recent, T0).github.lastError, 'GraphQL timeout')
  assert.equal(census(recent, T0 + 16 * 60_000).verdict.tone, 'working', 'past 15 minutes it is history')

  const waiting = calm((s) => {
    for (const k of ['intake', 'task']) s.github.columns[k] = []
    s.heartbeat.data.workers = []
  })
  const v = census(waiting, T0).verdict
  assert.deepEqual(v, {
    tone: 'waiting',
    text: 'Idle — the loop is waiting on you',
    detail: 'Nothing is ready to work; 4 items need an answer before cambium can continue.',
  })
  const idle = calm((s) => {
    for (const k of ['intake', 'task', 'human']) s.github.columns[k] = []
    s.github.stranded = []
    s.github.flagged = []
    s.heartbeat.data.workers = []
  })
  assert.equal(census(idle, T0).verdict.tone, 'idle')
  assert.equal(
    census(
      calm((s) => (s.heartbeat.data.mode = 'paused')),
      T0,
    ).verdict.tone,
    'warn',
  )
})

test('census verdict: held while the host has no room for another worker', () => {
  const why = 'free disk 0.12 GB is below the limit of 10 GB (starts.minFreeDiskGb)'
  const v = census(
    calm((s) => (s.heartbeat.data.startsHeld = [why])),
    T0,
  ).verdict
  assert.equal(v.tone, 'warn')
  assert.match(v.text, /^Held/)
  assert.ok(v.detail.includes(why))
})

test('census tracing: on while a cambium span landed in the last 24 hours', () => {
  const s = calm((x) => (x.traces.lastCambiumAt = T0 - 3_600_000))
  assert.deepEqual(census(s, T0).tracing, { on: true, lastSpanAt: iso(T0 - 3_600_000) })
  assert.equal(census(s, T0 + 24 * 3_600_000).tracing.on, false)
})

test('census: DEFS defines every figure; the module runs inlined, with nothing around it', () => {
  const c = census(calm(), T0)
  assert.deepEqual(Object.keys(DEFS).sort(), Object.keys(c).sort())
  for (const v of Object.values(DEFS)) assert.ok(typeof v === 'string' && v.length > 20)
  // As page.mjs inlines it: each function's source plus the constants as JSON, in a scope of their own.
  const src = Object.entries(mod)
    .map(([k, v]) => (typeof v === 'function' ? String(v) : `const ${k} = ${JSON.stringify(v)}`))
    .join('\n')
  const inlined = new Function(`${src}\nreturn census`)()
  assert.deepEqual(inlined(calm(), T0), c)
})
