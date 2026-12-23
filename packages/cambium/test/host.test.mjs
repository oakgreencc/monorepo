// @ts-check
/** Worker starts against the host's room: the limits, the starts per tick, and failures the host caused. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../src/config.mjs'
import {
  holdsOf,
  hostFailure,
  parseMeminfo,
  parseSwapusage,
  readHost,
  WORKER_SIGKILLED_LINE,
  workerHostFailure,
} from '../src/host.mjs'
import { rescuesOf } from '../src/phases/rescue.mjs'
import { tick } from '../src/tick.mjs'
import { harness, SLUG, T0 } from './fakes.mjs'

const MIN = 60_000
const ENOSPC = 'ENOSPC: no space left on device, write'

const queued = (/** @type {number} */ n, label = 'q:task', from = 1) =>
  Array.from({ length: n }, (_, i) => ({ number: from + i, labels: [label] }))

/** Caps high enough that only the host and `starts.perTick` limit anything. */
const HIGH = { phases: { task: { cap: 20 }, dispatch: { cap: 20 }, rescue: { cap: 20 } } }

/** A stream-json log ending in these tool results. @param {{ text: string, error?: boolean }[]} results */
const toolLog = (results) =>
  results
    .map(({ text, error = false }) =>
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', is_error: error, content: text }] },
      }),
    )
    .join('\n')

/** End issue `n`'s worker with this stderr tail and stdout log. @param {ReturnType<typeof harness>} h @param {number} n @param {{ stderr?: string, log?: string }} o */
function end(h, n, { stderr = '', log = '' }) {
  const w = h.deps.store.worker(SLUG, n)
  assert.ok(w, `a worker is tracked for #${n}`)
  h.spawner.stderrTail = stderr
  h.spawner.logs.set(w.stdout, log)
  h.procs.live.delete(w.pid)
}

test('free disk below the limit starts no worker and says why; above it, a later tick starts them', async () => {
  const h = harness({ issues: [...queued(1), ...queued(1, 'q:intake', 2)], config: HIGH })
  h.host.freeDiskGb = 0.12
  const held = await tick(h.deps)
  assert.equal(h.spawner.started.length, 0, 'neither the task nor the triage')
  assert.deepEqual(h.gh.issue(1).labels, ['q:task'], 'not claimed')
  const message = 'free disk 0.12 GB is below the limit of 10 GB (starts.minFreeDiskGb)'
  assert.deepEqual(held.starts, {
    perTick: 2,
    held: [{ limit: 'minFreeDiskGb', value: 0.12, threshold: 10, message }],
    host: h.host,
  })
  h.host.freeDiskGb = 0.13
  await tick(h.deps)
  assert.equal(h.events.filter((e) => /starting no workers/.test(e.msg)).length, 1, 'logged once while it holds')

  h.host.freeDiskGb = 50
  const free = await tick(h.deps)
  assert.deepEqual(h.spawner.started.map((s) => s.phase).sort(), ['dispatch', 'task'])
  assert.deepEqual(free.starts.held, [])
  assert.ok(h.events.some((e) => /within its limits again/.test(e.msg)))
})

for (const [name, reading, limit] of /** @type {const} */ ([
  ['free memory', { freeMemoryPercent: 4 }, 'minFreeMemoryPercent'],
  ['swap', { swapPercent: 90 }, 'maxSwapPercent'],
  ['load', { loadPerCpu: 58 }, 'maxLoadPerCpu'],
]))
  test(`${name} over its limit starts no worker on its own; a running one is left alone`, async () => {
    const h = harness({ issues: queued(1), config: HIGH })
    await tick(h.deps)
    assert.equal(h.spawner.started.length, 1)
    Object.assign(h.host, reading)
    const more = harness({ issues: queued(1), config: HIGH })
    Object.assign(more.host, reading)
    const s = await tick(more.deps)
    assert.equal(more.spawner.started.length, 0)
    assert.deepEqual(
      s.starts.held.map((x) => x.limit),
      [limit],
    )
    await tick(h.deps)
    assert.equal(h.deps.store.workers().length, 1)
    assert.deepEqual([...h.procs.killed, ...h.procs.terminated], [])
  })

test('rescue and decide workers wait for the host too', async () => {
  const h = harness({
    issues: [
      { number: 1, labels: ['q:task', 'q:human'] },
      { number: 2, labels: ['q:human', 'why:triage', 'ask:decide', 'ask:session'] },
    ],
    config: {
      phases: { task: { cap: 0 }, rescue: { cap: 1 } },
      decide: { channel: 'github', answerers: { github: ['ana'] } },
    },
  })
  h.host.freeDiskGb = 1
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 0)
  h.host.freeDiskGb = 50
  h.clock.advance(61 * MIN)
  await tick(h.deps)
  assert.deepEqual(h.spawner.started.map((s) => s.phase).sort(), ['decide', 'rescue'])
})

test('an issue waiting for the host is not stuck: no rescue once there is room', async () => {
  const createdAt = new Date(T0 - 48 * 60 * MIN).toISOString()
  const h = harness({ issues: queued(6).map((i) => ({ ...i, createdAt })), config: HIGH })
  await tick(h.deps)
  assert.deepEqual(
    h.spawner.started.map((s) => s.phase),
    ['task', 'task'],
  )
  assert.ok(!h.events.some((e) => /stuck/.test(e.msg)))
})

test('starts.perTick bounds the starts of one tick across phases; the rest start on later ticks', async () => {
  const h = harness({
    issues: [...queued(4), ...queued(3, 'q:intake', 11)],
    config: { ...HIGH, starts: { perTick: 3 } },
  })
  await tick(h.deps)
  assert.deepEqual(
    h.spawner.started.map((s) => s.phase),
    ['task', 'task', 'task'],
  )
  await tick(h.deps)
  assert.deepEqual(
    h.spawner.started.slice(3).map((s) => s.phase),
    ['task', 'dispatch', 'dispatch'],
  )
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 7)
})

test('a task worker that fails on ENOSPC is requeued at the same attempt, even its last', async () => {
  const h = harness({ issues: queued(1), config: { phases: { task: { maxAttempts: 1 } } } })
  await tick(h.deps)
  end(h, 1, { log: toolLog([{ text: 'ok' }, { text: ENOSPC, error: true }]) })
  h.host.freeDiskGb = 0.1
  await tick(h.deps)
  const m = h.gh.marker(1)
  assert.deepEqual(h.gh.issue(1).labels, ['q:task'])
  assert.equal(m?.attempt, 1)
  assert.equal(m?.history.at(-1)?.outcome, 'host-failure')
  assert.match(String(m?.lastFailure), /out of disk or memory; not charged\. .*ENOSPC/)

  h.host.freeDiskGb = 50
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 2, 'started again once there is room')
  end(h, 1, { stderr: 'TypeError: x is not a function' })
  await tick(h.deps)
  assert.deepEqual(h.gh.issue(1).labels.sort(), ['q:human', 'why:budget'], 'an ordinary failure is charged')
})

test('a task or triage that cannot start on a full disk is not charged', async () => {
  const h = harness({ issues: [...queued(1), ...queued(1, 'q:intake', 2)], config: HIGH })
  h.spawner.fail = new Error('git worktree exited 128: fatal: could not create file: No space left on device')
  await tick(h.deps)
  for (const n of [1, 2]) {
    assert.equal(h.gh.marker(n)?.attempt, 1)
    assert.equal(h.gh.marker(n)?.history.at(-1)?.outcome, 'host-failure')
  }
})

test('a triage worker out of memory is retried at the same attempt; one with no verdict is charged', async () => {
  const h = harness({
    issues: queued(1, 'q:intake'),
    config: { phases: { task: { cap: 0 }, dispatch: { cap: 1, maxAttempts: 1 } } },
  })
  await tick(h.deps)
  end(h, 1, { stderr: WORKER_SIGKILLED_LINE })
  await tick(h.deps)
  assert.equal(h.gh.marker(1)?.attempt, 1)
  assert.equal(h.gh.marker(1)?.history.at(-1)?.outcome, 'host-failure')
  if (!h.deps.store.worker(SLUG, 1)) await tick(h.deps)
  end(h, 1, {})
  await tick(h.deps)
  assert.ok(h.gh.issue(1).labels.includes('q:human'))
})

test('a rescue the host failed is not counted, and the next sweep retries it', async () => {
  const h = harness({
    issues: [{ number: 1, labels: ['q:task', 'q:human'] }],
    config: { phases: { task: { cap: 0 }, rescue: { cap: 1 } } },
  })
  await tick(h.deps)
  assert.equal(rescuesOf(h.deps.store, SLUG, 1, h.clock.now()).length, 1)
  end(h, 1, { stderr: ENOSPC })
  await tick(h.deps)
  assert.equal(rescuesOf(h.deps.store, SLUG, 1, h.clock.now()).length, 0)
  assert.equal(h.deps.store.worker(SLUG, 1), null)
  assert.ok(!h.gh.issue(1).labels.includes('why:rescue'))
  h.clock.advance(61 * MIN)
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 2)
})

test('a decide step the host failed keeps its attempt', async () => {
  const h = harness({
    issues: [{ number: 1, labels: ['q:human', 'why:triage', 'ask:decide', 'ask:session'] }],
    config: { decide: { channel: 'github', answerers: { github: ['ana'] } } },
  })
  await tick(h.deps)
  end(h, 1, { stderr: ENOSPC })
  await tick(h.deps)
  await tick(h.deps)
  assert.deepEqual(
    h.spawner.started.map((s) => s.attempt),
    [1, 1],
  )
})

test('a reading that cannot be taken is logged once and holds nothing; nor does a reader that throws', async () => {
  const h = harness({ issues: queued(1), config: HIGH })
  Object.assign(h.host, { freeDiskGb: null, errors: ['free disk: EIO'] })
  const s = await tick(h.deps)
  assert.equal(h.spawner.started.length, 1)
  assert.ok(s.steps.every((x) => x.ok))
  await tick(h.deps)
  assert.equal(h.events.filter((e) => /host reading failed.*free disk: EIO/.test(e.msg)).length, 1)

  const t = harness({ issues: queued(1), config: HIGH })
  t.deps.host = async () => Promise.reject(new Error('boom'))
  const beat = await tick(t.deps)
  assert.equal(t.spawner.started.length, 1)
  assert.equal(beat.starts.host, null)
  assert.ok(t.events.some((e) => /host reading failed.*boom/.test(e.msg)))
})

test('readHost: real readings here; an unknown platform loses only its memory readings', async () => {
  const r = await readHost([`${tmpdir()}/not/created/yet`])
  assert.ok(Number(r.freeDiskGb) >= 0 && r.freeDiskGb !== null)
  assert.ok(r.loadPerCpu !== null)
  if (process.platform === 'darwin' || process.platform === 'linux') assert.deepEqual(r.errors, [])
  const other = await readHost([tmpdir()], 'plan9')
  assert.equal(other.freeMemoryPercent, null)
  assert.ok(other.freeDiskGb !== null)
  assert.equal(other.errors.length, 2)
})

test('memory parsers: /proc/meminfo and vm.swapusage', () => {
  const m = parseMeminfo(
    'MemTotal:       1000 kB\nMemFree: 10 kB\nMemAvailable:    250 kB\nSwapTotal:       400 kB\nSwapFree:        300 kB\n',
  )
  assert.equal(m.freeMemoryPercent(), 25)
  assert.equal(m.swapPercent(), 10)
  assert.throws(() => parseMeminfo('nothing'), /MemTotal/)
  assert.equal(parseSwapusage('total = 3072.00M  used = 1.50G  free = 1M  (encrypted)'), 1.5 * 1024 ** 3)
  assert.throws(() => parseSwapusage('?'), /used swap/)
})

test('config: starts — defaults, one key over them, and what is refused', () => {
  const base = { repos: [], paths: { home: '/tmp/x' } }
  const defaults = { perTick: 2, minFreeDiskGb: 10, minFreeMemoryPercent: 10, maxSwapPercent: 50, maxLoadPerCpu: 2 }
  assert.deepEqual(resolveConfig(base).starts, defaults)
  assert.deepEqual(resolveConfig({ ...base, starts: { minFreeDiskGb: 40 } }).starts, { ...defaults, minFreeDiskGb: 40 })
  for (const perTick of [0, 1.5, '2'])
    assert.throws(() => resolveConfig({ ...base, starts: { perTick } }), /starts\.perTick must be a whole number/)
  for (const k of ['minFreeDiskGb', 'minFreeMemoryPercent', 'maxSwapPercent', 'maxLoadPerCpu'])
    for (const v of [-1, '10', null])
      assert.throws(() => resolveConfig({ ...base, starts: { [k]: v } }), new RegExp(`starts\\.${k} must be a number`))
  assert.throws(() => resolveConfig({ ...base, starts: { minFreeMemoryPercent: 100 } }), /below 100/)
})

test('holdsOf: at a limit is within it; 0 turns a limit off', () => {
  const r = { freeDiskGb: 0, freeMemoryPercent: 0, swapPercent: 500, loadPerCpu: 99, errors: [] }
  const off = { perTick: 1, minFreeDiskGb: 0, minFreeMemoryPercent: 0, maxSwapPercent: 0, maxLoadPerCpu: 0 }
  assert.deepEqual(holdsOf(r, off), [])
  const at = { freeDiskGb: 10, freeMemoryPercent: 10, swapPercent: 50, loadPerCpu: 2, errors: [] }
  assert.deepEqual(holdsOf(at, resolveConfig({ paths: { home: '/tmp/x' } }).starts), [])
})

test('hostFailure: a full disk or the system out of memory, not a process over its own heap', () => {
  for (const s of [
    ENOSPC,
    'cp: /x: No space left on device',
    'spawn ENOMEM',
    'fatal: Out of memory, malloc failed',
    'fork: Cannot allocate memory',
    WORKER_SIGKILLED_LINE,
    'cambium: prepare failed: install `pnpm i` exited 137',
  ])
    assert.equal(hostFailure(`before\n${s}\nafter`), s)
  for (const s of ['', 'FATAL ERROR: JavaScript heap out of memory', 'exited 1', 'Exit code 137'])
    assert.equal(hostFailure(s), null, s)
})

test('workerHostFailure: only the errors a run ended on count, not what it read, and never a killed worker', () => {
  const h = harness()
  const w = /** @type {any} */ ({ stdout: 'log', stderr: 'err', killedReason: null })
  h.spawner.stderrTail = ''
  const of = (/** @type {string} */ log, over = {}) => {
    h.spawner.logs.set('log', log)
    return workerHostFailure(h.spawner, { ...w, ...over })
  }
  const failed = toolLog([{ text: ENOSPC, error: true }])
  assert.equal(of(failed), ENOSPC)
  assert.equal(of(failed, { killedReason: 'over the cap' }), null)
  assert.equal(of(toolLog([{ text: `source code: ${ENOSPC}` }])), null, 'a file that mentions it')
  assert.equal(of(`${failed}\n${toolLog([{ text: 'a' }, { text: 'b' }, { text: 'c' }])}`), null, 'it recovered')
  assert.equal(of(JSON.stringify({ type: 'result', is_error: true, result: ENOSPC })), ENOSPC)
  assert.equal(of(JSON.stringify({ type: 'result', is_error: false, result: `fixed ${ENOSPC}` })), null)
})

test('prepare says when something SIGKILLed the worker', () => {
  const prepare = fileURLToPath(new URL('../src/prepare.mjs', import.meta.url))
  const spec = { worktree: tmpdir(), source: tmpdir(), install: null, hydrate: { dirs: [], files: [] }, prepare: [] }
  const r = spawnSync(process.execPath, [prepare, '--', 'sh', '-c', 'kill -9 $$'], {
    encoding: 'utf8',
    env: { ...process.env, CAMBIUM_PREPARE: JSON.stringify(spec) },
  })
  assert.equal(r.status, 128)
  assert.ok(r.stderr.includes(WORKER_SIGKILLED_LINE))
})
