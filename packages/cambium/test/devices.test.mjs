// @ts-check
/** Device slots: who may boot a simulator or emulator, whose a booted one is, and the low-disk emergency. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { main } from '../src/cli.mjs'
import { resolveConfig } from '../src/config.mjs'
import { readHeartbeat, runDaemon, writeHeartbeat } from '../src/daemon.mjs'
import { EXIT_JOB_LIMIT, EXIT_NO_SLOT } from '../src/device-cli.mjs'
import { deviceRule, PLACE_KEPT_MS } from '../src/device-slots.mjs'
import { parseEmulator, parseSimctl, realDevices } from '../src/devices.mjs'
import { GUARD_EVERY_MS, guardDisk, SETTLE_MS } from '../src/disk-guard.mjs'
import { EMERGENCY_STALE_MS } from '../src/host.mjs'
import { alive } from '../src/processes.mjs'
import { openStore } from '../src/store.mjs'
import { tick } from '../src/tick.mjs'
import { KILL_GRACE_MS } from '../src/workers.mjs'
import { fakeDevices, harness, SLUG } from './fakes.mjs'

const MIN = 60_000
const A = 'AAAAAAAA-0000-4000-8000-000000000001'
const B = 'BBBBBBBB-0000-4000-8000-000000000002'
const HERS = 'CCCCCCCC-0000-4000-8000-000000000003'

/** The clean-up after a worker is not awaited. */
const settle = () => sleep(20)

/**
 * A daemon's harness and the `cambium device` command over one database and one fake set of devices, with a running
 * task worker per issue.
 * @param {{ devices?: any, seed?: any[], issues?: number, config?: any }} [o] `devices`: the config's
 */
async function world({ devices, seed, issues = 2, config: extra = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cambium-dev-'))
  const cfg = join(home, 'forest.json')
  const config = {
    ...extra,
    host: 'mac',
    paths: { home },
    starts: { perTick: 9 },
    phases: { task: { cap: 9 } },
    ...(devices ? { devices } : {}),
  }
  writeFileSync(cfg, JSON.stringify({ projects: { [SLUG]: { path: '/repo' } }, cambium: config }))
  const store = openStore(join(home, 'cambium.db'))
  const h = harness({
    issues: Array.from({ length: issues }, (_, i) => ({ number: i + 1, labels: ['q:task'] })),
    config,
    store,
  })
  const sys = fakeDevices(seed)
  h.deps.devices = sys
  await tick(h.deps)
  assert.equal(store.workers().length, issues)
  const runOf = (/** @type {number} */ n) => `/logs/o__r/issue-${n}/a1.out.log`
  /** `cambium device …` as issue `n`'s worker. @param {number} n @param {string[]} argv @param {any} [io] */
  const device = async (n, argv, io = {}) => {
    /** @type {string[]} */
    const lines = []
    const say = (/** @type {string} */ l) => lines.push(l)
    const code = await main(['device', ...argv], {
      out: say,
      err: say,
      env: { CAMBIUM_CONFIG: cfg, CAMBIUM_RUN: runOf(n), HOME: home },
      devices: sys,
      now: h.clock.now.bind(h.clock),
      sleep: async (ms) => h.clock.advance(ms),
      ...io,
    })
    return { code, text: lines.join('\n') }
  }
  const claim = (/** @type {number} */ n, /** @type {string} */ name, ...more) =>
    device(n, ['claim', name, '--wait', '0', ...more])
  const claims = () => store.claims().map((c) => `${c.run.split('/')[3]} ${c.key} ${c.state}`)
  const exit = (/** @type {number} */ n) => h.procs.live.delete(Number(store.worker(SLUG, n)?.pid))
  return { ...h, home, store, sys, device, claim, claims, exit, runOf }
}

const off = (/** @type {string} */ id, more = {}) => ({ id, booted: false, ...more })

// ---- Limits

test('host limit 1: two jobs take turns; the second gets the slot when the first gives it back, or ends', async () => {
  const w = await world({ devices: { perHost: 1 }, seed: [off(A), off(B)] })
  assert.equal((await w.claim(1, A)).code, 0)
  const no = await w.claim(2, B)
  assert.equal(no.code, EXIT_NO_SLOT)
  assert.match(no.text, /limit of 1 \(devices\.perHost\).*Run the same command again.*Your job holds none/s)

  w.sys.boot({ id: A })
  assert.equal((await w.claim(2, B)).code, EXIT_NO_SLOT, 'its device being up does not use a second slot')
  const back = await w.device(1, ['release', A])
  assert.equal(back.code, 0)
  assert.deepEqual(w.sys.down, [A], 'giving a slot back shuts its device down')
  assert.equal((await w.claim(2, B)).code, 0)

  assert.equal((await w.claim(1, A)).code, EXIT_NO_SLOT)
  w.exit(2)
  await tick(w.deps)
  await settle()
  assert.equal((await w.claim(1, A)).code, 0, 'the other job ended')
})

test('waiters are served in order, and one that stopped asking loses its place', async () => {
  const w = await world({ devices: { perHost: 1 }, issues: 3 })
  assert.equal((await w.device(1, ['claim', '--prefix', 'w1-aaaa', '--wait', '0'])).code, 0)
  const ask = (/** @type {number} */ n) => w.device(n, ['claim', '--prefix', `w${n}-aaaa`, '--wait', '0'])
  assert.equal((await ask(2)).code, EXIT_NO_SLOT)
  w.clock.advance(1000)
  assert.match((await ask(3)).text, /1 waiting ahead of you/)
  await w.device(1, ['release', 'w1-aaaa'])
  assert.equal((await ask(3)).code, EXIT_NO_SLOT, 'issue 2 asked first')
  assert.equal((await ask(2)).code, 0)
  await w.device(2, ['release', 'w2-aaaa'])
  assert.equal((await ask(3)).code, 0)

  assert.equal((await ask(2)).code, EXIT_NO_SLOT)
  assert.equal((await ask(1)).code, EXIT_NO_SLOT)
  await w.device(3, ['release', 'w3-aaaa'])
  w.clock.advance(PLACE_KEPT_MS + 1)
  assert.equal((await ask(1)).code, 0, 'issue 2 has not asked for a minute')
})

test('job limit: no further slot; the message names the limit, what the job holds and how to give it back', async () => {
  const w = await world({ devices: { perJob: 1 }, seed: [off(A), off(B)] })
  await w.claim(1, A)
  const no = await w.claim(1, B)
  assert.equal(no.code, EXIT_JOB_LIMIT)
  assert.match(no.text, /limit of 1 \(devices\.perJob\)/)
  assert.ok(no.text.includes(`Your job holds ${A}. Give one back: cambium device release ${A}`), no.text)
  assert.equal((await w.claim(1, A)).code, 0, 'asking again for the one it holds is fine')
  assert.equal((await w.claim(2, B)).code, 0, 'another job has its own limit')
})

test('job limit: devices booted beyond the claim count, as does an emulator the run started without one', async () => {
  const w = await world({ devices: { perJob: 2 } })
  assert.equal((await w.device(1, ['claim', '--prefix', 'e2e-77-'])).code, 0)
  w.sys.boot({ id: A, name: 'e2e-77-ios' })
  w.sys.boot({ id: B, name: 'e2e-77-pad' })
  assert.equal((await w.device(1, ['claim', '--prefix', 'more-77-'])).code, EXIT_JOB_LIMIT)

  w.sys.boot({ id: 'emulator-5554', name: 'Pixel', platform: 'android', run: w.runOf(2) })
  assert.equal((await w.device(2, ['claim', '--prefix', 'x2-one'])).code, 0)
  const no = await w.device(2, ['claim', '--prefix', 'x2-two'])
  assert.equal(no.code, EXIT_JOB_LIMIT)
  assert.match(no.text, /holds x2-one, emulator-5554/)
  assert.equal((await w.device(2, ['release', 'emulator-5554'])).code, 0)
  assert.deepEqual(w.sys.down, ['emulator-5554'])
})

test('two jobs that each hold a device and want another both get an answer in bounded time', async () => {
  const w = await world({ devices: { perHost: 2 } })
  const ask = (/** @type {number} */ n, /** @type {string} */ p) => w.device(n, ['claim', '--prefix', p])
  await ask(1, 'one-a')
  await ask(2, 'two-a')
  const t = w.clock.now()
  const no = await ask(1, 'one-b')
  assert.equal(no.code, EXIT_NO_SLOT)
  assert.match(no.text, /give back a slot you hold\. Your job holds one-a/)
  assert.ok(w.clock.now() - t <= 90_000)
  assert.equal((await ask(2, 'two-b')).code, EXIT_NO_SLOT)
})

test('time spent waiting is left out of the wall-clock cap, once however many commands wait, and is in the job log', async () => {
  const w = await world({ devices: { perHost: 1 }, seed: [off(A), off(B)] })
  const stderr = join(w.home, 'job.err.log')
  const row = /** @type {any} */ (w.store.worker(SLUG, 2))
  w.store.addWorker({ ...row, stderr })
  await w.claim(1, A)
  assert.equal((await w.device(2, ['claim', B, '--wait', '60'])).code, EXIT_NO_SLOT)
  assert.equal(w.store.worker(SLUG, 2)?.waitedMs, MIN)
  assert.match(readFileSync(stderr, 'utf8'), /waited 60 s for a device slot \(BBBB.*\): none yet/)
  w.store.addWaited(w.runOf(2), w.clock.now() - MIN, w.clock.now())
  assert.equal(w.store.worker(SLUG, 2)?.waitedMs, MIN, 'the same minute again')

  w.clock.t = row.startedAt + 60 * MIN + 1
  const beat = await tick(w.deps)
  assert.deepEqual(w.procs.terminated, [row.pid - 1], 'only the job that did not wait is over its cap')
  assert.equal(beat.workers.find((x) => x.issue === 2)?.wallClockMs, 61 * MIN)
  w.clock.advance(MIN)
  await tick(w.deps)
  assert.ok(w.procs.terminated.includes(row.pid))
})

// ---- Whose a device is

test("a person's simulator counts towards the host limit, cannot be claimed and is never shut down", async () => {
  const w = await world({
    devices: { perHost: 2, minFreeDiskGb: 5 },
    seed: [{ id: HERS, name: 'w1-looks-like-a-job' }, off(A), off(B)],
  })
  const no = await w.claim(1, HERS)
  assert.equal(no.code, 1)
  assert.match(no.text, /may be a person's/)
  assert.equal((await w.device(1, ['claim', '--prefix', 'w1-looks'])).code, 1)
  assert.equal((await w.device(1, ['release', HERS])).code, 1)

  assert.equal((await w.claim(1, A)).code, 0)
  w.sys.boot({ id: A })
  assert.equal((await w.claim(2, B)).code, EXIT_NO_SLOT, 'hers and job 1 fill the host')

  w.host.freeDiskGb = 1
  for (let i = 0; i < 4; i++) {
    await guardDisk(w.deps)
    w.clock.advance(SETTLE_MS)
  }
  w.exit(1)
  const beat = await tick(w.deps)
  await settle()
  assert.deepEqual(w.sys.down, [A])
  assert.deepEqual(w.sys.booted(), [HERS])
  assert.deepEqual(
    beat.devices?.booted.map((d) => [d.id, d.job]),
    [[HERS, null]],
  )
})

test('what a claim refuses: names that are not an id, prefixes in use, what another job holds', async () => {
  const w = await world({ seed: [off(A, { name: 'iPhone 19' }), off('Pixel_9', { platform: 'android' })] })
  const refused = async (/** @type {number} */ n, /** @type {string[]} */ argv, /** @type {RegExp} */ why) => {
    const r = await w.device(n, ['claim', ...argv])
    assert.equal(r.code, 1, argv.join(' '))
    assert.match(r.text, why)
  }
  await refused(1, ['iPhone 19'], /by its UDID/)
  await refused(1, [B], /no simulator with the UDID/)
  await refused(1, ['--prefix', 'iPhone'], /already exists/)
  await refused(1, ['--prefix', 'w1-'], /at least 5 characters/)
  await refused(1, [], /usage/)
  await refused(1, [A, '--wait', '9999'], /usage/)
  assert.equal((await w.claim(1, A.toLowerCase())).code, 0)
  await refused(2, [A], /o\/r#1 has a claim on AAAA/)
  assert.equal((await w.claim(1, 'Pixel_9')).code, 0)
  await w.device(1, ['claim', '--prefix', 'run-1x-'])
  await refused(2, ['--prefix', 'run-1x-b'], /o\/r#1 has a claim on run-1x-\*/)
  await refused(2, ['--prefix', 'run-1'], /o\/r#1 has a claim/)
  await refused(2, ['run-1x-avd'], /o\/r#1 has a claim/)

  w.sys.boot({ id: B, name: 'run-1x-ios' })
  assert.equal((await w.device(1, ['release', 'run-1x-'])).code, 0)
  assert.deepEqual(w.sys.down, [B])
  assert.equal((await w.device(1, ['claim', '--prefix', 'run-1x-'])).code, 0, 'its own devices may be there, shut down')
  const outsider = await w.device(1, ['list'], { env: { CAMBIUM_CONFIG: join(w.home, 'forest.json') } })
  assert.match(outsider.text, /only a worker cambium started/)
})

test('a release that fails, or cannot see the devices, keeps the slot', async () => {
  const w = await world({ devices: { perHost: 1 }, seed: [off(A)] })
  await w.claim(1, A)
  w.sys.boot({ id: A })
  w.sys.fail = new Error('stuck')
  assert.match((await w.device(1, ['release', A])).text, /slot kept: .*stuck/)
  w.sys.fail = null
  w.sys.tools = { 'xcrun simctl': { message: 'timed out', missing: false } }
  assert.match((await w.device(1, ['release', A])).text, /slot kept.*timed out/)
  assert.deepEqual(w.claims(), [`issue-1 ${A} held`])
})

// ---- The end of a job

/** How a worker can end. @type {Record<string, (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>>} */
const ENDINGS = {
  success: async (w) => {
    w.gh.addPr({ number: 50, branch: String(w.store.worker(SLUG, 1)?.branch), closes: [1] })
    w.exit(1)
  },
  'failure or a crash': async (w) => w.exit(1),
  'its wall-clock cap': async (w) => w.clock.advance(61 * MIN),
  'its wall-clock cap, deaf to SIGTERM': async (w) => {
    w.procs.stubborn.add(w.store.worker(SLUG, 1)?.pid)
    w.clock.advance(61 * MIN)
    await tick(w.deps)
    w.clock.advance(KILL_GRACE_MS + 1)
  },
}

for (const [name, finish] of Object.entries(ENDINGS))
  for (const limits of [undefined, { perHost: 3 }])
    test(`${name}: the job's devices are shut down with it, ${limits ? 'and its claims go' : 'also with no limit set'}`, async () => {
      const w = await world({ devices: limits, issues: 1, seed: [off(A), { id: HERS }] })
      await w.claim(1, A)
      await w.device(1, ['claim', '--prefix', 'e2e-9-'])
      w.sys.boot({ id: A })
      w.sys.boot({ id: B, name: 'e2e-9-ios' })
      w.sys.boot({ id: 'emulator-5554', name: 'Pixel', platform: 'android', run: w.runOf(1) })
      // Another cambium's, or a stale mark: not this one's to touch.
      w.sys.boot({ id: 'emulator-5556', name: 'Other', platform: 'android', run: '/elsewhere/o__r/issue-1/a1.out.log' })
      await finish(w)
      // The tick's own sweep is out of the picture: this is the end of the worker.
      const { list } = w.sys
      let asked = 0
      w.sys.list = async () => {
        asked++
        return list()
      }
      const { devices, ...rest } = w.deps
      let ended = false
      await tick({
        ...rest,
        get devices() {
          return ended ? undefined : devices
        },
        briefs: undefined,
        gc: async () => {
          ended = true
        },
      })
      await settle()
      assert.ok(asked)
      assert.deepEqual([...w.sys.down].sort(), [A, B, 'emulator-5554'].sort())
      assert.deepEqual(w.sys.booted(), [HERS, 'emulator-5556'])
      assert.ok(!w.claims().some((c) => /held|waiting/.test(c)))
    })

test('a run that died while the daemon was down: its devices go on the first tick, paused or not; its claim after', async () => {
  const w = await world({ issues: 1, seed: [off(A)] })
  await w.claim(1, A)
  w.sys.boot({ id: A })
  w.store.setMode('paused')
  w.exit(1)
  await tick(w.deps)
  await settle()
  assert.deepEqual(w.sys.down, [A])

  // No worker row at all: the daemon died between dropping it and shutting the device down.
  w.store.removeWorker(SLUG, 1)
  w.sys.boot({ id: A })
  await tick(w.deps)
  await settle()
  assert.deepEqual(w.sys.down, [A, A])
  w.clock.advance(MIN)
  await tick(w.deps)
  assert.deepEqual(w.claims(), [])
  w.sys.boot({ id: A })
  await tick(w.deps)
  await settle()
  assert.deepEqual(w.sys.booted(), [A], 'a person may use it now')
})

test('a shutdown that fails is logged once and tried again every tick', async () => {
  const w = await world({ issues: 1, seed: [off(A)] })
  await w.claim(1, A)
  w.sys.boot({ id: A })
  w.sys.fail = new Error('CoreSimulator is wedged')
  w.exit(1)
  for (let i = 0; i < 3; i++) {
    const beat = await tick(w.deps)
    await settle()
    assert.ok(beat.steps.every((s) => s.ok))
  }
  assert.equal(w.events.filter((e) => /could not shut down.*wedged/.test(e.msg)).length, 1)
  w.sys.fail = null
  await tick(w.deps)
  await settle()
  assert.deepEqual(w.sys.booted(), [])
})

// ---- Low disk

/** Two running jobs with a device each, one device of an ended job that would not shut down, and a person's. */
async function lowDisk() {
  const w = await world({
    devices: { minFreeDiskGb: 5 },
    issues: 3,
    seed: [off(A), off(B), off('EEEEEEEE-0000-4000-8000-000000000005'), { id: HERS }],
  })
  const LEFT = 'EEEEEEEE-0000-4000-8000-000000000005'
  for (const [n, id] of /** @type {const} */ ([
    [1, A],
    [2, B],
    [3, LEFT],
  ])) {
    assert.equal((await w.claim(n, id)).code, 0)
    w.sys.boot({ id })
  }
  w.sys.fail = new Error('busy')
  w.gh.issue(3).state = 'CLOSED'
  w.exit(3)
  await tick(w.deps)
  await settle()
  w.sys.fail = null
  assert.equal(w.store.workers().length, 2)
  return { ...w, LEFT }
}

test("low disk during a run: starts are held and ended jobs' devices go first; if that is enough, running jobs keep theirs", async () => {
  const w = await lowDisk()
  w.host.freeDiskGb = 4
  await guardDisk(w.deps)
  assert.deepEqual(w.sys.down, [w.LEFT])

  w.host.freeDiskGb = 11 // the reading of the tick's own limit is fine
  w.gh.issue(3).state = 'OPEN'
  w.gh.issue(3).labels = ['q:task']
  w.host.freeDiskGb = 4.5
  const held = await tick(w.deps)
  assert.ok(
    held.starts.held.some((x) => x.message === 'free disk 4.5 GB is below the limit of 5 GB (devices.minFreeDiskGb)'),
  )
  assert.equal(w.store.workers().length, 2, 'nothing starts')
  assert.match((await w.device(1, ['claim', '--prefix', 'more-1'])).text, /free disk is 4\.5 GB, below 5 GB/)

  w.host.freeDiskGb = 50
  w.clock.advance(SETTLE_MS)
  await guardDisk(w.deps)
  assert.deepEqual(w.sys.down, [w.LEFT])
  await tick(w.deps)
  assert.equal(w.store.workers().length, 3, 'starts resume')
})

test("low disk that lasts: running jobs' devices go after a new reading, and each job can find out why", async () => {
  const w = await lowDisk()
  const stderr = join(w.home, 'job.err.log')
  w.store.addWorker({ .../** @type {any} */ (w.store.worker(SLUG, 1)), stderr })
  w.host.freeDiskGb = 4
  await guardDisk(w.deps)
  w.clock.advance(GUARD_EVERY_MS)
  await guardDisk(w.deps)
  assert.deepEqual(w.sys.down, [w.LEFT], 'the disk gets time to recover first')
  w.clock.advance(SETTLE_MS)
  await guardDisk(w.deps)
  assert.deepEqual([...w.sys.down].sort(), [A, B, w.LEFT].sort())
  assert.deepEqual(w.sys.booted(), [HERS])

  const why = /cambium shuts down AAAA.*free disk was 4 GB, below the limit of 5 GB.*claim again/
  assert.match(readFileSync(stderr, 'utf8'), why)
  const asked = await w.device(1, ['list'])
  assert.match(asked.text, why)
  assert.match(asked.text, /Your job holds none/)
  assert.doesNotMatch((await w.device(1, ['list'])).text, why, 'told once')
  const again = await w.claim(2, B)
  assert.match(again.text, /cambium shuts down BBBB/)
  assert.equal(again.code, EXIT_NO_SLOT)

  w.host.freeDiskGb = 50
  await guardDisk(w.deps)
  assert.equal((await w.claim(2, B)).code, 0)
})

test('an emergency nobody confirms any more (the daemon is gone) holds no slot', async () => {
  const w = await lowDisk()
  w.host.freeDiskGb = 4
  await guardDisk(w.deps)
  assert.equal((await w.device(1, ['claim', '--prefix', 'more-1', '--wait', '0'])).code, EXIT_NO_SLOT)
  w.clock.advance(EMERGENCY_STALE_MS + 1)
  assert.equal((await w.device(1, ['claim', '--prefix', 'more-1', '--wait', '0'])).code, 0)
})

test('the disk guard runs beside a tick that hangs', async () => {
  const w = await world({ devices: { minFreeDiskGb: 5 }, issues: 1 })
  let looks = 0
  w.deps.host = async () => ({ ...w.host, freeDiskGb: 100 - ++looks })
  const stop = new AbortController()
  const { read } = w.deps.github
  w.deps.github.read = async (...a) => {
    const before = looks
    for (let i = 0; i < 200 && looks < before + 3; i++) await sleep(5)
    assert.ok(looks >= before + 3, 'read during the tick')
    stop.abort()
    return read(...a)
  }
  await runDaemon(w.deps, { signal: stop.signal, guardEveryMs: 5 })
  assert.ok(looks >= 3)
  assert.ok(GUARD_EVERY_MS <= 30_000)
})

// ---- Nothing set, tools missing, status

test('nothing set: no limit, no emergency, no word in the prompt, and starts as before', async () => {
  const w = await world({ issues: 2 })
  for (let i = 0; i < 6; i++) assert.equal((await w.device(1, ['claim', '--prefix', `many-${i}-`])).code, 0)
  for (let i = 0; i < 6; i++) w.sys.boot({ id: `D${i}`, name: `many-${i}-x` })
  w.host.freeDiskGb = 0.1
  for (let i = 0; i < 3; i++) {
    await guardDisk(w.deps)
    w.clock.advance(MIN)
  }
  const beat = await tick(w.deps)
  assert.deepEqual(w.sys.down, [])
  assert.deepEqual(
    beat.starts.held.map((x) => x.limit),
    ['minFreeDiskGb'],
  )
  assert.doesNotMatch(w.spawner.started[0].prompt, /cambium device/)
  assert.equal(deviceRule({ perHost: null, perJob: null, minFreeDiskGb: null }), '')
})

test('a limit set: the worker prompt says how to claim and give back', async () => {
  const w = await world({ devices: { perHost: 4, perJob: 3 }, issues: 1 })
  assert.match(
    w.spawner.started[0].prompt,
    /at most 4 booted on this host, at most 3 for your job[\s\S]*cambium device claim[\s\S]*cambium device release/,
  )
})

test('a missing or failing tool is logged once and stops no tick, start or end', async () => {
  const w = await world({ issues: 1 })
  w.sys.tools = {
    'xcrun simctl': { message: 'not installed', missing: true },
    ps: { message: 'timed out', missing: false },
  }
  w.gh.issue(1).state = 'CLOSED'
  for (let i = 0; i < 3; i++) {
    const beat = await tick(w.deps)
    assert.ok(beat.steps.every((s) => s.ok))
    assert.equal(beat.devices?.error, 'ps: timed out')
    w.exit(1)
  }
  await settle()
  assert.equal(w.store.workers().length, 0)
  assert.equal(w.events.filter((e) => /not installed/.test(e.msg)).length, 1)
  assert.equal(w.events.filter((e) => /ps: timed out/.test(e.msg)).length, 1)
  w.sys.list = async () => Promise.reject(new Error('boom'))
  assert.ok((await tick(w.deps)).steps.every((s) => s.ok))
})

test('cambium status shows booted devices, whose they are, and who is waiting', async () => {
  const w = await world({
    devices: { perHost: 2 },
    seed: [off(A, { name: 'w1' }), off(B), { id: HERS, name: 'iPhone 19' }],
  })
  await w.claim(1, A)
  w.sys.boot({ id: A, name: 'w1' })
  await w.claim(2, B)
  w.deps.tickNumber = 2
  writeHeartbeat(join(w.home, 'state.json'), await tick(w.deps))
  assert.ok(readHeartbeat(join(w.home, 'state.json')))
  /** @type {string[]} */
  const out = []
  const io = { out: (/** @type {string} */ l) => out.push(l), err: () => {}, now: () => w.clock.now() }
  await main(['status', '--config', join(w.home, 'forest.json')], { ...io, env: { HOME: w.home } })
  const text = out.join('\n')
  assert.match(text, /devices: 2 booted \(at most 2 on this host\)/)
  assert.ok(text.includes(`ios w1 (${A}) · o/r#1`), text)
  assert.ok(text.includes(`ios iPhone 19 (${HERS}) · not owned by a job`))
  assert.ok(text.includes(`waiting for a slot: o/r#2, for ${B}, since `))
})

test('config: devices — off by default, and what is refused', () => {
  const base = { repos: [], paths: { home: '/tmp/x' } }
  assert.deepEqual(resolveConfig(base).devices, { perHost: null, perJob: null, minFreeDiskGb: null })
  assert.deepEqual(resolveConfig({ ...base, devices: { perJob: 3 } }).devices.perJob, 3)
  assert.equal(resolveConfig({ ...base, devices: { minFreeDiskGb: 0.5 } }).devices.minFreeDiskGb, 0.5)
  for (const k of ['perHost', 'perJob'])
    for (const v of [0, -1, 1.5, '2', true])
      assert.throws(() => resolveConfig({ ...base, devices: { [k]: v } }), new RegExp(`devices\\.${k} must be a whole`))
  for (const v of [0, -1, '5'])
    assert.throws(
      () => resolveConfig({ ...base, devices: { minFreeDiskGb: v } }),
      /minFreeDiskGb must be a number above 0/,
    )
  assert.throws(() => resolveConfig({ ...base, devices: { perhost: 1 } }), /devices\.perhost: the settings are/)
})

// ---- The real tools, stood in for by scripts on PATH

/** Run the real `cambium device …` as a process. @param {{ home: string, bin: string, run: string }} o @param {string[]} argv */
function cambium({ home, bin, run }, argv) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../bin/cambium.mjs', import.meta.url)), 'device', ...argv],
    {
      env: {
        PATH: bin,
        HOME: home,
        ANDROID_AVD_HOME: home,
        CAMBIUM_CONFIG: join(home, 'forest.json'),
        CAMBIUM_RUN: run,
      },
    },
  )
  let text = ''
  child.stdout.on('data', (d) => {
    text += d
  })
  child.stderr.on('data', (d) => {
    text += d
  })
  return new Promise((res) => child.on('close', (code) => res({ code, text })))
}

/** @param {Record<string, string>} scripts name → shell */
function tools(scripts) {
  const bin = mkdtempSync(join(tmpdir(), 'cambium-bin-'))
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return bin
}

test('claims are atomic across processes: of six at once, the limit of two is granted', async () => {
  const w = await world({ devices: { perHost: 2 }, issues: 6 })
  const bin = tools({ ps: 'exit 0', xcrun: `echo '{"devices":{}}'` })
  const all = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((n) =>
      cambium({ home: w.home, bin, run: w.runOf(n) }, ['claim', '--prefix', `w${n}-abcd`, '--wait', '0']),
    ),
  )
  assert.deepEqual(all.map((r) => r.code).sort(), [0, 0, 75, 75, 75, 75], all.map((r) => r.text).join('\n'))
  assert.equal(w.claims().filter((c) => c.endsWith('held')).length, 2)
})

test('the real tools: a booted simulator and an emulator are seen; without xcrun and adb a claim still works', async () => {
  const w = await world({ devices: { perHost: 3 }, issues: 1 })
  const json = JSON.stringify({
    devices: {
      r: [
        { udid: A, name: 'iPhone', state: 'Booted' },
        { udid: B, name: 'x', state: 'Shutdown' },
      ],
    },
  })
  const ps =
    'case "$*" in *comm=*) echo "  99999999 /sdk/emulator/qemu/x/qemu-system-aarch64";; *) echo "/sdk/qemu-system-aarch64 -avd Pixel_9 -no-window";; esac'
  const adb =
    'case "$1" in devices) printf "List of devices attached\\nemulator-5554\\tdevice\\n";; *) printf "Pixel_9\\r\\nOK\\r\\n";; esac'
  const at = { home: w.home, run: w.runOf(1) }
  const full = tools({ ps, adb, xcrun: `echo '${json}'` })
  assert.match((await cambium({ ...at, bin: full }, ['list'])).text, /slots in use: 2 of 3 on this host, 0 by your job/)
  assert.match(
    (await cambium({ ...at, bin: full }, ['claim', 'emulator-5554'])).text,
    /Pixel_9 \(emulator-5554\) is already booted/,
  )
  const bare = tools({ ps })
  assert.match((await cambium({ ...at, bin: bare }, ['list'])).text, /slots in use: 1 of 3/)
  assert.equal((await cambium({ ...at, bin: bare }, ['claim', '--prefix', 'w1-abcd'])).code, 0)
  const broken = tools({ ps: 'exit 0', xcrun: 'echo "CoreSimulator is not responding" >&2; exit 1' })
  const no = await cambium({ ...at, bin: broken }, ['claim', '--prefix', 'w1-efgh', '--wait', '0'])
  assert.equal(no.code, EXIT_NO_SLOT)
  assert.match(no.text, /could not see which devices are booted: xcrun simctl: CoreSimulator is not responding/)
})

test('parsers: simctl states, and an emulator told from another qemu', () => {
  const states = ['Booted', 'Booting', 'Shutdown', 'Shutting Down']
  const json = JSON.stringify({ devices: { r: states.map((state) => ({ udid: state, name: 'n', state })) } })
  assert.deepEqual(
    parseSimctl(json).map((d) => d.booted),
    [true, true, false, false],
  )
  assert.deepEqual(parseEmulator('/a b/qemu-system-aarch64 -avd Pixel_9 -port 5560'), {
    name: 'Pixel_9',
    serial: 'emulator-5560',
  })
  assert.deepEqual(parseEmulator('qemu-system-x86_64 @Nexus -no-window'), { name: 'Nexus', serial: null })
  assert.equal(parseEmulator('qemu-system-x86_64 -hda linux.img'), null)
})

test('an emulator is shut down by its process, SIGTERM first', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { stdio: 'ignore' })
  const signal = new Promise((res) => child.on('exit', (_, s) => res(s)))
  const pid = Number(child.pid)
  await realDevices.shutdown({ platform: 'android', id: `pid-${pid}`, name: 'x', booted: true, run: null, pid })
  assert.equal(await signal, 'SIGTERM')
  assert.equal(alive(pid), false)
})
