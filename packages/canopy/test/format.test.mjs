// @ts-check
/** How the page writes times, counts and money. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, due, dur, homeless, pct, plural, preview, until, usd } from '../src/format.mjs'
import { iso, T0 } from './fixtures.mjs'

test('dur rounds to the unit that reads best', () => {
  assert.equal(dur(null), '–')
  assert.equal(dur(Number.NaN), '–')
  assert.equal(dur(840), '840ms')
  assert.equal(dur(-840), '840ms')
  assert.equal(dur(42_000), '42s')
  assert.equal(dur(89_000), '89s')
  assert.equal(dur(17 * 60_000), '17m')
  assert.equal(dur(185 * 60_000), '3h 5m')
  assert.equal(dur(3 * 3_600_000), '3h')
  assert.equal(dur(4 * 86_400_000), '4d')
})

test('ago, until and due place a time against now', () => {
  assert.equal(ago(null, T0), '–')
  assert.equal(ago(iso(T0 - 500), T0), 'just now')
  assert.equal(ago(iso(T0 - 5 * 60_000), T0), '5m ago')
  assert.match(until(iso(T0 + 12 * 60_000), T0), /^in 12m \(\d\d:\d\d\)$/)
  assert.equal(until(iso(T0 - 5 * 60_000), T0), '5m ago')
  assert.equal(until('nope', T0), 'at an unknown time')
  assert.equal(due(null, T0), null)
  assert.equal(due(iso(T0), T0), 'due now')
  assert.equal(due(iso(T0 + 7_200_000), T0), 'due in 2h')
})

test('plural, usd, pct, preview and homeless', () => {
  assert.equal(plural(1, 'issue', 'issues'), '1 issue')
  assert.equal(plural(0, 'issue', 'issues'), '0 issues')
  assert.equal(usd(null), '–')
  assert.equal(usd(3.5), '$3.50')
  assert.equal(usd(14.6), '$15')
  assert.equal(pct(1, 3), '33%')
  assert.equal(pct(0, 0), '0%')
  assert.equal(preview('a\n  b'), 'a b')
  assert.equal(preview('x'.repeat(130)), `${'x'.repeat(119)}…`)
  assert.equal(homeless('/Users/ann/logs/a.log'), '~/logs/a.log')
  assert.equal(homeless('/home/bob/x'), '~/x')
  assert.equal(homeless('/tmp/x'), '/tmp/x')
})
