// @ts-check
/** canopy's own timeline: what it records from each state, how it dedupes, keeps 7 days, and persists. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { census } from '../src/census.mjs'
import { historyStore, KEEP_MS, SAMPLE_EVERY_MS } from '../src/history.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

const MIN = 60_000
const tmp = () => join(mkdtempSync(join(tmpdir(), 'canopy-history-')), 'canopy', 'history.jsonl')

/** A state with its census, as buildState makes it. @param {number} t @param {(s: any) => void} [edit] */
const stateAt = (t, edit) => {
  const s = viewState()
  s.heartbeat.data.workers[0].startedAt = iso(T0 - 50 * MIN)
  if (edit) edit(s)
  return { ...s, census: census(s, t) }
}

test('history: samples on change or every 5 minutes; ticks, events, asks, merges and workers deduped', async () => {
  let t = T0
  const h = historyStore({ path: tmp(), now: () => t })
  h.record(stateAt(t))
  t += 15_000
  h.record(stateAt(t))
  let q = h.query(24)
  assert.equal(q.samples.length, 1, 'nothing changed: no new sample')
  assert.deepEqual(q.samples[0], {
    at: iso(T0),
    needsYou: 4,
    working: 1,
    ready: 3,
    parked: 1,
    release: 1,
    readOk: false,
  })
  assert.equal(q.recordingSince, iso(T0))
  assert.deepEqual(q.ticks, [{ at: iso(T0 - 2000), n: 42, ok: false, ms: 812 }], 'one per tick')
  assert.deepEqual(q.events, [{ at: iso(T0 - 2 * MIN), level: 'error', message: 'bad' }], 'warn and error only')
  assert.deepEqual(q.asked.map((a) => a.key).sort(), [
    'oakgreencc/monorepo#3',
    'oakgreencc/monorepo#4',
    'oakgreencc/monorepo#8',
    'oakgreencc/monorepo#9',
  ])
  assert.deepEqual(q.merged, [], 'in promote at start with no closedAt: merge time unknown, not drawn')
  assert.deepEqual(q.workers, [{ key: 'oakgreencc/monorepo#12', phase: 'task', from: iso(T0 - 50 * MIN), to: null }])

  t += SAMPLE_EVERY_MS
  h.record(stateAt(t))
  t += 15_000
  h.record(
    stateAt(t, (s) => {
      s.github.columns.intake = []
      s.heartbeat.data.workers = []
      s.heartbeat.data.tick = { ...s.heartbeat.data.tick, n: 43, finishedAt: iso(t) }
      s.heartbeat.data.steps = [{ name: 'read', ok: true }]
    }),
  )
  q = h.query(24)
  assert.equal(q.samples.length, 3, 'one for the 5 minutes, one for the change')
  assert.equal(q.samples[2].ready, 2)
  assert.equal(q.ticks.length, 2)
  assert.equal(q.ticks[1].ok, true)
  assert.equal(q.workers[0].to, iso(t), 'a worker gone from the heartbeat is closed')
  assert.equal(q.asked.length, 4, 'an item already asked is not asked again')

  h.event({ at: iso(t), level: 'action', message: 'answered o/r#1', repo: 'o/r', issue: 1 })
  assert.equal(h.query(1).events.at(-1)?.level, 'action')
  t += 2 * 3_600_000
  assert.equal(h.query(1).samples.length, 0, 'hours narrows the window')
  assert.equal(h.query(3).samples.length, 3)
  assert.equal(h.query(10_000).since, iso(t - 168 * 3_600_000), 'at most a week')
})

test('history: persisted as JSON lines, read back on start, compacted to 7 days', async () => {
  const path = tmp()
  let t = T0
  const a = historyStore({ path, now: () => t })
  a.record(stateAt(t))
  await a.flush()
  t += 60_000
  a.event({ at: iso(t), level: 'action', message: 'requeued o/r#2' })
  await a.flush()
  const lines = readFileSync(path, 'utf8').trim().split('\n')
  assert.ok(lines.length > 5)
  assert.ok(lines.every((l) => JSON.parse(l).k))

  const b = historyStore({ path, now: () => t })
  await b.load()
  const q = b.query(24)
  assert.equal(q.samples.length, 1)
  assert.equal(q.events.length, 2)
  assert.equal(q.recordingSince, iso(T0))
  assert.equal(q.workers[0].to, null)

  // A week and a bit later the old records are gone, from memory and from the file.
  t = T0 + KEEP_MS + 3_600_000
  const c = historyStore({ path, now: () => t })
  await c.load()
  assert.equal(c.query(168).samples.length, 0)
  c.record(stateAt(t, (s) => (s.heartbeat.data.workers = [])))
  await c.flush()
  const kept = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.ok(
    kept.every((r) => (r.at ?? r.to ?? r.from) >= iso(t - KEEP_MS)),
    'compacted',
  )
  assert.ok(kept.some((r) => r.k === 'sample' && r.at === iso(t)))
})

test('history: a missing file is an empty history; bad lines are skipped', async () => {
  const path = tmp()
  const h = historyStore({ path, now: () => T0 })
  await h.load()
  assert.equal(h.query(24).recordingSince, null)
  const dir = join(path, '..')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path, `not json\n${JSON.stringify({ k: 'event', at: iso(T0), level: 'warn', message: 'm' })}\n{}\n`)
  const g = historyStore({ path, now: () => T0 })
  await g.load()
  assert.equal(g.query(24).events.length, 1)
})

test('history merges: closedAt when the read has it, else when canopy saw it arrive; never updatedAt', async () => {
  let t = T0
  const h = historyStore({ path: tmp(), now: () => t })
  const R = 'oakgreencc/monorepo'
  /** @param {number} number @param {Record<string, unknown>} [extra] */
  const item = (number, extra = {}) => ({
    repo: R,
    number,
    title: `Issue ${number}`,
    labels: ['q:promote'],
    updatedAt: iso(t),
    ...extra,
  })
  h.record(stateAt(t, (s) => (s.github.columns.promote = [item(7), item(8, { closedAt: iso(T0 - 3 * 3_600_000) })])))
  assert.deepEqual(h.query(24).merged, [
    { at: iso(T0 - 3 * 3_600_000), key: `${R}#8`, repo: R, number: 8, title: 'Issue 8' },
  ])
  t += 15_000
  h.record(stateAt(t, (s) => (s.github.columns.promote = [item(7), item(8), item(9)])))
  const m = h.query(24).merged
  assert.equal(m.length, 2, '#7 stays unknown; #9 arrived while canopy watched')
  assert.deepEqual(m[1], { at: iso(t), key: `${R}#9`, repo: R, number: 9, title: 'Issue 9' })
})
