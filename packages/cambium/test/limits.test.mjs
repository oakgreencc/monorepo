// @ts-check
/** The host limits suggested for a machine, and what its booted devices are counted as. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { costOf, DEVICE_GB, parseTop, readMachine, suggestLimits } from '../src/limits.mjs'

/** @typedef {import('../src/limits.mjs').Machine} Machine */

/** @param {Partial<Machine>} m @param {any} [section] */
function limitsOf(m, section) {
  const machine = {
    memoryGb: 32,
    cpus: 12,
    freeDiskGb: 200,
    freeMemoryPercent: 70,
    swapGb: 0,
    simulatorTools: true,
    booted: [],
    ...m,
  }
  const r = suggestLimits(machine, section)
  const by = Object.fromEntries(r.limits.map((l) => [l.name, l]))
  const suggested = ['devices.perHost', 'devices.perJob', 'devices.minFreeDiskGb', 'phases.task.cap']
  return { ...r, by, numbers: suggested.map((n) => by[n]?.suggested) }
}

/** @param {(number | null)[]} costs @returns {import('../src/limits.mjs').BootedDevice[]} */
const sims = (...costs) => costs.map((costGb, i) => ({ platform: 'ios', id: `S${i}`, name: `sim ${i}`, costGb }))

for (const [what, m, numbers] of /** @type {[string, Partial<Machine>, number[]][]} */ ([
  ['8 GB, 8 CPUs', { memoryGb: 8, cpus: 8 }, [1, 1, 5, 1]],
  ['16 GB, 8 CPUs', { memoryGb: 16, cpus: 8 }, [1, 1, 5, 1]],
  ['32 GB, 12 CPUs', {}, [2, 1, 5, 2]],
  ['64 GB, 16 CPUs', { memoryGb: 64, cpus: 16 }, [4, 2, 5, 4]],
  ['128 GB, 24 CPUs', { memoryGb: 128, cpus: 24 }, [6, 3, 5, 6]],
  ['128 GB, 8 CPUs', { memoryGb: 128, cpus: 8 }, [2, 1, 5, 2]],
]))
  test(`the suggestion for ${what}`, () => {
    const r = limitsOf(m)
    assert.deepEqual(r.numbers, numbers)
    assert.ok(Number(r.by['devices.minFreeDiskGb'].suggested) < Number(r.by['starts.minFreeDiskGb'].effective))
  })

test('the 32 GB host of #282, idle and with simulators booted: 2, and why', () => {
  const idle = limitsOf({})
  assert.match(
    idle.reason,
    /32 GB of memory .*rest of the machine is allowed 8 GB.*about 6 GB \(an estimate; none is booted/,
  )
  const busy = limitsOf({ booted: sims(6.4, 6.8, 6.9), swapGb: 11 })
  assert.deepEqual(busy.numbers, [2, 1, 5, 2])
  assert.match(busy.reason, /a simulator 6.7 GB \(measured, 3 booted\)/)
})

test('a device that measures cheap counts as the estimate; one that measures dear, as measured', () => {
  assert.deepEqual(limitsOf({ booted: sims(2) }).deviceCost, { gb: DEVICE_GB, measured: 2, estimated: true })
  assert.deepEqual(limitsOf({ booted: sims(null) }).deviceCost, { gb: DEVICE_GB, measured: null, estimated: true })
  assert.equal(limitsOf({ booted: sims(12) }).by['devices.perHost'].suggested, 1)
})

test('swap in use with nothing booted leaves less room', () => {
  assert.equal(limitsOf({ swapGb: 6 }).by['devices.perHost'].suggested, 1)
})

test('missing readings: the lowest numbers, and a set value is not judged', () => {
  const none = { memoryGb: null, cpus: null, freeDiskGb: null, freeMemoryPercent: null, swapGb: null, booted: null }
  const r = limitsOf(none, { devices: { perHost: 9 } })
  assert.deepEqual(r.numbers, [1, 1, 5, 1])
  assert.equal(r.by['devices.perHost'].state, 'ok')
  assert.match(r.reason, /^could not read memory, CPU count, swap/)
  for (const key of /** @type {const} */ (['memoryGb', 'cpus', 'swapGb', 'booted', 'freeDiskGb', 'freeMemoryPercent']))
    assert.ok(
      limitsOf({ [key]: null }).limits.every((l) => Number.isFinite(l.suggested)),
      key,
    )
})

test('no simulator tools: no device limits, and the jobs get that memory', () => {
  const r = limitsOf({ simulatorTools: false })
  assert.deepEqual(r.numbers, [undefined, undefined, undefined, 3])
  assert.equal(r.deviceCost, null)
  assert.doesNotMatch(r.reason, /simulator/)
})

test('set limits: well, below, and too high', () => {
  const state = (/** @type {any} */ section) =>
    Object.values(limitsOf({}, section).by)
      .filter((l) => l.state !== 'ok')
      .map((l) => `${l.name} ${l.state}`)
  const devices = { perHost: 2, perJob: 1, minFreeDiskGb: 5 }
  const phases = { task: { cap: 2 } }
  assert.deepEqual(state({ devices, phases }), [])
  assert.deepEqual(state({ devices: { ...devices, perHost: 1 }, phases: { task: { cap: 1 } } }), [])
  assert.deepEqual(state({ devices: { perHost: 3, perJob: 2, minFreeDiskGb: 10 }, phases: { task: { cap: 5 } } }), [
    'devices.perHost high',
    'devices.perJob high',
    'devices.minFreeDiskGb high',
    'phases.task.cap high',
  ])
})

test('the task cap leaves room for the devices', () => {
  const cap = (/** @type {number} */ perHost) =>
    limitsOf({ memoryGb: 48, cpus: 32 }, { devices: { perHost } }).by['phases.task.cap'].suggested
  assert.deepEqual([cap(1), cap(3)], [8, 5])
})

test('starts and gc, defaults included, against the machine', () => {
  const at = (/** @type {Partial<Machine>} */ m, /** @type {any} */ section = {}) => {
    const { by } = limitsOf(m, section)
    return (/** @type {string} */ name) => [by[name].state, by[name].suggested]
  }
  assert.deepEqual(at({ cpus: 4 })('starts.perTick'), ['high', 1])
  assert.deepEqual(at({ memoryGb: 8 })('starts.minFreeMemoryPercent'), ['low', 25])
  assert.deepEqual(at({}, { starts: { minFreeMemoryPercent: 90 } })('starts.minFreeMemoryPercent'), ['high', 10])
  assert.deepEqual(at({}, { starts: { maxLoadPerCpu: 9 } })('starts.maxLoadPerCpu'), ['high', 2])
  const large = at({ memoryGb: 128, cpus: 24, freeDiskGb: 60 })
  assert.deepEqual(large('starts.minFreeDiskGb'), ['low', 24])
  assert.deepEqual(large('gc.minFreeDiskGb'), ['low', 48])
  assert.deepEqual(large('starts.maxSwapPercent'), ['high', 28])
  assert.equal(at({ freeDiskGb: 8 })('starts.minFreeDiskGb')[0], 'disk')
  assert.equal(at({ freeDiskGb: 15 })('gc.minFreeDiskGb')[0], 'disk')
  const off = { minFreeDiskGb: 0, minFreeMemoryPercent: 0, maxSwapPercent: 0, maxLoadPerCpu: 0 }
  const { limits } = limitsOf({ freeDiskGb: 1, memoryGb: 8 }, { starts: off, gc: { minFreeDiskGb: 0 } })
  assert.ok(limits.filter((l) => /^(starts|gc)/.test(l.name)).every((l) => l.state === 'ok'))
})

test('a device costs its share of the memory in use, not the sum of its footprints', () => {
  const weights = parseTop('PID    MEM    CMPRS\n10  8192M+ 0B\n11  9216M  9216M\n12* 100M  0B\n99  11G-  0B\n')
  assert.equal(weights.get(11), 3 * 2 ** 30)
  assert.equal(weights.size, 4)
  const id = 'AAAAAAAA-0000-4000-8000-000000000001'
  const table = `10 1 launchd_sim /x/Devices/${id}/data/var/run/launchd_bootstrap.plist\n11 10 app\n99 1 other\n`
  const device = { platform: /** @type {const} */ ('ios'), id, name: 'sim', booted: true, run: null }
  // 11 of 22.1 GB by weight, and 17 GB by footprint, of the 12 GB in use.
  assert.equal(costOf(device, table, weights, 12), 6)
  assert.equal(costOf({ ...device, id: 'gone' }, table, weights, 12), null)
  assert.equal(costOf({ ...device, platform: 'android', pid: 99 }, table, weights, 12), 6)
  assert.equal(costOf(device, table, new Map(), 12), null)
})

test('readMachine reads this machine', async () => {
  const m = await readMachine([process.cwd()])
  assert.ok(Number(m.memoryGb) > 0 && Number(m.cpus) > 0 && Number(m.freeDiskGb) > 0)
  assert.ok(suggestLimits(m).limits.length >= 7)
})
