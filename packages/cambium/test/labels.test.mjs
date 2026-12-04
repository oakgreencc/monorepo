// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { COLUMNS, columnOf } from '../src/labels.mjs'

test('columnOf: each label set lands in one column, or none', () => {
  const cases = /** @type {[string[], string | null][]} */ ([
    [['q:task', 'running'], 'running'],
    [['q:intake', 'running'], 'running'],
    [['q:intake', 'wait:deferred', 'running'], 'running'],
    [['q:intake', 'wait:deferred'], 'waiting'],
    [['q:intake', 'wait:blocked'], 'waiting'],
    [['q:human', 'why:reject'], 'human'],
    [['q:task'], 'task'],
    [['q:task', 'wait:blocked'], 'task'],
    [['q:promote'], 'promote'],
    [['q:intake'], 'intake'],
    [['bug', 'priority:high'], null],
    [[], null],
  ])
  for (const [labels, want] of cases) assert.equal(columnOf(labels), want, labels.join(', '))
  for (const [, want] of cases) if (want) assert.ok(COLUMNS.includes(/** @type {any} */ (want)))
})
