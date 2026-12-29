// @ts-check
/**
 * Forgejo end to end, over a fake server (fake-forgejo.mjs): sign in, fork, publish, open a PR, publish again with a
 * lapsed token, read the PR. Then what is refused, and what a GitHub-only verb says.
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runApi, runGraphql, runJobs } from '../src/cli/api.mjs'
import { run as runCi } from '../src/cli/ci.mjs'
import { run as runIssue } from '../src/cli/issue.mjs'
import { run as runPr } from '../src/cli/pr.mjs'
import { runAdvance, runMerge, runPublish } from '../src/cli/publish.mjs'
import { run as runStatus } from '../src/cli/status.mjs'
import { run as runWorktree } from '../src/cli/worktree.mjs'
import { checkRuns } from '../src/forgejo/checks.mjs'
import { forgejoClient } from '../src/forgejo/client.mjs'
import { saveHost } from '../src/forgejo/hosts.mjs'
import { clientService, loginKeychain } from '../src/forgejo/keychain.mjs'
import { signIn } from '../src/forgejo/oauth.mjs'
import { checkVerdict } from '../src/github/checks.mjs'
import { forgejoFindings } from '../src/setup/doctor.mjs'
import { run as runSetup } from '../src/setup/index.mjs'
import { fakeForgejo, fakeSecurity } from './fake-forgejo.mjs'
import { run } from './fixtures.mjs'

const UP = 'upstream/lib'
const FORK = 'bot/lib'

/** Run a verb with its output captured, stdout and stderr together. @param {() => any} fn */
async function captured(fn) {
  const { log, error } = console
  /** @type {string[]} */
  const lines = []
  console.log = console.error = (...a) => void lines.push(a.join(' '))
  try {
    return { code: await fn(), text: lines.join('\n') }
  } finally {
    Object.assign(console, { log, error })
  }
}

/** @param {import('node:test').TestContext} t */
async function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'graft-fjp-'))
  const srv = join(dir, 'srv')
  const forge = await fakeForgejo(srv)
  t.after(() => forge.close())
  const seed = join(dir, 'seed')
  mkdirSync(seed)
  run(seed, ['init', '-qb', 'main'])
  for (const [p, text] of [
    ['a.txt', 'one\n'],
    ['gone.txt', 'two\n'],
    ['old.txt', 'moved\n'],
    ['run.sh', '#!/bin/sh\n'],
    ['d/x', 'x\n'],
  ]) {
    mkdirSync(join(seed, p, '..'), { recursive: true })
    writeFileSync(join(seed, p), text)
  }
  writeFileSync(join(seed, 'pic.bin'), Buffer.from([0, 255, 1, 254]))
  chmodSync(join(seed, 'run.sh'), 0o755)
  symlinkSync('a.txt', join(seed, 'link'))
  run(seed, ['add', '-A'])
  run(seed, ['commit', '-qm', 'init'])
  mkdirSync(join(srv, 'upstream'), { recursive: true })
  run(dir, ['clone', '-q', '--bare', seed, forge.bare(UP)])

  const sec = fakeSecurity()
  sec.items.set(clientService(forge.host), { account: 'cid', value: '' })
  const keychain = loginKeychain({ security: sec.security, platform: 'darwin' })
  // The verbs read the environment themselves.
  process.env.GRAFT_HOME = join(dir, 'home')
  process.env.OAKGREEN_FOREST_CONFIG_PATH = join(dir, 'forest.json')
  const record = { host: forge.host, url: forge.url, clientId: 'cid', user: 'bot' }
  const issued = forge.issue()
  keychain.writeTokens(forge.host, {
    access: issued.access_token,
    refresh: issued.refresh_token,
    expiresAt: Date.now() + 3_600_000,
  })
  saveHost(record)
  const client = () => forgejoClient({ record, keychain, sleep: async () => {}, report: () => {} })

  const wt = join(dir, 'wt')
  run(dir, ['clone', '-q', forge.bare(UP), wt])
  run(wt, ['remote', 'set-url', 'origin', `${forge.url}/${UP}.git`])
  // A machine with git-lfs installed would run its filter here, which adds hooks of its own to the repository.
  for (const key of ['process', 'clean', 'smudge']) run(wt, ['config', `filter.lfs.${key}`, ''])
  run(wt, ['config', 'filter.lfs.required', 'false'])
  const write = (/** @type {string} */ p, /** @type {string | Buffer} */ text) => {
    mkdirSync(join(wt, p, '..'), { recursive: true })
    writeFileSync(join(wt, p), text)
  }
  const publish = (/** @type {string[]} */ ...args) =>
    captured(() => runPublish(['agent/x', 'feat: x', '--all', ...args, '-C', wt], { client: client() }))
  const writes = () => forge.state.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/'))
  return { dir, forge, wt, sec, keychain, record, client, write, publish, writes }
}

test('end to end: sign in, fork, publish, PR; a second publish after the token lapsed updates the same PR', async (t) => {
  const w = await world(t)
  const { forge } = w
  /** @type {string[]} */
  const said = []
  await signIn({
    host: forge.host,
    url: forge.url,
    keychain: w.keychain,
    say: (l) => {
      said.push(l)
      const to = /http\S+\/authorize\?\S+/.exec(l)?.[0]
      if (to) fetch(forge.approve(to))
    },
  })
  w.write('a.txt', 'one\nmore\n')
  w.write('run.sh', '#!/bin/sh\necho hi\n')
  w.write('pic.bin', Buffer.from([9, 0, 200, 255]))
  w.write('new.bin', Buffer.from([0, 1, 2, 250]))
  w.write('sp ace/é.txt', 'odd\n')
  rmSync(join(w.wt, 'gone.txt'))
  renameSync(join(w.wt, 'old.txt'), join(w.wt, 'renamed.txt'))
  run(w.wt, ['add', '-A'])
  const intended = run(w.wt, ['write-tree']).trim()

  const first = await w.publish('--pr', 'One')
  assert.equal(first.code, 0)
  assert.match(first.text, /forked upstream\/lib to bot\/lib/)
  assert.match(first.text, /not supported on Forgejo/)
  assert.doesNotMatch(first.text, /Verified/)
  const head = forge.head(FORK, 'agent/x')
  assert.equal(run(forge.bare(FORK), ['rev-parse', `${head}^{tree}`]).trim(), intended)
  assert.equal(forge.head(UP, 'agent/x'), null)
  assert.equal(run(w.wt, ['rev-parse', 'HEAD']).trim(), head)
  assert.equal(forge.state.prs.length, 1)
  assert.deepEqual([forge.state.prs[0].head.repo.full_name, forge.state.prs[0].base.ref], [FORK, 'main'])

  for (const token of forge.state.access.keys()) forge.state.access.set(token, 0)
  w.write('a.txt', 'again\n')
  const second = await w.publish('--pr', 'One')
  assert.match(second.text, /already open/)
  assert.ok(forge.state.refreshes >= 1)
  assert.equal(forge.state.prs.length, 1)
  assert.equal(run(forge.bare(FORK), ['rev-parse', 'agent/x^']).trim(), head)
  assert.equal(forge.state.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/forks')).length, 1)

  const third = await w.publish('--pr', 'One')
  assert.match(third.text, /nothing to publish/)
  // git's push endpoint was never asked for, and no secret was printed or passed as an argument.
  assert.ok(!forge.state.calls.some((c) => /receive-pack/.test(c.path)))
  const seen = [said.join(), first.text, second.text, third.text, JSON.stringify(w.sec.calls.map((c) => c.args))].join()
  for (const s of forge.issued) assert.ok(!seen.includes(s))
})

test('a user who can push publishes to the repository itself; --draft is a WIP: title', async (t) => {
  const w = await world(t)
  w.forge.state.canPush = true
  w.write('a.txt', 'x\n')
  await w.publish('--pr', 'One', '--draft')
  assert.ok(w.forge.head(UP, 'agent/x'))
  assert.deepEqual(w.forge.state.forks, {})
  assert.equal(w.forge.state.prs[0].title, 'WIP: One')
  assert.equal(w.forge.state.prs[0].head.repo.full_name, UP)
})

for (const [what, change, why] of /** @type {[string, (w: any) => void, RegExp][]} */ ([
  ['a new symlink', (w) => symlinkSync('a.txt', join(w.wt, 'l2')), /l2: a symlink/],
  [
    'a changed symlink',
    (w) => {
      rmSync(join(w.wt, 'link'))
      symlinkSync('run.sh', join(w.wt, 'link'))
    },
    /link: a symlink/,
  ],
  [
    'a new executable',
    (w) => {
      w.write('n.sh', 'x')
      chmodSync(join(w.wt, 'n.sh'), 0o755)
    },
    /n\.sh: a new executable/,
  ],
  ['a mode change', (w) => chmodSync(join(w.wt, 'a.txt'), 0o755), /a\.txt: a mode change \(100644 to 100755\)/],
  [
    'a file turned directory',
    (w) => {
      rmSync(join(w.wt, 'a.txt'))
      w.write('a.txt/f', 'x')
    },
    /a\.txt\/f: a file replaced by a directory/,
  ],
  [
    'a directory turned file',
    (w) => {
      rmSync(join(w.wt, 'd'), { recursive: true })
      w.write('d', 'x')
    },
    /d: a directory replaced by a file/,
  ],
  [
    'a Git LFS file',
    (w) => {
      w.write('.gitattributes', '*.psd filter=lfs\n')
      w.write('p.psd', 'x')
    },
    /p\.psd: a Git LFS file/,
  ],
  [
    'a submodule',
    (w) => {
      const sub = join(w.wt, 'sub')
      mkdirSync(sub)
      run(sub, ['init', '-q'])
      run(sub, ['commit', '-q', '--allow-empty', '-m', 's'])
      run(w.wt, ['-c', 'advice.addEmbeddedRepo=false', 'add', 'sub'])
    },
    /sub: a submodule/,
  ],
]))
  test(`refused before anything is sent: ${what}`, async (t) => {
    const w = await world(t)
    w.write('fine.txt', 'fine\n')
    change(w)
    await assert.rejects(w.publish('--pr', 'One'), (/** @type {Error} */ err) => {
      assert.match(err.message, why)
      assert.doesNotMatch(err.message, /fine\.txt/)
      return true
    })
    assert.deepEqual(w.writes(), [])
  })

test('refused: a merge commit, through merge', async (t) => {
  const w = await world(t)
  await assert.rejects(
    runMerge(['agent/x', '-C', w.wt], { client: w.client() }),
    /merge commit\): not supported on Forgejo/,
  )
  assert.deepEqual(w.writes(), [])
})

test('a branch that moved: refused and untouched, then advance and publish', async (t) => {
  const w = await world(t)
  w.write('a.txt', 'x\n')
  await w.publish('--pr', 'One')
  const other = {
    branch: 'agent/x',
    message: 'other',
    files: [{ operation: 'create', path: 'theirs', content: 'eA==' }],
  }
  w.forge.commitFiles(FORK, other)
  const theirs = w.forge.head(FORK, 'agent/x')
  w.write('a.txt', 'y\n')
  await assert.rejects(w.publish(), /the branch moved[\s\S]*graft advance agent\/x/)
  assert.equal(w.forge.head(FORK, 'agent/x'), theirs)
  await captured(() => runAdvance(['agent/x', '-C', w.wt], { client: w.client() }))
  assert.equal((await w.publish()).code, 0)
  assert.equal(run(w.forge.bare(FORK), ['rev-parse', 'agent/x^']).trim(), theirs)
})

test('a branch that moves in the last instant: reported as not published, and their commit is kept', async (t) => {
  const w = await world(t)
  w.write('a.txt', 'x\n')
  w.forge.state.beforeCommit = () => {
    w.forge.commitFiles(FORK, {
      branch: 'agent/x',
      message: 'o',
      files: [{ operation: 'create', path: 'theirs', content: 'eA==' }],
    })
  }
  await assert.rejects(w.publish('--pr', 'One'), /NOT what this worktree holds: the branch moved/)
  assert.match(run(w.forge.bare(FORK), ['ls-tree', '--name-only', 'agent/x']), /theirs/)
  assert.equal(w.forge.state.prs.length, 0)
})

test('a tree Forgejo built differently fails the publish, opens no PR, and removes the new branch', async (t) => {
  const w = await world(t)
  w.write('a.txt', 'x\n')
  w.forge.state.corrupt = true
  await assert.rejects(w.publish('--pr', 'One'), /but the local tree is[\s\S]*The new branch was removed/)
  assert.equal(w.forge.head(FORK, 'agent/x'), null)
  assert.equal(w.forge.state.prs.length, 0)
})

test('a fork behind upstream is brought up to it, or the publish is refused', async (t) => {
  const w = await world(t)
  await w.client().json(`/repos/${UP}/forks`, 'POST', {})
  w.forge.commitFiles(UP, {
    branch: 'main',
    message: 'later',
    files: [{ operation: 'create', path: 'late', content: 'eA==' }],
  })
  const base = w.forge.head(UP, 'main')
  run(w.wt, ['fetch', '-q', w.forge.bare(UP), '+main:refs/remotes/origin/main'])
  run(w.wt, ['reset', '-q', '--hard', 'origin/main'])
  w.write('a.txt', 'x\n')
  w.forge.state.syncWorks = false
  await assert.rejects(w.publish('--pr', 'One'), /fork bot\/lib does not have[\s\S]*Nothing was committed/)
  assert.equal(w.forge.head(FORK, 'agent/x'), null)
  w.forge.state.syncWorks = true
  await w.publish('--pr', 'One')
  assert.equal(run(w.forge.bare(FORK), ['rev-parse', 'agent/x^']).trim(), base)
})

test('the fork is found under another name, and an unrelated repository of that name is not used', async (t) => {
  const w = await world(t)
  mkdirSync(join(w.dir, 'srv', 'bot'), { recursive: true })
  run(w.dir, ['clone', '-q', '--bare', w.forge.bare(UP), w.forge.bare(FORK)])
  w.write('a.txt', 'x\n')
  await assert.rejects(w.publish(), /already has a repository named lib that is not a fork/)
  run(w.dir, ['clone', '-q', '--bare', w.forge.bare(UP), w.forge.bare('bot/lib-fork')])
  w.forge.state.forks['bot/lib-fork'] = UP
  await w.publish()
  assert.ok(w.forge.head('bot/lib-fork', 'agent/x'))
  assert.equal(w.forge.head(FORK, 'agent/x'), null)
})

test('the local gates still apply: scope, protected paths and payload', async (t) => {
  const w = await world(t)
  w.write('a.txt', 'x\n')
  const noScope = () => runPublish(['agent/x', 'm', '-C', w.wt], { client: w.client() })
  await assert.rejects(noScope(), /--paths/)
  w.write('.graft.json', '{}\n')
  await assert.rejects(w.publish(), /\.graft\.json/)
  rmSync(join(w.wt, '.graft.json'))
  w.write('big.bin', Buffer.alloc(30_000_000))
  await assert.rejects(w.publish(), /big\.bin/)
  assert.deepEqual(w.writes(), [])
})

test('reading a PR: its state and reviews through graft api, its statuses through graft ci wait', async (t) => {
  const w = await world(t)
  const { state } = w.forge
  w.write('a.txt', 'x\n')
  await w.publish('--pr', 'One')
  const api = async (/** @type {string} */ path) =>
    JSON.parse((await captured(() => runApi(['GET', path, '-C', w.wt], { client: w.client() }))).text)
  assert.equal((await api(`/repos/${UP}/pulls/1`)).state, 'open')
  state.reviews = [{ state: 'APPROVED' }, { state: 'REQUEST_CHANGES' }]
  const reviews = await api(`/repos/${UP}/pulls/1/reviews`)
  assert.deepEqual(
    reviews.map((/** @type {any} */ r) => r.state),
    ['APPROVED', 'REQUEST_CHANGES'],
  )

  const wait = (/** @type {string} */ ref) =>
    captured(() =>
      runCi(['wait', ref, '--check', 'ci', '--timeout', '0', '-C', w.wt], {
        client: w.client(),
        sleep: async () => {},
      }),
    )
  const status = (/** @type {number} */ id, /** @type {string} */ s) => ({
    id,
    context: 'ci',
    status: s,
    target_url: '/r/1',
  })
  state.statuses = [status(1, 'pending')]
  assert.notEqual((await wait('agent/x')).code, 0)
  state.statuses = [status(2, 'success'), status(1, 'pending')]
  assert.equal((await wait('agent/x')).code, 0)
  state.statuses = [status(3, 'failure'), status(2, 'success')]
  assert.equal((await wait(/** @type {string} */ (w.forge.head(FORK, 'agent/x')))).code, 1)

  const read = async (/** @type {string} */ s) => {
    state.statuses = [status(9, s)]
    const input = { client: w.client(), url: w.forge.url, owner: 'upstream', repo: 'lib', ref: 'agent/x' }
    return checkVerdict(await checkRuns(input), 'ci').verdict
  }
  assert.equal(await read('error'), 'red')
  assert.notEqual(await read('warning'), 'green')
  assert.notEqual(await read('something-new'), 'green')
})

test('GitHub-only commands say "not supported on Forgejo", and doctor claims nothing it did not check', async (t) => {
  const w = await world(t)
  const at = ['-C', w.wt]
  const deps = { client: w.client() }
  /** @type {[string, () => Promise<any>][]} */
  const verbs = [
    ...['merge', 'update', 'ready', 'draft', 'approve', 'approval', 'disarm'].map(
      (s) => /** @type {[string, () => Promise<any>]} */ ([`pr ${s}`, () => runPr([s, '1', ...at], deps)]),
    ),
    ['issue', () => runIssue(['read', '1', ...at], deps)],
    ['status', () => runStatus(at)],
    ['worktree done', () => runWorktree(['done', ...at], deps)],
    ['jobs', () => runJobs(['1', ...at])],
    ['graphql', () => runGraphql(['{x}', ...at], deps)],
    ['api POST', () => runApi(['POST', `/repos/${UP}/issues`, ...at], deps)],
    ['api DELETE', () => runApi(['DELETE', `/repos/${UP}`, ...at], deps)],
    ['setup', () => runSetup(['project', ...at])],
  ]
  for (const [name, verb] of verbs) await assert.rejects(captured(verb), /not supported on Forgejo/, name)
  assert.deepEqual(w.writes(), [])

  const findings = await forgejoFindings(
    { ...w.record, owner: 'upstream', repo: 'lib', ssh: null },
    { client: async () => w.client() },
  )
  for (const what of ['commit signing', 'code owner approval', 'branch rules'])
    assert.ok(
      findings.some((f) => f.level === 'warn' && JSON.stringify(f).includes(what)),
      what,
    )
})

test('a host nobody signed in to is refused, and named', async (t) => {
  const w = await world(t)
  run(w.wt, ['remote', 'set-url', 'origin', 'https://git.example/o/r.git'])
  w.write('a.txt', 'x\n')
  await assert.rejects(
    w.publish(),
    /git\.example, a host graft is not set up for[\s\S]*graft forgejo login git\.example/,
  )
})
