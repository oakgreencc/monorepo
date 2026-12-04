// @ts-check
/** The Traces tab's model: the run list, a trace's head, waterfall rows, sessions and the flame graph. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  askOf,
  familyOf,
  flameModel,
  legendOf,
  runRows,
  runName,
  sessionRows,
  spanAttrs,
  spanDetail,
  spanRows,
  traceFileNote,
  traceHead,
} from '../src/traces-view.mjs'
import { iso, T0 } from './fixtures.mjs'

const SID = '11111111-2222-3333-4444-555555555555'
const span = (
  /** @type {string} */ spanId,
  /** @type {string} */ name,
  /** @type {number} */ start,
  /** @type {number} */ end,
  extra = {},
) => ({
  spanId,
  parentSpanId: null,
  name,
  start: T0 + start,
  end: T0 + end,
  depth: 0,
  status: 'ok',
  statusMessage: null,
  service: 'cambium',
  attrs: {},
  events: [],
  ...extra,
})
const SPANS = [
  span('01', 'cambium.issue', 0, 100_000, { attrs: { 'cambium.graph': 'task' } }),
  span('02', 'cambium.node', 0, 60_000, {
    parentSpanId: '01',
    depth: 1,
    attrs: { 'cambium.node': 'start-worker', 'cambium.edge': 'started', 'cambium.attempt': 1 },
  }),
  span('03', 'claude.session', 10_000, 50_000, {
    parentSpanId: '02',
    depth: 2,
    status: 'error',
    attrs: {
      'claude.session_id': SID,
      'claude.turns': 7,
      'claude.cost_usd': 1.25,
      'claude.result': 'error_max_turns',
      'claude.model': 'opus',
    },
  }),
  span('04', 'claude_code.tool.blocked_on_user', 20_000, 30_000, {
    parentSpanId: '03',
    depth: 3,
    attrs: { decision: 'reject', source: 'user' },
  }),
  span('05', 'claude_code.tool.blocked_on_user', 31_000, 31_010, {
    parentSpanId: '03',
    depth: 3,
    attrs: { decision: 'accept', source: 'config' },
  }),
  span('06', 'cambium.wait', 60_000, 100_000, {
    parentSpanId: '01',
    depth: 1,
    attrs: { 'cambium.node': 'worker-running' },
  }),
  span('07', 'claude.session', 70_000, 80_000, { parentSpanId: '06', depth: 2, attrs: { 'claude.session_id': SID } }),
  span('08', 'http.get', 80_000, 90_000, { events: [{ name: 'retry', at: T0 + 85_000, attrs: { n: 2, why: 'x' } }] }),
]
const SUMMARY = {
  id: 'a'.repeat(32),
  repo: 'oakgreencc/monorepo',
  issue: 12,
  root: 'cambium.issue',
  graph: 'task',
  node: 'worker-running',
  outcome: 'merged',
  start: T0,
  end: T0 + 100_000,
  durationMs: 100_000,
  spans: 8,
  errors: 1,
  costUsd: 1.25,
  services: ['cambium'],
}
const DETAIL = { summary: SUMMARY, spans: SPANS, malformed: 1, files: 2 }

test('runRows: one row per run, or why there are none', () => {
  const m = runRows(
    {
      status: 'ok',
      total: 3,
      traces: [SUMMARY, { ...SUMMARY, repo: null, graph: null, node: null, outcome: 'odd', errors: 0, costUsd: null }],
      malformed: 0,
      files: 1,
    },
    T0 + 60_000,
  )
  assert.equal(m.count, '2 of 3')
  assert.deepEqual(
    [
      m.rows?.[0].name,
      m.rows?.[0].tone,
      m.rows?.[0].outcome,
      m.rows?.[0].ago,
      m.rows?.[0].took,
      m.rows?.[0].failed,
      m.rows?.[0].cost,
    ],
    ['monorepo#12', 'err', { text: 'merged', tone: 'ok' }, '60s ago', '2m', ' · 1 failed', '$1.25'],
  )
  assert.deepEqual(
    [
      m.rows?.[1].name,
      m.rows?.[1].graph,
      m.rows?.[1].services,
      m.rows?.[1].node,
      m.rows?.[1].outcome,
      m.rows?.[1].cost,
    ],
    ['cambium.issue', null, 'cambium', '–', { text: 'odd', tone: '' }, '–'],
  )
  assert.equal(m.note, null)
  assert.deepEqual(runRows({ status: 'missing', message: 'no file' }, T0), { calm: ['No traces yet.', 'no file'] })
  assert.deepEqual(runRows({ status: 'unreadable', message: 'bad' }, T0), {
    calm: ["Can't read the trace file.", 'bad'],
  })
  assert.deepEqual(runRows({ status: 'ok', traces: [], path: '/t.jsonl' }, T0), { calm: null, empty: '/t.jsonl' })
  assert.equal(runName({ repo: null, root: 'x' }), 'x')
})

test('traceHead and traceFileNote', () => {
  const h = traceHead(SUMMARY)
  assert.deepEqual(
    [h.name, h.url, h.node, h.outcome, h.spans, h.failed, h.took, h.cost],
    [
      'monorepo#12',
      'https://github.com/oakgreencc/monorepo/issues/12',
      'worker-running',
      ' · merged',
      '8 spans · 1 failed',
      true,
      '2m',
      '$1.25',
    ],
  )
  assert.equal(h.startedAt, iso(T0))
  assert.equal(
    traceFileNote(DETAIL),
    "Spans 1 line couldn't be parsed and were skipped; read from 2 files (the current one and its rotated backups).",
  )
  assert.equal(traceFileNote({}), null)
})

test('spanDetail, askOf, familyOf and legendOf', () => {
  assert.deepEqual(spanDetail(SPANS[1]), ['start-worker', '→ started', 'attempt 1'])
  assert.deepEqual(spanDetail(SPANS[2]), ['opus', '$1.25'])
  assert.deepEqual(spanDetail(SPANS[3]), ['rejected', 'by user'])
  assert.deepEqual(spanDetail({ name: 'claude.turn', attrs: { 'claude.text': ' a \n b ' } }), ['a b'])
  assert.deepEqual(spanDetail({ name: 'x', attrs: { 'mycelium.source': 'discord', 'mycelium.action': '' } }), [
    'discord',
  ])
  assert.deepEqual(spanDetail(SPANS[7]), [])
  assert.deepEqual(askOf(SPANS[3]), ['err', 'refused'])
  assert.equal(askOf(SPANS[4]), null, 'approved by config with nobody asked')
  assert.deepEqual(askOf({ ...SPANS[4], attrs: { decision: 'accept', source: 'user_temporary' } }), [
    'warn',
    'asked you · 10ms',
  ])
  assert.equal(familyOf('mycelium.intake'), 'mycelium')
  assert.equal(familyOf('http.get'), null)
  assert.deepEqual(legendOf(SPANS), [
    ['f-cambium', 'cambium.*'],
    ['f-claude', 'claude.*'],
    ['', 'other'],
    ['wait', 'waiting'],
    ['err', 'failed'],
  ])
})

test('spanRows: quiet permission checks hide unless shown; each bar sits at its share of the trace', () => {
  const m = spanRows(DETAIL, false)
  assert.equal(m.quiet, '1 permission check')
  assert.deepEqual(m.ticks, ['0', '+25s', '+50s', '+75s', '+2m'])
  assert.equal(m.rows.length, 7)
  const ses = m.rows.find((r) => r.sp.spanId === '03')
  assert.deepEqual(
    [ses?.left, ses?.width, ses?.indent, ses?.bar, ses?.failed, ses?.session, ses?.detail],
    ['10.000%', '40.000%', 28, 'f-claude  err', true, SID, 'opus · $1.25'],
  )
  assert.equal(m.rows.find((r) => r.sp.spanId === '06')?.bar, 'f-cambium wait')
  assert.equal(m.rows.find((r) => r.sp.spanId === '08')?.bar, null)
  assert.equal(spanRows(DETAIL, true).rows.length, 8)
  assert.equal(spanRows({ ...DETAIL, spans: SPANS.slice(0, 2) }, false).quiet, null)
})

test('spanAttrs: service, status, start, id, every attribute and each event', () => {
  const kv = spanAttrs(SPANS[7])
  assert.deepEqual(kv, [
    ['service', 'cambium'],
    ['status', 'ok'],
    ['started', iso(T0 + 80_000)],
    ['span id', '08'],
    ['event · retry', '+5s n=2 why=x'],
  ])
  assert.deepEqual(spanAttrs({ ...SPANS[2], statusMessage: 'boom' })[1], ['status', 'error: boom'])
})

test('sessionRows: one row per session id, oldest first, under the cambium step it ran in', () => {
  const rows = sessionRows(DETAIL)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], {
    sid: SID,
    start: T0 + 10_000,
    failed: true,
    step: 'start-worker',
    at: '+10s',
    atTitle: iso(T0 + 10_000),
    took: '40s',
    turns: '7 turns',
    cost: '$1.25',
    result: 'error_max_turns',
    model: 'opus',
    traced: 'traced 2×',
  })
  assert.deepEqual(sessionRows({ ...DETAIL, spans: SPANS.slice(0, 2) }), [])
})

test('flameModel: crumbs back up, and each frame’s box with its share of the zoomed time', () => {
  const all = flameModel(SPANS, '')
  assert.deepEqual(all.crumbs, [])
  assert.ok(all.boxes.length > 0)
  assert.ok(all.boxes.every((b) => b.cls.startsWith('fr')))
  const deep = all.boxes.find((b) => b.text.startsWith('claude.session'))
  assert.ok(deep, 'the session frame')
  const zoomed = flameModel(SPANS, deep.key)
  assert.deepEqual(
    zoomed.crumbs.map((c) => c.label),
    deep.key.split('/').slice(1),
  )
  assert.equal(zoomed.crumbs.at(-1)?.key, null, 'the zoomed frame is plain text')
  assert.equal(zoomed.boxes[0].key, deep.key.slice(0, deep.key.lastIndexOf('/')), 'its box zooms back out')
  assert.match(zoomed.boxes[0].title, /\nclick to zoom out$/)
  assert.equal(zoomed.boxes[0].width, '100.000%')
})
