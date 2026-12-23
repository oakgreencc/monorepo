// @ts-check
/**
 * An advisory (GHSA/CVE) issue closes on the first tick that sees its `agent/<n>-…` PR merged into the integration
 * branch, even when the PR never said `Closes #n`. Any other issue needs the closing reference.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAdvisory } from '../src/graph-engine.mjs'
import { newMarker, renderMarker } from '../src/marker.mjs'
import { tick } from '../src/tick.mjs'
import { harness, SLUG, T0 } from './fakes.mjs'

const MIN = 60_000
const GHSA = 'Fix GHSA-7fh5-64p2-3v2j in postcss.'
const ASKED = ['q:human', 'why:approve', 'ask:approve']

/**
 * Advisory issue #50, asked of a person, and PR #500 from `agent/50-advisory-overrides` merged into `develop`
 * without a closing reference; #60 is blocked by #50 alone.
 * @param {{ issue?: object, pr?: object, state?: boolean }} [o] `state`: #50 has a cambium state comment
 */
function advisory({ issue = {}, pr = {}, state = true } = {}) {
  const h = harness({
    issues: [
      {
        number: 50,
        body: GHSA,
        labels: ASKED,
        comment: state
          ? { id: 7, body: renderMarker(newMarker({ graph: 'dispatch', node: 'to-human', status: 'waiting' })) }
          : null,
        ...issue,
      },
      { number: 60, labels: ['q:task'], blockedBy: [{ number: 50, state: 'OPEN', closedAt: null }] },
    ],
    prs: [
      {
        number: 500,
        branch: 'agent/50-advisory-overrides',
        base: 'develop',
        state: 'MERGED',
        autoMerge: false,
        body: 'Overrides the vulnerable versions.',
        ...pr,
      },
    ],
    config: {
      repos: [{ slug: SLUG, path: '/repo', baseBranch: 'develop' }],
      phases: { task: { cap: 1 }, dispatch: { cap: 0 } },
      reaper: { everyMinutes: 0 },
    },
  })
  const closes = () => h.gh.calls.filter((c) => c.op === 'close').map((c) => c.args)
  return { ...h, closes }
}

/** @param {ReturnType<typeof advisory>} h */
function assertClosedOut(h) {
  assert.equal(h.gh.issue(50).state, 'CLOSED')
  assert.deepEqual(h.gh.issue(50).labels, [], 'out of every queue, no ask:* left')
  assert.deepEqual(h.closes(), [[SLUG, 50, 'Merged in #500. Closed by cambium.']])
  assert.equal(h.gh.marker(50)?.node, 'close-out')
  assert.equal(h.gh.marker(50)?.pr, 500)
}

test('an advisory id, not the bare words, makes an advisory issue', () => {
  const is = (/** @type {string} */ title, body = '') => isAdvisory({ title, body })
  assert.ok(is('bump postcss (GHSA-7fh5-64p2-3v2j)'))
  assert.ok(is('x', 'see https://github.com/advisories/ghsa-7fh5-64p2-3v2j'))
  assert.ok(is('cve-2026-1234'))
  assert.ok(is('x', 'CVE-2026-1234567.'))
  for (const t of [
    'CVE issues close on merge',
    'a dependency advisory',
    'GHSA-7fh5-64p2',
    'CVE-2026-12',
    'CVE-26-1234',
  ])
    assert.ok(!is(t, t), t)
})

test('merged into the integration branch without Closes #n: closed from q:human in one tick, reaper off', async () => {
  const h = advisory()
  await tick(h.deps)
  assertClosedOut(h)
  await tick(h.deps)
  assert.equal(h.closes().length, 1, 'closed once')
})

test('the issue it blocked starts on the tick after the close', async () => {
  const h = advisory()
  await tick(h.deps)
  h.gh.issue(60).blockedBy[0].closedAt = new Date(T0).toISOString()
  h.clock.advance(MIN)
  await tick(h.deps)
  assert.deepEqual(
    h.spawner.started.map((s) => s.issue),
    [60],
  )
})

for (const labels of [ASKED, ['q:task'], ['q:intake'], []])
  test(`no state comment, labels [${labels}]: closed out all the same`, async () => {
    const h = advisory({ state: false, issue: { labels } })
    await tick(h.deps)
    assertClosedOut(h)
  })

test('a PR that does say Closes #n closes it out once', async () => {
  const h = advisory({ pr: { closes: [50] } })
  await tick(h.deps)
  assertClosedOut(h)
})

for (const [why, o] of /** @type {[string, Parameters<typeof advisory>[0]][]} */ ([
  ['it has no advisory id', { issue: { title: 'CVE advisory', body: 'an advisory' } }],
  ['the PR is still open', { pr: { state: 'OPEN' } }],
  ['the PR closed unmerged', { pr: { state: 'CLOSED' } }],
  ['the PR merged into another branch', { pr: { base: 'main' } }],
  ['the branch does not start with the issue number', { pr: { branch: 'agent/fix-50' } }],
  ['the branch is not an agent branch', { pr: { branch: 'fix/50-advisory' } }],
]))
  test(`stays open when ${why}`, async () => {
    const h = advisory(o)
    await tick(h.deps)
    assert.equal(h.gh.issue(50).state, 'OPEN')
    assert.deepEqual(h.gh.issue(50).labels, ASKED)
    assert.deepEqual(h.closes(), [])
  })
