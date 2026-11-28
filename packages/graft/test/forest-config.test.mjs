// @ts-check
/** graft's machine settings are forest.json's `graft` section; App keys live under ~/.oakgreen/graft. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor, graftHome, loadUserConfig } from '../src/config.mjs'
import { projectsFor, projectsOf, secretOf } from '../src/forest.mjs'

const home = () => mkdtempSync(join(tmpdir(), 'graft-forest-'))

test('graftHome: $GRAFT_HOME, else ~/.oakgreen/graft', () => {
  assert.equal(graftHome({ HOME: '/h' }), '/h/.oakgreen/graft')
  assert.equal(graftHome({ HOME: '/h', GRAFT_HOME: '/g' }), '/g')
})

test("loadUserConfig: forest.json's graft section; $OAKGREEN_FOREST_CONFIG_PATH names another file", () => {
  const h = home()
  mkdirSync(join(h, '.oakgreen'))
  writeFileSync(join(h, '.oakgreen', 'forest.json'), JSON.stringify({ graft: { defaultApp: 'a' }, cambium: {} }))
  assert.deepEqual(loadUserConfig({ HOME: h }), { defaultApp: 'a' })
  writeFileSync(join(h, 'other.json'), JSON.stringify({ graft: { defaultApp: 'b' } }))
  assert.deepEqual(loadUserConfig({ HOME: h, OAKGREEN_FOREST_CONFIG_PATH: join(h, 'other.json') }), { defaultApp: 'b' })
  assert.deepEqual(loadUserConfig({ HOME: home() }), {}, 'no forest.json: nothing configured')
})

test('appFor: $GRAFT_APP, then the project pin, then forest.json projects[slug].app, then owners, then defaultApp', () => {
  const user = { owners: { acme: 'by-owner' }, defaultApp: 'fallback', apps: { 'acme/pinned': 'by-project' } }
  assert.equal(appFor({ owner: 'Acme', repo: 'Pinned', project: null, user, env: {} }), 'by-project')
  assert.equal(appFor({ owner: 'Acme', repo: 'other', project: null, user, env: {} }), 'by-owner')
  assert.equal(appFor({ owner: 'Acme', repo: 'Pinned', project: { app: 'policy' }, user, env: {} }), 'policy')
  assert.equal(appFor({ owner: 'Acme', project: { app: 'pinned' }, user, env: { GRAFT_APP: 'env' } }), 'env')
  assert.equal(appFor({ owner: 'Acme', project: { app: 'pinned' }, user, env: {} }), 'pinned')
  assert.equal(appFor({ owner: 'Acme', project: null, user, env: {} }), 'by-owner')
  assert.equal(appFor({ owner: 'other', project: null, user, env: {} }), 'fallback')
  assert.equal(appFor({ owner: 'other', project: null, user: {}, env: {} }), null)
})

test('only the old ~/.config/graft there: graft refuses, naming oakgreen config migrate', () => {
  const h = home()
  mkdirSync(join(h, '.config', 'graft'), { recursive: true })
  assert.throws(() => loadUserConfig({ HOME: h }), /\.config\/graft.*oakgreen config migrate/)
  assert.doesNotThrow(
    () => loadUserConfig({ HOME: h, GRAFT_HOME: join(h, 'g') }),
    'an explicit GRAFT_HOME is not checked',
  )
  mkdirSync(join(h, '.oakgreen'))
  writeFileSync(join(h, '.oakgreen', 'forest.json'), '{"graft":{}}')
  assert.doesNotThrow(() => loadUserConfig({ HOME: h }))
})

test("loadUserConfig: each project's app from forest.json's projects map; two projects, two Apps", () => {
  const h = home()
  mkdirSync(join(h, '.oakgreen'))
  writeFileSync(
    join(h, '.oakgreen', 'forest.json'),
    JSON.stringify({
      projects: { 'acme/one': { app: 'one-bot' }, 'acme/two': { app: 'two-bot' }, 'acme/three': {} },
      graft: { defaultApp: 'd', owners: { acme: 'acme-bot' } },
    }),
  )
  const user = loadUserConfig({ HOME: h })
  assert.deepEqual(user.apps, { 'acme/one': 'one-bot', 'acme/two': 'two-bot' })
  assert.equal(appFor({ owner: 'acme', repo: 'one', user, env: {} }), 'one-bot')
  assert.equal(appFor({ owner: 'acme', repo: 'two', user, env: {} }), 'two-bot')
  assert.equal(appFor({ owner: 'acme', repo: 'three', user, env: {} }), 'acme-bot', 'not in projects: the owner map')
  assert.equal(appFor({ owner: 'other', repo: 'x', user, env: {} }), 'd')
})

test('loadUserConfig: forest.json in the old shape is refused, naming oakgreen config migrate', () => {
  const h = home()
  mkdirSync(join(h, '.oakgreen'))
  writeFileSync(join(h, '.oakgreen', 'forest.json'), JSON.stringify({ cambium: { repos: [] }, graft: {} }))
  assert.throws(() => loadUserConfig({ HOME: h }), /cambium\.repos.*oakgreen config migrate/)
  assert.throws(() => loadUserConfig({ HOME: h, GRAFT_HOME: join(h, 'g') }), /oakgreen config migrate/)
})

test('forest schema: projectsFor, env refs, a literal credential refused', () => {
  const forest = {
    projects: { 'a/one': { path: '~/one', mycelium: { x: 1 } }, 'a/two': { canopy: { hidden: true } } },
  }
  assert.deepEqual(
    projectsFor(forest, 'canopy').map((p) => [p.slug, p.path, p.section]),
    [
      ['a/one', '~/one', null],
      ['a/two', null, { hidden: true }],
    ],
    'canopy needs nothing per project: every project',
  )
  assert.deepEqual(
    projectsFor(forest, 'mycelium').map((p) => p.slug),
    ['a/one'],
    'mycelium needs its subsection: only those',
  )
  assert.throws(() => projectsOf({ projects: { nope: {} } }), /owner\/name/)
  assert.throws(() => projectsOf({ projects: { 'a/b': { repos: [] } } }), /repos is none of them/)
  const base = { slug: 'a/one', service: 'mycelium', name: 'ascKeyP8', fallback: 'MYCELIUM_ASC_KEY_P8' }
  assert.equal(secretOf({ ...base, ref: { env: 'K' }, values: { K: 'v' } }), 'v')
  assert.equal(secretOf({ ...base, ref: undefined, values: { MYCELIUM_ASC_KEY_P8: 'm' } }), 'm')
  assert.equal(secretOf({ ...base, ref: undefined, values: {} }), null)
  assert.throws(
    () => secretOf({ ...base, ref: { env: 'K' }, values: {} }),
    /projects\["a\/one"\]\.mycelium\.ascKeyP8: K is not set/,
  )
  assert.throws(() => secretOf({ ...base, ref: 'literal', values: {} }), /is a credential/)
})
