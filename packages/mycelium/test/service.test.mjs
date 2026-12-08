// @ts-check
/** The settings file and `mycelium install`; nothing touches launchd or the real home. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { main } from '../src/cli.mjs'
import {
  envFilePath,
  envKeyOf,
  forestKeyOf,
  parseEnvFile,
  SECRET_KEYS,
  SETTING_KEYS,
  withEnvFile,
} from '../src/envfile.mjs'
import { otlpOptions } from '../src/telemetry.mjs'

test('parseEnvFile: comments, export, bare, double and shell single quotes', () => {
  const text = [
    '# a comment',
    'MYCELIUM_REPO=o/r',
    "export MYCELIUM_DISCORD_TOKEN='abc'",
    "MYCELIUM_X='it'\\''s'",
    'MYCELIUM_Y="a \\"b\\""',
    'not a line',
    '',
  ].join('\n')
  assert.deepEqual(parseEnvFile(text), {
    MYCELIUM_REPO: 'o/r',
    MYCELIUM_DISCORD_TOKEN: 'abc',
    MYCELIUM_X: "it's",
    MYCELIUM_Y: 'a "b"',
  })
})

/** A reader over an in-memory home. @param {Record<string, string>} files */
const reader = (files) => (/** @type {string} */ p) => files[p] ?? null
const none = () => false

test('withEnvFile: environment over ~/.oakgreen/env over forest.json over default; no files is fine', () => {
  assert.equal(envFilePath({ home: '/h' }), '/h/.oakgreen/env')
  const read = reader({
    '/h/.oakgreen/forest.json': JSON.stringify({
      projects: { 'forest/repo': { mycelium: { discordChannels: ['1', 'forum:2'], discordNotify: true } } },
      mycelium: { backfillHours: 12, discordGuild: 'g' },
    }),
    '/h/.oakgreen/env': 'MYCELIUM_DISCORD_TOKEN=t\nMYCELIUM_BACKFILL_HOURS=6\n',
  })
  const r = withEnvFile(
    { MYCELIUM_DISCORD_GUILD: 'env-g', MYCELIUM_NOTIFY_INTERVAL_S: '' },
    { home: '/h', read, exists: none },
  )
  assert.equal(r.file, '/h/.oakgreen/env')
  assert.equal(r.forest, '/h/.oakgreen/forest.json')
  assert.equal(r.env.MYCELIUM_DISCORD_GUILD, 'env-g', 'the environment beats forest.json')
  assert.equal(r.env.MYCELIUM_BACKFILL_HOURS, '6', 'the env file beats forest.json')
  assert.equal(r.env.MYCELIUM_DISCORD_TOKEN, 't')
  assert.equal(r.env.MYCELIUM_NOTIFY_INTERVAL_S, undefined, 'unset everywhere: the default applies')
  assert.equal(r.projects.length, 1)
  const [p] = r.projects
  assert.equal(p.slug, 'forest/repo')
  assert.equal(p.env.MYCELIUM_REPO, 'forest/repo', "the project's key is its repo")
  assert.equal(p.env.MYCELIUM_DISCORD_CHANNELS, '1,forum:2')
  assert.equal(p.env.MYCELIUM_DISCORD_NOTIFY, 'true')
  assert.equal(p.env.MYCELIUM_DISCORD_TOKEN, 't', 'the one Discord client serves every project')
  assert.equal(p.env.MYCELIUM_DISCORD_GUILD, 'env-g')
  assert.deepEqual(withEnvFile({ A: '1' }, { home: '/h', read: () => null, exists: none }), {
    env: { A: '1' },
    file: null,
    forest: '/h/.oakgreen/forest.json',
    projects: [],
  })
})

test("withEnvFile: forest.json's telemetry section supplies OTEL_* under the env file and the environment", () => {
  const forest = JSON.stringify({ telemetry: { endpoint: 'http://127.0.0.1:4318', timeoutMs: 2000 } })
  const read = reader({ '/h/.oakgreen/forest.json': forest, '/h/.oakgreen/env': 'OTEL_EXPORTER_OTLP_TIMEOUT=900\n' })
  const r = withEnvFile({}, { home: '/h', read, exists: none })
  assert.equal(r.env.OTEL_EXPORTER_OTLP_ENDPOINT, 'http://127.0.0.1:4318')
  assert.equal(r.env.OTEL_EXPORTER_OTLP_TIMEOUT, '900', 'the env file beats forest.json')
  const e = withEnvFile({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://x:1' }, { home: '/h', read, exists: none })
  assert.equal(e.env.OTEL_EXPORTER_OTLP_ENDPOINT, 'http://x:1', 'the environment beats forest.json')
})

test('otlpOptions: the signal endpoint as is, else the base plus /v1/<signal>; the timeout as a number', () => {
  assert.deepEqual(
    otlpOptions({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318/', OTEL_EXPORTER_OTLP_TIMEOUT: '2000' }, 'traces'),
    {
      url: 'http://c:4318/v1/traces',
      timeoutMillis: 2000,
    },
  )
  assert.deepEqual(
    otlpOptions(
      { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318', OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://m/x' },
      'metrics',
    ),
    { url: 'http://m/x' },
  )
  assert.deepEqual(otlpOptions({}, 'traces'), {})
})

test('withEnvFile: two projects, each its own sources; a project without a mycelium subsection is skipped', () => {
  const read = reader({
    '/h/.oakgreen/forest.json': JSON.stringify({
      projects: {
        'acme/one': { mycelium: { discordChannels: ['1'], ascAppId: '11' } },
        'acme/two': { mycelium: { discordChannels: ['2'], playPackage: 'com.two', ascKeyP8: { env: 'TWO_P8' } } },
        'acme/three': { path: '~/three' },
      },
    }),
    '/h/.oakgreen/env': 'MYCELIUM_ASC_KEY_P8=machine-key\nTWO_P8=two-key\nMYCELIUM_DISCORD_TOKEN=t\n',
  })
  const r = withEnvFile({ MYCELIUM_ASC_APP_ID: 'leak' }, { home: '/h', read, exists: none })
  assert.deepEqual(
    r.projects.map((p) => [
      p.slug,
      p.env.MYCELIUM_DISCORD_CHANNELS,
      p.env.MYCELIUM_ASC_APP_ID,
      p.env.MYCELIUM_PLAY_PACKAGE,
    ]),
    [
      ['acme/one', '1', '11', undefined],
      ['acme/two', '2', undefined, 'com.two'],
    ],
    "a project's settings never leak into another, nor the environment's into either",
  )
  assert.equal(r.projects[0].env.MYCELIUM_ASC_KEY_P8, 'machine-key', 'no key named: the machine-wide one')
  assert.equal(r.projects[1].env.MYCELIUM_ASC_KEY_P8, 'two-key', 'a named key from ~/.oakgreen/env')
})

test('withEnvFile: a named key not in ~/.oakgreen/env names the project and the key; a literal credential is refused', () => {
  const at = (/** @type {object} */ mycelium, env = '') =>
    withEnvFile(
      {},
      {
        home: '/h',
        read: reader({
          '/h/.oakgreen/forest.json': JSON.stringify({ projects: { 'acme/one': { mycelium } } }),
          '/h/.oakgreen/env': env,
        }),
        exists: none,
      },
    )
  assert.throws(
    () => at({ ascKeyP8: { env: 'SEKTOR_ASC_KEY_P8' } }),
    /projects\["acme\/one"\]\.mycelium\.ascKeyP8: SEKTOR_ASC_KEY_P8 is not set/,
  )
  assert.throws(() => at({ ascKeyP8: '-----BEGIN PRIVATE KEY-----' }), /ascKeyP8 is a credential/)
  assert.throws(() => at({ ascKeyP8: { file: 'x' } }), /must be \{ "env": "KEY" \}/)
  assert.throws(() => at({ discordToken: { env: 'T' } }, 'T=t'), /one Discord client and guild/)
  assert.throws(() => at({ state: '/s.json' }), /not a project's mycelium setting/)
  assert.equal(at({ ascKeyP8: { env: 'K' } }, 'K=k').projects[0].env.MYCELIUM_ASC_KEY_P8, 'k')
})

test('withEnvFile: a credential in forest.json is refused; so is an unknown key, and a project setting at the top', () => {
  const at = (/** @type {object} */ mycelium) =>
    withEnvFile(
      {},
      { home: '/h', read: reader({ '/h/.oakgreen/forest.json': JSON.stringify({ mycelium }) }), exists: none },
    )
  assert.throws(() => at({ discordToken: 'x' }), /credential; set MYCELIUM_DISCORD_TOKEN in ~\/\.oakgreen\/env/)
  assert.throws(() => at({ nope: 1 }), /not a mycelium setting/)
  assert.throws(() => at({ discordChannels: ['1'] }), /belongs to a project.*oakgreen config migrate/)
})

test('forest keys: camelCase both ways', () => {
  assert.equal(envKeyOf('discordChannels'), 'MYCELIUM_DISCORD_CHANNELS')
  assert.equal(envKeyOf('notifyIntervalS'), 'MYCELIUM_NOTIFY_INTERVAL_S')
  for (const k of [...SETTING_KEYS, ...SECRET_KEYS]) assert.equal(envKeyOf(forestKeyOf(k)), k)
})

const DISCORD = { MYCELIUM_DISCORD_TOKEN: 't', MYCELIUM_DISCORD_CHANNELS: '1' }

/** @param {string[]} argv @param {Record<string, string>} env */
async function install(argv, env) {
  const lines = /** @type {string[]} */ ([])
  const writes = /** @type {[string, string][]} */ ([])
  const code = await main(argv, {
    env: { PATH: '/bin:/usr/bin', ...env },
    home: '/Users/me',
    write: (p, t) => writes.push([p, t]),
    out: (l) => lines.push(l),
    err: () => {},
  })
  return { code, out: lines.join('\n'), writes }
}

test('install: writes the agent for `run`, PATH and HOME in it, no secrets', async () => {
  const r = await install(['install'], { ...DISCORD, MYCELIUM_REPO: 'o/r' })
  assert.equal(r.code, 0)
  assert.equal(r.writes.length, 1)
  const [path, text] = r.writes[0]
  assert.equal(path, '/Users/me/Library/LaunchAgents/com.oakgreencc.mycelium.plist')
  assert.match(text, /<string>com\.oakgreencc\.mycelium<\/string>/)
  assert.match(text, /bin\/mycelium\.mjs<\/string>\n {4}<string>run<\/string>/)
  assert.match(text, /<key>PATH<\/key>\n {4}<string>\/bin:\/usr\/bin<\/string>/)
  assert.match(text, /<key>KeepAlive<\/key>\n {2}<true\/>/)
  assert.match(text, /\/Users\/me\/\.oakgreen\/mycelium\/logs\/mycelium\.log/)
  assert.doesNotMatch(text, /MYCELIUM_DISCORD_TOKEN|OAKGREEN_FOREST_CONFIG_PATH/)
  assert.match(r.out, /sources: discord/)
  assert.match(r.out, /oakgreen start mycelium/)

  const custom = await install(['install'], {
    ...DISCORD,
    MYCELIUM_REPO: 'o/r',
    OAKGREEN_FOREST_CONFIG_PATH: '/etc/f.json',
  })
  assert.match(custom.writes[0][1], /<key>OAKGREEN_FOREST_CONFIG_PATH<\/key>\n {4}<string>\/etc\/f\.json<\/string>/)
})

test('install: refused with no source or no repository; --dry-run prints and writes nothing', async () => {
  await assert.rejects(
    install(['install'], { MYCELIUM_REPO: 'o/r' }),
    /no source is configured.*\/Users\/me\/\.oakgreen\/forest\.json.*\/Users\/me\/\.oakgreen\/env/,
  )
  await assert.rejects(install(['install'], DISCORD), /no repository/)
  const dry = await install(['install', '--dry-run'], {})
  assert.equal(dry.code, 0)
  assert.equal(dry.writes.length, 0)
  assert.match(dry.out, /^# would write \/Users\/me\/Library\/LaunchAgents\/com\.oakgreencc\.mycelium\.plist/)
})
