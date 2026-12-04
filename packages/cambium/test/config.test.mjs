// @ts-check
/** Each project's settings resolve once in config: the project's value beats the top-level one, which fills in. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectOf, resolveConfig, settingsOf } from '../src/config.mjs'

const DECIDE = { channel: 'github', answerers: { github: ['ana'] }, idleHours: 12 }

/** Top-level values for every per-project key. */
const GLOBAL = {
  engine: 'graph',
  paths: { home: '/nonexistent' },
  merge: 'green',
  release: { enabled: true, time: '07:00', readEveryMinutes: 9 },
  phases: { task: { wallClockMinutes: 50, maxTurns: 150 }, rescue: { maxTurns: 70 } },
  decide: DECIDE,
  graft: { app: 'clock', botLogin: 'clock[bot]' },
  worker: { graftApp: 'worker' },
}

/** A project that sets every per-project key. */
const OWN = {
  slug: 'o/own',
  path: '/own',
  baseBranch: 'develop',
  app: 'own-app',
  merge: 'none',
  requiredCheck: 'build',
  watch: ['cd.yml'],
  release: { enabled: false, time: '05:30', readEveryMinutes: 2, to: 'prod', signal: { workflow: 'cd.yml' } },
  phases: { task: { wallClockMinutes: 120 }, dispatch: { maxTurns: 10 } },
  decide: { channel: 'discord', answerers: { discord: ['bob'] }, idleHours: 6 },
  botLogin: 'own-app[bot]',
}

const config = resolveConfig({ ...GLOBAL, repos: [OWN, { slug: 'o/bare', path: '/bare' }] })
const own = /** @type {import('../src/config.mjs').Repo} */ (projectOf(config, 'o/own'))
const bare = /** @type {import('../src/config.mjs').Repo} */ (projectOf(config, 'o/bare'))

test('config: merge — the project’s, else the top-level one', () => {
  assert.equal(own.merge, 'none')
  assert.equal(bare.merge, 'green')
})

test('config: requiredCheck and baseBranch — the project’s, else ci and main', () => {
  assert.deepEqual([own.requiredCheck, own.baseBranch], ['build', 'develop'])
  assert.deepEqual([bare.requiredCheck, bare.baseBranch], ['ci', 'main'])
})

test('config: watch — the project’s, its branch defaulting to baseBranch; else none', () => {
  assert.deepEqual(own.watch, [{ workflow: 'cd.yml', branch: 'develop', issue: true, agent: true }])
  assert.deepEqual(bare.watch, [])
})

test('config: release — each key the project’s, else the top-level one, else the repo’s branches', () => {
  assert.deepEqual(own.release, {
    enabled: false,
    time: '05:30',
    readEveryMinutes: 2,
    from: 'develop',
    to: 'prod',
    check: 'build',
    signal: { workflow: 'cd.yml' },
  })
  assert.deepEqual(bare.release, {
    enabled: true,
    time: '07:00',
    readEveryMinutes: 9,
    from: 'main',
    to: 'main',
    check: 'ci',
    signal: 'merged',
  })
})

test('config: phases — per phase and key, the project’s cap beats the top-level one', () => {
  assert.deepEqual(own.phases, {
    task: { wallClockMinutes: 120, maxTurns: 150 },
    dispatch: { wallClockMinutes: 15, maxTurns: 10 },
    rescue: { wallClockMinutes: 20, maxTurns: 70 },
    decide: { wallClockMinutes: 20, maxTurns: 80 },
  })
  assert.deepEqual(bare.phases, {
    task: { wallClockMinutes: 50, maxTurns: 150 },
    dispatch: { wallClockMinutes: 15, maxTurns: 50 },
    rescue: { wallClockMinutes: 20, maxTurns: 70 },
    decide: { wallClockMinutes: 20, maxTurns: 80 },
  })
})

test('config: decide — the project’s over the top-level one, answerers merged per channel', () => {
  assert.deepEqual(own.decide, { channel: 'discord', answerers: { github: ['ana'], discord: ['bob'] }, idleHours: 6 })
  assert.deepEqual(bare.decide, DECIDE)
})

test('config: app and botLogin — the project’s, else graft.app / worker.graftApp / graft.botLogin', () => {
  assert.deepEqual([own.graftApp, own.workerApp, own.botLogin], ['own-app', 'own-app', 'own-app[bot]'])
  assert.deepEqual([bare.graftApp, bare.workerApp, bare.botLogin], ['clock', 'worker', 'clock[bot]'])
})

test('config: settingsOf — a configured repo’s settings; a repo the config does not list gets the top-level ones', () => {
  const { slug: _s, path: _p, baseBranch: _b, release: _r, requiredCheck: _c, watch: _w, ...settings } = own
  assert.deepEqual(settingsOf(config, 'o/own'), settings)
  assert.deepEqual(settingsOf(config, 'o/gone'), {
    merge: 'green',
    phases: bare.phases,
    decide: DECIDE,
    graftApp: 'clock',
    workerApp: 'worker',
    botLogin: 'clock[bot]',
  })
  assert.equal(projectOf(config, 'o/gone'), undefined)
})

test('config: with no top-level values, a bare project gets the defaults', () => {
  const c = resolveConfig({ paths: { home: '/nonexistent' }, repos: [{ slug: 'o/r', path: '/r' }] })
  const { merge, decide, graftApp, workerApp, botLogin } = c.repos[0]
  assert.deepEqual(
    { merge, decide, graftApp, workerApp, botLogin },
    {
      merge: 'none',
      decide: { channel: null, answerers: {}, idleHours: 24 },
      graftApp: null,
      workerApp: null,
      botLogin: null,
    },
  )
})
