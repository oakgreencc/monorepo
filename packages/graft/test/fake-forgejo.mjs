// @ts-check
/**
 * A fake Forgejo over real HTTP and bare git repositories: the OAuth endpoints, the API calls graft makes, and git's
 * "dumb" HTTP for fetches. What it refuses, and how, was copied from Forgejo 17.0.5. Not a test file.
 */
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { gitIn, run } from './fixtures.mjs'

const ID = { GIT_AUTHOR_NAME: 'f', GIT_AUTHOR_EMAIL: 'f@x', GIT_COMMITTER_NAME: 'f', GIT_COMMITTER_EMAIL: 'f@x' }

/**
 * What listens: it serves the repositories' files itself and passes the rest on. In its own thread, because graft
 * runs `git fetch` synchronously, and a server in the same thread could not answer it.
 */
const FRONT = `
const { createServer, request } = require('node:http')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { parentPort, workerData: { dir, inner } } = require('node:worker_threads')
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (path.includes('.git/')) {
    if (path.endsWith('/info/refs')) execFileSync('git', ['-C', join(dir, path, '../..'), 'update-server-info'])
    const file = join(dir, path)
    return existsSync(file) ? res.end(readFileSync(file)) : res.writeHead(404).end()
  }
  const { method, headers } = req
  req.pipe(request({ host: '127.0.0.1', port: inner, path: req.url, method, headers }, (r) => {
    res.writeHead(r.statusCode, r.headers)
    r.pipe(res)
  }).on('error', () => res.destroy()))
})
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
`

/** @param {string} dir */
export async function fakeForgejo(dir) {
  const state = {
    user: 'bot',
    canPush: false,
    secret: /** @type {string | null} */ (null),
    /** ms an access token lives */
    ttl: 3_600_000,
    /** @type {Map<string, number>} */ access: new Map(),
    /** @type {Set<string>} */ refresh: new Set(),
    /** @type {Map<string, any>} */ codes: new Map(),
    /** @type {any[]} */ prs: [],
    /** @type {any[]} */ statuses: [],
    /** @type {any[]} */ reviews: [],
    /** @type {Record<string, string>} fork full name → parent */ forks: {},
    /** @type {{ method: string, path: string, auth: string | undefined }[]} */ calls: [],
    /** Runs before a contents call is applied. */ beforeCommit: () => {},
    /** Changes the entry list a commit is built from. */ corrupt: false,
    syncWorks: true,
    refreshes: 0,
  }
  const bare = (/** @type {string} */ full) => join(dir, `${full}.git`)
  const g = (/** @type {string} */ full) => gitIn(bare(full))
  /** @type {(full: string, branch: string) => string | null} */
  const head = (full, branch) => {
    try {
      return g(full)(['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).trim()
    } catch {
      return null
    }
  }
  const secrets = () => [...state.access.keys(), ...state.refresh, ...state.codes.keys()]
  const issue = () => {
    const access = `at.${randomBytes(20).toString('hex')}`
    const refresh = `rt.${randomBytes(20).toString('hex')}`
    state.access.set(access, Date.now() + state.ttl)
    state.refresh.add(refresh)
    issued.push(access, refresh)
    return { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: state.ttl / 1000 }
  }
  /** Every secret handed out. @type {string[]} */
  const issued = []

  /** Commit `files` onto a branch, refusing what Forgejo refuses. */
  const commitFiles = (/** @type {string} */ full, /** @type {any} */ { branch, message, files }) => {
    const git = g(full)
    const parent = head(full, branch)
    if (!parent) return [404, { message: 'branch does not exist' }]
    const env = { ...ID, GIT_INDEX_FILE: join(bare(full), 'api-index'), GIT_WORK_TREE: bare(full) }
    rmSync(env.GIT_INDEX_FILE, { force: true })
    git(['read-tree', parent], { env })
    for (const f of files) {
      const [mode, sha] = git(['ls-files', '-s', '--', f.path], { env }).split(/\s/)
      if (f.operation === 'create' ? sha : sha !== f.sha) return [422, { message: `sha does not match: ${f.path}` }]
      if (f.operation === 'delete') git(['update-index', '--force-remove', '--', f.path], { env })
      else {
        const bytes = Buffer.from(state.corrupt ? 'eA==' : f.content, 'base64')
        const blob = git(['hash-object', '-w', '--stdin'], { input: bytes }).trim()
        git(['update-index', '--add', '--cacheinfo', `${mode || '100644'},${blob},${f.path}`], { env })
      }
    }
    const tree = git(['write-tree'], { env }).trim()
    const sha = git(['commit-tree', tree, '-p', parent, '-m', message], { env }).trim()
    git(['update-ref', `refs/heads/${branch}`, sha])
    return [
      201,
      { commit: { sha, html_url: `${url}/${full}/commit/${sha}`, tree: { sha: tree }, parents: [{ sha: parent }] } },
    ]
  }

  const repoJson = (/** @type {string} */ full) => ({
    full_name: full,
    name: full.split('/')[1],
    owner: { login: full.split('/')[0] },
    default_branch: 'main',
    fork: full in state.forks,
    parent: state.forks[full] ? { full_name: state.forks[full] } : null,
    permissions: { push: state.canPush || full.startsWith(`${state.user}/`), pull: true },
  })

  /** @type {(method: string, path: string, query: URLSearchParams, body: any) => [number, any]} */
  const api = (method, path, query, body) => {
    if (path === '/user') return [200, { login: state.user }]
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path)
    if (!m || !existsSync(bare(m[1]))) return [404, { message: 'not found' }]
    const [, full, rest = ''] = m
    const key = `${method} ${rest}`
    if (key === 'GET ') return [200, repoJson(full)]
    if (key === 'GET /forks')
      return [
        200,
        Object.keys(state.forks)
          .filter((f) => state.forks[f] === full)
          .map(repoJson),
      ]
    if (key === 'POST /forks') {
      const fork = `${state.user}/${full.split('/')[1]}`
      if (existsSync(bare(fork))) return [409, { message: 'already exists' }]
      cpSync(bare(full), bare(fork), { recursive: true })
      state.forks[fork] = full
      return [202, repoJson(fork)]
    }
    const branch = /^(GET|DELETE) \/branches\/(.+)$/.exec(key)
    if (branch) {
      const name = decodeURIComponent(branch[2])
      const sha = head(full, name)
      if (!sha) return [404, { message: 'branch does not exist' }]
      if (branch[1] === 'GET') return [200, { name, commit: { id: sha } }]
      g(full)(['update-ref', '-d', `refs/heads/${name}`])
      return [204, null]
    }
    if (key === 'POST /branches') {
      if (head(full, body.new_branch_name)) return [409, { message: 'exists' }]
      g(full)(['update-ref', `refs/heads/${body.new_branch_name}`, body.old_ref_name])
      return [201, {}]
    }
    const commit = /^GET \/git\/commits\/(\w+)$/.exec(key)
    if (commit) {
      try {
        g(full)(['cat-file', '-e', `${commit[1]}^{commit}`])
        return [200, { sha: commit[1] }]
      } catch {
        return [404, { message: 'not found' }]
      }
    }
    if (method === 'POST' && rest.startsWith('/sync_fork/')) {
      if (!state.syncWorks) return [400, { message: "You can't sync this branch" }]
      g(full)(['fetch', '-q', bare(state.forks[full]), '+main:main'])
      return [204, null]
    }
    if (key === 'POST /contents') {
      state.beforeCommit()
      return /** @type {[number, any]} */ (commitFiles(full, body))
    }
    if (key === 'GET /pulls')
      return [200, state.prs.filter((p) => p.state === 'open' && p.head.ref === query.get('head'))]
    if (key === 'POST /pulls') {
      const [owner, ref] = body.head.includes(':') ? body.head.split(':') : [full.split('/')[0], body.head]
      const number = state.prs.length + 1
      const source = `${owner}/${full.split('/')[1]}`
      const pr = {
        number,
        state: 'open',
        title: body.title,
        body: body.body,
        base: { ref: body.base },
        head: { ref, repo: { full_name: source } },
        html_url: `${url}/${full}/pulls/${number}`,
      }
      state.prs.push(pr)
      return [201, pr]
    }
    const pull = /^GET \/pulls\/(\d+)(\/reviews)?$/.exec(key)
    if (pull) return [200, pull[2] ? state.reviews : state.prs[Number(pull[1]) - 1]]
    if (/^GET \/commits\/\w+\/statuses$/.test(key)) return [200, state.statuses]
    return [404, { message: 'not found' }]
  }

  const token = (/** @type {URLSearchParams} */ form) => {
    if ((form.get('client_secret') ?? null) !== state.secret) return [400, { error: 'invalid_client' }]
    if (form.get('grant_type') === 'refresh_token') {
      state.refreshes++
      const used = form.get('refresh_token') ?? ''
      if (!state.refresh.delete(used))
        return [400, { error: 'unauthorized_client', error_description: `token was already used: ${used}` }]
      return [200, issue()]
    }
    issued.push(form.get('code_verifier') ?? 'no verifier')
    const code = state.codes.get(form.get('code') ?? '')
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url')
    if (!code || code.challenge !== challenge || code.redirect !== form.get('redirect_uri'))
      return [400, { error: 'unauthorized_client', error_description: `bad code ${form.get('code')}` }]
    return [200, issue()]
  }

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const text = Buffer.concat(chunks).toString()
    const u = new URL(req.url ?? '/', 'http://x')
    state.calls.push({ method: req.method ?? '', path: u.pathname, auth: req.headers.authorization })
    const send = (/** @type {number} */ status, /** @type {any} */ body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(body === null ? '' : JSON.stringify(body))
    }
    if (u.pathname === '/login/oauth/access_token') {
      const [status, body] = token(new URLSearchParams(text))
      return send(/** @type {number} */ (status), body)
    }
    if (u.pathname.startsWith('/api/v1/')) {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
      if (!((state.access.get(bearer) ?? 0) > Date.now())) return send(401, { message: `invalid token ${bearer}` })
      if (u.pathname === '/api/v1/moved') return void res.writeHead(307, { location: 'http://127.0.0.1:9/' }).end()
      const [status, body] = api(req.method ?? '', u.pathname.slice(7), u.searchParams, text ? JSON.parse(text) : null)
      return send(status, body)
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const inner = /** @type {import('node:net').AddressInfo} */ (server.address()).port
  const front = new Worker(FRONT, { eval: true, workerData: { dir, inner } })
  const port = await new Promise((r) => front.once('message', r))
  const url = `http://127.0.0.1:${port}`
  mkdirSync(dir, { recursive: true })

  return {
    state,
    url,
    host: `127.0.0.1:${port}`,
    bare,
    head,
    issued,
    secrets,
    issue,
    commitFiles,
    /** A person approving: what the browser is redirected to. @param {string} authorizeUrl */
    approve(authorizeUrl) {
      const q = new URL(authorizeUrl).searchParams
      const code = `code-${randomBytes(12).toString('hex')}`
      issued.push(code)
      state.codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') })
      return `${q.get('redirect_uri')}?code=${code}&state=${q.get('state')}`
    },
    close: async () => {
      await front.terminate()
      server.closeAllConnections()
      return new Promise((r) => server.close(r))
    },
  }
}

/** `/usr/bin/security` over a Map, recording what each call was given. */
export function fakeSecurity() {
  /** @type {Map<string, { account: string, value: string }>} */
  const items = new Map()
  /** @type {{ args: string[], input?: string }[]} */
  const calls = []
  return {
    items,
    calls,
    /** @type {import('../src/forgejo/keychain.mjs').Security} */
    security(args, input) {
      calls.push({ args, input })
      if (args[0] === '-i') {
        const m = /^add-generic-password -U -s (\S+) -a (\S+) -w (\S+)\n$/.exec(input ?? '')
        if (m) items.set(m[1], { account: m[2], value: m[3] })
        return { status: m ? 0 : 1, stdout: '' }
      }
      const item = items.get(args[args.indexOf('-s') + 1])
      const account = args.includes('-a') ? args[args.indexOf('-a') + 1] : null
      if (!item || (account && account !== item.account)) return { status: 44, stdout: '' }
      return { status: 0, stdout: args.includes('-w') ? `${item.value}\n` : `    "acct"<blob>="${item.account}"\n` }
    },
  }
}
