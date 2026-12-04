// @ts-check
/**
 * The snapshot rules (snapshot.mjs), on raw GraphQL answers: which issues are read, agent-only PRs and `armed`,
 * the `unqueued` adoption candidates, red-base repairs, the release part, and pairing PRs with the issues they
 * close. The same rules run over the graft transport and the in-memory fake.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../src/config.mjs'
import { closedPullsOf, normalize, readPlan, snapshotGitHub, UNQUEUED } from '../src/snapshot.mjs'
import { renderMarker, newMarker } from '../src/marker.mjs'
import { baseCommit, fakeGitHub, SLUG } from './fakes.mjs'

const labels = (/** @type {string[]} */ names) => ({ nodes: names.map((name) => ({ name })) })

/** @param {number} number @param {string[]} [names] @param {Record<string, any>} [extra] */
const issue = (number, names = [], extra = {}) => ({
  number,
  title: `I${number}`,
  state: 'OPEN',
  createdAt: new Date(Date.UTC(2026, 10, 1) + number * 60_000).toISOString(),
  labels: labels(names),
  ...extra,
})

/** @param {number} number @param {string} branch @param {Record<string, any>} [extra] */
const pull = (number, branch, extra = {}) => ({ number, headRefName: branch, state: 'OPEN', ...extra })

test('issues: open ones in a queue are read; others, and closed ones, are not', () => {
  const snap = normalize({
    repository: {
      issues: {
        nodes: [
          issue(1, ['q:task']),
          issue(2, ['bug']),
          issue(3, ['q:human'], { state: 'CLOSED' }),
          issue(4, ['q:intake', 'running']),
        ],
      },
    },
  })
  assert.deepEqual([...snap.issues.keys()], [1, 4])
})

test('issues: a closed q:promote issue awaiting promotion is read; an open or unlabelled one there is not', () => {
  const snap = normalize({
    repository: {
      awaiting: {
        nodes: [issue(5, ['q:promote'], { state: 'CLOSED' }), issue(6, [], { state: 'CLOSED' }), issue(7, ['bug'])],
      },
    },
  })
  assert.deepEqual([...snap.issues.keys()], [5])
})

test('PRs: only agent/* ones are cambium’s; another open PR with auto-merge armed is `armed`, never in `prs`', () => {
  const snap = normalize({
    repository: {
      open: {
        nodes: [
          pull(10, 'agent/1-a'),
          pull(11, 'me/feature', { autoMergeRequest: { enabledAt: '2026-11-01T00:00:00Z' } }),
          pull(12, 'me/other'),
          pull(13, 'agent/2-b', { state: 'CLOSED' }),
        ],
      },
      merged: { nodes: [pull(14, 'agent/3-c', { state: 'MERGED' }), pull(15, 'me/x', { state: 'MERGED' })] },
    },
  })
  assert.deepEqual(
    snap.prs.map((p) => [p.number, p.state]),
    [
      [10, 'OPEN'],
      [14, 'MERGED'],
    ],
  )
  assert.deepEqual(
    snap.armed?.map((p) => [p.number, p.autoMergeAt]),
    [[11, '2026-11-01T00:00:00Z']],
  )
})

test('PRs: closes come from GitHub’s closing references and the body', () => {
  const snap = normalize({
    repository: {
      open: {
        nodes: [pull(10, 'agent/1-a', { body: 'Fixes #2', closingIssuesReferences: { nodes: [{ number: 1 }] } })],
      },
    },
  })
  assert.deepEqual(snap.prs[0].closes, [1, 2])
})

test('unqueued: open, in no queue, without a lease or an ignored label, not read already; oldest first, capped', () => {
  const nodes = [
    issue(30, ['bug']),
    issue(20, ['q:task']),
    issue(21, ['running']),
    issue(22, ['release-area']),
    issue(23, [], { state: 'CLOSED' }),
    issue(10, []),
  ]
  const snap = normalize(
    { unqueued: { nodes }, repository: { issues: { nodes: [issue(20, ['q:task'])] } } },
    { ignoreLabels: ['release-area'] },
  )
  assert.deepEqual(
    snap.unqueued?.map((i) => i.number),
    [10, 30],
  )
  const many = Array.from({ length: UNQUEUED + 5 }, (_, i) => issue(100 + i))
  assert.equal(normalize({ unqueued: { nodes: many }, repository: {} }).unqueued?.length, UNQUEUED)
  assert.equal(normalize({ repository: {} }).unqueued, undefined, 'not asked: absent')
})

test('red-base repairs: the open issues labelled red-base, only when the base was asked for', () => {
  const at = { branch: 'main', check: 'ci' }
  const repository = {
    baseRef: { target: { history: { nodes: [baseCommit('c1', ['COMPLETED', 'FAILURE'])] } } },
    repairs: {
      nodes: [issue(40, ['red-base']), issue(41, ['red-base'], { state: 'CLOSED' }), issue(42, ['q:task'])],
    },
  }
  assert.deepEqual(normalize({ repository }, { health: at }).base?.repairs, [40])
  assert.equal(normalize({ repository }, { health: at }).base?.state, 'red')
  assert.equal(normalize({ repository }).base, undefined)
})

test('release: open from → to PRs and q:promote-labelled ones; merged PRs into `from` among the commits ahead', () => {
  const snap = normalize(
    {
      repository: {
        promoteRef: {
          nodes: [
            pull(50, 'develop', { baseRefName: 'main' }),
            pull(51, 'develop', { baseRefName: 'main', state: 'CLOSED' }),
            pull(52, 'feature', { baseRefName: 'main' }),
          ],
        },
        promoteLabelled: { nodes: [pull(53, 'release/x', { baseRefName: 'main', labels: labels(['q:promote']) })] },
        toRef: {
          compare: {
            aheadBy: 2,
            commits: {
              nodes: [
                {
                  associatedPullRequests: {
                    nodes: [{ number: 7, title: 'a', baseRefName: 'develop', state: 'MERGED' }],
                  },
                },
                {
                  associatedPullRequests: { nodes: [{ number: 8, title: 'b', baseRefName: 'other', state: 'MERGED' }] },
                },
              ],
            },
          },
        },
      },
    },
    { release: { from: 'develop', to: 'main' } },
  )
  assert.deepEqual(
    snap.release?.prs.map((p) => p.number),
    [50, 53],
  )
  assert.deepEqual(snap.release?.merged, [{ number: 7, title: 'a' }])
  assert.equal(snap.release?.aheadBy, 2)
})

test('closed PRs: the agent/* ones closed without merging', () => {
  const closed = closedPullsOf([
    pull(60, 'agent/1-a', { state: 'CLOSED' }),
    pull(61, 'me/x', { state: 'CLOSED' }),
    pull(62, 'agent/2-b', { state: 'MERGED' }),
  ])
  assert.deepEqual(
    closed.map((p) => p.number),
    [60],
  )
})

test('readPlan: release only when from ≠ to, health from requiredCheck, adoption from intake', () => {
  const config = resolveConfig({
    intake: { ignoreLabels: ['x'] },
    repos: [
      { slug: 'o/a', path: '/a', baseBranch: 'develop', release: { from: 'develop', to: 'main' } },
      { slug: 'o/b', path: '/b', requiredCheck: null },
    ],
  })
  assert.deepEqual(readPlan(config, 'o/a'), {
    release: { from: 'develop', to: 'main' },
    health: { branch: 'develop', check: 'ci' },
    adopt: true,
    ignoreLabels: ['x'],
    botLogin: null,
  })
  assert.deepEqual([readPlan(config, 'o/b').release, readPlan(config, 'o/b').health], [null, null])
})

test('pairing: an issue in no queue that a PR closes (or its branch names) is read in a second read', async () => {
  const gh = fakeGitHub({
    issues: [{ number: 1, labels: ['q:task'] }, { number: 2 }, { number: 3 }, { number: 4 }],
    prs: [
      { number: 20, closes: [2], branch: 'agent/2-x' },
      { number: 30, closes: [], branch: 'agent/3-y' },
      { number: 40, closes: [99], branch: 'agent/99-z', state: 'MERGED' },
    ],
  })
  const snap = await gh.github.read(SLUG)
  assert.deepEqual([...snap.issues.keys()].sort(), [1, 2, 3])
  assert.deepEqual(
    gh.calls.filter((c) => c.op === 'readIssues').map((c) => c.args[1]),
    [[2, 3, 99]],
  )
  assert.deepEqual(
    snap.prs.map((p) => [p.number, p.closes]),
    [
      [20, [2]],
      [30, []],
      [40, []],
    ],
    'a number that is no issue here is dropped',
  )
})

test('the state comment: the first marker comment, from the bot login when one is set', async () => {
  const body = renderMarker(newMarker({ phase: 'task' }))
  const raw = {
    issueData: async () => ({
      repository: {
        i1: {
          __typename: 'Issue',
          ...issue(1),
          comments: {
            nodes: [
              { databaseId: 5, body, author: { login: 'someone' } },
              { databaseId: 6, body, author: { login: 'bot[bot]' } },
            ],
          },
        },
      },
    }),
  }
  const read = (/** @type {string | null} */ botLogin) =>
    snapshotGitHub(
      /** @type {any} */ (raw),
      resolveConfig({ graft: { botLogin }, repos: [{ slug: SLUG, path: '/r' }] }),
    ).readIssues(SLUG, [1])
  assert.equal((await read(null)).get(1)?.stateComment?.id, 5)
  assert.equal((await read('bot[bot]')).get(1)?.stateComment?.id, 6)
})
