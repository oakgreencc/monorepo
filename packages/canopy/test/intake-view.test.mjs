// @ts-check
/** The Intake tab's model: the badge, the figures, the sources table and recent filings. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  filedText,
  filingRows,
  intakeBadge,
  intakeBlock,
  intakeFigures,
  sourceLabel,
  sourceRows,
  srcTrouble,
} from '../src/intake-view.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

test('intakeBadge and intakeBlock: what the tab says when mycelium is missing, unreadable or fine', () => {
  const s = viewState()
  assert.deepEqual(intakeBadge(s), [2, true, '2 sources configured, asc overdue'])
  assert.equal(intakeBlock(s), null)
  s.intake.running = false
  s.intake.data.sources = s.intake.data.sources.filter((/** @type {any} */ x) => x.name !== 'asc')
  assert.deepEqual(intakeBadge(s), [1, true, '1 source configured; mycelium is not running'])
  const missing = { ...s, intake: { status: 'missing', message: 'no status file' } }
  assert.deepEqual(intakeBadge(missing), ['–', false, 'no status file'])
  assert.deepEqual(intakeBlock(missing), { calm: ['mycelium is not reporting here.', 'no status file'] })
  const bad = { ...s, intake: { status: 'unknown-version', message: 'v9' } }
  assert.deepEqual(intakeBadge(bad), ['–', true, 'v9'])
  assert.deepEqual(intakeBlock(bad), { error: ['mycelium status version mismatch: ', 'v9'] })
  assert.deepEqual(intakeBlock({ ...s, intake: { status: 'unreadable', message: 'x' } }), {
    error: ["Can't read mycelium's status: ", 'x'],
  })
  assert.equal(intakeBlock({ ...s, intake: null })?.calm?.[0], 'No intake view yet.')
})

test('filedText, sourceLabel and srcTrouble', () => {
  assert.equal(filedText({ created: 1, commented: 2 }), '1 opened, 2 comments')
  assert.equal(filedText({ created: 0, commented: 1 }), '1 comment')
  assert.equal(filedText({}), 'nothing new')
  assert.equal(sourceLabel('asc'), 'App Store reviews')
  assert.equal(sourceLabel('zulip'), 'zulip')
  assert.deepEqual(
    ['ok', 'failing', 'overdue', 'stopped'].map((state) => srcTrouble({ state })),
    [false, true, true, false],
  )
})

test('intakeFigures: sources and their trouble, the last day’s filings per source, where it files and whom it answers', () => {
  const m = intakeFigures(viewState(), T0)
  assert.deepEqual(m.sources, {
    n: 2,
    of: 'of 3 configured',
    bad: '1 needs a look',
    up: 'up 5h · pid 555',
    upTitle: `Started ${iso(T0 - 5 * 3_600_000)}`,
  })
  const day = /** @type {any} */ (m.day)
  assert.equal(day.sub, '2 issues opened · 1 comment')
  assert.deepEqual(day.rows, [
    { label: 'Discord', n: 3, width: '100%', title: 'Discord: 2 opened, 1 comment, 1 failed' },
    { label: 'App Store reviews', n: 0, width: null, title: 'App Store reviews: nothing new' },
  ])
  assert.equal(day.failed, '1 filing failed')
  assert.deepEqual(m.into, {
    repos: [
      {
        name: 'oakgreencc/monorepo',
        url: 'https://github.com/oakgreencc/monorepo/issues?q=is%3Aopen+label%3Aq%3Aintake',
      },
    ],
    waiting: '1 issue awaiting triage',
    notify: { channels: 'Discord, zulip', failed: 'nope' },
  })
  const off = viewState()
  off.intake.activity = null
  off.traces = null
  assert.match(String(intakeFigures(off, T0).day.note), /^Tracing is off, so there are no filings to count/)
})

test('sourceRows: each configured source’s state, cadence, last pass, next and filings; the rest with what they need', () => {
  const { rows, off } = sourceRows(viewState(), T0)
  const [discord, asc] = rows
  assert.deepEqual(
    [discord.tone, discord.word, discord.every, discord.reads],
    ['ok', 'polling', '5m', 'channel messages and forum posts'],
  )
  assert.deepEqual(discord.last, {
    at: iso(T0 - 120_000),
    ago: '2m ago',
    ok: true,
    filed: '1 opened, 2 comments',
    skipped: '3 skipped',
    took: ' · took 1s',
  })
  assert.deepEqual(discord.next, { tone: null, text: 'in 3m', at: iso(T0 + 180_000) })
  assert.deepEqual(discord.day, { n: 3, title: '2 opened, 1 comment, 1 failed', failed: ' · 1 failed' })
  assert.deepEqual(asc.day, { n: 0, none: true })
  assert.deepEqual([asc.tone, asc.word, asc.error], ['warn', 'overdue', 'HTTP 401'])
  assert.deepEqual(asc.next, { tone: 'warn', text: 'late by 20m', at: iso(T0 - 20 * 60_000) })
  assert.equal(asc.project, null, 'one project: rows do not name it')
  assert.deepEqual(off, [{ name: 'play', project: null, needs: 'needs PLAY_KEY' }])
  const s = viewState()
  s.intake.activity = null
  assert.deepEqual(sourceRows(s, T0).rows[0].day, { n: null })
})

test('filingRows: recent filings, an issue with no repo in the one repo filed into', () => {
  const m = filingRows(viewState(), T0)
  assert.deepEqual(m.rows?.[0], {
    at: iso(T0 - 20 * 60_000),
    ago: '20m ago',
    source: 'Discord',
    tone: 'ok',
    word: 'opened',
    issue: { url: 'https://github.com/oakgreencc/monorepo/issues/40', text: '#40' },
    traceId: 'b'.repeat(32),
    externalId: 'disc-1',
  })
  assert.deepEqual(
    [m.rows?.[1].tone, m.rows?.[1].word, m.rows?.[1].issue, m.rows?.[1].externalId],
    ['err', 'failed', null, '–'],
  )
  const s = viewState()
  s.intake.activity.recent = []
  assert.deepEqual(filingRows(s, T0), { note: 'mycelium has filed nothing in the traces canopy holds.', empty: true })
  s.intake.activity = null
  s.traces = { status: 'unreadable', message: 'bad file' }
  assert.deepEqual(filingRows(s, T0), { note: 'bad file' })
})
