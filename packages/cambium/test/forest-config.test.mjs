// @ts-check
/** cambium's config is forest.json's `cambium` section; the old ~/.cambium is refused, naming the migration. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/cli.mjs'
import { botLoginOf, graftAppOf, loadConfig, workerAppOf } from '../src/config.mjs'
import { cambiumLayout } from '../src/layout.mjs'

const home = () => mkdtempSync(join(tmpdir(), 'cambium-forest-'))

test('loadConfig: the cambium section over the defaults; repos from the projects map; no file is the defaults', () => {
  const h = home()
  const file = join(h, 'forest.json')
  writeFileSync(
    file,
    JSON.stringify({ projects: { 'o/r': { path: '/r' } }, cambium: { tickSeconds: 5 }, canopy: { port: 1 } }),
  )
  const config = loadConfig(file, { HOME: h }).config
  assert.equal(config.tickSeconds, 5, 'forest.json beats the default')
  assert.equal(config.stepTimeoutSeconds, 20, 'unset: the default')
  assert.deepEqual(
    config.repos.map((r) => r.slug),
    ['o/r'],
  )
  assert.equal(loadConfig(join(h, 'none.json'), { HOME: h }).config.repos.length, 0)
})

test('loadConfig: two projects, each with its shared facts and cambium subsection; app per project over the top level', () => {
  const h = home()
  const file = join(h, 'forest.json')
  writeFileSync(
    file,
    JSON.stringify({
      projects: {
        'acme/one': {
          path: '/one',
          baseBranch: 'develop',
          app: 'one-bot',
          cambium: { merge: 'none', botLogin: 'one-bot[bot]' },
        },
        'acme/two': { path: '/two', cambium: { requiredCheck: null, watch: ['release.yml'] } },
        'acme/intake-only': { mycelium: { discordChannels: ['1'] } },
      },
      cambium: {
        engine: 'graph',
        merge: 'green',
        graft: { app: 'clock', botLogin: 'clock[bot]' },
        worker: { graftApp: 'worker' },
      },
    }),
  )
  const config = loadConfig(file, { HOME: h }).config
  assert.deepEqual(
    config.repos.map((r) => [r.slug, r.path, r.baseBranch, r.merge, r.requiredCheck]),
    [
      ['acme/one', '/one', 'develop', 'none', 'ci'],
      ['acme/two', '/two', 'main', 'green', null],
    ],
    'a project with neither path nor cambium subsection is not cambium’s',
  )
  assert.deepEqual(config.repos[1].watch, [{ workflow: 'release.yml', branch: 'main', issue: true, agent: true }])
  assert.equal(graftAppOf(config, 'acme/one'), 'one-bot')
  assert.equal(graftAppOf(config, 'acme/two'), 'clock')
  assert.equal(workerAppOf(config, 'acme/one'), 'one-bot')
  assert.equal(workerAppOf(config, 'acme/two'), 'worker')
  assert.equal(botLoginOf(config, 'acme/one'), 'one-bot[bot]')
  assert.equal(botLoginOf(config, 'acme/two'), 'clock[bot]')
})

test('loadConfig: a cambium subsection key cambium does not know, or a project with no path, is refused', () => {
  const h = home()
  const file = join(h, 'forest.json')
  writeFileSync(file, JSON.stringify({ projects: { 'o/r': { path: '/r', cambium: { slug: 'x' } } } }))
  assert.throws(() => loadConfig(file, { HOME: h }).config, /projects\["o\/r"\]\.cambium\.slug/)
  writeFileSync(file, JSON.stringify({ projects: { 'o/r': { cambium: {} } } }))
  assert.throws(() => loadConfig(file, { HOME: h }).config, /projects\["o\/r"\] needs "path"/)
})

test('loadConfig: state defaults under ~/.oakgreen/cambium', () => {
  const h = home()
  const config = loadConfig(join(h, 'none.json'), { HOME: h }).config
  assert.match(config.paths.db, /\/\.oakgreen\/cambium\/cambium\.db$/)
  assert.match(config.paths.logs, /\/\.oakgreen\/cambium\/logs$/)
})

test('cambiumLayout: its files under paths.home, ~/.oakgreen/cambium by default; each path may be set', () => {
  assert.deepEqual(cambiumLayout(null, { home: '/h' }), {
    home: '/h/.oakgreen/cambium',
    db: '/h/.oakgreen/cambium/cambium.db',
    heartbeat: '/h/.oakgreen/cambium/state.json',
    queues: '/h/.oakgreen/cambium/queues.json',
    snapshots: '/h/.oakgreen/cambium/snapshots.json',
    logs: '/h/.oakgreen/cambium/logs',
    traces: '/h/.oakgreen/cambium/otel/traces.jsonl',
    briefs: '/h/.oakgreen/cambium/briefs',
  })
  const l = cambiumLayout({ paths: { home: '~/c', heartbeat: '/beat.json', logs: '' } }, { home: '/h' })
  assert.equal(l.home, '/h/c')
  assert.equal(l.heartbeat, '/beat.json')
  assert.equal(l.queues, '/h/c/queues.json')
  assert.equal(l.logs, '/h/c/logs', 'an empty path is unset')
  assert.equal(l.traces, '/h/c/otel/traces.jsonl')
})
