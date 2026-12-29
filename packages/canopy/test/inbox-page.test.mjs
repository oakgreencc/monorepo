// @ts-check
/** The Inbox's answer box and actions in the page as served: PAGE's own script in a DOM, against a stubbed server. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { PAGE } from '../src/page.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'
const KEY = `${REPO}#6`
const MIN = 60_000
const ASKED = T0 - 10 * MIN

/** One q:human decision, handed over at `askedAt`. */
const item = (/** @type {any} */ extra = {}) => ({
  repo: REPO,
  number: 6,
  title: 'Issue 6',
  url: `https://github.com/${REPO}/issues/6`,
  createdAt: iso(T0 - 60 * MIN),
  updatedAt: iso(ASKED),
  askedAt: iso(ASKED),
  labels: ['q:human', 'ask:decide'],
  why: 'triage',
  priority: null,
  cost: null,
  ...extra,
})

/** Until `ok()` holds; fails after two seconds. @param {() => unknown} ok @param {string} what */
async function until(ok, what) {
  for (let i = 0; i < 400; i++) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail(`timed out waiting for ${what}`)
}

/**
 * The page open on one inbox item. `posts`: every action sent, each held until `answer`ed. `show`: what cambium's next
 * view holds, read by a poll.
 * @param {import('node:test').TestContext} t @param {any} [first]
 */
async function open(t, first = item()) {
  /** @type {any} */
  let shown = first
  let now = T0
  /** @type {{ body: any, answer: (status: number, body: unknown) => void }[]} */
  const posts = []
  const reply = (/** @type {number} */ status, /** @type {unknown} */ body) => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })
  const state = () => {
    const s = viewState()
    s.now = iso(now)
    const stranded = shown.kind === 'stranded'
    s.github.columns.human = stranded ? [] : [shown]
    s.github.stranded = stranded ? [shown] : []
    s.github.flagged = []
    s.github.prs = []
    return s
  }
  /** @type {string[]} */
  const confirms = []
  const { window } = new JSDOM(PAGE, {
    url: `http://localhost/#inbox/${KEY.replace('#', '/')}`,
    runScripts: 'dangerously',
    beforeParse(w) {
      Object.assign(w, {
        CSS: { escape: (/** @type {string} */ s) => s.replace(/["\\]/g, '\\$&') },
        scrollTo() {},
        ResizeObserver: class {
          observe() {}
          disconnect() {}
        },
        confirm: (/** @type {string} */ q) => confirms.push(q) > 0,
        fetch: async (/** @type {string} */ url, /** @type {any} */ init) => {
          if (url === '/api/state') return reply(200, state())
          if (url === '/api/session') return reply(200, { token: 't' })
          if (url === '/api/action')
            return new Promise((resolve) => {
              posts.push({ body: JSON.parse(init.body), answer: (status, body) => resolve(reply(status, body)) })
            })
          return reply(404, { error: 'not found' })
        },
      })
    },
  })
  t.after(() => window.close())
  const doc = window.document
  const box = () => /** @type {any} */ (doc.getElementById('answer'))
  await until(() => doc.querySelector('.actbox'), 'the action card')
  return {
    posts,
    confirms,
    box,
    type: (/** @type {string} */ text) => {
      box().value = text
      box().dispatchEvent(new window.Event('input', { bubbles: true }))
    },
    press: (/** @type {any} */ mod = { metaKey: true }) =>
      box().dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...mod }),
      ),
    click: (/** @type {string} */ act) => /** @type {any} */ (doc.querySelector(`.actbox [data-act=${act}]`)).click(),
    msg: () => doc.querySelector('.actmsg')?.textContent ?? null,
    msgClass: () => doc.querySelector('.actmsg')?.className ?? null,
    dimmed: () => !!doc.querySelector('.row.acted'),
    down: () => doc.getElementById('bug')?.textContent ?? null,
    show: async (/** @type {any} */ next, /** @type {number} */ at) => {
      shown = next
      now = at
      const pane = doc.getElementById('ib-pane')
      window.dispatchEvent(new window.Event('focus'))
      // Every view shown here changes the item, so the pane is redrawn.
      await until(() => doc.getElementById('ib-pane') !== pane, 'the next view')
    },
  }
}

const settled = () => new Promise((r) => setTimeout(r, 30))

for (const [name, mod] of /** @type {const} */ ([
  ['Cmd', { metaKey: true }],
  ['Ctrl', { ctrlKey: true }],
]))
  test(`${name}+Enter twice sends one answer`, async (t) => {
    const p = await open(t)
    p.type('Go with A')
    p.press(mod)
    p.press(mod)
    await until(() => p.posts.length, 'the send')
    p.press(mod)
    await settled()
    assert.equal(p.posts.length, 1)
    assert.deepEqual(p.posts[0].body, { repo: REPO, number: 6, kind: 'answer', text: 'Go with A' })
    assert.equal(p.msg(), 'Sending…')
    p.posts[0].answer(200, { ok: true, message: 'answered' })
    await until(p.dimmed, 'the sent row')
    assert.equal(p.posts.length, 1)
    assert.equal(p.msg(), 'Answer sent — cambium reads it on its next tick. (answered)')
    assert.equal(p.box().value, '', 'the draft that was sent is gone')
  })

test('text typed while a send is running is still there once it succeeds', async (t) => {
  const p = await open(t)
  p.type('Go with A')
  p.press()
  await until(() => p.posts.length, 'the send')
  p.type('Go with A, and drop B')
  p.posts[0].answer(200, { ok: true })
  await until(p.dimmed, 'the sent row')
  assert.equal(p.box().value, 'Go with A, and drop B')
})

test('the same issue asking again has no sent state or old message; its own answer landing is no new ask', async (t) => {
  const p = await open(t)
  p.type('Go with A')
  p.press()
  await until(() => p.posts.length, 'the send')
  p.type('One more thing')
  p.posts[0].answer(200, { ok: true })
  await until(p.dimmed, 'the sent row')
  const sent = p.msg()

  await p.show(item({ updatedAt: iso(T0 + 5000) }), T0 + 10_000)
  assert.ok(p.dimmed(), 'the comment moved updatedAt; the ask is the same')
  assert.equal(p.msg(), sent)
  assert.equal(p.box().value, 'One more thing')

  await p.show(item({ updatedAt: iso(T0 + 5 * MIN), askedAt: iso(T0 + 5 * MIN) }), T0 + 6 * MIN)
  assert.equal(p.dimmed(), false)
  assert.equal(p.msg(), null)
  assert.equal(p.box().value, 'One more thing', 'text never sent is not thrown away')
  p.press()
  await until(() => p.posts.length === 2, 'an answer to the new ask')
  assert.equal(p.down(), null)
})

test('an empty answer says so and sends nothing', async (t) => {
  const p = await open(t)
  p.type('  ')
  p.press()
  await settled()
  assert.equal(p.posts.length, 0)
  assert.equal(p.msg(), 'Write an answer first.')
  assert.equal(p.msgClass(), 'actmsg err')
})

test('a failed send says why, keeps the draft and can be retried', async (t) => {
  const p = await open(t)
  p.type('Go with A')
  p.press()
  await until(() => p.posts.length, 'the send')
  p.posts[0].answer(502, { ok: false, error: 'graft: no network' })
  await until(() => p.msgClass() === 'actmsg err', 'the error')
  assert.equal(p.msg(), 'Not done: graft: no network. Check the issue on GitHub before trying again.')
  assert.equal(p.dimmed(), false)
  assert.equal(p.box().value, 'Go with A')
  p.press()
  await until(() => p.posts.length === 2, 'the retry')
  assert.equal(p.posts[1].body.text, 'Go with A')
})

test('the other actions send, confirm and report as before, and leave a draft alone', async (t) => {
  const pr = { number: 30, title: 'x', url: 'https://github.com/x/pull/30', branch: 'agent/6', closedAt: iso(ASKED) }
  for (const [first, act, says, asks] of /** @type {const} */ ([
    [item({ labels: ['q:human', 'ask:chore'] }), 'done', 'Marked done — cambium wakes it on its next tick.', 0],
    [item({ labels: ['q:human', 'ask:approve'] }), 'approve', 'Approved — cambium takes it from here.', 0],
    [item({ labels: ['q:human'] }), 'requeue', 'Requeued — a worker picks it up from q:task.', 0],
    [item({ labels: [], kind: 'stranded', askedAt: undefined, pr }), 'close', 'Closed — it leaves the loop.', 1],
  ])) {
    const p = await open(t, first)
    if (p.box()) p.type('half a thought')
    p.click(act)
    await until(() => p.posts.length, act)
    assert.equal(p.posts[0].body.kind, act)
    assert.equal(p.posts[0].body.text, undefined)
    assert.equal(p.confirms.length, asks, act)
    p.posts[0].answer(200, { ok: true })
    await until(p.dimmed, `${act} sent`)
    assert.equal(p.msg(), says)
    if (p.box()) assert.equal(p.box().value, 'half a thought')
  }
})

test('a requeued issue whose next PR closes unmerged is a new ask', async (t) => {
  const pr = { number: 30, title: 'x', url: 'https://github.com/x/pull/30', branch: 'agent/6', closedAt: iso(ASKED) }
  const stranded = (/** @type {any} */ over) =>
    item({ labels: [], kind: 'stranded', askedAt: undefined, pr: { ...pr, ...over } })
  const p = await open(t, stranded({}))
  p.click('requeue')
  await until(() => p.posts.length, 'the send')
  p.posts[0].answer(200, { ok: true })
  await until(p.dimmed, 'the sent row')
  await p.show(stranded({ number: 31, closedAt: iso(T0 + 5 * MIN) }), T0 + 6 * MIN)
  assert.equal(p.dimmed(), false)
  assert.equal(p.msg(), null)
})
