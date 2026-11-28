// @ts-check
/** cambium's config is forest.json's `cambium` section; the old ~/.cambium is refused, naming the migration. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/cli.mjs'
import { botLoginOf, configPath, graftAppOf, loadConfig, workerAppOf } from '../src/config.mjs'

const home = () => mkdtempSync(join(tmpdir(), 'cambium-forest-'))

test('configPath: --config, then $OAKGREEN_FOREST_CONFIG_PATH, then ~/.oakgreen/forest.json', () => {
  const env = { HOME: '/h', OAKGREEN_FOREST_CONFIG_PATH: '/e/forest.json' }
  assert.equal(configPath('/f/forest.json', env), '/f/forest.json')
  assert.equal(configPath(undefined, env), '/e/forest.json')
  assert.equal(configPath(undefined, { HOME: '/h' }), '/h/.oakgreen/forest.json')
})

test('loadConfig: the cambium section over the defaults; repos from the projects map; no file is the defaults', () => {
  const h = home()
  const file = join(h, 'forest.json')
  writeFileSync(
    file,
    JSON.stringify({ projects: { 'o/r': { path: '/r' } }, cambium: { tickSeconds: 5 }, canopy: { port: 1 } }),
  )
  const config = loadConfig(file, { HOME: h })
  assert.equal(config.tickSeconds, 5, 'forest.json beats the default')
  assert.equal(config.stepTimeoutSeconds, 20, 'unset: the default')
  assert.deepEqual(
    config.repos.map((r) => r.slug),
    ['o/r'],
  )
  assert.equal(loadConfig(join(h, 'none.json'), { HOME: h }).repos.length, 0)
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
  const config = loadConfig(file, { HOME: h })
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
  assert.throws(() => loadConfig(file, { HOME: h }), /projects\["o\/r"\]\.cambium\.slug/)
  writeFileSync(file, JSON.stringify({ projects: { 'o/r': { cambium: {} } } }))
  assert.throws(() => loadConfig(file, { HOME: h }), /projects\["o\/r"\] needs "path"/)
})

test('loadConfig: the old shape (cambium.repos) is refused, naming oakgreen config migrate', async () => {
  const h = home()
  const file = join(h, 'forest.json')
  writeFileSync(file, JSON.stringify({ cambium: { repos: [{ slug: 'o/r', path: '/r' }] } }))
  assert.throws(() => loadConfig(file, { HOME: h }), /cambium\.repos.*oakgreen config migrate/)
  /** @type {string[]} */
  const err = []
  const code = await main(['status', '--config', file], { out: () => {}, err: (l) => err.push(l), env: { HOME: h } })
  assert.equal(code, 1)
  assert.match(err.join('\n'), /oakgreen config migrate/)
})

test('loadConfig: state defaults under ~/.oakgreen/cambium', () => {
  const h = home()
  const config = loadConfig(join(h, 'none.json'), { HOME: h })
  assert.match(config.paths.db, /\/\.oakgreen\/cambium\/cambium\.db$/)
  assert.match(config.paths.logs, /\/\.oakgreen\/cambium\/logs$/)
})

test('only the old ~/.cambium there: cambium exits non-zero naming oakgreen config migrate', async () => {
  const h = home()
  mkdirSync(join(h, '.cambium'))
  writeFileSync(join(h, '.cambium', 'config.json'), '{"repos":[]}')
  assert.throws(() => loadConfig(join(h, '.oakgreen', 'forest.json'), { HOME: h }), /oakgreen config migrate/)
  /** @type {string[]} */
  const err = []
  const code = await main(['status'], { out: () => {}, err: (l) => err.push(l), env: { HOME: h } })
  assert.equal(code, 1)
  assert.match(err.join('\n'), /\.cambium.*oakgreen config migrate/)
})
