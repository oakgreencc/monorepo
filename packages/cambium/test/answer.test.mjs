// @ts-check
/**
 * `cambium answer` (#258): a person answers a `q:human` ask from a session. The CLI posts the reply with an answer
 * marker (as the App, through graft); the next tick wakes the issue to triage, which quotes the reply as theirs.
 * Refused when the issue waits on no reply, and on a `why:approve` no answer clears (approval.test.mjs has the one it
 * does: a PR held for a person's approval).
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { main } from '../src/cli.mjs'
import { parseAnswer } from '../src/human-reply.mjs'
import { newMarker, renderMarker } from '../src/marker.mjs'
import { tick } from '../src/tick.mjs'
import { harness, SLUG, T0 } from './fakes.mjs'

const MIN = 60_000
const N = 7
const REF = `${SLUG}#${N}`
const at = (/** @type {number} */ ms) => new Date(ms).toISOString()
const QUESTION = 'Approve the spec as written?'

/** A state comment at `node` of the dispatch graph. @param {Record<string, any>} m */
const stateComment = (m) => ({ id: 1, body: renderMarker(newMarker({ phase: 'dispatch', graph: 'dispatch', ...m })) })

/** A `q:human` issue triage sent to a human at T0 - 1h. @param {Record<string, any>} [o] */
const humanIssue = (o = {}) => ({
  number: N,
  labels: ['q:human', 'why:triage', 'ask:approve'],
  body: 'Write the spec.',
  comment: stateComment({
    node: 'to-human',
    enteredAt: at(T0 - 60 * MIN),
    lastFailure: QUESTION,
    history: [{ at: at(T0 - 60 * MIN), attempt: 1, outcome: 'needs-human', reason: QUESTION, node: 'triaging' }],
  }),
  ...o,
})

/** The CLI over a fake GitHub holding `issues`. @param {any[]} issues */
function cli(issues) {
  const h = harness({ issues, config: { phases: { dispatch: { cap: 1 }, task: { cap: 0 } } } })
  const home = mkdtempSync(join(tmpdir(), 'cambium-answer-'))
  const cfg = join(home, 'forest.json')
  writeFileSync(
    cfg,
    JSON.stringify({ projects: { [SLUG]: { path: '/repo' } }, cambium: { host: 'mac', paths: { home } } }),
  )
  /** @type {string[]} */ const out = []
  /** @type {string[]} */ const err = []
  let stdin = ''
  const io = {
    out: (/** @type {string} */ l) => out.push(l),
    err: (/** @type {string} */ l) => err.push(l),
    env: { OAKGREEN_FOREST_CONFIG_PATH: cfg, HOME: home, PATH: '/usr/bin', USER: 'james' },
    deps: () => h.deps,
    now: () => T0,
    stdin: async () => stdin,
  }
  return {
    h,
    /** @param {string[]} argv @param {string} [input] */
    async run(argv, input = '') {
      out.length = 0
      err.length = 0
      stdin = input
      const code = await main(['answer', ...argv], io)
      return { code, text: out.join('\n'), errs: err.join('\n') }
    },
    posted: () => h.gh.issue(N).comments.filter((/** @type {any} */ c) => parseAnswer(c.body)),
  }
}

test('answer on a q:human why:triage ask: posted with a marker, woken next tick to q:intake, the reply quoted', async () => {
  const c = cli([humanIssue()])
  await tick(c.h.deps)
  assert.equal(c.h.spawner.started.length, 0, 'no answer yet')

  const r = await c.run([REF, '--as', 'jamesloosli', 'yes, approved'])
  assert.equal(r.code, 0, r.errs)
  assert.match(r.text, /answer from @jamesloosli posted/)
  const [posted] = c.posted()
  assert.ok(posted, 'one answer comment')
  assert.deepEqual(parseAnswer(posted.body), { graph: 'dispatch', decideAt: null, answerer: 'jamesloosli' })
  assert.match(posted.body, /yes, approved/)

  c.h.clock.advance(MIN)
  await tick(c.h.deps)
  assert.equal(c.h.spawner.started.length, 1, 'woken to triage')
  assert.ok(c.h.gh.issue(N).labels.includes('q:intake'), c.h.gh.issue(N).labels.join(','))
  assert.ok(!c.h.gh.issue(N).labels.includes('q:human'))
  const p = c.h.spawner.started[0].prompt
  assert.match(p, /left it waiting on this:\n> Approve the spec as written\?/)
  assert.match(p, /@jamesloosli at [^\n]*:\n/)
  assert.match(p, /> yes, approved/)
})

test('answer on a deferred intake issue: the next tick re-triages it with the reply', async () => {
  const deferred = {
    number: N,
    labels: ['q:intake'],
    body: 'Later.',
    comment: stateComment({
      node: 'deferred',
      enteredAt: at(T0 - 60 * MIN),
      deferReason: 'Waiting on the vendor to confirm the API.',
      deferUntil: at(T0 + 24 * 60 * MIN),
    }),
  }
  const c = cli([deferred])
  const r = await c.run([REF, '--body-file', '-'], 'The vendor confirmed it.\n')
  assert.equal(r.code, 0, r.errs)
  assert.equal(parseAnswer(c.posted()[0].body)?.answerer, 'james', '$USER without --as')
  c.h.clock.advance(MIN)
  await tick(c.h.deps)
  assert.equal(c.h.spawner.started.length, 1)
  assert.match(c.h.spawner.started[0].prompt, /> The vendor confirmed it\./)
})

test('answer refuses an issue that waits on no reply, and posts nothing', async () => {
  const c = cli([
    humanIssue({
      labels: ['q:task'],
      comment: stateComment({ graph: 'task', phase: 'task', node: 'start-worker', enteredAt: at(T0 - MIN) }),
    }),
  ])
  const r = await c.run([REF, '--body', 'yes'])
  assert.equal(r.code, 1)
  assert.match(r.errs, /is not waiting on a reply \(at task · start-worker/)
  assert.equal(c.posted().length, 0)

  const none = cli([{ number: N, labels: ['q:human', 'why:triage'], body: 'x', comment: null }])
  const r2 = await none.run([REF, 'yes'])
  assert.equal(r2.code, 1)
  assert.match(r2.errs, /not waiting on a reply \(no cambium state\)/)
  assert.equal(none.posted().length, 0)
})

test('answer refuses a why:approve only GitHub can clear, and posts nothing', async () => {
  const c = cli([humanIssue({ labels: ['q:human', 'why:approve'] })])
  const r = await c.run([REF, 'yes'])
  assert.equal(r.code, 1)
  assert.match(r.errs, /is why:approve for a merge GitHub itself must clear/)
  assert.equal(c.posted().length, 0)
})

test('answer: usage errors without a ref or a text', async () => {
  const c = cli([humanIssue()])
  assert.equal((await c.run([])).code, 1)
  const r = await c.run([REF, '--as', 'x'])
  assert.equal(r.code, 1)
  assert.match(r.errs, /say what the answer is/)
  assert.equal(c.posted().length, 0)
})
