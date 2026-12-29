// @ts-check
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { satisfies } from '../src/doctor.mjs'
import { writePending } from '../src/pending.mjs'
import { ALL_LABELS, MACHINE, NOW, fakeExec, fakeGithub, run, tempDir } from './helpers.mjs'

const beat = (/** @type {number} */ agoS) =>
  JSON.stringify({
    version: 1,
    mode: 'running',
    daemon: { tickSeconds: 30 },
    tick: { finishedAt: new Date(NOW - agoS * 1000).toISOString() },
  })

/** What suits {@link MACHINE}. */
const LIMITS = {
  devices: { perHost: 2, perJob: 1, minFreeDiskGb: 5 },
  phases: { task: { cap: 2, maxTurns: 300 } },
}

/** @param {any} [cambium] forest.json's section */
function healthy(cambium = LIMITS) {
  const home = tempDir({
    '.oakgreen/forest.json': JSON.stringify({ projects: { 'o/r': { path: '/x' } }, cambium }),
    '.oakgreen/cambium/state.json': beat(10),
  })
  const cwd = tempDir({
    '.git/HEAD': 'ref: refs/heads/main\n',
    'canker.json': '{}',
    'package.json': '{"deadwood":{}}',
    'docs/agents/triage-labels.md': 'File issues with `q:intake`.',
  })
  const gh = fakeGithub({ 'o/r': [...ALL_LABELS, 'bug'] })
  const { exec, calls } = fakeExec({
    graft: () => ({ stdout: '✓ node 22\n✓ repository o/r\n' }),
    cambium: () => ({ stdout: JSON.stringify({ mode: 'running', heartbeat: {} }) }),
  })
  return {
    calls,
    gh,
    ports: { home, cwd, env: {}, exec, github: gh.client, which: (/** @type {string} */ n) => `/bin/${n}` },
  }
}

test('a healthy machine passes every check and exits 0', async () => {
  const { ports, calls, gh } = healthy()
  const r = await run(['doctor'], ports)
  assert.equal(r.code, 0, r.out)
  for (const name of [
    'node',
    'graft doctor',
    'claude on PATH',
    'forest.json',
    'env file',
    'old paths',
    'forest.json shape',
    'cambium config',
    'cambium status',
    'cambium heartbeat',
    'cambium devices',
    'cambium task cap',
    'cambium starts and gc',
    'queue labels o/r',
    'mycelium',
    'canker config',
    'deadwood config',
    'label guide',
  ]) {
    assert.match(r.out, new RegExp(`^✓ ${name}:`, 'm'), name)
  }
  assert.doesNotMatch(r.out, /✗/)
  assert.match(r.out, /^✓ graft doctor: 2 checks passed$/m)
  assert.equal(calls[0].args.at(-1), 'doctor')
  assert.deepEqual(calls[1].args.slice(-4, -1), ['status', '--json', '--config'])
  assert.equal(gh.created.length, 0)
})

test('work an interrupted update left is reported with the command that finishes it', async () => {
  const { ports } = healthy()
  assert.doesNotMatch((await run(['doctor'], ports)).out, /pending update/)

  writePending(ports.home, { migrate: true, restart: ['mycelium', 'canopy'] })
  let r = await run(['doctor'], ports)
  assert.equal(r.code, 1)
  assert.match(
    r.out,
    /^✗ pending update: .*oakgreen config migrate; restart mycelium, canopy\n {4}fix: oakgreen update$/m,
  )

  writePending(ports.home, { migrate: false, restart: ['canopy'] })
  r = await run(['doctor'], ports)
  assert.match(r.out, /^✗ pending update: .*restart canopy$/m)
  assert.doesNotMatch(r.out, /pending update.*migrate/)

  writePending(ports.home, { migrate: false, restart: [] })
  r = await run(['doctor'], ports)
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /pending update/)
})

test('--json reports each check with ok, required and fix', async () => {
  const { ports } = healthy()
  const r = await run(['doctor', '--json'], ports)
  const report = JSON.parse(r.out)
  assert.equal(report.ok, true)
  assert.ok(report.checks.every((/** @type {any} */ c) => 'ok' in c && 'required' in c && 'fix' in c && 'detail' in c))
})

test('failures print ✗ with a fix hint and exit 1', async () => {
  const home = tempDir({ '.oakgreen/cambium/state.json': beat(600) })
  const cwd = tempDir({ '.git/HEAD': '' })
  const gh = fakeGithub({ 'o/r': ['q:intake', 'q:task'] })
  const { exec } = fakeExec({ graft: () => ({ code: 1, stdout: '✓ node 22\n✗ App installed on o/r\n✗ CODEOWNERS\n' }) })
  const r = await run(['doctor', '--repo', 'o/r', '--json'], {
    home,
    cwd,
    env: { MYCELIUM_DISCORD_TOKEN: 't' },
    exec,
    github: gh.client,
    which: () => null,
    nodeVersion: '20.11.0',
  })
  assert.equal(r.code, 1)
  const by = Object.fromEntries(JSON.parse(r.out).checks.map((/** @type {any} */ c) => [c.name, c]))
  assert.equal(by.node.ok, false)
  assert.equal(by['graft doctor'].detail, '2 failing: App installed on o/r; CODEOWNERS')
  assert.equal(by['claude on PATH'].ok, false)
  assert.equal(by['forest.json'].fix, 'oakgreen setup')
  assert.equal(by['cambium config'].fix, 'oakgreen setup')
  assert.equal(by['cambium status'].detail, 'skipped: no usable cambium config')
  assert.match(by['cambium heartbeat'].detail, /600s ago/)
  assert.match(by['queue labels o/r'].detail, /missing q:human q:promote running why:budget why:reject why:approve/)
  assert.equal(by['queue labels o/r'].fix, 'oakgreen setup --repo o/r')
  assert.deepEqual(
    by['mycelium discord'].fix,
    'set MYCELIUM_DISCORD_CHANNELS, a project with a "mycelium" subsection in forest.json\'s "projects"',
  )
  assert.equal(by['canker config'].required, false)
  assert.equal(gh.created.length, 0)

  const text = await run(['doctor', '--repo', 'o/r'], {
    home,
    cwd,
    env: {},
    exec,
    github: gh.client,
    which: () => null,
  })
  assert.match(text.out, /^✗ claude on PATH: not found\n {4}fix: install Claude Code/m)
  assert.match(text.out, /^✗ canker config: .* \(optional\)$/m)
})

test('cambium status fails when cambium is missing or has never ticked', async () => {
  const { ports } = healthy()
  const missing = await run(['doctor', '--json'], { ...ports, exec: fakeExec({ graft: () => ({}) }).exec })
  const byMissing = JSON.parse(missing.out).checks.find((/** @type {any} */ c) => c.name === 'cambium status')
  assert.equal(byMissing.fix, 'npm install -g @oakgreencc/cambium')
  const idle = fakeExec({ graft: () => ({}), cambium: () => ({ stdout: '{"mode":"paused","heartbeat":null}' }) })
  const never = await run(['doctor', '--json'], { ...ports, exec: idle.exec })
  const byNever = JSON.parse(never.out).checks.find((/** @type {any} */ c) => c.name === 'cambium status')
  assert.deepEqual([byNever.ok, byNever.detail], [false, 'mode paused, no heartbeat'])
  assert.equal(never.code, 1)
})

test('optional checks alone do not fail the run', async () => {
  const { ports } = healthy()
  const r = await run(['doctor'], { ...ports, cwd: tempDir({ '.git/HEAD': '' }) })
  assert.equal(r.code, 0)
  assert.match(r.out, /✗ deadwood config/)
})

test('no configured repository is a failed label check', async () => {
  const { ports } = healthy()
  const home = tempDir({ '.oakgreen/forest.json': '{"cambium":{}}' })
  const r = await run(['doctor', '--json'], { ...ports, home })
  const labels = JSON.parse(r.out).checks.find((/** @type {any} */ c) => c.name === 'queue labels')
  assert.equal(labels.ok, false)
  assert.equal(r.code, 1)
})

test("--config chooses forest.json; its projects and cambium's heartbeat are checked", async () => {
  const { ports } = healthy()
  const dir = tempDir({
    'c.json': JSON.stringify({ projects: { 'a/b': {} }, cambium: { paths: { home: '/nowhere' } } }),
  })
  const gh = fakeGithub({ 'a/b': ALL_LABELS.slice() })
  const viaFlag = await run(['doctor', '--json', '--config', `${dir}/c.json`], { ...ports, github: gh.client })
  const checks = JSON.parse(viaFlag.out).checks
  assert.ok(checks.some((/** @type {any} */ c) => c.name === 'queue labels a/b'))
  assert.match(checks.find((/** @type {any} */ c) => c.name === 'cambium heartbeat').detail, /\/nowhere\/state\.json/)
})

/** @param {Awaited<ReturnType<typeof run>>} r @param {string} name */
const checkOf = (r, name) => JSON.parse(r.out).checks.find((/** @type {any} */ c) => c.name === name)

test('forest.json that does not parse fails its check, naming the file', async () => {
  const { ports } = healthy()
  writeFileSync(join(ports.home, '.oakgreen', 'forest.json'), '{ nope')
  const r = await run(['doctor', '--json'], ports)
  const c = checkOf(r, 'forest.json')
  assert.equal(c.ok, false)
  assert.match(c.detail, /forest\.json: /)
  assert.match(c.fix, /fix the JSON/)
  assert.equal(r.code, 1)
})

test('env file: missing passes; 0600 passes; anything looser fails with a chmod fix', async () => {
  const { ports } = healthy()
  const env = join(ports.home, '.oakgreen', 'env')
  writeFileSync(env, 'MYCELIUM_DISCORD_TOKEN=t\n')
  chmodSync(env, 0o644)
  const loose = await run(['doctor', '--json'], ports)
  assert.deepEqual([checkOf(loose, 'env file').ok, checkOf(loose, 'env file').fix], [false, `chmod 600 ${env}`])
  assert.equal(loose.code, 1)
  chmodSync(env, 0o600)
  assert.equal(checkOf(await run(['doctor', '--json'], ports), 'env file').ok, true)
})

test('old paths: any pre-forest file left fails, pointing at oakgreen config migrate', async () => {
  const { ports } = healthy()
  for (const old of ['.cambium/state.json', '.mycelium/env', '.config/graft/config.json', '.oakgreen/proxy.json']) {
    const home = tempDir({ [old]: '{}', '.oakgreen/forest.json': '{"cambium":{}}' })
    const r = await run(['doctor', '--json'], { ...ports, home })
    const c = checkOf(r, 'old paths')
    assert.equal(c.ok, false, old)
    assert.match(c.detail, new RegExp(old.split('/')[0].replace('.', '\\.')))
    assert.equal(c.fix, 'oakgreen config migrate')
  }
})

test('satisfies handles the >= ranges the stack declares', () => {
  assert.ok(satisfies('22.0.0', '>=22'))
  assert.ok(satisfies('v23.1.0', '>=22.13'))
  assert.ok(!satisfies('22.12.9', '>=22.13'))
  assert.ok(!satisfies('22.0.0', '^22'))
})

test('forest.json shape: repos listed the old way fail, pointing at oakgreen config migrate', async () => {
  const { ports } = healthy()
  writeFileSync(
    join(ports.home, '.oakgreen', 'forest.json'),
    JSON.stringify({ cambium: { repos: [{ slug: 'o/r', path: '/x' }] }, mycelium: { repo: 'o/r' } }),
  )
  const r = await run(['doctor', '--json'], ports)
  const c = checkOf(r, 'forest.json shape')
  assert.equal(c.ok, false)
  assert.match(c.detail, /cambium\.repos, mycelium\.repo/)
  assert.equal(c.fix, 'oakgreen config migrate')
  assert.equal(r.code, 1)
})

test('mycelium: each project with a mycelium subsection is checked on its own', async () => {
  const { ports } = healthy()
  writeFileSync(
    join(ports.home, '.oakgreen', 'forest.json'),
    JSON.stringify({
      projects: { 'o/r': { path: '/x', mycelium: { discordChannels: ['1'] } }, 'o/s': { mycelium: { ascAppId: '1' } } },
      cambium: {},
    }),
  )
  const r = await run(['doctor', '--json'], { ...ports, env: { MYCELIUM_DISCORD_TOKEN: 't' } })
  assert.equal(checkOf(r, 'mycelium o/r discord').ok, true)
  assert.match(checkOf(r, 'mycelium o/s asc').detail, /missing MYCELIUM_ASC_KEY_ID/)
})

/** The host-limit checks by name, for a `cambium` section on a machine. @param {any} cambium @param {any} [machine] */
async function limits(cambium, machine = {}) {
  const { ports } = healthy(cambium)
  const file = join(ports.home, '.oakgreen/forest.json')
  const before = readFileSync(file, 'utf8')
  const io = { ...ports, readMachine: async () => ({ ...MACHINE, ...machine }) }
  const r = await run(['doctor', '--json'], io)
  assert.equal(readFileSync(file, 'utf8'), before, 'doctor writes nothing')
  const by = Object.fromEntries(JSON.parse(r.out).checks.map((/** @type {any} */ c) => [c.name, c]))
  return { code: r.code, by, file, text: (await run(['doctor'], io)).out }
}

test('unset host limits are suggested with the lines to paste, and doctor still passes', async () => {
  const { code, by, file, text } = await limits({ phases: { task: { maxTurns: 300 } } })
  assert.equal(code, 0)
  const c = by['cambium devices']
  assert.deepEqual([c.ok, c.required], [false, false])
  assert.match(c.detail, /perHost not set, 2 suits this machine; perJob not set, 1 suits/)
  assert.match(c.detail, /32 GB of memory .* allowed 8 GB; .* simulator about 6 GB \(an estimate; none is booted/)
  assert.equal(
    c.fix,
    `in the "cambium" section of ${file}, in place of any line of the same name:\n"devices": {"perHost":2,"perJob":1,"minFreeDiskGb":5}`,
  )
  // What the key already holds is kept.
  assert.match(by['cambium task cap'].fix, /\n"phases": \{"task":\{"maxTurns":300,"cap":2\}\}$/)
  assert.equal(by['cambium starts and gc'].ok, true)
  assert.match(text, /^✗ cambium devices: .* \(optional\)\n {4}32 GB .*\n {4}fix: in the .*\n {6}"devices": \{/m)
})

test('--json carries the readings and the suggested numbers', async () => {
  const { by } = await limits({})
  const { machine, deviceCost, limits: own } = by['cambium devices'].data
  assert.deepEqual(machine, MACHINE)
  assert.deepEqual(deviceCost, { gb: 6, measured: null, estimated: true })
  assert.deepEqual(
    own.map((/** @type {any} */ l) => [l.name, l.set, l.suggested, l.state]),
    [
      ['devices.perHost', null, 2, 'unset'],
      ['devices.perJob', null, 1, 'unset'],
      ['devices.minFreeDiskGb', null, 5, 'unset'],
    ],
  )
})

test('a host limit set too high fails as optional and says why', async () => {
  const { code, by } = await limits({ devices: { ...LIMITS.devices, perHost: 6 }, phases: { task: { cap: 9 } } })
  assert.equal(code, 0)
  assert.match(by['cambium devices'].detail, /^perHost 6 is too high: 6 with a job each need about 54 GB/)
  assert.match(by['cambium devices'].fix, /"perHost":2,"perJob":1/)
  assert.match(by['cambium task cap'].detail, /^task.cap 9 is too high: 9 jobs and 2 devices need about 39 GB/)
})

test('without Xcode or an Android SDK there is no simulator suggestion; a full disk is to be freed', async () => {
  const { by } = await limits({}, { simulatorTools: false, freeDiskGb: 8 })
  assert.deepEqual([by['cambium devices'].ok, by['cambium devices'].fix], [true, null])
  assert.match(by['cambium devices'].detail, /^no Xcode or Android SDK/)
  assert.equal(by['cambium task cap'].ok, false)
  assert.match(by['cambium starts and gc'].detail, /only 8 GB is free, so no worker starts/)
  assert.match(by['cambium starts and gc'].fix, /^free up disk space, to at least 20 GB/)
})

test('an invalid cambium section skips the host limits', async () => {
  const { by } = await limits({ devices: { perhost: 2 } })
  assert.deepEqual([by['cambium limits'].required, by['cambium limits'].ok], [false, false])
  assert.match(by['cambium limits'].detail, /^skipped: .*devices\.perhost/)
})

test('a repo set up before the stall label existed is told to run setup', async () => {
  const gh = fakeGithub({ 'o/r': ALL_LABELS.filter((l) => l !== 'stall') })
  const r = await run(['doctor', '--json', '--repo', 'o/r'], {
    home: tempDir(),
    cwd: tempDir(),
    env: {},
    exec: fakeExec({}).exec,
    github: gh.client,
  })
  const labels = JSON.parse(r.out).checks.find((/** @type {any} */ c) => c.name === 'queue labels o/r')
  assert.equal(labels.ok, false)
  assert.equal(labels.detail, 'missing stall')
  assert.equal(labels.fix, 'oakgreen setup --repo o/r')
})
