// @ts-check
/**
 * `needs:approval` (#273) in cambium: a labelled issue's PR waits in `q:human` for a person, and a draft waits for
 * whoever finishes it. Whether an approval counts is graft's to say (graft/test/human-approval.test.mjs); the fake
 * GitHub answers as graft does and refuses a merge as graft does.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { meaningOf } from '../src/approval.mjs'
import { main } from '../src/cli.mjs'
import { renderAnswerMarker } from '../src/human-reply.mjs'
import { apply, move, NEEDS_APPROVAL, Q } from '../src/labels.mjs'
import { newMarker, renderMarker } from '../src/marker.mjs'
import { taskPrompt } from '../src/phases/task.mjs'
import { boardOf } from '../src/queue-view.mjs'
import { tick } from '../src/tick.mjs'
import { harness, SLUG, T0 } from './fakes.mjs'

const MIN = 60_000
const WAITING = ['ask:approve', NEEDS_APPROVAL, 'q:human', 'why:approve']

/**
 * Issue #50 (labelled unless `label: false`) with its green PR #500 submitted.
 * @param {{ label?: boolean, pr?: object, issue?: object, merge?: string, issues?: any[] }} [o]
 */
function submitted({ label = true, pr = {}, issue = {}, merge = 'green', issues = [] } = {}) {
  const h = harness({
    issues: [{ number: 50, labels: label ? [NEEDS_APPROVAL] : [], ...issue }, ...issues],
    prs: [{ number: 500, closes: [50], checks: 'SUCCESS', autoMerge: false, headSha: 'a'.repeat(40), ...pr }],
    config: { repos: [{ slug: SLUG, path: '/repo', merge }], phases: { task: { cap: 1 }, dispatch: { cap: 0 } } },
  })
  h.gh.commentClock.now = () => h.clock.now()
  h.gh.issue(50).comment = {
    id: 7,
    body: renderMarker(
      newMarker({
        node: 'submit',
        graphVersion: 2,
        status: 'done',
        pr: 500,
        branch: 'agent/issue-50',
        submittedAt: new Date(T0).toISOString(),
      }),
    ),
  }
  const ops = (/** @type {string} */ op) => h.gh.calls.filter((c) => c.op === op).map((c) => c.args)
  const next = async (minutes = 1) => {
    h.clock.advance(minutes * MIN)
    await tick(h.deps)
  }
  let id = 9000
  return {
    ...h,
    ops,
    next,
    labels: () => [...h.gh.issue(50).labels].sort(),
    /** Someone comments on the issue a minute later. */
    say(/** @type {string} */ body, author = 'james', bot = false) {
      h.clock.advance(MIN)
      const createdAt = new Date(h.clock.now()).toISOString()
      h.gh.issue(50).comments.push({ id: id++, author, bot, createdAt, body })
    },
    async approve(login = 'james', head = h.gh.pr(500).headSha) {
      h.clock.advance(MIN)
      await h.gh.github.approvePull(SLUG, 500, { login, head: String(head) })
    },
  }
}

test('labelled, green and clean: no merge; q:human, why:approve, ask:approve, and the ask links the PR', async () => {
  const h = submitted()
  await tick(h.deps)
  assert.deepEqual(h.ops('mergePull'), [])
  assert.deepEqual(h.labels(), WAITING)
  const m = h.gh.marker(50)
  assert.deepEqual(m?.hold, { kind: 'approval', pr: 500, sha: 'a'.repeat(40) })
  const body = String(h.gh.issue(50).comment?.body)
  assert.match(body, /\*\*Approve:\*\* PR #500 is green and waits for your approval before it merges \(at aaaaaaa\)/)
  assert.match(body, /! cambium answer o\/r#50 "yes"/)
  assert.doesNotMatch(body, /triages the issue again on your reply/)

  const writes = h.ops('writeState').length
  await h.next(300)
  assert.equal(h.ops('writeState').length, writes, 'it waits, however long, without a word')
  assert.deepEqual(h.ops('mergePull'), [])
})

test('approved: merged, and out of q:human; the wait does not count as a stall', async () => {
  const h = submitted()
  await tick(h.deps)
  h.clock.advance(600 * MIN)
  await h.approve()
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL])
  await h.next()
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL], 'not stalled for the hours it waited')
})

test('approved and behind: updated first, then merged on the new head without asking again', async () => {
  const h = submitted({ pr: { behind: 2 } })
  await tick(h.deps)
  await h.approve()
  await h.next()
  assert.deepEqual(h.ops('updatePull'), [[SLUG, 500]])
  assert.deepEqual(h.ops('mergePull'), [])
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [], 'CI is running on the new head')
  h.gh.pr(500).checks = 'SUCCESS'
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL])
})

test('approved, then a commit with new work: asked again, about the new head', async () => {
  const h = submitted()
  await tick(h.deps)
  await h.approve()
  h.gh.pr(500).headSha = 'b'.repeat(40)
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [])
  assert.deepEqual(h.labels(), WAITING)
  assert.equal(h.gh.marker(50)?.hold?.sha, 'b'.repeat(40))
})

test('a comment saying what to change: q:task as rework, with the comment as the reason the worker sees', async () => {
  const h = submitted()
  await tick(h.deps)
  h.say('The header is too tall. Halve it.')
  await h.next()
  assert.equal(h.spawner.started.length, 1, h.labels().join())
  assert.match(
    h.spawner.started[0].prompt,
    /Why the last attempt failed:[\s\S]*@james: The header is too tall\. Halve it\./,
  )
  assert.match(h.spawner.started[0].prompt, /only a person approves its PR/)
  assert.ok(h.labels().includes(NEEDS_APPROVAL), 'the label stays on')
  assert.ok(!h.labels().includes('q:human') && !h.labels().includes('ask:approve'))
  assert.equal(h.gh.marker(50)?.reworks, 1)
})

test('not a rework: a yes in a comment, the bot talking, a comment settled by a later approval', async () => {
  const h = submitted()
  await tick(h.deps)
  h.say('Approved, thanks!')
  h.say('Not ready.', 'cambium[bot]', true)
  await h.next()
  assert.deepEqual(h.labels(), WAITING, 'and a plain comment is no approval either')
  h.say('The header is too tall.')
  await h.approve()
  await h.next()
  assert.equal(h.spawner.started.length, 0)
  assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])
})

test('a review that requests changes on this head is a rework', async () => {
  const h = submitted()
  await tick(h.deps)
  h.gh.pr(500).changesBy = 'james'
  await h.next()
  assert.equal(h.gh.marker(50)?.history.findLast((e) => e.node === 'rework')?.outcome, 'changes-requested')
  assert.equal(h.spawner.started.length, 1)
})

test('red CI while it waits is a rework, as for any PR', async () => {
  const h = submitted()
  await tick(h.deps)
  h.gh.pr(500).checks = 'FAILURE'
  await h.next()
  assert.equal(h.spawner.started.length, 1)
})

test('the label taken off: by a person it merges, by the App (graft still holds it) it waits', async () => {
  const lifted = submitted()
  await tick(lifted.deps)
  lifted.gh.issue(50).labels = lifted.gh.issue(50).labels.filter((l) => l !== NEEDS_APPROVAL)
  await lifted.next()
  assert.deepEqual(lifted.ops('mergePull'), [[SLUG, 500]])
  assert.deepEqual(lifted.labels(), [])

  // Taken off before cambium ever asked: graft refuses the merge, and cambium asks instead of retrying it.
  const h = submitted({ label: false, pr: { held: true } })
  await tick(h.deps)
  assert.deepEqual(h.labels(), ['ask:approve', 'q:human', 'why:approve'])
  assert.equal(h.gh.marker(50)?.hold?.kind, 'approval')
  await h.next(30)
  await h.next(30)
  assert.equal(h.ops('mergePull').length, 1, 'refused once')
  await h.approve()
  await h.next()
  assert.equal(h.ops('mergePull').length, 2)
  assert.deepEqual(h.labels(), [])
})

test('a blocker closes: the red PR behind its base is updated, and once green still waits for approval', async () => {
  const h = submitted({
    pr: { checks: 'FAILURE', behind: 3 },
    issue: { blockedBy: [{ number: 60, state: 'OPEN', closedAt: null }] },
    issues: [{ number: 60 }],
  })
  await tick(h.deps)
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL], 'blocked: held as before')
  h.clock.advance(MIN)
  h.gh.issue(60).state = 'CLOSED'
  h.gh.issue(50).blockedBy = [{ number: 60, state: 'CLOSED', closedAt: new Date(h.clock.now()).toISOString() }]
  await h.next()
  assert.deepEqual(h.ops('updatePull'), [[SLUG, 500]])
  h.gh.pr(500).checks = 'SUCCESS'
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [])
  assert.deepEqual(h.labels(), WAITING)
})

test('auto-merge armed before the label is turned off, even while CI runs or graft cannot say', async () => {
  const h = submitted({ pr: { autoMerge: true, checks: 'PENDING' } })
  await tick(h.deps)
  assert.deepEqual(h.ops('disarmPull'), [[SLUG, 500]])
  const unread = submitted({ pr: { autoMerge: true, checks: 'PENDING' } })
  unread.gh.faults.approvalError = new Error('502')
  await tick(unread.deps)
  assert.deepEqual(unread.ops('disarmPull'), [[SLUG, 500]])
  const plain = submitted({ label: false, pr: { autoMerge: true } })
  await tick(plain.deps)
  assert.deepEqual(plain.ops('disarmPull'), [], 'no label: left armed')
})

test('approval that cannot be read: no merge and no move, asked again next tick', async () => {
  const h = submitted()
  h.gh.faults.approvalError = new Error('502')
  await tick(h.deps)
  assert.deepEqual(h.ops('mergePull'), [])
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL])
  h.gh.faults.approvalError = null
  await h.next()
  assert.deepEqual(h.labels(), WAITING)
})

test('a label the repo lacks (ask:approve) does not stop the hand-off', async () => {
  const h = submitted()
  h.gh.faults.missingLabels.add('ask:approve')
  await tick(h.deps)
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL, 'q:human', 'why:approve'])
})

test('a draft is never merged, labelled or not: a person marks it ready, or says what is left', async () => {
  for (const label of [false, true]) {
    const h = submitted({ label, pr: { draft: true } })
    await tick(h.deps)
    assert.deepEqual(h.ops('mergePull'), [])
    assert.ok(h.labels().includes('q:human') && h.labels().includes('why:approve'))
    assert.equal(h.gh.marker(50)?.hold?.kind, 'draft')
    assert.match(String(h.gh.issue(50).comment?.body), /still a draft[\s\S]*Mark PR #500 ready for review/)
    await h.next(300)
    assert.deepEqual(h.ops('mergePull'), [])

    h.gh.pr(500).draft = false
    await h.next()
    if (label) assert.equal(h.gh.marker(50)?.hold?.kind, 'approval', 'ready, and still to be approved')
    else assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])
  }
  const h = submitted({ label: false, pr: { draft: true } })
  await tick(h.deps)
  h.say('Do the Android half too.')
  await h.next()
  assert.match(h.spawner.started[0].prompt, /Do the Android half too\./)
})

test('without the label, or with merge "none", nothing is asked of graft', async () => {
  const plain = submitted({ label: false })
  await tick(plain.deps)
  assert.deepEqual(plain.ops('mergePull'), [[SLUG, 500]])
  assert.deepEqual(plain.ops('approval'), [])
  const none = submitted({ merge: 'none' })
  await tick(none.deps)
  assert.deepEqual(none.labels(), [NEEDS_APPROVAL])
})

test('a code-owner refusal still goes to q:human after the approval', async () => {
  const h = submitted()
  await h.approve()
  h.gh.faults.mergeError = new Error("These are the code owners' to approve; hand the PR over rather than retrying.")
  await h.next()
  assert.deepEqual(h.labels(), [NEEDS_APPROVAL, 'q:human', 'why:approve'])
  assert.ok(!h.gh.marker(50)?.hold)
})

test('every queue move leaves the label on', () => {
  for (const from of [[Q.intake, 'wait:blocked'], [Q.task, 'running'], [Q.human, 'why:approve', 'ask:approve'], []])
    for (const to of [Q.intake, Q.task, Q.human, Q.promote, null]) {
      const labels = [NEEDS_APPROVAL, ...from]
      assert.ok(
        apply(labels, move(labels, to, { extra: to === Q.human ? ['why:budget'] : [] })).includes(NEEDS_APPROVAL),
      )
    }
})

test('meaningOf: a plain yes approves, a yes that goes on is unclear, anything else is a change', () => {
  for (const t of ['yes', 'Yes!', 'LGTM', 'approved, thanks', 'ok', '👍', 'Looks good to me. Ship it.', '**Approved**'])
    assert.equal(meaningOf(t), 'approve', t)
  for (const t of ['yes but halve the header', 'Approved once CI passes']) assert.equal(meaningOf(t), 'unclear', t)
  for (const t of ['no', 'Halve the header', 'ok so the header is too tall', 'Not approved'])
    assert.equal(meaningOf(t), 'change', t)
  const marker = renderAnswerMarker({ graph: 'canopy', decideAt: null, answerer: 'james' })
  assert.equal(meaningOf(`Yes\n\n${marker}`), 'approve')
})

test('the queue view says a PR waits for approval, and which head it shows', async () => {
  const h = submitted()
  await tick(h.deps)
  const board = boardOf(SLUG, await h.gh.github.read(SLUG))
  assert.equal(board.columns.human[0].approval, true)
  assert.equal(board.prs[0].head, 'a'.repeat(40))
})

test('the worker prompt: a PR with open acceptance checks stays a draft', () => {
  const prompt = taskPrompt(
    /** @type {any} */ ({
      repo: SLUG,
      issue: { number: 1, title: 't', body: '', url: '', labels: [] },
      marker: newMarker(),
      branch: 'agent/1-t',
      merge: 'green',
      devices: { perHost: null, perJob: null, minFreeDiskGb: null },
    }),
  )
  assert.match(prompt, /acceptance check still open[\s\S]*--draft[\s\S]*graft pr draft <n>/)
  assert.doesNotMatch(prompt, /only a person approves/)
})

/** `cambium answer o/r#50 …` over the harness. @param {ReturnType<typeof submitted>} h @param {string[]} words */
async function answer(h, ...words) {
  const home = mkdtempSync(join(tmpdir(), 'cambium-approval-'))
  const cfg = join(home, 'forest.json')
  const cambium = { host: 'mac', paths: { home } }
  writeFileSync(cfg, JSON.stringify({ projects: { [SLUG]: { path: '/repo' } }, cambium }))
  /** @type {string[]} */
  const said = []
  const say = (/** @type {string} */ l) => void said.push(l)
  h.clock.advance(MIN)
  const env = { OAKGREEN_FOREST_CONFIG_PATH: cfg, HOME: home, PATH: '/usr/bin', USER: 'unix' }
  const io = { out: say, err: say, env, deps: () => h.deps, now: () => h.clock.now() }
  const code = await main(['answer', `${SLUG}#50`, '--as', 'james', ...words], io)
  return { code, text: said.join('\n') }
}

test('cambium answer "yes" approves the head the issue asked about; what to change goes to a worker', async () => {
  const h = submitted()
  await tick(h.deps)
  const asked = h.gh.pr(500).headSha
  h.gh.pr(500).headSha = 'b'.repeat(40)
  const yes = await answer(h, 'yes')
  assert.equal(yes.code, 0, yes.text)
  assert.deepEqual(h.ops('approvePull'), [[SLUG, 500, { login: 'james', head: asked }]])
  h.gh.pr(500).headSha = asked
  await h.next()
  assert.deepEqual(h.ops('mergePull'), [[SLUG, 500]])

  const no = submitted()
  await tick(no.deps)
  const unclear = await answer(no, 'yes but halve the header')
  assert.equal(unclear.code, 1)
  assert.match(unclear.text, /Say only "yes"/)
  assert.equal((await answer(no, 'Halve the header.')).code, 0)
  assert.deepEqual(no.ops('approvePull'), [])
  await no.next()
  assert.match(no.spawner.started[0].prompt, /@james: Halve the header\./)
})

test('cambium answer: "yes" to a draft is refused; so is graft refusing the approval, with its words', async () => {
  const draft = submitted({ pr: { draft: true } })
  await tick(draft.deps)
  const r = await answer(draft, 'yes')
  assert.equal(r.code, 1)
  assert.match(r.text, /PR #500 is a draft/)

  const h = submitted()
  await tick(h.deps)
  h.gh.github.approvePull = async () => {
    throw new Error('@james is not a person with write access')
  }
  const refused = await answer(h, 'yes')
  assert.equal(refused.code, 1)
  assert.match(refused.text, /not approved: @james is not a person with write access/)
})
