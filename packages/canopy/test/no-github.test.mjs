// @ts-check
/**
 * canopy makes no GitHub reads of its own (#241): the server main() builds, with every tab's reads and the Inbox
 * reading pane, runs against a `graft` stub that records any call and fails `graft graphql`.
 */
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { queueView } from '@oakgreencc/cambium/queue-view'
import { normalize } from '../../cambium/src/snapshot.mjs'
import { renderMarker, newMarker } from '../../cambium/src/marker.mjs'
import { main } from '../src/cli.mjs'
import { bannersOf, headerOf } from '../src/health-view.mjs'
import { inboxItems } from '../src/inbox.mjs'
import { paneHead, paneParts } from '../src/inbox-view.mjs'
import { heartbeat, iso } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'

/** A `graft` that logs every call; `graft graphql` also leaves a marker and fails. @param {string} dir */
function graftStub(dir) {
  const bin = join(dir, 'graft')
  const log = join(dir, 'graft-calls.log')
  const hit = join(dir, 'graphql-called')
  writeFileSync(
    bin,
    `#!/bin/sh\necho "$*" >> '${log}'\nif [ "$1" = graphql ]; then touch '${hit}'; echo 'graft graphql must not run' >&2; exit 1; fi\nexit 0\n`,
  )
  chmodSync(bin, 0o755)
  return { bin, log, hit }
}

/** cambium's queue view as its daemon writes it, from a snapshot answer: two q:human issues and a q:task one. @param {number} now */
function queuesFile(now) {
  const state = renderMarker(
    newMarker({ node: 'to-human', ask: { kind: 'decide', question: 'Which way?', options: [], interactive: false } }),
  )
  const node = (/** @type {number} */ number, /** @type {string[]} */ labels, extra = {}) => ({
    number,
    title: `Issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    createdAt: iso(now - number * 3_600_000),
    updatedAt: iso(now - number * 60_000),
    body: `The body of ${number}.`,
    author: { login: 'ann' },
    labels: { nodes: labels.map((name) => ({ name })) },
    comments: { totalCount: 0, nodes: [] },
    ...extra,
  })
  const snap = normalize({
    repository: {
      issues: {
        nodes: [
          node(4, ['q:human', 'why:decide'], {
            comments: {
              totalCount: 2,
              nodes: [
                {
                  databaseId: 40,
                  createdAt: iso(now - 3_600_000),
                  updatedAt: iso(now - 60_000),
                  body: `Asked.\n${state}`,
                  author: { login: 'cambium[bot]' },
                },
              ],
            },
            recent: {
              nodes: [
                {
                  databaseId: 40,
                  createdAt: iso(now - 3_600_000),
                  body: `Asked.\n${state}`,
                  author: { login: 'cambium[bot]', __typename: 'Bot' },
                },
                {
                  databaseId: 41,
                  createdAt: iso(now - 120_000),
                  body: 'Which way?',
                  author: { login: 'bob', __typename: 'User' },
                },
              ],
            },
          }),
          node(5, ['q:human', 'why:budget']),
          node(2, ['q:task']),
        ],
      },
      awaiting: { nodes: [] },
      open: { nodes: [] },
    },
  })
  return queueView({
    repos: [REPO],
    snaps: new Map([[REPO, snap]]),
    readErrors: new Map(),
    now: now - 5000,
    tickSeconds: 30,
  })
}

/** @param {number} port @param {string} path @returns {Promise<{ status: number, body: string }>} */
const get = (port, path) =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, connection: 'close' } },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })

test('every tab and the Inbox reading pane (with its prefetch) run without one graft graphql call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canopy-nogh-'))
  const graft = graftStub(dir)
  const statePath = join(dir, 'state.json')
  const queuesPath = join(dir, 'queues.json')
  const now = Date.now()
  writeFileSync(
    statePath,
    JSON.stringify(
      heartbeat({
        tick: { n: 1, startedAt: iso(now - 1000), finishedAt: iso(now), durationMs: 5, nextAt: iso(now + 30_000) },
      }),
    ),
  )
  writeFileSync(queuesPath, JSON.stringify(queuesFile(now)))
  /** @type {string[]} */
  const errs = []
  const started = main(
    [
      '--config',
      join(dir, 'forest.json'),
      '--state',
      statePath,
      '--queues',
      queuesPath,
      '--traces',
      join(dir, 'traces.jsonl'),
      '--logs',
      join(dir, 'logs'),
      '--intake',
      join(dir, 'intake.json'),
      '--repo',
      REPO,
      '--graft',
      graft.bin,
      '--port',
      '0',
      '--cache',
      '30',
    ],
    {
      env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, GITHUB_USER: 'jl' },
      out: () => {},
      err: (s) => void errs.push(s),
      historyPath: join(dir, 'history.jsonl'),
    },
  )
  assert.ok(typeof started === 'object')
  assert.match(errs.join(''), /--cache is deprecated and has no effect/)
  const { server } = started
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  try {
    // The page, then what each tab polls: Queue, Inbox and Health all draw from /api/state.
    assert.equal((await get(port, '/')).status, 200)
    for (const path of ['/api/session', '/api/traces', '/api/history?hours=24']) await get(port, path)
    const s = JSON.parse((await get(port, '/api/state')).body)
    assert.equal(s.github.source, 'cambium')
    assert.equal(s.github.problem, null)
    assert.deepEqual(s.github.columns.human.map((/** @type {any} */ i) => i.number).sort(), [4, 5])
    assert.deepEqual(
      s.github.columns.task.map((/** @type {any} */ i) => i.number),
      [2],
    )
    assert.equal('cacheMs' in s, false)
    // How old the data is, from cambium's read time.
    const header = headerOf(s, now)
    assert.equal(header.read, 'queues read by cambium 5s ago')
    assert.doesNotMatch(String(header.readTitle), /re-read from GitHub/)
    assert.deepEqual(
      bannersOf(s, now).filter((b) => b.queues),
      [],
    )

    // The Inbox: the selected item, then the next two the page prefetches.
    const items = inboxItems(s.github)
    assert.ok(items.length >= 2)
    const reads = []
    for (const it of items.slice(0, 3)) {
      const r = await get(port, `/api/issue/${it.repo}/${it.number}`)
      assert.equal(r.status, 200, `${it.key}: ${r.body}`)
      reads.push(JSON.parse(r.body))
    }
    const four = reads.find((r) => r.issue.number === 4)
    assert.equal(four.issue.body, 'The body of 4.')
    assert.equal(four.issue.author, 'ann')
    assert.match(four.issue.status.body, /^Asked\./)
    assert.deepEqual(
      four.issue.comments.map((/** @type {any} */ c) => [c.author, c.body]),
      [['bob', 'Which way?']],
    )
    assert.equal(four.error, null)
    assert.deepEqual(four.issue.ask, { kind: 'decide', question: 'Which way?', options: [], recommendation: null })
    assert.equal(four.fetchedAt, iso(now - 5000))
    const d = { data: four.issue, fetchedAt: four.fetchedAt, stale: four.error, error: null }
    assert.equal(
      paneHead(
        items.find((i) => i.number === 4),
        four.issue,
        now,
        four.fetchedAt,
      ).read?.text,
      'read by cambium 5s ago',
    )
    const kinds = paneParts(
      items.find((i) => i.number === 4),
      false,
      d,
      null,
      now,
    ).map((p) => p.kind)
    assert.deepEqual(kinds.slice(-3), ['status', 'description', 'comments'])
    assert.ok(!kinds.includes('error') && !kinds.includes('stale'))
    // An issue cambium's view does not hold: 404, still no GitHub read.
    assert.equal((await get(port, `/api/issue/${REPO}/99`)).status, 404)
  } finally {
    await new Promise((r) => server.close(() => r(undefined)))
  }
  assert.equal(existsSync(graft.hit), false, 'graft graphql was called')
  const calls = existsSync(graft.log) ? readFileSync(graft.log, 'utf8') : ''
  assert.doesNotMatch(calls, /graphql/)
})
