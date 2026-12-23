// @ts-check
/**
 * Shared fixtures for the tests that run the publish path against REAL git,
 * with a bare repository standing in for GitHub. Not a test file itself (no
 * `.test.` in the name), so the runner does not execute it.
 *
 * `fakeGitHub` is the one fake GitHub adapter: it implements the Git
 * Database endpoints with plumbing on a bare repo, so tree shas are real.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS, merge } from '../src/config.mjs'
import { hookRunner } from '../src/git-hooks.mjs'
import { createClient } from '../src/github/app.mjs'

/**
 * Every git call here runs with the global and system config MASKED. A
 * developer's `~/.gitconfig` may carry `commit.gpgsign=true` and a signing
 * program behind a biometric prompt — so an unmasked `git commit` in a scratch
 * repo reaches for that key, hangs, and dies.
 */
export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
}

/**
 * @param {string} dir
 * @param {string[]} args
 * @param {{ encoding?: 'utf8' | 'buffer', input?: string, env?: Record<string, string> }} [opts]
 * @returns {any} a string, or a Buffer under `encoding: 'buffer'`
 */
export const run = (dir, args, opts = {}) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: opts.encoding === 'buffer' ? null : 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: opts.input,
    env: { ...process.env, ...GIT_ENV, ...(opts.env ?? {}) },
  })

/**
 * A value the test needs to exist. `resolveBranch` answers `null` for a branch
 * GitHub does not have, and `advance` reports `recorded` only when it moved.
 *
 * @template T
 * @param {T | null | undefined} value
 * @returns {T}
 */
export const must = (value) => {
  assert.ok(value != null, 'expected a value')
  return value
}

/** The `git` the operations take: runs in the worktree, honours env + encoding. */
export const gitIn =
  (dir) =>
  (args, opts = {}) =>
    run(dir, args, opts)

/**
 * A GitHub that is a bare repo. Each endpoint is the plumbing it corresponds
 * to; `POST /git/trees` in particular rebuilds the tree from `base_tree` and
 * the entries exactly as the API does, so its answer is an independent sha.
 */
export function fakeGitHub(bare) {
  const g = (args, opts) => run(bare, args, opts)
  const err = (status, path) => new Error(`${path}: ${status} {"message":"nope"}`)
  const calls = []
  async function handle(method, path, body) {
    calls.push({ method, path, body })
    const key = `${method} ${path}`
    const ref = /^GET \/repos\/o\/r\/git\/ref\/heads\/(.+)$/.exec(key)
    if (ref) {
      try {
        return { object: { sha: g(['rev-parse', '--verify', `refs/heads/${ref[1]}`]).trim() } }
      } catch {
        throw err(404, path)
      }
    }
    const commit = /^GET \/repos\/o\/r\/git\/commits\/([0-9a-f]{40})$/.exec(key)
    if (commit) {
      try {
        return { sha: commit[1], tree: { sha: g(['rev-parse', `${commit[1]}^{tree}`]).trim() } }
      } catch {
        throw err(404, path)
      }
    }
    if (key === 'POST /repos/o/r/git/blobs') {
      return {
        sha: g(['hash-object', '-w', '--stdin'], {
          input: Buffer.from(body.content, 'base64'),
        }).trim(),
      }
    }
    if (key === 'POST /repos/o/r/git/trees') {
      const env = { GIT_INDEX_FILE: join(bare, 'api-index') }
      try {
        unlinkSync(env.GIT_INDEX_FILE)
      } catch {}
      g(['read-tree', body.base_tree], { env })
      for (const e of body.tree) {
        // "Use either tree.sha or content" — both, or neither, is a 422.
        assert.notEqual(e.sha !== undefined, e.content !== undefined, `tree entry ${e.path}`)
        // `content` is a JSON string, so what GitHub stores is its UTF-8 bytes.
        const sha =
          e.content !== undefined
            ? g(['hash-object', '-w', '--stdin'], { input: Buffer.from(e.content, 'utf8') }).trim()
            : e.sha
        // --force-remove insists on a work tree even with nothing to touch; any directory will do.
        if (sha === null)
          g(['update-index', '--force-remove', '--', e.path], {
            env: { ...env, GIT_WORK_TREE: bare },
          })
        else g(['update-index', '--add', '--cacheinfo', `${e.mode},${sha},${e.path}`], { env })
      }
      return { sha: g(['write-tree'], { env }).trim() }
    }
    if (key === 'POST /repos/o/r/git/commits') {
      // The contract under test: no author/committer/signature. The fake
      // signs by refusing anything else, the way GitHub silently would not.
      assert.deepEqual(Object.keys(body).sort(), ['message', 'parents', 'tree'])
      // GitHub fills in the App as author and itself as committer — which is
      // also what makes the App's commit a different object from a local one
      // with the same tree, parents and message.
      const sha = g(['commit-tree', body.tree, ...body.parents.flatMap((p) => ['-p', p]), '-m', body.message], {
        env: {
          GIT_AUTHOR_NAME: 'sektor-agents[bot]',
          GIT_AUTHOR_EMAIL: 'bot@users.noreply.github.com',
          GIT_COMMITTER_NAME: 'GitHub',
          GIT_COMMITTER_EMAIL: 'noreply@github.com',
        },
      }).trim()
      return {
        sha,
        html_url: `https://github.com/o/r/commit/${sha}`,
        verification: { verified: true, reason: 'valid' },
      }
    }
    const patch = /^PATCH \/repos\/o\/r\/git\/refs\/heads\/(.+)$/.exec(key)
    if (patch) {
      const old = g(['rev-parse', `refs/heads/${patch[1]}`]).trim()
      try {
        g(['merge-base', '--is-ancestor', old, body.sha])
      } catch {
        throw err(422, path)
      }
      g(['update-ref', `refs/heads/${patch[1]}`, body.sha, old])
      return {}
    }
    if (key === 'POST /repos/o/r/git/refs') {
      g(['update-ref', body.ref, body.sha])
      return {}
    }

    // --- what `graft pr merge` reads, answered from the bare repo -----------
    if (key === 'GET /repos/o/r') return { default_branch: 'develop' }
    const contents = /^GET \/repos\/o\/r\/contents\/(.+)\?ref=(.+)$/.exec(key)
    if (contents) {
      try {
        const text = g(['show', `refs/heads/${decodeURIComponent(contents[2])}:${contents[1]}`])
        return { content: Buffer.from(text).toString('base64') }
      } catch {
        throw err(404, path)
      }
    }
    // `graft publish` asks whether the branch already has an open PR, and opens one.
    const openFor = /^GET \/repos\/o\/r\/pulls\?state=open&head=([^&]+)$/.exec(key)
    if (openFor) {
      const branch = decodeURIComponent(openFor[1]).replace(/^o:/, '')
      return [...pulls.values()]
        .filter((p) => p.head === branch && !p.merged)
        .map((p) => ({ number: p.number, html_url: `https://github.com/o/r/pull/${p.number}` }))
    }
    if (key === 'POST /repos/o/r/pulls') {
      const number = pulls.size + 1
      pulls.set(number, { number, head: body.head, base: body.base })
      return { number, html_url: `https://github.com/o/r/pull/${number}` }
    }
    const pull = /^GET \/repos\/o\/r\/pulls\/(\d+)(\/files\?.*)?$/.exec(key)
    if (pull) {
      const pr = pulls.get(Number(pull[1]))
      if (!pr) throw err(404, path)
      const headSha = g(['rev-parse', `refs/heads/${pr.head}`]).trim()
      if (pull[2]) {
        const names = g(['diff', '--name-only', `refs/heads/${pr.base}...${headSha}`])
          .split('\n')
          .filter(Boolean)
        return names.map((filename) => ({ filename }))
      }
      return {
        number: pr.number,
        state: pr.merged ? 'closed' : 'open',
        merged: !!pr.merged,
        node_id: `PR_${pr.number}`,
        body: pr.body ?? '',
        draft: !!pr.draft,
        mergeable_state: pr.state ?? 'clean',
        user: { login: 'sektor-agents[bot]', type: 'Bot' },
        base: { ref: pr.base },
        head: { ref: pr.head, sha: headSha },
      }
    }
    const compare = /^GET \/repos\/o\/r\/compare\/([^.]+)\.\.\.([0-9a-f]{40})$/.exec(key)
    if (compare) {
      const ref = decodeURIComponent(compare[1])
      const [b, h] = [/^[0-9a-f]{40}$/.test(ref) ? ref : `refs/heads/${ref}`, compare[2]]
      let behind, ahead
      try {
        behind = Number(g(['rev-list', '--count', `${h}..${b}`]).trim())
        ahead = Number(g(['rev-list', '--count', `${b}..${h}`]).trim())
      } catch {
        throw err(404, path) // either side unknown to GitHub
      }
      const status = ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'identical'
      return { status, ahead_by: ahead, behind_by: behind, files: changed(b, h) }
    }
    const oneCommit = /^GET \/repos\/o\/r\/commits\/([0-9a-f]{40})$/.exec(key)
    if (oneCommit) {
      const parents = g(['rev-parse', `${oneCommit[1]}^@`])
        .split('\n')
        .filter(Boolean)
      return { sha: oneCommit[1], parents: parents.map((sha) => ({ sha })) }
    }
    // --- a person's approval: what the PR closes, and who said what -----------
    if (key === 'POST /graphql' && /closingIssuesReferences/.test(body.query))
      return { data: { repository: { pullRequest: { closingIssuesReferences: { nodes: [] } } } } }
    const commitsOf = /^GET \/repos\/o\/r\/pulls\/(\d+)\/commits\?/.exec(key)
    if (commitsOf) {
      const pr = pulls.get(Number(commitsOf[1]))
      if (!pr) throw err(404, path)
      const shas = g(['rev-list', '--reverse', `refs/heads/${pr.base}..${pullHead(pr)}`])
        .split('\n')
        .filter(Boolean)
      return shas.map((sha) => ({ sha, commit: { message: g(['log', '-1', '--format=%B', sha]) } }))
    }
    const reviewsOf = /^GET \/repos\/o\/r\/pulls\/(\d+)\/reviews\?/.exec(key)
    if (reviewsOf) return pulls.get(Number(reviewsOf[1]))?.reviews ?? []
    const permission = /^GET \/repos\/o\/r\/collaborators\/([^/]+)\/permission$/.exec(key)
    if (permission) {
      const p = people.get(decodeURIComponent(permission[1]))
      if (!p) throw err(404, path)
      return { permission: p, user: { login: decodeURIComponent(permission[1]), type: 'User' } }
    }
    const issuePath = /^(GET|POST) \/repos\/o\/r\/issues\/(\d+)(?:\/(comments|events))?(?:\?.*)?$/.exec(key)
    if (issuePath) {
      const issue = issues.get(Number(issuePath[2]))
      if (!issue) throw err(404, path)
      if (issue.unreadable) throw err(403, path)
      if (issuePath[1] === 'POST') {
        const user = { login: 'sektor-agents[bot]', type: 'Bot' }
        issue.comments.push({ id: issue.comments.length + 1, body: body.body, user, created_at: tickTock() })
        return { id: issue.comments.length, html_url: 'https://github.com/o/r/issues/comment' }
      }
      if (issuePath[3] === 'comments') return issue.comments
      if (issuePath[3] === 'events') return issue.events
      return { number: Number(issuePath[2]), state: issue.state, labels: issue.labels.map((name) => ({ name })) }
    }
    const flip = key === 'POST /graphql' && /(ReadyForReview|ToDraft|disablePullRequestAutoMerge)/.exec(body.query)
    if (flip) {
      const pr = pulls.get(Number(String(body.variables.id).replace(/^PR_/, '')))
      if (!pr) throw err(404, path)
      if (flip[1] === 'disablePullRequestAutoMerge') delete pr.autoMerge
      else pr.draft = flip[1] === 'ToDraft'
      return { data: {} }
    }
    const commitPulls = /^GET \/repos\/o\/r\/commits\/([0-9a-f]{40})\/pulls(\?.*)?$/.exec(key)
    if (commitPulls) {
      // The PRs whose head contains the commit, as GitHub associates them.
      return [...pulls.values()]
        .filter((pr) => {
          try {
            g(['merge-base', '--is-ancestor', commitPulls[1], pullHead(pr)])
            return true
          } catch {
            return false
          }
        })
        .map(pullSummary)
    }
    const pullsOf = /^GET \/repos\/o\/r\/pulls\?(.*)$/.exec(key)
    if (pullsOf) {
      const q = new URLSearchParams(pullsOf[1])
      const head = q.get('head')?.replace(/^o:/, '')
      return [...pulls.values()]
        .filter((pr) => pr.head === head && (q.get('state') !== 'open' || !pr.merged))
        .map(pullSummary)
    }
    const runs = /^GET \/repos\/o\/r\/commits\/([^/]+)\/check-runs\?/.exec(key)
    if (runs) {
      const run = checks.get(decodeURIComponent(runs[1]))
      return { check_runs: run ? [{ status: 'completed', html_url: 'https://ci/run', ...run }] : [] }
    }
    const merge = /^PUT \/repos\/o\/r\/pulls\/(\d+)\/merge$/.exec(key)
    if (merge) {
      const pr = pulls.get(Number(merge[1]))
      if (!pr) throw err(404, path)
      if (g(['rev-parse', `refs/heads/${pr.head}`]).trim() !== body.sha) throw err(409, path)
      pr.merged = true
      return { sha: body.sha, merged: true }
    }
    // Arming auto-merge. `armRefusal` is GitHub's answer when it will not —
    // e.g. 'Pull request Pull request is in clean status' (mergeable now).
    if (key === 'POST /graphql' && /enablePullRequestAutoMerge/.test(body.query)) {
      const pr = pulls.get(Number(String(body.variables.id).replace(/^PR_/, '')))
      if (!pr) throw err(404, path)
      if (pr.armRefusal)
        return {
          data: { enablePullRequestAutoMerge: null },
          errors: [{ type: 'UNPROCESSABLE', message: pr.armRefusal }],
        }
      pr.autoMerge = body.variables.m
      return { data: { enablePullRequestAutoMerge: { clientMutationId: null } } }
    }
    throw err(404, path)
  }

  /** @type {Map<number, { state: string, labels: string[], comments: any[], events: any[], unreadable?: boolean }>} */
  const issues = new Map()
  /** What each login may do on the repo: `admin`, `write` or `read`. @type {Map<string, string>} */
  const people = new Map()
  /** Every call is a second later than the last. */
  let clock = Date.parse('2026-12-01T00:00:00Z')
  const tickTock = () => {
    clock += 1000
    return new Date(clock).toISOString()
  }
  /** The files of GitHub's compare `b...h`: from their merge base to `h`, each with its patch (none for a binary). */
  const changed = (/** @type {string} */ b, /** @type {string} */ h) => {
    const from = g(['merge-base', b, h]).trim()
    const rows = g(['diff', '--no-renames', '--raw', '--abbrev=40', from, h]).split('\n').filter(Boolean)
    return rows.map((/** @type {string} */ row) => {
      const [, , before, after, letter, filename] = row.split(/[ \t]+/)
      const diff = g(['diff', '--no-renames', from, h, '--', filename])
      const at = diff.indexOf('@@')
      return {
        filename,
        status: { A: 'added', D: 'removed' }[letter] ?? 'modified',
        sha: letter === 'D' ? before : after,
        ...(at < 0 ? {} : { patch: diff.slice(at) }),
      }
    })
  }
  /** @type {Map<number, { number: number, head: string, base: string, headSha: string, merged?: boolean, armRefusal?: string, autoMerge?: string, body?: string, draft?: boolean, state?: string, reviews?: any[] }>} */
  const pulls = new Map()
  /** A PR's head: its branch while it exists, else the sha GitHub keeps as refs/pull/N/head. */
  const pullHead = (pr) => {
    try {
      return g(['rev-parse', '--verify', '-q', `refs/heads/${pr.head}`]).trim()
    } catch {
      return pr.headSha
    }
  }
  const pullSummary = (pr) => ({
    number: pr.number,
    state: pr.merged ? 'closed' : 'open',
    merged_at: pr.merged ? '2026-09-26T00:00:00Z' : null,
    html_url: `https://github.com/o/r/pull/${pr.number}`,
    base: { ref: pr.base },
    head: { ref: pr.head, sha: pullHead(pr) },
  })
  /** @type {Map<string, { conclusion: string }>} */
  const checks = new Map()
  return Object.assign(clientOver(handle), {
    calls,
    /** Open PR `number` from `head` into `base` (both branches on the bare repo). */
    openPull: (number, head, base) =>
      pulls.set(number, { number, head, base, headSha: g(['rev-parse', `refs/heads/${head}`]).trim() }),
    /** The required check's latest run on `ref` (a branch name or a sha). */
    setCheck: (ref, conclusion) => checks.set(ref, { conclusion }),
    pulls,
    issues,
    people,
    now: tickTock,
  })
}

/**
 * A commit on the bare "GitHub" — someone else's merge, a PR branch — made
 * with plumbing: `files` (path → text) over `from`'s tree (default: the
 * branch itself), and `branch` moved to it. Returns the new sha.
 *
 * @param {string} bare
 * @param {string} branch
 * @param {Record<string, string>} files
 * @param {{ from?: string, message?: string }} [opts]
 */
export function commitOn(bare, branch, files, { from = branch, message = 'else' } = {}) {
  const parent = run(bare, ['rev-parse', `refs/heads/${from}`]).trim()
  const idx = { GIT_INDEX_FILE: join(bare, `commit-index-${process.pid}`) }
  try {
    unlinkSync(idx.GIT_INDEX_FILE)
  } catch {}
  run(bare, ['read-tree', parent], { env: idx })
  for (const [path, text] of Object.entries(files)) {
    const blob = run(bare, ['hash-object', '-w', '--stdin'], { input: text }).trim()
    run(bare, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env: idx })
  }
  const tree = run(bare, ['write-tree'], { env: idx }).trim()
  const sha = run(bare, ['commit-tree', tree, '-p', parent, '-m', message]).trim()
  run(bare, ['update-ref', `refs/heads/${branch}`, sha])
  return sha
}

/**
 * The REAL client (`createClient`) over a fake GitHub: `handle(method, path,
 * body)` answers like the API — returns the JSON, or throws
 * `<path>: <status> <body>`. Only `fetch` is fake, so paging, not-found
 * handling and retries are the client's own code, the same as in production.
 *
 * @param {(method: string, path: string, body: any) => any} handle
 */
export function clientOver(handle) {
  /** @type {typeof globalThis.fetch} */
  const fetch = async (url, init = {}) => {
    const path = String(url).replace(/^https:\/\/api\.github\.com/, '')
    const method = (init.method ?? 'GET').toUpperCase()
    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined
    let out
    try {
      out = await handle(method, path, body)
    } catch (e) {
      const m = /: (\d{3}) ([\s\S]*)$/.exec(String(/** @type {Error} */ (e)?.message))
      if (!m) throw e
      return new Response(m[2], { status: Number(m[1]) })
    }
    return new Response(out === undefined ? '' : JSON.stringify(out), { status: 200 })
  }
  return createClient({ token: 'fake', fetch, sleep: async () => {} })
}

/** A worktree cloned from a fresh bare "GitHub" with one base commit on `develop`. */
export function scenario() {
  const root = mkdtempSync(join(tmpdir(), 'publish-it-'))
  const seed = join(root, 'seed')
  mkdirSync(seed)
  run(seed, ['init', '-q', '-b', 'develop'])
  writeFileSync(join(seed, 'a.txt'), 'one\n')
  writeFileSync(join(seed, 'b.txt'), 'two\n')
  mkdirSync(join(seed, 'd'))
  writeFileSync(join(seed, 'd/c.txt'), 'three\n')
  run(seed, ['add', '.'])
  run(seed, ['commit', '-qm', 'base'])
  const bare = join(root, 'origin.git')
  run(root, ['clone', '-q', '--bare', seed, bare])
  const wt = join(root, 'wt')
  run(root, ['clone', '-q', bare, wt])
  run(wt, ['config', 'commit.gpgsign', 'false'])
  return {
    root,
    bare,
    wt,
    git: gitIn(wt),
    client: fakeGitHub(bare),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

export const status = (wt) => run(wt, ['status', '--porcelain', '-uall']).replace(/\n$/, '')

/** A worktree with tracked hooks in `.githooks`, and the runner publish builds. */
export function hookScenario(hooks) {
  const s = scenario()
  const dir = join(s.wt, '.githooks')
  mkdirSync(dir)
  for (const [name, body] of Object.entries(hooks)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  const config = merge(DEFAULTS, { hooks: { path: '.githooks' } })
  const runner = hookRunner({ git: s.git, root: s.wt, config, spawn: quietSpawn })
  /** The wiring the CLI uses: `runner.forPublish`. */
  const wire = (branch, remoteSha) => runner.forPublish({ branch, remoteSha })
  return { ...s, runner, wire }
}

/** The runner's spawn, with the hook's output captured instead of sent to stderr. */
export const quietSpawn = (file, args, opts) =>
  spawnSync(file, args, {
    ...opts,
    stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: { ...opts.env, ...GIT_ENV },
  })
