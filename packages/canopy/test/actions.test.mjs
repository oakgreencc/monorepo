// @ts-check
/** The five inbox actions: the endpoint's guards and what each sends to graft. */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseAnswer } from '../../cambium/src/human-reply.mjs'
import { answerBody, graftWriter, parseAction, resolveLogin, runAction } from '../src/actions.mjs'
import { historyStore } from '../src/history.mjs'
import { createApp } from '../src/server.mjs'
import { boardQueues } from './board.mjs'
import { graphqlAnswer, heartbeat, iso, T0 } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'
const TOKEN = 'a'.repeat(48)

/** A fake graft: records each call, fails when told to. */
function fakeGraft() {
  /** @type {any[][]} */
  const calls = []
  let fail = /** @type {string | null} */ (null)
  /** @type {import('../src/actions.mjs').GraftWriter} */
  const writer = {
    comment: async (...a) => void calls.push(['comment', ...a]),
    label: async (...a) => void calls.push(['label', ...a]),
    close: async (...a) => void calls.push(['close', ...a]),
    approve: async (...a) => void calls.push(['approve', ...a]),
    merge: async (...a) => {
      if (fail) throw new Error(fail)
      calls.push(['merge', ...a])
    },
  }
  return { writer, calls, failWith: (/** @type {string} */ m) => (fail = m) }
}

/**
 * @param {Partial<import('../src/server.mjs').AppOptions>} extra
 * @param {(call: (path: string, o?: { method?: string, headers?: Record<string, string>, body?: string }) =>
 *   Promise<{ status: number, json: any }>, ctx: any) => Promise<void>} fn
 */
async function serve(extra, fn) {
  const statePath = join(mkdtempSync(join(tmpdir(), 'canopy-act-')), 'state.json')
  writeFileSync(statePath, JSON.stringify(heartbeat()))
  const queues = boardQueues(() => graphqlAnswer())
  const g = fakeGraft()
  const history = historyStore({ path: join(mkdtempSync(join(tmpdir(), 'canopy-act-')), 'h.jsonl'), now: () => T0 })
  const server = createApp({
    statePath,
    repos: [REPO],
    queues,
    writer: g.writer,
    login: async () => 'jl',
    token: TOKEN,
    history,
    now: () => T0,
    readHeartbeat: async () => /** @type {any} */ ({ status: 'ok', data: { repos: [] } }),
    ...extra,
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  const call = (/** @type {string} */ path, { method = 'GET', headers = {}, body = '' } = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          method,
          headers: { host: `127.0.0.1:${port}`, connection: 'close', ...headers },
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (d) => {
            text += d
          })
          res.on('end', () => {
            let json = null
            try {
              json = JSON.parse(text)
            } catch {}
            resolve({ status: res.statusCode ?? 0, json })
          })
        },
      )
      req.on('error', reject)
      req.end(body)
    })
  try {
    await fn(/** @type {any} */ (call), { ...g, history })
  } finally {
    server.closeAllConnections()
    await new Promise((r) => server.close(() => r(undefined)))
  }
}

const post = (/** @type {any} */ body, /** @type {Record<string, string>} */ headers = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-canopy-token': TOKEN, ...headers },
  body: JSON.stringify(body),
})

test('GET /api/session: the per-start token and the login', async () => {
  await serve({}, async (call) => {
    const r = await call('/api/session')
    assert.deepEqual(r.json, { token: TOKEN, login: 'jl' })
  })
  // Without a given token, one is made at start: long and random.
  await serve({ token: undefined }, async (call) => {
    const r = await call('/api/session')
    assert.match(r.json.token, /^[0-9a-f]{48}$/)
  })
})

test('POST /api/action: only with the token, JSON, a loopback Origin and a watched repo', async () => {
  await serve({}, async (call, { calls }) => {
    const body = { repo: REPO, number: 4, kind: 'answer', text: 'Use option B.' }
    assert.equal((await call('/api/action')).status, 405, 'GET is refused')
    assert.equal((await call('/api/action', post(body, { 'x-canopy-token': 'nope' }))).status, 403)
    const { 'x-canopy-token': _, ...noToken } = post(body).headers
    assert.equal((await call('/api/action', { ...post(body), headers: noToken })).status, 403)
    assert.equal((await call('/api/action', post(body, { 'content-type': 'text/plain' }))).status, 415)
    assert.equal((await call('/api/action', post(body, { origin: 'https://evil.example' }))).status, 403)
    assert.equal(
      (await call('/api/action', post(body, { origin: 'http://canopy.localhost.evil.example' }))).status,
      403,
    )
    assert.equal((await call('/api/action', post(body, { host: 'evil.example' }))).status, 403, 'foreign Host')
    assert.equal((await call('/api/action', post({ ...body, repo: 'other/repo' }))).status, 400)
    assert.equal((await call('/api/action', post({ ...body, kind: 'delete' }))).status, 400)
    assert.equal((await call('/api/action', post({ ...body, text: ' ' }))).status, 400, 'an answer needs text')
    assert.equal((await call('/api/action', { ...post(body), body: '{' })).status, 400)
    assert.equal(calls.length, 0, 'nothing reached graft')
    const ok = await call('/api/action', post(body, { origin: 'http://localhost:4317' }))
    assert.equal(ok.status, 200)
    const proxied = await call('/api/action', post(body, { origin: 'http://canopy.localhost' }))
    assert.equal(proxied.status, 200, 'oakgreen proxy keeps the page on canopy.localhost')
    assert.equal(ok.json.ok, true)
    assert.equal(ok.json.at, iso(T0))
    assert.equal((await call('/api/state', { method: 'POST' })).status, 405, 'everything else stays read-only')
  })
})

test('answer and done post the text with an answer marker cambium reads as the person', async () => {
  await serve({}, async (call, { calls, history }) => {
    await call('/api/action', post({ repo: REPO, number: 4, kind: 'answer', text: 'Use option B.' }))
    await call('/api/action', post({ repo: REPO, number: 4, kind: 'done' }))
    const [[k1, repo, n, b1], [, , , b2]] = calls
    assert.deepEqual([k1, repo, n], ['comment', REPO, 4])
    assert.match(b1, /^Use option B\.\n\n<!-- cambium:answer /)
    assert.deepEqual(parseAnswer(b1), { graph: 'canopy', decideAt: iso(T0), answerer: 'jl' })
    assert.match(b2, /^Done\./)
    assert.equal(parseAnswer(b2)?.answerer, 'jl')
    const ev = history.query(24).events
    assert.deepEqual(
      ev.map((e) => [e.level, e.message]),
      [
        ['action', `answered ${REPO}#4; cambium sends it back to triage on its next tick`],
        ['action', `marked ${REPO}#4 done; cambium sends it back to triage on its next tick`],
      ],
    )
  })
})

test('approve merges the agent PR that closes the issue (or the one given); without one it answers', async () => {
  await serve({}, async (call, { calls, failWith }) => {
    const r = await call('/api/action', post({ repo: REPO, number: 3, kind: 'approve' }))
    assert.equal(r.json.message, `merged ${REPO}#20 for ${REPO}#3`)
    assert.deepEqual(calls[0], ['merge', REPO, 20])
    await call('/api/action', post({ repo: REPO, number: 4, kind: 'approve', pr: 77 }))
    assert.deepEqual(calls[1], ['merge', REPO, 77])
    await call('/api/action', post({ repo: REPO, number: 4, kind: 'approve' }))
    assert.equal(calls[2][0], 'comment')
    assert.match(calls[2][3], /^Approved\./)
    failWith('refusing to merge: no code owner approval')
    const bad = await call('/api/action', post({ repo: REPO, number: 3, kind: 'approve' }))
    assert.equal(bad.status, 502)
    assert.deepEqual(bad.json, { ok: false, error: 'refusing to merge: no code owner approval' })
  })
})

test('approve on a needs:approval issue records the person and the head shown; cambium merges', async () => {
  const head = 'a'.repeat(40)
  const { writer, calls, failWith } = fakeGraft()
  const ctx = { graft: writer, login: 'jl', at: iso(T0), labels: ['q:human', 'why:approve', 'needs:approval'] }
  const approve = /** @type {const} */ ({ repo: REPO, number: 3, kind: 'approve', pr: 20, head })
  const said = await runAction(approve, { ...ctx, waits: true })
  assert.equal(said, `recorded your approval of ${REPO}#20 at aaaaaaa; cambium merges it once CI is green`)
  assert.deepEqual(calls, [['approve', REPO, 20, { login: 'jl', head }]], 'nothing merged from here')

  // "Yes" in the answer box is the same; anything else goes to the worker as a comment.
  await runAction({ ...approve, kind: 'answer', text: 'Yes' }, { ...ctx, waits: true })
  assert.equal(calls[1][0], 'approve')
  const no = await runAction({ ...approve, kind: 'answer', text: 'Halve the header' }, { ...ctx, waits: true })
  assert.match(no, /back to a worker/)
  assert.equal(calls[2][0], 'comment')

  // Held by cambium though the label is gone (an App took it off).
  await runAction(approve, { ...ctx, labels: ['q:human'], waits: true })
  assert.equal(calls[3][0], 'approve')

  await assert.rejects(runAction({ ...approve, head: undefined }, { ...ctx, waits: true }), /which commit you saw/)
  await assert.rejects(runAction(approve, { ...ctx, login: null, waits: true }), /does not know your GitHub login/)

  // Labelled, but cambium waits on something else: record it, then try the merge.
  assert.match(await runAction(approve, ctx), /and merged it$/)
  assert.deepEqual(calls.at(-1), ['merge', REPO, 20, { auto: true }])
  failWith("the code owners' to approve")
  await assert.rejects(
    runAction(approve, ctx),
    /recorded your approval .* but it did not merge: the code owners' to approve/,
  )
})

test('requeue swaps q:human and its why:* for q:task; close closes as not planned', async () => {
  await serve({}, async (call, { calls }) => {
    await call('/api/action', post({ repo: REPO, number: 4, kind: 'requeue' }))
    assert.deepEqual(calls[0], ['label', REPO, 4, { add: ['q:task'], remove: ['q:human', 'why:budget'] }])
    await call('/api/action', post({ repo: REPO, number: 7, kind: 'close', text: 'Not worth it.' }))
    assert.deepEqual(calls[1], ['close', REPO, 7, 'Not worth it.'])
    await call('/api/action', post({ repo: REPO, number: 7, kind: 'close' }))
    assert.deepEqual(calls[2], ['close', REPO, 7, 'Closed from canopy: not planned.'])
  })
})

test('/api/state carries the census; /api/history the timeline', async () => {
  await serve({}, async (call) => {
    const s = (await call('/api/state')).json
    assert.equal(s.census.needsYou.n, 2, 'q:human 4 and stranded 7')
    assert.equal(s.census.ready.n, 2)
    const h = (await call('/api/history?hours=2')).json
    assert.equal(h.since, iso(T0 - 2 * 3_600_000))
    assert.equal(h.samples.length, 1)
    assert.deepEqual(Object.keys(h), [
      'since',
      'recordingSince',
      'samples',
      'ticks',
      'events',
      'asked',
      'merged',
      'workers',
    ])
  })
})

test('the writer: one graft call per action, bodies on stdin', async () => {
  /** @type {any[]} */
  const seen = []
  const w = graftWriter({
    bin: 'g',
    exec: async (cmd, args, o) => {
      seen.push([cmd, args, o?.input])
      return ''
    },
  })
  await w.comment(REPO, 4, 'hi')
  await w.label(REPO, 4, { add: ['q:task'], remove: ['q:human', 'why:budget'] })
  await w.close(REPO, 4, 'bye')
  await w.merge(REPO, 20)
  await w.merge(REPO, 20, { auto: true })
  await w.approve(REPO, 20, { login: 'jl', head: 'abc' })
  assert.deepEqual(seen, [
    ['g', ['issue', 'comment', '4', '--body-file', '-', '--repo', REPO], 'hi'],
    ['g', ['issue', 'label', '4', '--add', 'q:task', '--remove', 'q:human,why:budget', '--repo', REPO], undefined],
    ['g', ['issue', 'close', '4', '--body-file', '-', '--reason', 'not_planned', '--repo', REPO], 'bye'],
    ['g', ['pr', 'merge', '20', '--repo', REPO], undefined],
    ['g', ['pr', 'merge', '20', '--auto', '--repo', REPO], undefined],
    ['g', ['pr', 'approve', '20', '--as', 'jl', '--head', 'abc', '--repo', REPO], undefined],
  ])
})

test('resolveLogin: forest.json, $GITHUB_USER, cambium answerers, gh, then $USER', async () => {
  const gh = async () => 'from-gh\n'
  const none = async () => {
    throw new Error('no gh')
  }
  assert.equal(await resolveLogin({ configured: 'conf', env: { GITHUB_USER: 'env' }, exec: gh }), 'conf')
  assert.equal(await resolveLogin({ env: { GITHUB_USER: 'env' }, answerers: ['ans'], exec: gh }), 'env')
  assert.equal(await resolveLogin({ env: {}, answerers: ['ans'], exec: gh }), 'ans')
  assert.equal(await resolveLogin({ env: { USER: 'unix' }, exec: gh }), 'from-gh')
  assert.equal(await resolveLogin({ env: { USER: 'unix' }, exec: none }), 'unix')
  assert.equal(await resolveLogin({ env: {}, exec: none }), null)
  assert.equal(await resolveLogin({ configured: 'not a login!', env: {}, exec: none }), null)
})

test('parseAction and answerBody', () => {
  assert.deepEqual(parseAction({ repo: REPO, number: 1, kind: 'close', text: '' }, [REPO]), {
    repo: REPO,
    number: 1,
    kind: 'close',
  })
  assert.match(String(parseAction({ repo: REPO, number: 0, kind: 'close' }, [REPO])), /positive/)
  assert.match(String(parseAction([], [REPO])), /object/)
  assert.match(String(parseAction({ repo: REPO, number: 1, kind: 'approve', head: '--x' }, [REPO])), /commit sha/)
  // `--` inside the marker would end the HTML comment early.
  const b = answerBody('x', 'a--b', iso(T0))
  assert.doesNotMatch(b.slice(b.indexOf('<!--') + 4, b.lastIndexOf('-->')), /--/)
  assert.equal(parseAnswer(b)?.answerer, 'a--b')
})
