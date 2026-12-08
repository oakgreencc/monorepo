// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { group } from './board.mjs'
import { columnOf, combine } from '../src/queues.mjs'
import { graphqlAnswer, T0 } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'

test('columnOf: running wins over q:task; unqueued is null', () => {
  assert.equal(columnOf(['q:task', 'running']), 'running')
  assert.equal(columnOf(['q:task']), 'task')
  assert.equal(columnOf(['q:human', 'why:reject']), 'human')
  assert.equal(columnOf(['bug']), null)
})

test('columnOf: a q:intake issue with wait:deferred or wait:blocked is waiting, not intake', () => {
  assert.equal(columnOf(['q:intake']), 'intake')
  assert.equal(columnOf(['q:intake', 'wait:deferred']), 'waiting')
  assert.equal(columnOf(['q:intake', 'wait:blocked']), 'waiting')
  assert.equal(columnOf(['q:intake', 'wait:deferred', 'running']), 'running', 'a running triage is running')
  assert.equal(columnOf(['q:task', 'wait:blocked']), 'task', 'wait:* only parks intake')
})

test('combine: several repos into one set of columns, in order, the oldest read time reported', () => {
  const at = (/** @type {number} */ ms) => new Date(ms).toISOString()
  const v = combine([
    { slug: REPO, ok: true, error: null, fetchedAt: at(T0), ...group(graphqlAnswer(), REPO) },
    {
      slug: 'oakgreencc/other',
      ok: false,
      error: 'boom',
      fetchedAt: at(T0 - 30_000),
      ...group(graphqlAnswer(), 'oakgreencc/other'),
    },
  ])
  assert.deepEqual(
    v.columns.task.map((i) => i.repo),
    [REPO, 'oakgreencc/other'],
  )
  assert.equal(v.prs.length, 4)
  assert.deepEqual(
    v.stranded.map((i) => i.repo),
    [REPO, 'oakgreencc/other'],
  )
  assert.equal(v.fetchedAt, at(T0 - 30_000))
  assert.deepEqual(v.repos[1], { slug: 'oakgreencc/other', ok: false, error: 'boom', fetchedAt: at(T0 - 30_000) })
})
