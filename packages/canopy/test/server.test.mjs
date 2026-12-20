// @ts-check
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { main } from '../src/cli.mjs'
import { resolveSettings } from '../src/config.mjs'
import { paneParts } from '../src/inbox-view.mjs'
import { PAGE } from '../src/page.mjs'
import { emptyColumns } from '../src/queues.mjs'
import {
  briefOf,
  buildState,
  createApp,
  DEFAULT_DEEPLINK,
  decideCommandOf,
  deeplinkOf,
  hostnameOf,
  shellWord,
} from '../src/server.mjs'
import { boardQueues } from './board.mjs'
import { graphqlAnswer, heartbeat, T0 } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'

function stateFile(/** @type {any} */ body) {
  const path = join(mkdtempSync(join(tmpdir(), 'canopy-')), 'state.json')
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body))
  return path
}

const fakeQueues = () => {
  const queues = boardQueues(() => graphqlAnswer())
  return { queues, seen: queues.seen }
}

/**
 * Serve once on an ephemeral loopback port, run `fn`, then close every socket
 * so no handle outlives the test.
 *
 * @param {import('../src/server.mjs').AppOptions} opts
 * @param {(get: (path: string, init?: { method?: string, host?: string, headers?: Record<string, string> }) => Promise<{ status: number, type: string, body: string, location?: string }>) => Promise<void>} fn
 */
async function serve(opts, fn) {
  const server = createApp(opts)
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  const get = (/** @type {string} */ path, { method = 'GET', host = `127.0.0.1:${port}`, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path, method, headers: { ...headers, host, connection: 'close' } },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (d) => {
            body += d
          })
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              type: String(res.headers['content-type']),
              body,
              location: res.headers.location,
            }),
          )
        },
      )
      req.on('error', reject)
      req.end()
    })
  try {
    await fn(/** @type {any} */ (get))
  } finally {
    server.closeAllConnections()
    await new Promise((r) => server.close(() => r(undefined)))
  }
}

test('GET / serves one self-contained page', async () => {
  const { queues } = fakeQueues()
  await serve({ statePath: stateFile(heartbeat()), repos: [REPO], queues }, async (get) => {
    const res = await get('/')
    assert.equal(res.status, 200)
    assert.ok(res.type.startsWith('text/html'), res.type)
    assert.equal(res.body, PAGE, 'the page is served as built; page.test.mjs checks what it holds')
  })
})

test('GET /api/state: heartbeat and grouped queues', async () => {
  const { queues } = fakeQueues()
  const hb = heartbeat({ tick: { n: 1, finishedAt: new Date().toISOString() } })
  await serve({ statePath: stateFile(hb), repos: [REPO], queues }, async (get) => {
    const res = await get('/api/state')
    assert.equal(res.status, 200)
    assert.match(res.type, /application\/json/)
    const s = JSON.parse(res.body)
    assert.equal(s.heartbeat.status, 'ok')
    assert.equal(s.heartbeat.stale, false)
    assert.equal(s.heartbeat.data.workers[0].issue, 12)
    assert.equal(s.github.columns.human[0].why, 'budget')
    assert.deepEqual(
      s.github.prs.map((/** @type {any} */ p) => p.number),
      [20, 22],
    )
    assert.deepEqual(
      s.github.stranded.map((/** @type {any} */ i) => [i.number, i.pr.number]),
      [[7, 30]],
    )
    assert.equal('cacheMs' in s, false, 'canopy keeps no GitHub cache')
  })
})

test('GET /api/state with an unknown version still answers 200 with the message', async () => {
  const { queues } = fakeQueues()
  await serve({ statePath: stateFile(heartbeat({ version: 9 })), repos: [REPO], queues }, async (get) => {
    const s = JSON.parse((await get('/api/state')).body)
    assert.equal(s.heartbeat.status, 'unknown-version')
    assert.equal(s.github.columns.task.length, 1)
  })
})

test('repos default to the heartbeat when none are configured; none at all is a note', async () => {
  const { queues, seen } = fakeQueues()
  const s = await buildState({ statePath: stateFile(heartbeat()), repos: [], queues, now: () => T0 })
  assert.deepEqual(seen, [[REPO]])
  assert.equal(s.github.columns.task.length, 1)

  const none = await buildState({ statePath: '/nonexistent/state.json', repos: [], queues, now: () => T0 })
  assert.equal(none.heartbeat.status, 'missing')
  assert.match(none.notes.join(), /no repositories/)
})

test('read-only, loopback Host only, 404 elsewhere', async () => {
  const { queues } = fakeQueues()
  await serve({ statePath: stateFile(heartbeat()), repos: [REPO], queues }, async (get) => {
    assert.equal((await get('/api/state', { method: 'POST' })).status, 405)
    assert.equal((await get('/nope')).status, 404)
    assert.equal((await get('/', { host: 'evil.example' })).status, 403)
    assert.equal((await get('/', { host: 'localhost:4317' })).status, 200)
    assert.equal((await get('/', { method: 'HEAD' })).body, '')
  })
})

test('publicUrl: its host is allowed over HTTPS; plain HTTP from elsewhere is redirected there; loopback is left alone', async () => {
  const { queues } = fakeQueues()
  const publicUrl = 'https://canopy.tail.ts.net'
  await serve({ statePath: stateFile(heartbeat()), repos: [REPO], queues, publicUrl }, async (get) => {
    const https = { 'x-forwarded-proto': 'https' }
    assert.equal((await get('/', { host: 'canopy.tail.ts.net', headers: https })).status, 200)
    for (const host of ['canopy', 'canopy.tail.ts.net', '100.64.0.1:4317']) {
      const r = await get('/api/state?x=1', { host })
      assert.deepEqual([r.status, r.location], [308, 'https://canopy.tail.ts.net/api/state?x=1'], host)
    }
    assert.equal(
      (await get('//evil.example/x', { host: 'canopy' })).location,
      'https://canopy.tail.ts.net//evil.example/x',
    )
    assert.equal((await get('/', { host: 'evil.example', headers: https })).status, 403, 'HTTPS for another host')
    assert.equal((await get('/')).status, 200, 'loopback, no forwarding header')
    assert.equal((await get('/', { host: 'canopy.localhost', headers: { 'x-forwarded-proto': 'http' } })).status, 200)
  })
})

test('GET /api/issue/<owner>/<name>/<n>: watched repos only, 404 for a missing issue', async () => {
  const { queues } = fakeQueues()
  const issues = {
    issue: async (/** @type {string} */ slug, /** @type {number} */ n) => ({
      issue: n === 4 ? /** @type {any} */ ({ repo: slug, number: n, title: 'Issue 4' }) : null,
      fetchedAt: null,
      error: null,
    }),
  }
  await serve({ statePath: stateFile(heartbeat()), repos: [REPO], queues, issues }, async (get) => {
    const ok = await get(`/api/issue/${REPO}/4`)
    assert.equal(ok.status, 200)
    assert.equal(JSON.parse(ok.body).issue.title, 'Issue 4')
    assert.equal((await get(`/api/issue/${REPO}/5`)).status, 404)
    assert.match(JSON.parse((await get('/api/issue/someone/else/4')).body).error, /watched repo/)
    assert.equal((await get(`/api/issue/${REPO}/0`)).status, 404)
  })
})

test('hostnameOf strips port and brackets', () => {
  assert.equal(hostnameOf('127.0.0.1:4317'), '127.0.0.1')
  assert.equal(hostnameOf('[::1]:4317'), '::1')
  assert.equal(hostnameOf('LocalHost'), 'localhost')
  assert.equal(hostnameOf(undefined), '')
})

test('resolveSettings: --state, then canopy.state, then cambium paths.heartbeat, then paths.home, then ~/.oakgreen/cambium', () => {
  const files = /** @type {Record<string, string>} */ ({
    '/c/hb.json': JSON.stringify({ projects: { [REPO]: {} }, cambium: { paths: { heartbeat: '~/x/state.json' } } }),
    '/c/home.json': JSON.stringify({ cambium: { paths: { home: '/srv/cambium' } } }),
    '/c/own.json': JSON.stringify({
      projects: { [REPO]: { canopy: { hidden: true } }, 'c/d': { mycelium: { discordChannels: ['1'] } } },
      canopy: { state: '/own/state.json' },
      cambium: { paths: { heartbeat: '/hb.json' } },
    }),
  })
  const read = (/** @type {string} */ p) => {
    if (!(p in files)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
    return files[p]
  }
  const deps = { home: '/home/me', read, env: {} }
  assert.equal(resolveSettings({ state: '/s.json', config: '/c/hb.json' }, deps).statePath, '/s.json')
  const fromCfg = resolveSettings({}, { ...deps, env: { OAKGREEN_FOREST_CONFIG_PATH: '/c/hb.json' } })
  assert.equal(fromCfg.statePath, '/home/me/x/state.json')
  assert.deepEqual(fromCfg.repos, [REPO])
  assert.equal(resolveSettings({ config: '/c/home.json' }, deps).statePath, '/srv/cambium/state.json')
  const own = resolveSettings({ config: '/c/own.json' }, deps)
  assert.equal(own.statePath, '/own/state.json', "canopy's own section beats cambium's")
  assert.deepEqual(own.repos, ['c/d'], 'every project but a hidden one, with a canopy subsection or not')
  assert.equal(resolveSettings({ state: '/s.json', config: '/c/own.json' }, deps).statePath, '/s.json')
  const dflt = resolveSettings({}, deps)
  assert.equal(dflt.statePath, '/home/me/.oakgreen/cambium/state.json')
  assert.equal(dflt.configPath, '/home/me/.oakgreen/forest.json')
  assert.equal(dflt.configError, null)
  assert.match(String(resolveSettings({ config: '/c/missing.json' }, deps).configError), /not found/)
  assert.deepEqual(resolveSettings({ repos: ['a/b', 'a/b'] }, deps).repos, ['a/b'])
  assert.throws(() => resolveSettings({ repos: ['nope'] }, deps), /owner\/name/)
})

test('cli: defaults to 127.0.0.1:4317, honours --port/--host, rejects bad flags', () => {
  const client = { queues: async () => group(graphqlAnswer(), REPO) }
  const quiet = { env: { HOME: '/nonexistent-home' }, client, out: () => {}, err: () => {} }
  const d = main(['--config', '/nonexistent/c.json'], quiet)
  assert.ok(typeof d === 'object')
  assert.deepEqual([d.host, d.port], ['127.0.0.1', 4317])
  const c = main(['--config', '/nonexistent/c.json', '--port', '0', '--host', '::1', '--repo', REPO], quiet)
  assert.ok(typeof c === 'object')
  assert.deepEqual([c.host, c.port], ['::1', 0])
  assert.equal(main(['--port', 'x'], quiet), 2)
  assert.equal(main(['--bogus'], quiet), 2)
  assert.equal(main(['--repo', 'bad'], quiet), 2)
  for (const bad of ['http://canopy.ts.net', 'https://canopy.ts.net/sub', 'nope'])
    assert.equal(main(['--config', '/nonexistent/c.json', '--public-url', bad], quiet), 2, bad)
  assert.ok(
    typeof main(['--config', '/nonexistent/c.json', '--public-url', 'https://canopy.ts.net/'], quiet) === 'object',
  )
  assert.equal(main(['--help'], quiet), 0)
})

test('session briefs: a q:human item with a brief carries the copy command; one without does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canopy-briefs-'))
  mkdirSync(join(dir, 'oakgreencc__monorepo'))
  writeFileSync(join(dir, 'oakgreencc__monorepo', 'issue-4.md'), '# brief')
  const item = (/** @type {number} */ number, /** @type {string} */ why) => ({
    repo: REPO,
    number,
    title: `#${number}`,
    url: '',
    createdAt: null,
    updatedAt: null,
    labels: ['q:human', `why:${why}`],
    why,
    priority: null,
  })
  const answer = {
    repos: [],
    columns: { ...emptyColumns(), human: [item(4, 'budget'), item(5, 'triage')] },
    prs: [],
    stranded: [],
    fetchedAt: null,
    cached: false,
  }
  const queues = { get: async () => answer }
  const briefs = { dir, paths: { [REPO]: '/src/my repo' } }
  const s = await buildState({ statePath: stateFile(heartbeat()), repos: [REPO], queues, now: () => T0, briefs })
  const [withBrief, without] = s.github.columns.human
  assert.equal(withBrief.brief.path, join(dir, 'oakgreencc__monorepo', 'issue-4.md'))
  assert.equal(withBrief.brief.command, `cd '/src/my repo' && claude "$(cat ${withBrief.brief.path})"`)
  assert.equal(withBrief.brief.link, null, 'no Open link by default')
  assert.equal(without.brief, undefined)
  assert.equal(/** @type {any} */ (answer.columns.human[0]).brief, undefined, 'the cached answer is not touched')
  // The reading pane shows the copy command (and its Open link) only for the item with a brief.
  const session = paneParts(withBrief, null, undefined, null, T0).find((p) => p.kind === 'session')
  assert.deepEqual(session, {
    kind: 'session',
    command: withBrief.brief.command,
    link: withBrief.brief.link,
    path: withBrief.brief.path,
  })
  assert.equal(
    paneParts(without, null, undefined, null, T0).find((p) => p.kind === 'session'),
    undefined,
  )

  assert.equal(
    briefOf({ dir, paths: {} }, { repo: REPO, number: 4 })?.command,
    `claude "$(cat ${withBrief.brief.path})"`,
  )
  assert.equal(shellWord("it's"), `'it'\\''s'`)
})

test('deeplinkOf: {command} becomes the URL-encoded command, else it is appended; empty means none', () => {
  const cmd = `cd '/src/my repo' && claude "x"`
  const enc = encodeURIComponent(cmd)
  assert.equal(DEFAULT_DEEPLINK, '')
  assert.equal(deeplinkOf('term://run?command={command}', cmd), `term://run?command=${enc}`)
  assert.equal(deeplinkOf('term://x?a={command}&b={command}', 'a b'), 'term://x?a=a%20b&b=a%20b')
  assert.equal(deeplinkOf('term://run?cmd=', 'a&b'), 'term://run?cmd=a%26b')
  assert.equal(deeplinkOf('', cmd), null)
})

test('buildState: the deeplink setting shapes each Open link; empty hides them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canopy-deeplink-'))
  mkdirSync(join(dir, 'oakgreencc__monorepo'), { recursive: true })
  writeFileSync(join(dir, 'oakgreencc__monorepo', 'issue-4.md'), '# brief')
  const item = {
    repo: REPO,
    number: 4,
    title: '#4',
    url: '',
    createdAt: null,
    updatedAt: null,
    labels: ['q:human', 'ask:decide'],
    why: null,
    priority: null,
  }
  const answer = {
    repos: [],
    columns: { ...emptyColumns(), human: [item] },
    prs: [],
    stranded: [],
    fetchedAt: null,
    cached: false,
  }
  const queues = { get: async () => answer }
  const briefs = { dir, paths: {} }
  const base = { statePath: stateFile(heartbeat()), repos: [REPO], queues, now: () => T0, briefs }
  const custom = (await buildState({ ...base, deeplink: 'iterm2://cmd?c={command}' })).github.columns.human[0]
  assert.equal(custom.brief.link, `iterm2://cmd?c=${encodeURIComponent(custom.brief.command)}`)
  assert.equal(custom.decideLink, `iterm2://cmd?c=${encodeURIComponent(custom.decideCommand)}`)
  const off = (await buildState({ ...base, deeplink: '' })).github.columns.human[0]
  assert.equal(off.brief.link, null)
  assert.equal(off.decideLink, null)
})

test('resolveSettings: briefs live under the cambium home; repo paths come from the projects map', () => {
  const cfg = JSON.stringify({
    projects: { [REPO]: { path: '~/src/mono' }, 'a/b': {} },
    cambium: { paths: { home: '~/cam' } },
  })
  const s = resolveSettings({ config: '/c.json' }, { env: {}, home: '/h', read: () => cfg })
  assert.equal(s.briefs.dir, '/h/cam/briefs')
  assert.deepEqual(s.briefs.paths, { [REPO]: '/h/src/mono' })
})

test('decide items: an ask:decide q:human item carries the /oakgreen:decide command; any other does not', async () => {
  const item = (/** @type {number} */ number, /** @type {string[]} */ labels, extra = {}) => ({
    repo: REPO,
    number,
    title: `#${number}`,
    url: '',
    createdAt: null,
    updatedAt: null,
    labels: ['q:human', ...labels],
    why: null,
    priority: null,
    ...extra,
  })
  const answer = {
    repos: [],
    columns: { ...emptyColumns(), human: [item(4, ['ask:decide', 'ask:session']), item(5, ['why:triage'])] },
    prs: [],
    stranded: [],
    fetchedAt: null,
    cached: false,
  }
  const queues = { get: async () => answer }
  const briefs = { dir: join(tmpdir(), 'canopy-no-briefs'), paths: { [REPO]: '/src/my repo' } }
  const s = await buildState({ statePath: stateFile(heartbeat()), repos: [REPO], queues, now: () => T0, briefs })
  const [decide, other] = s.github.columns.human
  assert.equal(decide.decideCommand, `cd '/src/my repo' && claude "/oakgreen:decide ${REPO}#4"`)
  assert.equal('decideCommand' in other, false, 'an item with no decision gets no command')
  assert.equal('brief' in other, false)
  // The reading pane draws the decide part (decide.mjs decidePart) only for the item with a decide command.
  const kinds = (/** @type {any} */ it) => paneParts(it, null, undefined, null, T0).map((p) => p.kind)
  assert.deepEqual(kinds(decide), ['decide', 'reading'])
  assert.deepEqual(kinds(other), ['reading'])
  assert.equal(decideCommandOf({}, { repo: REPO, number: 4 }), `claude "/oakgreen:decide ${REPO}#4"`)
  const noBriefs = await buildState({ statePath: stateFile(heartbeat()), repos: [REPO], queues, now: () => T0 })
  assert.equal(noBriefs.github.columns.human[0].decideCommand, `claude "/oakgreen:decide ${REPO}#4"`)
})
