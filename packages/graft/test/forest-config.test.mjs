// @ts-check
/** graft's machine settings are forest.json's `graft` section; App keys live under ~/.oakgreen/graft. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appFor, graftHome, loadUserConfig } from '../src/config.mjs'
import {
  claudeCodeEnv,
  isSlug,
  loadForest,
  NO_TELEMETRY,
  projectsFor,
  projectsOf,
  secretOf,
  telemetryOf,
  untilde,
  withTelemetryEnv,
} from '../src/forest.mjs'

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

/** loadForest over an in-memory home: `files` by absolute path, `dirs` the legacy paths that exist. */
const fake = (/** @type {Record<string, string>} */ files = {}, /** @type {string[]} */ dirs = []) => ({
  home: '/h',
  read: (/** @type {string} */ p) => files[p] ?? null,
  exists: (/** @type {string} */ p) => dirs.includes(p) || p in files,
})
const FOREST = '/h/.oakgreen/forest.json'

test('loadForest: the path is --config, then $OAKGREEN_FOREST_CONFIG_PATH, then ~/.oakgreen/forest.json', () => {
  assert.equal(loadForest('canopy', { ...fake(), env: {} }).path, FOREST)
  assert.equal(loadForest('canopy', { ...fake(), env: {} }).explicit, false)
  const env = { OAKGREEN_FOREST_CONFIG_PATH: '~/e.json' }
  assert.equal(loadForest('canopy', { ...fake(), env }).path, '/h/e.json')
  assert.equal(loadForest('canopy', { ...fake(), env }).explicit, true)
  assert.equal(loadForest('canopy', { ...fake(), env, config: '/f.json' }).path, '/f.json')
  assert.equal(loadForest('canopy', { ...fake(), env: {}, config: 'rel.json', cwd: '/w' }).path, '/w/rel.json')
})

test('loadForest: each setting is flag, then environment variable, then the section, then the default', () => {
  const files = { [FOREST]: JSON.stringify({ canopy: { port: 1, host: 'file', state: '~/s.json' } }) }
  const settings = {
    port: { env: 'PORT', default: 9 },
    host: { env: 'HOST', default: 'def' },
    cache: { env: 'CACHE', default: 5 },
    state: { default: '~/d.json', path: true },
  }
  const at = (/** @type {any} */ flags, /** @type {any} */ env) =>
    loadForest('canopy', { ...fake(files), env, flags, settings }).settings
  assert.deepEqual(at({}, {}), { port: 1, host: 'file', cache: 5, state: '/h/s.json' })
  assert.deepEqual(at({}, { PORT: '2', HOST: '' }), { port: '2', host: 'file', cache: 5, state: '/h/s.json' })
  assert.deepEqual(at({ port: 3, state: 'x.json' }, { PORT: '2' }).port, 3)
  assert.equal(at({ state: '/abs.json' }, {}).state, '/abs.json')
  const none = loadForest('canopy', { ...fake(), env: {}, settings })
  assert.deepEqual(none.settings, { port: 9, host: 'def', cache: 5, state: '/h/d.json' }, 'no file: the defaults')
  assert.equal(none.present, false)
  assert.equal(none.error, null, 'a missing file is not an error')
})

test("loadForest: the service's section and the projects it acts on, validated", () => {
  const files = {
    [FOREST]: JSON.stringify({
      projects: { 'o/a': { path: '~/a', mycelium: { x: 1 } }, 'o/b': { path: '/b' } },
      mycelium: { status: 's' },
    }),
  }
  const m = loadForest('mycelium', { ...fake(files), env: {} })
  assert.deepEqual(m.section, { status: 's' })
  assert.deepEqual(
    m.projects.map((p) => p.slug),
    ['o/a'],
    'mycelium acts only on projects with its subsection',
  )
  assert.deepEqual(
    loadForest('canopy', { ...fake(files), env: {} }).projects.map((p) => p.slug),
    ['o/a', 'o/b'],
  )
  const bad = loadForest('canopy', { ...fake({ [FOREST]: '{"projects":{"nope":{}}}' }), env: {} })
  assert.match(String(bad.error?.message), /forest\.json: projects\["nope"\]: the key must be owner\/name/)
  assert.equal(bad.error?.migrate, false)
  const broken = loadForest('canopy', { ...fake({ [FOREST]: '{' }), env: {} })
  assert.match(String(broken.error?.message), /^\/h\/\.oakgreen\/forest\.json: /)
  const enoent = loadForest('canopy', {
    home: '/h',
    env: {},
    exists: () => false,
    read: () => {
      throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    },
  })
  assert.equal(enoent.error, null, 'a reader that throws ENOENT reads as no file')
})

test('loadForest: an unmigrated machine is refused, naming oakgreen config migrate', () => {
  const old = loadForest('cambium', { ...fake({}, ['/h/.cambium']), env: {} })
  assert.equal(old.error?.migrate, true)
  assert.match(String(old.error?.message), /\/h\/\.cambium.*no "cambium" section.*oakgreen config migrate/)
  assert.equal(
    loadForest('cambium', { ...fake({ [FOREST]: '{"cambium":{}}' }, ['/h/.cambium']), env: {} }).error,
    null,
    'a section in forest.json: migrated, the old files are left over',
  )
  assert.equal(loadForest('cambium', { ...fake({}, ['/h/.cambium']), env: {}, legacy: false }).error, null)
  const shape = loadForest('canopy', { ...fake({ [FOREST]: '{"cambium":{"repos":[]}}' }), env: {}, legacy: false })
  assert.equal(shape.error?.migrate, true, 'the old shape is refused even without the legacy check')
  assert.match(String(shape.error?.message), /cambium\.repos.*oakgreen config migrate/)
  const both = loadForest('canopy', { ...fake({ [FOREST]: '{' }, ['/h/.canopy']), env: {} })
  assert.equal(both.error?.migrate, true, 'the migration refusal wins over a parse error')
})

test("telemetry: forest.json's shared section, checked; absent is off", () => {
  assert.deepEqual(telemetryOf({}), NO_TELEMETRY)
  const t = telemetryOf({ telemetry: { endpoint: 'http://127.0.0.1:4318', timeoutMs: 2000, claudeCode: true } })
  assert.deepEqual(t, { endpoint: 'http://127.0.0.1:4318', timeoutMs: 2000, claudeCode: true })
  assert.throws(() => telemetryOf({ telemetry: { endpont: 'x' } }), /telemetry\.endpont: telemetry holds/)
  assert.throws(() => telemetryOf({ telemetry: { endpoint: '127.0.0.1:4318' } }), /http\(s\) URL/)
  assert.throws(() => telemetryOf({ telemetry: { timeoutMs: '2000' } }), /timeoutMs/)
  assert.throws(() => telemetryOf({ telemetry: { claudeCode: 'yes' } }), /claudeCode/)

  const loaded = loadForest('cambium', {
    config: '/f.json',
    env: {},
    legacy: false,
    read: () => JSON.stringify({ telemetry: { endpoint: 'http://c:4318' } }),
  })
  assert.equal(loaded.error, null)
  assert.equal(loaded.telemetry.endpoint, 'http://c:4318')
  const bad = loadForest('cambium', {
    config: '/f.json',
    env: {},
    legacy: false,
    read: () => JSON.stringify({ telemetry: { endpoint: 1 } }),
  })
  assert.match(String(bad.error?.message), /telemetry\.endpoint/)
  assert.deepEqual(bad.telemetry, NO_TELEMETRY)
})

test('withTelemetryEnv: OTEL_* from the section where the environment has none; claudeCodeEnv only when on', () => {
  const t = { endpoint: 'http://c:4318', timeoutMs: 2000, claudeCode: true }
  const env = { HOME: '/h', OTEL_EXPORTER_OTLP_TIMEOUT: '500' }
  assert.deepEqual(withTelemetryEnv(env, t), {
    HOME: '/h',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318',
    OTEL_EXPORTER_OTLP_TIMEOUT: '500',
  })
  assert.deepEqual(env, { HOME: '/h', OTEL_EXPORTER_OTLP_TIMEOUT: '500' }, 'the input is not changed')
  assert.deepEqual(withTelemetryEnv({ A: '1' }, NO_TELEMETRY), { A: '1' })

  assert.equal(claudeCodeEnv(t).CLAUDE_CODE_ENABLE_TELEMETRY, '1')
  assert.equal(claudeCodeEnv(t).OTEL_LOG_USER_PROMPTS, '1')
  assert.equal(claudeCodeEnv(t).OTEL_EXPORTER_OTLP_ENDPOINT, 'http://c:4318')
  assert.deepEqual(claudeCodeEnv({ ...t, claudeCode: false }), {})
  assert.deepEqual(claudeCodeEnv({ ...t, endpoint: null }), {})
})

test('untilde and isSlug', () => {
  assert.equal(untilde('~', '/h'), '/h')
  assert.equal(untilde('~/x', '/h'), '/h/x')
  assert.equal(untilde('x', '/h', '/w'), '/w/x')
  assert.ok(isSlug('o/r.x-y'))
  assert.ok(!isSlug('o'))
  assert.ok(!isSlug(7))
})
