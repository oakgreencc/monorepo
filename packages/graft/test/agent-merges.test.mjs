// @ts-check
/**
 * `agentMerges: false`: agents open PRs and never merge them. The real verbs and hooks over a bare repo standing in
 * for GitHub (fixtures.mjs), with the setting in the base's `.graft.json`, in this machine's forest.json, or in both.
 */
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runApi, runGraphql } from '../src/cli/api.mjs'
import { run as pr } from '../src/cli/pr.mjs'
import { runMerge, runPublish } from '../src/cli/publish.mjs'
import { machineMergesOff, parseProjectConfig } from '../src/config.mjs'
import { resolveContext } from '../src/context.mjs'
import { loadForest, projectsOf } from '../src/forest.mjs'
import { decide as checkProtected } from '../src/hooks/check-protected.mjs'
import { decide as guardPrWrites } from '../src/hooks/guard-pr-writes.mjs'
import { decide as guardProtected } from '../src/hooks/guard-protected.mjs'
import { createPolicy, judge } from '../src/protected.mjs'
import { run as doctor } from '../src/setup/doctor.mjs'
import { commitOn, run, scenario } from './fixtures.mjs'

const SESSION = 'the-session'
process.env.GRAFT_SESSION = SESSION
delete process.env.CLAUDE_CODE_SESSION_ID

const OFF = { agentMerges: false }
const FOREST = join(mkdtempSync(join(tmpdir(), 'graft-forest-')), 'forest.json')
/** This machine's forest.json: `graft` is the subsection of the project `o/r`. @param {any} [graft] */
const forest = (graft) =>
  writeFileSync(FOREST, JSON.stringify(graft === undefined ? {} : { projects: { 'O/r': { graft } } }))
process.env.OAKGREEN_FOREST_CONFIG_PATH = FOREST
beforeEach(() => forest())

/**
 * `develop` on GitHub owns everything (`* @org/team`, `/ci/ @alice @bob`) and holds `policy` as its `.graft.json`
 * (`null`: none); the worktree is a clone of it.
 */
function repo(t, { policy = /** @type {any} */ (null) } = {}) {
  const s = scenario()
  t.after(s.cleanup)
  const { bare, wt, client } = s
  commitOn(bare, 'develop', {
    CODEOWNERS: '* @org/team\n/ci/ @alice @bob\n',
    'package.json': '{"name":"x"}\n',
    ...(policy ? { '.graft.json': JSON.stringify(policy) } : {}),
  })
  run(wt, ['pull', '-q', 'origin', 'develop'])
  const write = (/** @type {string} */ path, text = 'changed\n') => {
    mkdirSync(dirname(join(wt, path)), { recursive: true })
    writeFileSync(join(wt, path), text)
  }
  /** A hook call, with `origin` the github.com remote a real clone has: hooks have no --repo to go by. */
  const hooked = (/** @type {() => string | null} */ fn) => {
    run(wt, ['remote', 'set-url', 'origin', 'https://github.com/o/r.git'])
    try {
      return fn()
    } finally {
      run(wt, ['remote', 'set-url', 'origin', bare])
    }
  }
  const said = async (/** @type {() => Promise<any>} */ fn) => {
    /** @type {string[]} */
    const lines = []
    const log = console.log
    console.log = (...args) => void lines.push(args.join(' '))
    try {
      await fn()
    } finally {
      console.log = log
    }
    return lines.join('\n')
  }
  return {
    ...s,
    write,
    said,
    grant: (/** @type {string[]} */ ...scopes) => {
      mkdirSync(join(wt, '.git', 'graft'), { recursive: true })
      writeFileSync(
        join(wt, '.git', 'graft', 'maintainer.json'),
        JSON.stringify({
          reason: 'said yes',
          scopes,
          grantedAt: '',
          expiresAt: '2099-01-01T00:00:00Z',
          session: SESSION,
          via: 't',
        }),
      )
    },
    publish: (/** @type {string} */ paths, /** @type {string[]} */ ...flags) =>
      said(() => runPublish(['agent/x', 'feat: x', '--paths', paths, '--repo', 'o/r', '-C', wt, ...flags], { client })),
    edit: (/** @type {string} */ path, content = 'changed\n') =>
      hooked(() =>
        guardProtected(
          { cwd: wt, tool_name: 'Write', tool_input: { file_path: join(wt, path), content } },
          { env: process.env },
        ),
      ),
    afterBash: () => hooked(() => checkProtected({ cwd: wt, tool_name: 'Bash' }, { env: process.env })),
    /** PR #7 from agent/pr into `base`. */
    openPr: (base = 'develop') => {
      commitOn(bare, 'agent/pr', { 'a.txt': 'pr\n' }, { from: base })
      client.openPull(7, 'agent/pr', base)
      return /** @type {any} */ (client.pulls.get(7))
    },
    merge: (/** @type {string[]} */ ...flags) =>
      said(() => pr(['merge', '7', '--repo', 'o/r', '-C', wt, ...flags], { client })),
    writes: () => client.calls.filter((c) => c.method !== 'GET' && c.path !== '/graphql'),
  }
}

/** The setting from each source alone, and from both when they disagree: `false` wins. */
const SOURCES = /** @type {[string, any, any, RegExp][]} */ ([
  ['.graft.json alone', OFF, undefined, /agentMerges is false in \.graft\.json on `develop`/],
  ['forest.json alone', null, OFF, /agentMerges is false in \S*forest\.json \(projects\["O\/r"\]\.graft\)/],
  ['.graft.json false, forest.json true', OFF, { agentMerges: true }, /\.graft\.json on `develop`/],
  ['.graft.json true, forest.json false', { agentMerges: true }, OFF, /forest\.json/],
])

for (const [name, policy, machine, source] of SOURCES) {
  test(`${name}: publish takes CODEOWNERS paths without a grant and names who must review`, async (t) => {
    const s = repo(t, { policy })
    forest(machine)
    s.write('a.txt')
    s.write('ci/run.mjs')
    const out = await s.publish('a.txt,ci/run.mjs', '--pr', 'X')
    assert.match(out, source)
    assert.match(out, /^ {2}@org\/team — a\.txt$/m)
    assert.match(out, /^ {2}@alice or @bob — ci\/run\.mjs$/m)
    assert.equal(s.client.pulls.get(1)?.base, 'develop')
  })

  test(`${name}: the edit hooks allow the same paths`, (t) => {
    const s = repo(t, { policy })
    forest(machine)
    assert.equal(s.edit('ci/run.mjs'), null)
    s.write('ci/run.mjs')
    assert.equal(s.afterBash(), null)
  })

  test(`${name}: pr merge is refused, with --auto and with a merge grant`, async (t) => {
    const s = repo(t, { policy })
    forest(machine)
    const pull = s.openPr()
    s.grant('merge', 'protected')
    for (const flags of [[], ['--auto']])
      await assert.rejects(s.merge(...flags), (/** @type {Error} */ err) => {
        assert.match(err.message, source)
        assert.match(err.message, /A person reviews and merges it/)
        assert.doesNotMatch(err.message, /grant/)
        return true
      })
    assert.ok(!pull.merged && !pull.autoMerge)
    assert.deepEqual(s.writes(), [])
  })
}

test('unset, or true in both: a CODEOWNERS path needs a grant, and a granted merge goes through', async (t) => {
  for (const [policy, machine] of [
    [null, undefined],
    [{ agentMerges: true }, { agentMerges: true }],
  ]) {
    const s = repo(t, { policy })
    forest(machine)
    s.write('a.txt')
    await assert.rejects(s.publish('a.txt'), /1 path is protected[\s\S]*--scope protected/)
    assert.match(String(s.edit('a.txt')), /is protected/)
    assert.match(String(s.afterBash()), /a\.txt/)
    const pull = s.openPr()
    await assert.rejects(s.merge(), /--scope merge/)
    s.grant('merge')
    await s.merge()
    assert.equal(pull.merged, true)
  }
})

test('an uncommitted or branch-only agentMerges: false lifts nothing, in publish or the edit hooks', async (t) => {
  const s = repo(t, { policy: { agentMerges: true } })
  const gated = async () => {
    await assert.rejects(s.publish('a.txt'), /1 path is protected/)
    assert.match(String(s.edit('ci/run.mjs')), /is protected/)
    assert.match(String(s.afterBash()), /a\.txt/)
  }
  s.write('a.txt')
  s.write('.graft.json', JSON.stringify(OFF))
  await gated()

  // Pushed on a branch, and the worktree's own baseBranch pointed at it.
  commitOn(s.bare, 'agent/policy', { '.graft.json': JSON.stringify(OFF) }, { from: 'develop' })
  run(s.wt, ['fetch', '-q', 'origin', 'agent/policy'])
  s.write('.graft.json', JSON.stringify({ ...OFF, baseBranch: 'agent/policy' }))
  await gated()

  // Nor does naming that branch as the base, for either gate.
  run(s.wt, ['checkout', '-q', '--', '.graft.json'])
  await assert.rejects(s.publish('a.txt', '--base', 'agent/policy'), /agents merge only into `develop`/)
  s.grant('merge')
  await assert.rejects(s.publish('a.txt', '--base', 'agent/policy'), /1 path is protected/)
})

test("an uncommitted `repo` does not borrow another project's setting in the hooks", (t) => {
  const s = repo(t, { policy: { repo: 'other/repo' } })
  forest(OFF)
  s.write('.graft.json', JSON.stringify({ repo: 'o/r' }))
  assert.match(String(s.edit('ci/run.mjs')), /is protected/)
})

test('impossible, protected.extra and self-protected paths stay gated though CODEOWNERS owns them too', async (t) => {
  const s = repo(t, { policy: { ...OFF, protected: { extra: ['/infra/'] } } })
  /** @type {[string, string, RegExp][]} */
  const guarded = [
    ['infra/x.tf', 'x', /protected\.extra/],
    ['.graft.json', '{}', /defines the protection/],
    ['CODEOWNERS', '', /defines the protection/],
    ['.claude/settings.json', '{}', /defines the protection/],
  ]
  for (const [path, text, why] of guarded) {
    assert.match(String(s.edit(path, text)), why, path)
    s.write(path, text)
    assert.match(String(s.afterBash()), why, path)
    await assert.rejects(s.publish(path), why, path)
    run(s.wt, ['clean', '-qfd'])
    run(s.wt, ['checkout', '-q', '--', '.'])
  }

  s.grant('protected')
  s.write('infra/x.tf')
  s.write('.github/workflows/ci.yml')
  await assert.rejects(s.publish('.github/workflows/ci.yml'), /cannot be written by the App at all/)
  assert.match(String(s.edit('.github/workflows/ci.yml')), /No grant unlocks this/)
  const out = await s.publish('infra/x.tf')
  assert.match(out, /published under maintainer grant \("said yes"\): infra\/x\.tf/)
  assert.match(out, /@org\/team — infra\/x\.tf/)
})

test('package.json: its "graft" key still needs a grant, the rest is only its owner\'s', async (t) => {
  const s = repo(t)
  forest(OFF)
  const keyed = '{"name":"x","graft":{}}'
  assert.match(String(s.edit('package.json', keyed)), /"graft" key defines the protection/)
  s.write('package.json', keyed)
  assert.match(String(s.afterBash()), /"graft" key defines the protection/)
  await assert.rejects(s.publish('package.json'), /"graft" key defines the protection/)

  run(s.wt, ['checkout', '-q', '--', 'package.json'])
  const bump = '{"name":"y"}'
  assert.equal(s.edit('package.json', bump), null)
  s.write('package.json', bump)
  assert.equal(s.afterBash(), null)
  assert.match(await s.publish('package.json'), /@org\/team — package\.json/)
})

test('judge: every policy is asked what else protects a path its owner alone does not hold back', () => {
  const codeowners = { path: 'CODEOWNERS', text: '* @a\n' }
  const extra = parseProjectConfig('{"protected":{"extra":["/x/"]}}')
  const v = judge({
    paths: ['x/1', 'y/1'],
    policies: [createPolicy({ codeowners }), createPolicy({ codeowners, config: extra })],
    mergesOff: () => true,
  })
  assert.deepEqual(
    v.protected.map((h) => h.path),
    ['x/1'],
  )
  assert.deepEqual(
    v.owned.map((h) => h.path),
    ['x/1', 'y/1'],
  )
})

test('publish cuts from, and opens a PR against, a base outside mergeableBases', async (t) => {
  const s = repo(t, { policy: { ...OFF, mergeableBases: ['develop'] } })
  commitOn(s.bare, 'qa', {}, { from: 'develop' })
  s.write('a.txt')
  await s.publish('a.txt', '--base', 'qa', '--pr', 'promote')
  assert.equal(s.client.pulls.get(1)?.base, 'qa')
})

test('no commit goes straight onto a branch PRs land on, by publish or merge, whatever the grant', async (t) => {
  const s = repo(t, { policy: { ...OFF, mergeableBases: ['develop', 'release'] } })
  commitOn(s.bare, 'release', {}, { from: 'develop' })
  s.grant('merge', 'protected')
  s.write('a.txt')
  const flags = ['--repo', 'o/r', '-C', s.wt]
  for (const branch of ['develop', 'release']) {
    await assert.rejects(
      runPublish([branch, 'feat: x', '--paths', 'a.txt', ...flags], { client: s.client }),
      /a branch pull requests land on, and agents never merge/,
    )
    await assert.rejects(runMerge([branch, ...flags], { client: s.client }), /agents never merge/)
  }
  assert.deepEqual(s.writes(), [])
})

test('the scope, no-verify, payload, git-hook, validated-base and displacement gates still apply', async (t) => {
  const s = repo(t, { policy: { ...OFF, hooks: { path: '.githooks' } } })
  s.write('a.txt')
  await assert.rejects(
    runPublish(['agent/x', 'feat: x', '--repo', 'o/r', '-C', s.wt], { client: s.client }),
    /no --paths and no --all/,
  )
  await assert.rejects(s.publish('a.txt', '--no-verify'), /--no-verify skips/)

  s.write('build.log')
  await assert.rejects(s.publish('build.log'), /not something a publish carries/)

  const hook = join(s.wt, '.githooks/pre-commit')
  s.write('.githooks/pre-commit', '#!/bin/sh\nexit 3\n')
  chmodSync(hook, 0o755)
  await assert.rejects(s.publish('a.txt'), /`pre-commit` hook exited 3/)
  writeFileSync(hook, '#!/bin/sh\nexit 0\n')

  s.write(
    '.git/graft/validated-base.json',
    JSON.stringify({
      ref: 'origin/develop',
      baseSha: run(s.wt, ['rev-parse', 'HEAD~1']).trim(),
      worktree: run(s.wt, ['rev-parse', '--show-toplevel']).trim(),
      validatedAt: '2026-01-01T00:00:00Z',
    }),
  )
  await assert.rejects(s.publish('a.txt'), /validation ran against a different/)

  commitOn(s.bare, 'develop', { 'a.txt': 'theirs\n' })
  await assert.rejects(s.publish('a.txt', '--stale-base-ok'), /publishing would revert/)
  assert.deepEqual(
    s.writes().filter((c) => /refs|pulls/.test(c.path)),
    [],
  )
})

test('pr merge: refused for a PR a person approved, and for a base with no policy of its own', async (t) => {
  const s = repo(t, { policy: OFF })
  const pull = s.openPr()
  s.client.people.set('alice', 'admin')
  s.client.issues.set(50, { state: 'open', labels: ['needs:approval'], comments: [], events: [] })
  Object.assign(pull, {
    body: 'Closes #50',
    reviews: [
      {
        user: { login: 'alice', type: 'User' },
        state: 'APPROVED',
        commit_id: run(s.bare, ['rev-parse', 'refs/heads/agent/pr']).trim(),
        submitted_at: s.client.now(),
      },
    ],
  })
  await assert.rejects(s.merge('--auto'), /agents never merge in this repository/)

  run(s.bare, ['update-ref', 'refs/heads/qa', run(s.bare, ['rev-parse', 'refs/heads/develop~1']).trim()])
  s.client.openPull(7, 'agent/pr', 'qa')
  s.grant('merge')
  // An uncommitted baseBranch does not hide the default branch's policy.
  s.write('.graft.json', JSON.stringify({ baseBranch: 'qa' }))
  await assert.rejects(s.merge(), /\.graft\.json on `develop`/)
  assert.ok(!s.client.pulls.get(7)?.merged)
})

test('raw merges stay refused, by the verbs and the hook, and no longer point at a grant', async (t) => {
  const s = repo(t, { policy: OFF })
  const mutation = 'mutation{mergePullRequest(input:{pullRequestId:"PR_7"}){clientMutationId}}'
  const refused = (/** @type {Error} */ err) => {
    assert.match(err.message, /agents never merge in this repository[\s\S]*\.graft\.json on `develop`/)
    assert.doesNotMatch(err.message, /grant|graft pr merge/)
    return true
  }
  const at = ['-C', s.wt]
  await assert.rejects(runApi(['PUT', '/repos/o/r/pulls/7/merge', ...at], { client: s.client }), refused)
  await assert.rejects(runGraphql([mutation, ...at], { client: s.client }), refused)
  for (const command of ['curl -X PUT https://api.github.com/repos/o/r/pulls/7/merge', `graft graphql '${mutation}'`]) {
    const event = { cwd: s.wt, tool_name: 'Bash', tool_input: { command } }
    refused(new Error(String(guardPrWrites(event, { env: process.env }))))
  }

  // Another repository's PR is judged by forest.json alone, whatever this checkout says.
  run(s.wt, ['remote', 'set-url', 'origin', 'https://github.com/o/r.git'])
  await assert.rejects(runApi(['PUT', '/repos/a/b/pulls/7/merge', ...at], { client: s.client }), /maintainer grant/)
})

test('a value that is not true or false is refused, naming the key', async (t) => {
  for (const bad of ['false', 0, null]) {
    assert.throws(() => parseProjectConfig(JSON.stringify({ agentMerges: bad })), /\.graft\.json: agentMerges must be/)
    assert.throws(
      () => projectsOf({ projects: { 'o/r': { graft: { agentMerges: bad } } } }),
      /projects\["o\/r"\]\.graft\.agentMerges must be true or false/,
    )
  }
  assert.throws(() => projectsOf({ projects: { 'o/r': { graft: { agentMerge: false } } } }), /graft\.agentMerge:/)

  const s = repo(t)
  forest({ agentMerges: 'false' })
  s.write('a.txt')
  s.openPr()
  await assert.rejects(s.publish('a.txt'), /agentMerges must be true or false/)
  await assert.rejects(s.merge(), /agentMerges must be true or false/)
  assert.match(String(s.edit('a.txt')), /is protected/, 'the hook does not fall open')
})

test('forest.json with the setting loads for every service, and matches the repository in any case', () => {
  forest(OFF)
  for (const service of ['cambium', 'mycelium', 'canopy', 'graft', 'proxy'])
    assert.equal(loadForest(service, { legacy: false }).error, null, service)
  assert.match(String(machineMergesOff('o/R')), /forest\.json/)
  assert.equal(machineMergesOff('o/other'), null)
})

test('policyBranch: the baseBranch the default branch commits; the worktree names one only without a policy there', (t) => {
  const s = repo(t, { policy: { baseBranch: 'next' } })
  s.write('.graft.json', JSON.stringify({ baseBranch: 'mine' }))
  assert.equal(resolveContext({ cwd: s.wt }).policyBranch(), 'next')
  const none = repo(t)
  none.write('.graft.json', JSON.stringify({ baseBranch: 'mine' }))
  assert.equal(resolveContext({ cwd: none.wt }).policyBranch(), 'mine')
})

test('doctor says agents never merge and which file says so, or that the edit is not on the base yet', async (t) => {
  const code = process.exitCode
  t.after(() => {
    process.exitCode = code
  })
  // No App credentials: doctor reads nothing from GitHub.
  const env = { ...process.env, HOME: dirname(FOREST), GRAFT_HOME: dirname(FOREST), GRAFT_APP: 'none' }
  const report = (/** @type {ReturnType<typeof repo>} */ s) =>
    s.said(() => doctor(['-C', s.wt, '--repo', 'o/r'], { env }))

  const off = await report(repo(t, { policy: { ...OFF, baseBranch: 'develop' } }))
  assert.match(off, /✓ base develop; agents never merge here \(agentMerges is false in \.graft\.json on `develop`\)/)
  assert.doesNotMatch(off, /agents may merge into/)

  const edited = repo(t, { policy: { baseBranch: 'develop' } })
  edited.write('.graft.json', JSON.stringify({ ...OFF, baseBranch: 'develop' }))
  assert.match(await report(edited), /agents may merge into: develop\n! agentMerges is false in this worktree only/)

  forest(OFF)
  assert.match(await report(repo(t)), /agents never merge here \(agentMerges is false in \S*forest\.json/)
})
