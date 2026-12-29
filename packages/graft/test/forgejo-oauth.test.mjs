// @ts-check
/** Signing in to Forgejo: PKCE, `state`, the keychain, refreshing, and where credentials may go. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { answer } from '../src/cli/credential.mjs'
import { pastedLine, run as forgejoVerb } from '../src/cli/forgejo.mjs'
import { forgejoClient } from '../src/forgejo/client.mjs'
import { forgejoRemote, loadHosts, parseHost, saveHost, unknownHost } from '../src/forgejo/hosts.mjs'
import { clientService, loginKeychain, tokensService } from '../src/forgejo/keychain.mjs'
import { withLock } from '../src/forgejo/lock.mjs'
import { accessToken, challengeOf, codeFrom, signIn } from '../src/forgejo/oauth.mjs'
import { fakeForgejo, fakeSecurity } from './fake-forgejo.mjs'

const CLIENT = 'client-1'
const SECRET = 'client-secret-value'

/** @param {import('node:test').TestContext} t @param {{ secret?: string | null }} [opts] */
async function world(t, { secret = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'graft-fj-'))
  const forge = await fakeForgejo(join(dir, 'srv'))
  t.after(() => forge.close())
  forge.state.secret = secret
  const sec = fakeSecurity()
  sec.items.set(clientService(forge.host), { account: CLIENT, value: secret ?? '' })
  const env = { GRAFT_HOME: join(dir, 'home') }
  const keychain = loginKeychain({ security: sec.security, platform: 'darwin' })
  const record = { host: forge.host, url: forge.url, clientId: CLIENT, user: 'bot' }
  /** Signed in already, with an access token that has `left` ms to go. */
  const signedIn = (left = 3_600_000) => {
    const t = forge.issue()
    keychain.writeTokens(forge.host, { access: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + left })
    saveHost(record, env)
    return t
  }
  return { dir, forge, sec, env, keychain, record, signedIn }
}

/** The authorize URL in what sign-in said. @param {string[]} said */
const authorizeUrl = (said) => /** @type {string} */ (/http\S+\/authorize\?\S+/.exec(said.join('\n'))?.[0])

/** @param {Awaited<ReturnType<typeof world>>} w @param {(url: string) => string | Promise<string>} respond @param {{ paste?: boolean }} [opts] */
async function login(w, respond, { paste = false } = {}) {
  /** @type {string[]} */
  const said = []
  const url = new Promise((r) => {
    w.said = said
    w.onUrl = r
  })
  const say = (/** @type {string} */ line) => {
    said.push(line)
    if (authorizeUrl(said)) w.onUrl(authorizeUrl(said))
  }
  const answered = url.then(respond)
  const browser = paste ? null : answered.then((to) => fetch(to))
  const args = { host: w.forge.host, url: w.forge.url, env: w.env, keychain: w.keychain, say }
  const done = signIn({ ...args, ...(paste ? { paste: () => answered } : {}) })
  const [out] = await Promise.allSettled([done, browser])
  if (out.status === 'rejected') throw out.reason
  return { record: out.value, said, url: await url }
}

for (const paste of [false, true]) {
  const how = paste ? 'pasted URL' : '127.0.0.1 listener'
  for (const secret of [null, SECRET])
    test(`sign-in, ${how}, ${secret ? 'confidential' : 'public'} client: PKCE S256, tokens in their own entry`, async (t) => {
      const w = await world(t, { secret })
      const { record, said, url } = await login(w, (u) => w.forge.approve(u), { paste })
      assert.deepEqual(record, w.record)
      assert.deepEqual(loadHosts(w.env), [w.record])
      const q = new URL(url).searchParams
      assert.equal(q.get('code_challenge_method'), 'S256')
      assert.match(q.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
      assert.ok((q.get('state') ?? '').length >= 40)
      assert.equal(w.sec.items.get(clientService(w.forge.host))?.account, CLIENT)
      assert.notEqual(clientService('h'), tokensService('h'))
      const stored = w.keychain.readTokens(w.forge.host)
      assert.ok(stored && w.forge.state.access.has(stored.access) && w.forge.state.refresh.has(stored.refresh))
      // Nothing secret in the output, the record on disk, or a child process's arguments.
      const seen = JSON.stringify([
        said,
        w.sec.calls.map((c) => c.args),
        readFileSync(
          join(
            w.env.GRAFT_HOME,
            'forgejo',
            readdirSync(join(w.env.GRAFT_HOME, 'forgejo')).find((f) => f.endsWith('.json')) ?? '',
          ),
          'utf8',
        ),
      ])
      for (const s of [...w.forge.issued, ...(secret ? [secret] : [])]) assert.ok(!seen.includes(s))
    })

  for (const [what, spoil] of /** @type {[string, (u: string) => string][]} */ ([
    ['missing', (u) => u.replace(/&state=.*/, '')],
    ['wrong', (u) => u.replace(/state=./, 'state=~')],
  ]))
    test(`sign-in, ${how}: a ${what} state is refused and nothing is saved`, async (t) => {
      const w = await world(t)
      await assert.rejects(
        login(w, (u) => spoil(w.forge.approve(u)), { paste }),
        (/** @type {Error} */ err) => {
          assert.match(err.message, /missing or wrong `state`/)
          for (const s of w.forge.issued) assert.ok(!err.message.includes(s))
          return true
        },
      )
      assert.equal(w.keychain.readTokens(w.forge.host), null)
      assert.deepEqual(loadHosts(w.env), [])
      assert.ok(!w.forge.state.calls.some((c) => c.path.includes('access_token')))
    })
}

test('sign-in: a code the host refuses is an error that repeats neither the code nor the answer', async (t) => {
  const w = await world(t)
  const bad = (/** @type {string} */ u) => w.forge.approve(u).replace(/code=code-/, 'code=other-')
  await assert.rejects(login(w, bad), (/** @type {Error} */ err) => {
    assert.match(err.message, /refused the sign-in \(unauthorized_client\)/)
    assert.doesNotMatch(err.message, /other-/)
    return true
  })
})

test('codeFrom: a denial, and text that is not a URL', () => {
  assert.throws(() => codeFrom('http://127.0.0.1/callback?error=access_denied&state=s', 's'), /not approved/)
  assert.throws(() => codeFrom('hello', 's'), /not the redirected URL/)
  assert.equal(codeFrom(' http://127.0.0.1/callback?code=c&state=s\n', 's'), 'c')
})

test('PKCE: the challenge is RFC 7636 appendix B', () => {
  assert.equal(
    challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  )
})

test('pastedLine: reads a bracketed paste from a terminal without echo, and restores it', async () => {
  const modes = /** @type {boolean[]} */ ([])
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (/** @type {boolean} */ on) => modes.push(on),
  })
  const line = pastedLine(new AbortController().signal, input)
  input.write('\u001b[200~http://127.0.0.1/callback?code=c')
  input.write('&state=s\u001b[201~\r')
  assert.equal(await line, 'http://127.0.0.1/callback?code=c&state=s')
  assert.deepEqual(modes, [true, false])
})

test('forgejo login: usage, port and host are checked first', async () => {
  await assert.rejects(forgejoVerb(['login']), /usage: graft forgejo login/)
  await assert.rejects(forgejoVerb(['login', 'h.example', '--port', 'x']), /--port takes a port/)
  await assert.rejects(forgejoVerb(['login', 'http://h.example']), /HTTPS only/)
})

test('keychain: no entry names the entry to add; other platforms refuse; a failure is not "absent"', () => {
  const none = loginKeychain({ security: () => ({ status: 44, stdout: '' }), platform: 'darwin' })
  assert.throws(() => none.readClient('h.example'), /service "graft-forgejo:h\.example"/)
  assert.equal(none.readTokens('h.example'), null)
  const locked = loginKeychain({ security: () => ({ status: 36, stdout: '' }), platform: 'darwin' })
  assert.throws(() => locked.readTokens('h.example'), /unlock-keychain/)
  const linux = loginKeychain({ security: () => assert.fail('must not run'), platform: 'linux' })
  assert.throws(() => linux.readClient('h.example'), /not supported on linux/)
})

test('keychain: a token security would split or echo is refused before it is sent', () => {
  const sec = fakeSecurity()
  const k = loginKeychain({ security: sec.security, platform: 'darwin' })
  for (const access of ['x'.repeat(5000), 'a b', 'a\nfind-generic-password'])
    assert.throws(
      () => k.writeTokens('h', { access, refresh: 'r', expiresAt: 1 }),
      (/** @type {Error} */ e) => /could not save/.test(e.message) && !e.message.includes(access),
    )
  assert.equal(sec.calls.length, 0)
})

test('refresh: a live token is used as is; a lapsed one is refreshed and the rotated pair saved', async (t) => {
  const w = await world(t)
  const live = w.signedIn()
  assert.equal(await accessToken(w), live.access_token)
  assert.equal(w.forge.state.refreshes, 0)
  const old = w.signedIn(-1)
  const fresh = await accessToken(w)
  assert.notEqual(fresh, old.access_token)
  const saved = w.keychain.readTokens(w.forge.host)
  assert.equal(saved?.access, fresh)
  assert.notEqual(saved?.refresh, old.refresh_token)
  assert.ok(w.forge.state.refresh.has(saved?.refresh ?? ''))
})

test('refresh: many at once refresh once, and all get the token that was saved', async (t) => {
  const w = await world(t)
  w.signedIn(-1)
  const got = await Promise.all(Array.from({ length: 8 }, () => accessToken(w)))
  assert.equal(w.forge.state.refreshes, 1)
  assert.equal(new Set(got).size, 1)
})

test('refresh: a refusal gives the exact command and leaks nothing; an unreachable host does not say to sign in', async (t) => {
  const w = await world(t)
  const t1 = w.signedIn(-1)
  w.forge.state.refresh.clear()
  await assert.rejects(accessToken(w), (/** @type {Error} */ err) => {
    assert.match(err.message, /refused to refresh/)
    assert.ok(err.message.includes(`graft forgejo login ${w.forge.host}`))
    assert.ok(!err.message.includes(t1.refresh_token))
    return true
  })
  const down = () => Promise.reject(new TypeError('fetch failed'))
  await assert.rejects(
    accessToken({ ...w, fetch: down }),
    (/** @type {Error} */ e) => /Try again/.test(e.message) && !/login/.test(e.message),
  )
})

test('lock: one holder at a time; a dead holder is cleared; a live one is waited for, then named', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'graft-lock-')), 'l.lock')
  let inside = 0
  await Promise.all(
    [1, 2, 3].map(() =>
      withLock(file, async () => {
        assert.equal(++inside, 1)
        await new Promise((r) => setTimeout(r, 10))
        inside--
      }),
    ),
  )
  const dead = spawnSync(process.execPath, ['-e', '']).pid
  writeFileSync(file, String(dead))
  assert.equal(await withLock(file, async () => 'in'), 'in')
  assert.ok(!existsSync(file))
  writeFileSync(file, String(process.pid))
  await assert.rejects(
    withLock(file, async () => {}, { waitMs: 50 }),
    /another graft holds/,
  )
})

test('client: a 401 refreshes once and repeats; credentials go to the host API alone and never through a redirect', async (t) => {
  const w = await world(t)
  const held = w.signedIn()
  w.forge.state.access.delete(held.access_token) // revoked, though it looks live
  const client = forgejoClient(w)
  assert.equal((await client.api('/user')).login, 'bot')
  assert.equal(w.forge.state.refreshes, 1)
  const calls = w.forge.state.calls.length
  for (const path of [
    'https://api.github.com/user',
    'https://evil.example/api/v1/user',
    `${w.forge.url}/user`,
    '/../../login',
  ])
    await assert.rejects(client.api(path), /refusing to send/)
  assert.equal(w.forge.state.calls.length, calls)
  await assert.rejects(client.api('/moved'), /redirect, which graft does not follow/)
  await assert.rejects(client.graphql('{x}'), /not supported on Forgejo/)
})

test('client: a token the host echoes in an error is masked', async (t) => {
  const w = await world(t)
  const { access_token } = w.signedIn()
  const echo = async () => new Response(`bad ${access_token}`, { status: 500 })
  const client = forgejoClient({ ...w, fetch: echo, sleep: async () => {}, report: () => {} })
  await assert.rejects(
    client.json('/x', 'POST', {}),
    (/** @type {Error} */ e) => /\[token\]/.test(e.message) && !e.message.includes(access_token),
  )
})

test('hosts: HTTPS except on loopback, a bare host, and never github.com', () => {
  assert.deepEqual(parseHost('Codeberg.org'), { host: 'codeberg.org', url: 'https://codeberg.org' })
  assert.deepEqual(parseHost('127.0.0.1:3000'), { host: '127.0.0.1:3000', url: 'http://127.0.0.1:3000' })
  for (const bad of ['http://codeberg.org', 'ssh://h', 'https://u:p@h', 'h/path', 'github.com', 'api.github.com', ''])
    assert.throws(() => parseHost(bad), undefined, bad)
})

test('remotes: only a host that was signed in to is Forgejo; github.com reads no record', () => {
  const env = { GRAFT_HOME: mkdtempSync(join(tmpdir(), 'graft-hosts-')) }
  assert.equal(forgejoRemote('https://codeberg.org/o/r.git', env), null)
  assert.equal(unknownHost('git@codeberg.org:o/r.git'), 'codeberg.org')
  const rec = { host: 'codeberg.org', url: 'https://codeberg.org', clientId: 'c', user: 'bot' }
  saveHost(rec, env)
  assert.deepEqual(forgejoRemote('https://codeberg.org/o/r.git', env), { ...rec, owner: 'o', repo: 'r', ssh: null })
  assert.equal(forgejoRemote('git@codeberg.org:o/r.git', env)?.ssh, 'git@codeberg.org:o/r.git')
  for (const other of [
    'http://codeberg.org/o/r',
    'https://codeberg.org:8443/o/r',
    'https://codeberg.org.evil.example/o/r',
    'https://codeberg.org/o/r/x',
    '/srv/r.git',
  ])
    assert.equal(forgejoRemote(other, env), null, other)
  // A record that cannot be read would throw, were it looked at.
  writeFileSync(join(env.GRAFT_HOME, 'forgejo', 'broken.json'), '{')
  assert.equal(forgejoRemote('https://github.com/o/r.git', env), null)
  assert.throws(() => forgejoRemote('https://codeberg.org/o/r.git', env), /not a valid Forgejo host record/)
})

test('credential helper: a Forgejo host gets its user; other hosts, schemes and github.com never reach its token', async (t) => {
  const w = await world(t)
  w.signedIn()
  let asked = 0
  const forgejoToken = async () => {
    asked++
    return 'tok'
  }
  const ask = (/** @type {string} */ protocol, /** @type {string} */ host) =>
    answer({ protocol, host, path: 'o/r.git' }, { cwd: w.dir, env: w.env, forgejoToken })
  assert.equal(await ask('http', w.forge.host), 'username=bot\npassword=tok\n')
  assert.equal(await ask('https', w.forge.host), null)
  assert.equal(await ask('https', 'evil.example'), null)
  assert.equal(await ask('https', 'github.com'), null)
  assert.equal(asked, 1)
})
