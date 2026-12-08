// @ts-check
/** The release guard against small throwaway monorepos: tags, commit types, shipped files and the manifest. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check, isShipped, manifestChanged, releases, report } from '../src/guard.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'release-guard.mjs')

/** A git repo with nx.json releasing `a` and `b`, both released once as 1.0.0. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'release-guard-'))
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete env[k]
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  const pkg = (/** @type {string} */ name, /** @type {object} */ extra = {}) =>
    JSON.stringify({ name: `@x/${name}`, version: '1.0.0', files: ['src/'], nx: { name }, ...extra }, null, 2)
  const commit = (/** @type {string} */ message) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  write('nx.json', JSON.stringify({ release: { projects: ['a', 'b'] } }))
  write('packages/a/package.json', pkg('a'))
  write('packages/a/src/index.mjs', 'export const a = 1\n')
  write('packages/a/test/a.test.mjs', '// test\n')
  write('packages/a/README.md', '# a\n')
  write('packages/b/package.json', pkg('b'))
  write('packages/b/src/index.mjs', 'export const b = 1\n')
  commit('chore(release): publish')
  git('tag', 'a@1.0.0')
  git('tag', 'b@1.0.0')
  return { dir, git, write, commit, pkg, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('conventional types: feat, fix, perf and anything breaking release; the rest do not', () => {
  for (const m of [
    'feat: x',
    'fix(a): x',
    'perf(a,b): x',
    'refactor!: x',
    'chore(a)!: x',
    'refactor: x\n\nBREAKING CHANGE: y',
  ])
    assert.equal(releases(m), true, m)
  for (const m of [
    'refactor(a): x',
    'chore: x',
    'docs(a): x',
    'test: x',
    'style: x',
    'Merge pull request #1',
    'feat x',
    '',
  ])
    assert.equal(releases(m), false, m)
})

test('shipped means what runs: package.json and what files lists, never the README', () => {
  assert.equal(isShipped('src/x.mjs', ['src/']), true)
  assert.equal(isShipped('bin/x.mjs', ['bin', 'src/']), true)
  assert.equal(isShipped('test/x.test.mjs', ['src/']), false)
  assert.equal(isShipped('package.json', ['src/']), true)
  assert.equal(isShipped('README.md', ['src/']), false)
  assert.equal(isShipped('LICENSE', undefined), false)
  assert.equal(isShipped('lib/x.js', undefined), true)
  assert.equal(isShipped('node_modules/y/index.js', undefined), false)
  assert.equal(isShipped('src/a/b.mjs', ['src/**/*.mjs']), true)
})

test('package.json matters only where an install sees it', () => {
  const base = { name: 'a', version: '1.0.0', exports: { '.': './src/a.mjs' }, scripts: { test: 'x' } }
  const j = (/** @type {object} */ o) => JSON.stringify(o)
  assert.equal(manifestChanged(j(base), j({ ...base, scripts: { test: 'y' }, version: '1.0.1' })), false)
  assert.equal(manifestChanged(j(base), j({ ...base, exports: { '.': './src/a.mjs', './b': './src/b.mjs' } })), true)
  assert.equal(manifestChanged(j(base), j({ ...base, dependencies: { z: '1' } })), true)
})

test('a refactor that changes shipped code is refused: the cambium ./layout case', () => {
  const r = repo()
  try {
    r.write('packages/a/src/layout.mjs', 'export const layout = 1\n')
    r.write('packages/a/package.json', r.pkg('a', { exports: { './layout': './src/layout.mjs' } }))
    r.commit('refactor(a): a publishes its layout')
    const vs = check({ cwd: r.dir })
    assert.deepEqual(
      vs.map((v) => [v.project, v.tag, v.files]),
      [['a', 'a@1.0.0', ['packages/a/package.json', 'packages/a/src/layout.mjs']]],
    )
    assert.match(vs[0].commits[0], /refactor\(a\): a publishes its layout$/)
    assert.match(report(vs), /a: shipped files changed since a@1\.0\.0/)
  } finally {
    r.done()
  }
})

test('a feat, or a later fix, releases it', () => {
  const r = repo()
  try {
    r.write('packages/a/src/index.mjs', 'export const a = 2\n')
    r.commit('refactor(a): tidy')
    assert.equal(check({ cwd: r.dir }).length, 1)
    r.write('packages/a/src/index.mjs', 'export const a = 3\n')
    r.commit('fix(a): the value')
    assert.deepEqual(check({ cwd: r.dir }), [])
  } finally {
    r.done()
  }
})

test('tests, docs and dev-only manifest fields do not need a release', () => {
  const r = repo()
  try {
    r.write('packages/a/test/a.test.mjs', '// more\n')
    r.commit('test(a): more')
    r.write('packages/a/README.md', '# a, documented\n')
    r.commit('docs(a): explain')
    r.write('packages/a/package.json', r.pkg('a', { scripts: { test: 'node --test' } }))
    r.commit('chore(a): test script')
    assert.deepEqual(check({ cwd: r.dir }), [])
  } finally {
    r.done()
  }
})

test('one commit across packages releases every package it touches, and only those', () => {
  const r = repo()
  try {
    r.write('packages/a/src/index.mjs', 'export const a = 2\n')
    r.write('packages/b/src/index.mjs', 'export const b = 2\n')
    r.commit('refactor(a,b): share')
    assert.deepEqual(
      check({ cwd: r.dir }).map((v) => v.project),
      ['a', 'b'],
    )
    r.write('packages/a/src/index.mjs', 'export const a = 3\n')
    r.commit('feat(a): more')
    assert.deepEqual(
      check({ cwd: r.dir }).map((v) => v.project),
      ['b'],
    )
  } finally {
    r.done()
  }
})

test('a new release tag starts the count again; an untagged project is skipped', () => {
  const r = repo()
  try {
    r.write('packages/a/src/index.mjs', 'export const a = 2\n')
    r.commit('feat(a): two')
    r.git('tag', 'a@1.1.0')
    r.write('packages/a/src/index.mjs', 'export const a = 3\n')
    r.commit('refactor(a): three')
    assert.deepEqual(
      check({ cwd: r.dir }).map((v) => v.tag),
      ['a@1.1.0'],
    )
    r.git('tag', '-d', 'a@1.1.0')
    r.git('tag', '-d', 'a@1.0.0')
    assert.deepEqual(check({ cwd: r.dir }), [])
  } finally {
    r.done()
  }
})

test('the CLI checks a given head, and as a pre-push hook each commit pushed', () => {
  const r = repo()
  try {
    const clean = r.git('rev-parse', 'HEAD')
    r.write('packages/b/src/index.mjs', 'export const b = 2\n')
    const bad = r.commit('refactor(b): quietly change b')
    const run = (/** @type {string[]} */ args, /** @type {string} */ input = '') =>
      spawnSync(process.execPath, [BIN, ...args], { cwd: r.dir, input, encoding: 'utf8' })
    assert.equal(run(['--head', clean]).status, 0)
    const head = run([])
    assert.equal(head.status, 1)
    assert.match(head.stderr, /b: shipped files changed since b@1\.0\.0/)
    const zero = '0'.repeat(40)
    assert.equal(run(['pre-push'], `refs/heads/x ${clean} refs/heads/x ${zero}\n`).status, 0)
    const push = run(['pre-push'], `refs/heads/x ${bad} refs/heads/x ${zero}\n`)
    assert.equal(push.status, 1)
    assert.match(push.stderr, /refactor\(b\): quietly change b/)
    assert.equal(run(['pre-push'], `(delete) ${zero} refs/heads/x ${clean}\n`).status, 0)
  } finally {
    r.done()
  }
})
