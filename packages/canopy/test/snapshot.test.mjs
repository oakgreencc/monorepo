// @ts-check
/** canopy reads cambium's queue view (snapshot.mjs) for the queues and the reading pane, and never GitHub. */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { bannersOf, healthOf, headerOf } from '../src/health-view.mjs'
import { buildState } from '../src/server.mjs'
import { cambiumQueues, readQueuesFile } from '../src/snapshot.mjs'
import { group } from './board.mjs'
import { graphqlAnswer, heartbeat, iso, T0 } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'

/** An issue detail as cambium's queue-view.mjs `detailOf` writes it. @param {string} slug @param {number} number */
const detail = (slug, number) => ({
  repo: slug,
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${slug}/issues/${number}`,
  state: 'OPEN',
  author: 'ann',
  body: `Body ${number}`,
  createdAt: iso(T0 - 3_600_000),
  updatedAt: iso(T0 - 60_000),
  labels: ['q:human'],
  status: { author: 'cambium[bot]', body: 'state', createdAt: iso(T0 - 3_600_000), updatedAt: null, url: 'u#1' },
  comments: [{ author: 'bob', body: 'hi', createdAt: iso(T0 - 120_000), updatedAt: null, url: 'u#2' }],
  earlier: 3,
})

/** The file cambium writes, as cambium's queue-view.mjs builds it: here, the fixture's board for {@link REPO}. */
function queuesFile(writtenAt = T0, slugs = [REPO], extra = {}) {
  return {
    version: 1,
    writtenAt: iso(writtenAt),
    tickSeconds: 30,
    repos: slugs.map((slug) => ({
      slug,
      ok: true,
      error: null,
      fetchedAt: iso(writtenAt),
      ...group(graphqlAnswer(), slug),
      details: [detail(slug, 4)],
      ...extra,
    })),
  }
}

function write(/** @type {unknown} */ body) {
  const path = join(mkdtempSync(join(tmpdir(), 'canopy-queues-')), 'queues.json')
  if (body !== undefined) writeFileSync(path, JSON.stringify(body))
  return path
}

function setup(/** @type {string} */ path, now = T0) {
  const queues = cambiumQueues({ path, now: () => now })
  const state = () =>
    buildState({
      statePath: write(heartbeat({ tick: { n: 1, finishedAt: iso(now) } })),
      repos: [REPO],
      queues,
      now: () => now,
    })
  return { queues, state }
}

test('cambium running: the queues come from its view, with its read time', async () => {
  const { state } = setup(write(queuesFile(T0)), T0 + 20_000)
  const s = await state()
  assert.equal(s.github.source, 'cambium')
  assert.equal(s.github.problem, null)
  assert.equal(s.github.columns.human[0].why, 'budget')
  assert.deepEqual(
    s.github.prs.map((/** @type {any} */ p) => p.number),
    [20, 22],
  )
  assert.deepEqual(
    s.github.stranded.map((/** @type {any} */ x) => [x.number, x.pr.number]),
    [[7, 30]],
  )
  assert.equal(s.github.fetchedAt, iso(T0))
  assert.equal('details' in s.github, false, 'the issue details stay out of /api/state')
  assert.equal(headerOf(s, T0 + 20_000).read, 'queues read by cambium 20s ago')
})

test('file missing: no board, and a banner saying why; nothing read elsewhere', async () => {
  const { state } = setup(write(undefined))
  const s = await state()
  assert.equal(s.github.source, 'cambium')
  assert.match(String(s.github.problem), /no queue view at .*queues\.json: cambium has not written one/)
  assert.equal(s.github.columns.human.length, 0)
  assert.equal(s.github.fetchedAt, null)
  const banners = bannersOf(s, T0)
  assert.deepEqual(
    banners.find((b) => b.queues),
    { tone: 'warn', lead: "cambium's queue view: ", parts: [s.github.problem], queues: true },
  )
  assert.equal(
    banners.filter((b) => /GitHub read failed/.test(String(b.lead))).length,
    0,
    'one banner, not one per repo',
  )
  assert.equal(headerOf(s, T0).read, 'cambium has not read the queues yet')
})

test('file older than three ticks (cambium down): still shown, saying how old', async () => {
  const path = write(queuesFile(T0))
  const fresh = await setup(path, T0 + 90_000).state()
  assert.equal(fresh.github.problem, null, 'three ticks old is still fresh')
  const s = await setup(path, T0 + 91_000).state()
  assert.match(String(s.github.problem), /91s old, past the 3 ticks of 30s allowed/)
  assert.equal(s.github.columns.human[0].why, 'budget', 'the old board is still shown')
  assert.match(headerOf(s, T0 + 91_000).read, /^queues read by cambium \S.* ago$/)
  assert.ok(bannersOf(s, T0 + 91_000).some((b) => b.queues))
})

test('unreadable or another version: says which', async () => {
  const bad = join(mkdtempSync(join(tmpdir(), 'canopy-queues-')), 'queues.json')
  writeFileSync(bad, '{nope')
  const r1 = await readQueuesFile(bad, { now: T0 })
  assert.equal(r1.ok, false)
  assert.match(/** @type {any} */ (r1).reason, /cannot read/)
  const r2 = await readQueuesFile(write({ ...queuesFile(T0), version: 2 }), { now: T0 })
  assert.equal(r2.ok, false)
  assert.match(/** @type {any} */ (r2).reason, /version 2, canopy reads 1/)
})

test('a repo the file does not list has no board, and the problem names it', async () => {
  const queues = cambiumQueues({ path: write(queuesFile(T0, ['a/b'])), now: () => T0 })
  const v = await queues.get(['a/b', REPO])
  assert.equal(v.source, 'cambium')
  assert.match(String(v.problem), /does not list oakgreencc\/monorepo/)
  assert.deepEqual(
    v.repos.map((r) => [r.slug, r.ok]),
    [
      ['a/b', true],
      [REPO, false],
    ],
  )
  assert.deepEqual(
    v.prs.map((p) => [p.repo, p.number]),
    [
      ['a/b', 20],
      ['a/b', 22],
    ],
  )
  const s = { now: iso(T0), heartbeat: { status: 'ok', stale: false, data: null }, github: v }
  assert.equal(bannersOf(s, T0).filter((b) => /GitHub read failed/.test(String(b.lead))).length, 0)
})

test("the reading pane's issue: body and thread from cambium's view, with its read time", async () => {
  const queues = cambiumQueues({ path: write(queuesFile(T0)), now: () => T0 + 10_000 })
  const r = await queues.issue(REPO, 4)
  assert.equal(r.fetchedAt, iso(T0))
  assert.equal(r.error, null)
  assert.equal(r.issue?.body, 'Body 4')
  assert.equal(r.issue?.status?.body, 'state')
  assert.deepEqual(
    r.issue?.comments.map((c) => c.body),
    ['hi'],
  )
  assert.equal(r.issue?.earlier, 3)
  assert.deepEqual(await queues.issue(REPO, 5), { issue: null, fetchedAt: null, error: null }, 'not on the board')
  assert.equal((await queues.issue('x/y', 4)).issue, null, 'not a repo in the view')
})

test("the reading pane's issue: a failed or old read of cambium's says so beside the last copy", async () => {
  const failed = cambiumQueues({
    path: write(queuesFile(T0, [REPO], { ok: false, error: 'graft: 502' })),
    now: () => T0,
  })
  const f = await failed.issue(REPO, 4)
  assert.equal(f.issue?.number, 4)
  assert.match(String(f.error), /cambium's last read of oakgreencc\/monorepo failed: graft: 502/)
  const old = cambiumQueues({ path: write(queuesFile(T0)), now: () => T0 + 120_000 })
  assert.match(String((await old.issue(REPO, 4)).error), /120s old/)
  await assert.rejects(cambiumQueues({ path: write(undefined) }).issue(REPO, 4), /no queue view/)
})

test('healthOf: no queue view at all is a warning, not a GitHub failure per repo', async () => {
  const s = await setup(write(undefined)).state()
  s.heartbeat = { status: 'ok', stale: false, data: { ...heartbeat(), steps: [], workers: [], events: [], repos: [] } }
  assert.deepEqual(healthOf(s), ['warn', 'no queue view from cambium'])
})

test('resolveSettings: --queues, then config paths.queues, then <paths.home>/queues.json', async () => {
  const { resolveSettings } = await import('../src/config.mjs')
  const at = (/** @type {any} */ cfg, flags = {}) =>
    resolveSettings(
      { config: '/c.json', ...flags },
      { env: {}, home: '/h', read: () => JSON.stringify({ cambium: cfg }) },
    ).queuesPath
  assert.equal(at({}), '/h/.oakgreen/cambium/queues.json')
  assert.equal(at({ paths: { home: '~/cam' } }), '/h/cam/queues.json')
  assert.equal(at({ paths: { queues: '~/q.json' } }), '/h/q.json')
  assert.equal(at({ paths: { queues: '~/q.json' } }, { queues: '/x.json' }), '/x.json')
})
