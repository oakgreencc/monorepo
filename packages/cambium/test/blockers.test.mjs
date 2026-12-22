// @ts-check
/**
 * An issue with an open GitHub "blocked by" link is held: no worker, no rework, nothing charged, shown as blocked. When
 * the last blocker closes it resumes by itself, with a red PR behind its base updated and judged first (#263).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runIssue } from '../src/graph-engine.mjs'
import { newMarker, renderMarker } from '../src/marker.mjs'
import { findStuck } from '../src/phases/rescue.mjs'
import { boardOf } from '../src/queue-view.mjs'
import { tick } from '../src/tick.mjs'
import { harness, SLUG, T0 } from './fakes.mjs'

const MIN = 60_000
const at = (/** @type {number} */ ms) => new Date(ms).toISOString()

/**
 * Issue #50, blocked by the open #7 (in no queue unless `blocker` says so).
 * @param {{ labels?: string[], marker?: object | null, pr?: object | null, link?: boolean, cap?: number, merge?: string }} [o]
 */
function blockedIssue({ labels = ['q:task'], marker = null, pr = null, link = true, cap = 1, merge = 'green' } = {}) {
  const h = harness({
    issues: [
      { number: 7, title: 'the fix' },
      { number: 50, labels, blockedBy: link ? [{ number: 7, state: 'OPEN', closedAt: null }] : [] },
    ],
    prs: pr ? [{ number: 500, closes: [50], autoMerge: false, checks: 'FAILURE', headSha: 'red1', ...pr }] : [],
    config: { repos: [{ slug: SLUG, path: '/repo', merge }], phases: { task: { cap } } },
  })
  if (marker)
    h.gh.issue(50).comment = {
      id: 7,
      body: renderMarker(newMarker({ graphVersion: 2, enteredAt: at(T0), branch: 'agent/issue-50', ...marker })),
    }
  const ops = (/** @type {string} */ op) => h.gh.calls.filter((c) => c.op === op).map((c) => c.args)
  return {
    ...h,
    ops,
    marker: () => /** @type {import('../src/marker.mjs').Marker} */ (h.gh.marker(50)),
    labels: () => [...h.gh.issue(50).labels].sort(),
    /** Link #50 to #7, as a worker does while it runs. */
    link: () => h.gh.issue(50).blockedBy.push({ number: 7, state: 'OPEN', closedAt: null }),
    /** #7 closes ten minutes on, and the next tick comes a minute later. */
    async unblock() {
      h.clock.advance(10 * MIN)
      h.gh.issue(7).state = 'CLOSED'
      h.gh.issue(50).blockedBy[0] = { number: 7, state: 'CLOSED', closedAt: at(h.clock.now()) }
      h.clock.advance(MIN)
      await tick(h.deps)
    },
    async ticks(/** @type {number} */ n) {
      for (let i = 0; i < n; i++) {
        h.clock.advance(MIN)
        await tick(h.deps)
      }
    },
  }
}

const SUBMITTED = { node: 'submit', status: 'done', pr: 500, submittedAt: at(T0) }
const PARKED = { node: 'to-human', attempt: 3 }
const SPENT = ['q:human', 'why:budget']

test('q:task with an open blocker starts no worker; it starts once every blocker is closed', async () => {
  const h = blockedIssue()
  h.gh.issue(50).blockedBy.push({ number: 8, state: 'OPEN', closedAt: null }) // in another repo
  await h.ticks(3)
  assert.equal(h.spawner.started.length, 0)
  assert.deepEqual(h.labels(), ['q:task'])
  await h.unblock()
  assert.equal(h.spawner.started.length, 0, '#8 is still open')
  h.gh.issue(50).blockedBy[1] = { number: 8, state: 'CLOSED', closedAt: at(h.clock.now()) }
  await h.ticks(1)
  assert.equal(h.spawner.started.length, 1)
  assert.equal(h.spawner.started[0].attempt, 1)
})

test('cambium run task: refused while the issue is blocked', async () => {
  const h = blockedIssue()
  const r = await runIssue(h.deps, { graph: 'task', slug: SLUG, number: 50, out: () => {} })
  assert.equal(r.ok, false)
  assert.match(String(r.error), /#50 is blocked by #7/)
  assert.equal(h.spawner.started.length, 0)
})

test('a worker that fails with a blocker linked during its run is not charged, even on its last attempt', async () => {
  const h = blockedIssue({ link: false, marker: { node: 'start-worker', attempt: 3 } })
  await tick(h.deps)
  assert.equal(h.spawner.started.length, 1)
  h.procs.live.clear()
  // The tick's own snapshot predates the link: only a read at judgement sees it.
  const read = h.gh.github.read
  h.gh.github.read = async (slug, o) => {
    const snap = await read(slug, o)
    h.gh.github.read = read
    h.link()
    return snap
  }
  await h.ticks(1)
  assert.deepEqual(h.labels(), ['q:task'])
  assert.equal(h.marker().attempt, 3)
  assert.equal(h.marker().history.at(-1)?.outcome, 'blocked')
  assert.match(String(h.marker().lastFailure), /^blocked by #7; not charged\./)
  await h.ticks(3)
  assert.equal(h.spawner.started.length, 1, 'held')
  await h.unblock()
  assert.equal(h.spawner.started.length, 2)
  assert.equal(h.spawner.started[1].attempt, 3)
})

test('the links cannot be read: the failure is judged later, not charged on a guess', async () => {
  const h = blockedIssue({ link: false, marker: { node: 'start-worker', attempt: 3 } })
  await tick(h.deps)
  h.procs.live.clear()
  const { readIssues } = h.gh.github
  h.gh.github.readIssues = async () => {
    throw new Error('502')
  }
  await h.ticks(1)
  assert.equal(h.marker().attempt, 3)
  assert.ok(!h.labels().includes('q:human'))
  h.gh.github.readIssues = readIssues
  h.link()
  await h.ticks(3)
  assert.deepEqual(h.labels(), ['q:task'])
  assert.equal(h.marker().attempt, 3)
})

test('red CI on a blocked issue’s PR: no rework, no charge, never q:human, however long it lasts', async () => {
  const h = blockedIssue({ labels: [], marker: { ...SUBMITTED, reworks: 3 }, pr: { behind: 2 } })
  await h.ticks(1)
  h.clock.advance(48 * 60 * MIN)
  await h.ticks(1)
  assert.deepEqual(h.labels(), [])
  assert.equal(h.marker().reworks, 3)
  assert.equal(h.marker().node, 'submit', 'nothing written')
  assert.deepEqual(h.ops('updatePull'), [])
  assert.equal(h.spawner.started.length, 0)
})

test('a blocker the snapshot does not show yet still stops a rework', async () => {
  const h = blockedIssue({ labels: [], marker: SUBMITTED, pr: {}, link: false })
  const read = h.gh.github.read
  h.gh.github.read = async (slug, o) => {
    const snap = await read(slug, o)
    h.link()
    return snap
  }
  await tick(h.deps)
  assert.deepEqual(h.labels(), [])
  assert.equal(h.marker().reworks, undefined)
})

test('unblocked with a red PR behind its base: updated first, no worker until the new head has a verdict', async () => {
  for (const verdict of ['SUCCESS', 'FAILURE']) {
    const h = blockedIssue({ labels: [], marker: SUBMITTED, pr: { behind: 2 } })
    await h.ticks(1)
    h.clock.advance(48 * 60 * MIN) // blocked for longer than mergeQueueMinutes
    // GitHub shows the replaced head, still red, for a tick after the update.
    const { updatePull } = h.gh.github
    h.gh.github.updatePull = async (slug, n) => {
      await updatePull(slug, n)
      Object.assign(h.gh.pr(500), { headSha: 'red1', checks: 'FAILURE' })
    }
    await h.unblock()
    assert.deepEqual(h.ops('updatePull'), [[SLUG, 500]])
    assert.equal(h.marker().node, 'update-branch')
    await h.ticks(1)
    Object.assign(h.gh.pr(500), { headSha: 'new1', checks: null })
    await h.ticks(1)
    h.gh.pr(500).checks = 'PENDING'
    await h.ticks(5)
    assert.equal(h.spawner.started.length, 0)
    assert.deepEqual(h.labels(), [])

    h.gh.pr(500).checks = /** @type {'SUCCESS' | 'FAILURE'} */ (verdict)
    h.gh.pr(500).behind = verdict === 'FAILURE' ? 1 : 0 // the base moved on: no second update for a red head
    await h.ticks(1)
    if (verdict === 'SUCCESS') {
      assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])
      h.gh.pr(500).autoMerge = true
      await h.ticks(1)
      assert.deepEqual(h.labels(), [], 'the blocked time is not a stall')
    } else {
      assert.equal(h.spawner.started.length, 1)
      assert.equal(h.marker().reworks, 1)
      assert.equal(h.ops('updatePull').length, 1)
    }
  }
})

test('unblocked with a red PR that is not behind its base: a normal rework', async () => {
  const h = blockedIssue({ labels: [], marker: SUBMITTED, pr: {} })
  await h.ticks(1)
  await h.unblock()
  assert.deepEqual(h.ops('updatePull'), [])
  assert.equal(h.marker().reworks, 1)
  assert.equal(h.spawner.started.length, 1)
})

test('the update is refused: a conflict goes to rework, GitHub being unwell is asked again', async () => {
  const h = blockedIssue({ labels: [], marker: SUBMITTED, pr: { behind: 1 } })
  await h.ticks(1)
  h.gh.faults.updateError = new Error('/repos/o/r/pulls/500/update-branch: 502 Bad Gateway')
  await h.unblock()
  assert.equal(h.spawner.started.length, 0)
  assert.equal(h.marker().node, 'submit')
  h.gh.faults.updateError = new Error('422 merge conflict between base and head')
  await h.ticks(1)
  assert.equal(h.spawner.started.length, 1)
  assert.match(String(h.marker().lastFailure), /could not update the branch from develop: 422/)
})

test('a rework still queued when its blocker closes: the PR is updated before a worker starts, the rework refunded', async () => {
  const h = blockedIssue({ marker: { node: 'start-worker', pr: 500, reworks: 2 }, pr: { behind: 1 } })
  await h.ticks(1)
  await h.unblock()
  assert.equal(h.spawner.started.length, 0)
  assert.deepEqual(h.labels(), [])
  assert.equal(h.marker().reworks, 1)
  await h.ticks(1)
  assert.deepEqual(h.ops('updatePull'), [[SLUG, 500]])
  assert.equal(h.spawner.started.length, 0)
})

test('why:budget spent while blocked, no PR: back to q:task on a fresh budget, once per unblocking', async () => {
  const h = blockedIssue({ labels: SPENT, marker: { ...PARKED, reworks: 3 } })
  await h.ticks(2)
  assert.deepEqual(h.labels(), SPENT)
  await h.unblock()
  assert.equal(h.spawner.started.length, 1)
  assert.equal(h.marker().attempt, 1)
  assert.equal(h.marker().reworks, 0)
  // It spends the fresh budget with nothing blocking it: that is a person's.
  for (let i = 0; i < 6; i++) {
    h.procs.live.clear()
    await h.ticks(1)
  }
  assert.deepEqual(h.labels(), SPENT)
  assert.equal(h.spawner.started.length, 3)
  await h.ticks(5)
  assert.deepEqual(h.labels(), SPENT)
  assert.equal(h.spawner.started.length, 3)
})

test('why:budget spent while blocked, red PR behind its base: updated first, reworks available again', async () => {
  const h = blockedIssue({
    labels: SPENT,
    marker: { ...PARKED, graph: 'pr', graphVersion: 1, pr: 500, reworks: 3, submittedAt: at(T0 - MIN) },
    pr: { behind: 4 },
  })
  await h.unblock()
  await h.ticks(1)
  assert.deepEqual(h.ops('updatePull'), [[SLUG, 500]])
  assert.deepEqual(h.labels(), [])
  assert.equal(h.spawner.started.length, 0)
  h.gh.pr(500).checks = 'FAILURE'
  await h.ticks(1)
  assert.equal(h.marker().reworks, 1)
  assert.equal(h.spawner.started.length, 1)
})

test('q:human for another reason, or never blocked: not resumed', async () => {
  /** @type {[string, string[], object][]} */
  const cases = [
    ['approval', ['q:human', 'why:approve'], {}],
    ['decision', ['ask:decide', 'q:human', 'why:triage'], { graph: 'dispatch' }],
    [
      'hand-off',
      SPENT,
      { history: [{ at: at(T0), attempt: 1, outcome: 'handed-off', reason: 'a secret', node: 'worker-running' }] },
    ],
  ]
  for (const [name, labels, marker] of cases) {
    const h = blockedIssue({ labels, marker: { ...PARKED, ...marker } })
    await h.unblock()
    await h.ticks(2)
    assert.deepEqual(h.labels(), labels, name)
    assert.equal(h.spawner.started.length, 0, name)
  }

  const never = blockedIssue({ labels: SPENT, marker: PARKED, link: false })
  await never.ticks(3)
  assert.deepEqual(never.labels(), SPENT)

  // Its blocker closed before it was parked: the budget went on the work itself.
  const before = blockedIssue({ labels: SPENT, marker: PARKED })
  before.gh.issue(7).state = 'CLOSED'
  before.gh.issue(50).blockedBy[0] = { number: 7, state: 'CLOSED', closedAt: at(T0 - MIN) }
  await before.ticks(3)
  assert.deepEqual(before.labels(), SPENT)
})

test('shown as blocked by its blockers, not in Human, Task or stranded; counted so in the heartbeat', async () => {
  /** @type {[string[], object | null, object | null][]} */
  const cases = [
    [['q:task'], null, null],
    [SPENT, PARKED, null],
    [[], SUBMITTED, {}],
  ]
  for (const [labels, marker, pr] of cases) {
    const h = blockedIssue({ labels, marker, pr })
    const s = await tick(h.deps)
    const { columns } = boardOf(SLUG, await h.gh.github.read(SLUG))
    assert.deepEqual(
      columns.waiting.map((i) => [i.number, i.wait?.kind, i.wait?.blockers.map((b) => b.number)]),
      [[50, 'blocked', [7]]],
    )
    assert.deepEqual([columns.human, columns.task], [[], []])
    assert.deepEqual([s.counts.blocked, s.counts.human, s.counts.task], [1, 0, 0])
    assert.deepEqual(s.repos[0].blocked, [{ number: 50, blockers: [7] }])

    await h.unblock()
    assert.equal(boardOf(SLUG, await h.gh.github.read(SLUG)).columns.waiting.length, 0)
  }
})

test('the rescue graph leaves a blocked issue alone, queued or with a red PR', async () => {
  for (const labels of [['q:task'], []]) {
    const h = blockedIssue({ labels, marker: SUBMITTED, pr: {} })
    const o = {
      slug: SLUG,
      now: T0 + 100 * 60 * MIN,
      host: 'mac',
      running: true,
      staleHours: 1,
      graceMinutes: 1,
      free: { task: 1, dispatch: 1 },
      busy: () => false,
    }
    assert.deepEqual(findStuck(await h.gh.github.read(SLUG), o), [])
    h.gh.issue(50).blockedBy = []
    assert.equal(findStuck(await h.gh.github.read(SLUG), o).length, 1)
  }
})
