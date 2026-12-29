// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cambiumQueues } from '../src/snapshot.mjs'
import { inboxActs } from '../src/inbox-acts.mjs'
import { inboxItems } from '../src/inbox.mjs'
import { askedAt } from '../src/issue.mjs'
import { newMarker, renderMarker } from '../../cambium/src/marker.mjs'
import { iso, T0 } from './fixtures.mjs'

const K = 'o/r#1'
const run = (/** @type {import('../src/inbox-acts.mjs').ActEvent[]} */ ...events) => events.reduce(inboxActs, {})
const type = (/** @type {string} */ text) => /** @type {const} */ ({ type: 'type', key: K, text })
const send = (kind = 'answer') => /** @type {const} */ ({ type: 'send', key: K, kind, at: iso(T0) })
const sent = /** @type {const} */ ({ type: 'sent', key: K, message: 'ok' })
const failed = /** @type {const} */ ({ type: 'failed', key: K, message: 'no' })
const seen = (/** @type {string | null} */ at) =>
  /** @type {const} */ ({ type: 'seen', items: [{ key: K, askedAt: at }, { key: 'o/r#2' }] })

test('send: nothing while one is pending, whatever its kind; again once it settled', () => {
  const pending = run(type('A'), send())
  assert.equal(pending[K].act?.status, 'pending')
  assert.equal(inboxActs(pending, send()), pending)
  assert.equal(inboxActs(pending, send('done')), pending)
  assert.equal(run(type('A'), send(), failed, send())[K].act?.status, 'pending')
})

test('send: another issue is not held up, and the input state is not changed', () => {
  const pending = Object.freeze(run(type('A'), send()))
  const both = inboxActs(pending, { ...send('done'), key: 'o/r#2' })
  assert.equal(both['o/r#2'].act?.status, 'pending')
  assert.equal('o/r#2' in pending, false)
})

test('sent: clears the draft it sent, not one edited since, and not another action’s', () => {
  assert.equal(run(type(' A '), send(), sent)[K].draft, '')
  assert.equal(run(type('A'), send(), type('A B'), sent)[K].draft, 'A B')
  assert.equal(run(type('A'), send('done'), sent)[K].draft, 'A')
})

test('seen: only an ask made after the action drops it, once it has settled; the draft stays', () => {
  const done = run(type('A'), send(), type('B'), sent)
  for (const at of [null, iso(T0 - 1000), iso(T0)]) assert.equal(inboxActs(done, seen(at)), done, String(at))
  assert.deepEqual(inboxActs(done, seen(iso(T0 + 1)))[K], { draft: 'B', act: null })
  const pending = run(type('A'), send())
  assert.equal(inboxActs(pending, seen(iso(T0 + 1))), pending, 'a send in flight still blocks a second')
})

test('askedAt: the hand-off, moved by the next one only; null while the issue is not with a person', () => {
  const body = (/** @type {any} */ m) => renderMarker(newMarker(m))
  const history = [{ at: iso(T0), attempt: 1, outcome: 'needs-human' }]
  assert.equal(askedAt(body({ node: 'to-human', enteredAt: iso(T0 - 1000), history })), iso(T0))
  assert.equal(askedAt(body({ node: 'to-human', enteredAt: iso(T0 + 1000), history })), iso(T0 + 1000))
  assert.equal(askedAt(body({ node: 'to-human' })), null)
  assert.equal(askedAt(body({ node: 'start-triage', enteredAt: iso(T0) })), null)
  assert.equal(askedAt(body({ node: 'to-human', status: 'done', enteredAt: iso(T0) })), null)
  assert.equal(askedAt(''), null)
})

test('the board carries askedAt on a q:human item, and an own answer (new updatedAt) leaves it', async () => {
  const status = { body: renderMarker(newMarker({ node: 'to-human', enteredAt: iso(T0) })) }
  const read = async (/** @type {string} */ updatedAt) => {
    const item = { repo: 'o/r', number: 1, title: 't', labels: ['q:human'], createdAt: null, updatedAt }
    const file = {
      version: 1,
      writtenAt: iso(T0),
      repos: [{ slug: 'o/r', columns: { human: [item, { ...item, number: 2 }] }, details: [{ number: 1, status }] }],
    }
    const view = await cambiumQueues({ path: 'q', now: () => T0, read: async () => JSON.stringify(file) }).get(['o/r'])
    return inboxItems(view).map((i) => i.askedAt)
  }
  assert.deepEqual(await read(iso(T0)), [iso(T0), undefined])
  assert.deepEqual(await read(iso(T0 + 60_000)), [iso(T0), undefined])
})
