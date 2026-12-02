// @ts-check
/**
 * A Claude Code cloud session: the clone's `origin` is a git proxy on the VM's
 * loopback, not github.com, and the App key arrives as an environment variable.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRemote } from '../src/config.mjs'
import { resolveContext } from '../src/context.mjs'
import { sessionFindings } from '../src/session-env.mjs'

const PROXY = 'http://local_proxy@127.0.0.1:41235/git/acme/widgets'

test('parseRemote: the cloud proxy names the GitHub repository behind it', () => {
  for (const url of [
    PROXY,
    `${PROXY}.git`,
    `${PROXY}/`,
    'http://127.0.0.1:8080/git/acme/widgets',
    'http://localhost/git/acme/widgets',
  ])
    assert.deepEqual(parseRemote(url), { owner: 'acme', repo: 'widgets' }, url)
})

test('parseRemote: only loopback is a proxy — a remote host cannot pose as GitHub by its path', () => {
  for (const url of [
    'http://example.com/git/acme/widgets',
    'https://127.0.0.1.evil.com/git/acme/widgets',
    'http://127.0.0.1:41235/acme/widgets',
    'http://127.0.0.1:41235/git/acme/widgets/extra',
  ])
    assert.equal(parseRemote(url), null, url)
})

test('parseRemote: github.com remotes are unchanged', () => {
  for (const url of [
    'https://github.com/acme/widgets.git',
    'git@github.com:acme/widgets.git',
    'ssh://git@github.com/acme/widgets',
  ])
    assert.deepEqual(parseRemote(url), { owner: 'acme', repo: 'widgets' }, url)
})

test('resolveContext: a checkout cloned through the proxy knows its repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'graft-cloud-'))
  try {
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', PROXY])
    assert.deepEqual(resolveContext({ cwd: dir }).repo(), { owner: 'acme', repo: 'widgets', full: 'acme/widgets' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sessionFindings: a proxy origin is ok, named without its credential user', () => {
  const [f] = sessionFindings({ url: PROXY, helpers: [], processEnv: {}, settingsEnv: null })
  assert.equal(f.level, 'ok')
  assert.match(f.label, /Claude Code cloud git proxy/)
  assert.ok(!f.label.includes('local_proxy@'))
})
