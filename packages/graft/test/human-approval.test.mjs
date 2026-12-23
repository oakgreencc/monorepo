// @ts-check
/**
 * `needs:approval`: `graft pr merge` waits for a person. The real verb and client over a bare repo standing in for
 * GitHub (fixtures.mjs), so what "only the base was merged in" means is judged on real merges.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runApi, runGraphql } from '../src/cli/api.mjs'
import { run as issueVerb } from '../src/cli/issue.mjs'
import { run as pr } from '../src/cli/pr.mjs'
import { answersForPerson } from '../src/hooks/guard-protected.mjs'
import { APPROVAL_LABEL, approvalState, covers, parseApproval, renderApproval } from '../src/human-approval.mjs'
import { commitOn, run, scenario } from './fixtures.mjs'

// These tests may themselves run in a cambium worker, which may not approve.
delete process.env.CAMBIUM_PHASE

const BOT = { login: 'sektor-agents[bot]', type: 'Bot' }
const ALICE = { login: 'alice', type: 'User' }

/** A 24-line file, with `edits` (line number → text). @param {Record<number, string>} [edits] */
const lines = (edits = {}) => `${Array.from({ length: 24 }, (_, i) => edits[i] ?? `line ${i}`).join('\n')}\n`

/** PR #7 (agent/x → develop) closes #50, which is labelled. alice may write; mallory may only read. */
function held(t, { label = true, body = 'Closes #50', head = { 'src/feature.ts': 'export {}\n' } } = {}) {
  const s = scenario()
  t.after(s.cleanup)
  const { client, bare } = s
  commitOn(bare, 'develop', { 'shared.txt': lines(), 'logo.bin': 'a\0a' }, { message: 'base' })
  commitOn(bare, 'agent/x', head, { from: 'develop', message: 'the PR' })
  client.openPull(7, 'agent/x', 'develop')
  const pull = /** @type {any} */ (client.pulls.get(7))
  Object.assign(pull, { body, reviews: [] })
  const issue = /** @type {any} */ ({ state: 'open', labels: label ? [APPROVAL_LABEL] : [], comments: [], events: [] })
  client.issues.set(50, issue)
  client.people.set('alice', 'admin').set('mallory', 'read')
  const sha = (ref = 'refs/heads/agent/x') => run(bare, ['rev-parse', ref]).trim()
  const verb = (/** @type {string[]} */ ...argv) => pr([...argv, '-C', s.wt, '--repo', 'o/r'], { client })
  /** The App (GitHub's update-branch, or a worker) merges develop into the PR; `files` replaces what the merge made. */
  const mergeBase = (/** @type {Record<string, string>} */ files = {}) => {
    const parents = ['-p', sha(), '-p', sha('refs/heads/develop')]
    const tree = run(bare, ['merge-tree', '--write-tree', parents[1], parents[3]]).split('\n')[0]
    const commit = (/** @type {string} */ of) => run(bare, ['commit-tree', of, ...parents, '-m', 'merge']).trim()
    run(bare, ['update-ref', 'refs/heads/agent/x', commit(tree)])
    if (!Object.keys(files).length) return
    commitOn(bare, 'scratch', files, { from: 'agent/x' })
    run(bare, ['update-ref', 'refs/heads/agent/x', commit('scratch^{tree}')])
  }
  return {
    ...s,
    pull,
    issue,
    sha,
    verb,
    mergeBase,
    review: (user = ALICE, state = 'APPROVED') =>
      pull.reviews.push({ user, state, commit_id: sha(), submitted_at: client.now() }),
    approve: (as = 'alice', head = sha()) => verb('approve', '7', '--as', as, '--head', head),
    merge: (/** @type {string[]} */ ...flags) => verb('merge', '7', ...flags),
    refused: async (/** @type {RegExp} */ why, /** @type {string[]} */ ...flags) => {
      await assert.rejects(verb('merge', '7', ...flags), why)
      assert.ok(!pull.merged, 'nothing merged')
      assert.equal(pull.autoMerge, undefined, 'nothing armed')
    },
  }
}

test('a PR that closes a labelled issue is refused, with and without --auto, and no grant is offered', async (t) => {
  const s = held(t)
  await s.refused(/a person must approve #7 before it merges: #50 needs approval[\s\S]*nobody has approved it yet/)
  await s.refused(/a person must approve[\s\S]*No grant lifts this\.$/, '--auto')
})

test('held whichever way the PR names the issue; not by a closed issue, a missing one, or another repo', async (t) => {
  const s = held(t, { body: '' })
  commitOn(s.bare, 'agent/x', { 'b.txt': 'b' }, { message: 'feat: b\n\nCloses #50.' })
  await s.refused(/a person must approve/)
  s.issue.state = 'closed'
  s.pull.body = 'Closes #51, closes other/repo#50'
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('a review by a person with write access lets it through, merged and never armed', async (t) => {
  const s = held(t)
  s.review()
  await s.merge('--auto')
  assert.equal(s.pull.merged, true)
  assert.equal(s.pull.autoMerge, undefined)
})

test('approved but not clean on GitHub: --auto neither merges nor arms', async (t) => {
  const s = held(t)
  s.review()
  s.pull.state = 'blocked'
  await s.refused(/is approved, but GitHub does not call it ready to merge \(blocked\)/, '--auto')
})

test("a bot's review, a bot's plain comment, a reader's review and a forged marker do not count", async (t) => {
  const s = held(t)
  s.review(BOT)
  s.review({ login: 'mallory', type: 'User' })
  const marker = renderApproval({ pr: 7, head: s.sha(), by: 'alice' })
  const say = (/** @type {any} */ user, /** @type {string} */ body) =>
    s.issue.comments.push({ user, body, created_at: s.client.now() })
  say(BOT, 'Approved.')
  say({ login: 'mallory', type: 'User' }, marker)
  say({ login: 'other-app[bot]', type: 'Bot' }, marker)
  say(BOT, `They wrote:\n${marker}`)
  await s.refused(/a person must approve/)
})

test('graft pr approve records a person, on the head they saw, and the merge goes through', async (t) => {
  const s = held(t)
  await assert.rejects(s.approve('mallory'), /not a person with write access/)
  await assert.rejects(s.approve('ghost'), /not a person with write access/)
  await assert.rejects(s.verb('approve', '7', '--as', 'alice'), /^PublishError|usage/)
  assert.equal(s.issue.comments.length, 0)
  await s.approve()
  assert.deepEqual(parseApproval(s.issue.comments[0].body), { pr: 7, head: s.sha(), by: 'alice' })
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('graft pr approve: refused to a cambium worker, for a PR nothing holds, and for a head that moved on', async (t) => {
  const s = held(t)
  const seen = s.sha()
  process.env.CAMBIUM_PHASE = 'task'
  try {
    await assert.rejects(s.approve(), /a cambium worker cannot approve/)
  } finally {
    delete process.env.CAMBIUM_PHASE
  }
  commitOn(s.bare, 'agent/x', { 'more.txt': 'more' })
  await assert.rejects(s.approve('alice', seen), /has changed since/)
  s.issue.labels = []
  await assert.rejects(s.approve(), /no approval to record/)
  assert.equal(s.issue.comments.length, 0)
})

test('new work after the approval asks again; a merge of the base does not, also twice', async (t) => {
  const s = held(t, { head: { 'src/feature.ts': 'export {}\n', 'shared.txt': lines({ 2: 'ours' }) } })
  await s.approve()
  commitOn(s.bare, 'develop', { 'shared.txt': lines({ 20: 'theirs' }), 'logo.bin': 'b\0b' })
  s.mergeBase()
  commitOn(s.bare, 'develop', { 'new.txt': 'new' })
  s.mergeBase()
  const pull = { number: 7, body: 'Closes #50', base: { ref: 'develop' }, head: { sha: s.sha() }, user: BOT }
  const state = await approvalState({ client: s.client, owner: 'o', repo: 'r', pr: pull })
  assert.equal(state.approved, true, String(state.why))
  assert.equal(state.by, 'alice')

  commitOn(s.bare, 'agent/x', { 'src/feature.ts': 'export const x = 1\n' })
  await s.refused(/@alice approved [0-9a-f]{7}, and [0-9a-f]{7} has more than its base merged in since/)
  await s.approve()
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('covers: work slipped into a merge, before one, or lost in one is not a base merge', async (t) => {
  const head = { 'src/feature.ts': 'export {}\n', 'shared.txt': lines({ 2: 'ours' }), 'logo.bin': 'c\0c' }
  /** @type {[string, Record<string, string>, (s: any) => void, boolean][]} */
  const cases = [
    ['a clean merge', {}, (s) => s.mergeBase(), true],
    ['an extra file in the merge', {}, (s) => s.mergeBase({ 'evil.txt': 'evil' }), false],
    ['an extra line in the merge', {}, (s) => s.mergeBase({ 'src/feature.ts': 'evil\n' }), false],
    ["the PR's own edit dropped", {}, (s) => s.mergeBase({ 'shared.txt': lines({ 20: 'theirs' }) }), false],
    [
      'work, then a merge',
      {},
      (s) => {
        commitOn(s.bare, 'agent/x', { 'w.txt': 'w' })
        s.mergeBase()
      },
      false,
    ],
    ['a rewritten branch', {}, (s) => commitOn(s.bare, 'agent/x', head, { from: 'develop', message: 'x' }), false],
    // GitHub shows no lines for a binary both sides changed, so nobody can tell whose it is now.
    ['a binary both changed', { 'logo.bin': 'd\0d' }, (s) => s.mergeBase({ 'logo.bin': 'd\0d' }), false],
  ]
  for (const [name, theirs, change, want] of cases) {
    const s = held(t, { head })
    const approved = s.sha()
    commitOn(s.bare, 'develop', { 'shared.txt': lines({ 20: 'theirs' }), ...theirs })
    if (theirs['logo.bin']) {
      // The merge conflicts, so it is made by hand: the base's binary taken over the PR's.
      commitOn(
        s.bare,
        'scratch',
        { 'logo.bin': 'd\0d', 'shared.txt': lines({ 2: 'ours', 20: 'theirs' }) },
        { from: 'agent/x' },
      )
      const args = ['commit-tree', 'scratch^{tree}', '-p', approved, '-p', 'develop', '-m', 'merge']
      run(s.bare, ['update-ref', 'refs/heads/agent/x', run(s.bare, args).trim()])
    } else change(s)
    const at = { client: s.client, owner: 'o', repo: 'r', base: 'develop', approved, head: s.sha() }
    assert.equal(await covers(at), want, name)
  }
})

test("each person's last word counts: changes requested on this head hold it, a later approval lifts that", async (t) => {
  const s = held(t)
  const bob = { login: 'bob', type: 'User' }
  s.review()
  s.review(ALICE, 'CHANGES_REQUESTED')
  await s.refused(/@alice requested changes/)
  await s.approve()
  s.client.people.set('bob', 'write')
  s.review(bob, 'CHANGES_REQUESTED')
  await s.refused(/@bob requested changes/)
  s.review(bob, 'DISMISSED')
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('the label taken off by an App still holds; by a person it does not', async (t) => {
  const s = held(t, { label: false })
  const event = (/** @type {string} */ name, /** @type {any} */ actor) =>
    s.issue.events.push({ event: name, label: { name: APPROVAL_LABEL }, actor })
  event('labeled', ALICE)
  event('unlabeled', BOT)
  await s.refused(/a person must approve/)
  event('labeled', BOT)
  event('unlabeled', ALICE)
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('an issue that cannot be read refuses the merge', async (t) => {
  const s = held(t)
  s.issue.unreadable = true
  await s.refused(/cannot read whether #7 needs a person's approval/)
})

test('a draft is never merged or armed, labelled or not; graft pr ready and draft switch it', async (t) => {
  const s = held(t, { label: false })
  await s.verb('draft', '7')
  await s.refused(/#7 is a draft, and a draft is never merged/)
  await s.refused(/is a draft/, '--auto')
  s.issue.labels = [APPROVAL_LABEL]
  s.review()
  await s.refused(/is a draft/)
  await s.verb('ready', '7')
  await s.merge()
  assert.equal(s.pull.merged, true)
})

test('without the label --auto arms as before; graft pr disarm turns it off', async (t) => {
  const s = held(t, { label: false })
  await s.merge('--auto')
  assert.equal(s.pull.autoMerge, 'MERGE')
  await s.verb('disarm', '7')
  assert.equal(s.pull.autoMerge, undefined)
})

test('no other verb posts an approval', async () => {
  const body = renderApproval({ pr: 7, head: 'a'.repeat(40), by: 'alice' })
  const no = /only `graft pr approve`, run by that person/
  await assert.rejects(issueVerb(['comment', '50', '--body-file', '-'], { stdin: () => body }), no)
  const path = '/repos/o/r/issues/50/comments'
  await assert.rejects(runApi(['POST', path, '--body', JSON.stringify({ body })]), no)
  const doc = 'mutation($b:String!){addComment(input:{subjectId:"I",body:$b}){clientMutationId}}'
  await assert.rejects(runGraphql([doc, '--vars', JSON.stringify({ b: body })]), no)
  const inline = 'mutation{addComment(input:{subjectId:"I",body:"<!-- graft:approval {} -->"}){clientMutationId}}'
  await assert.rejects(runGraphql([inline]), no)
})

test('the guard hook knows a command that answers for a person', () => {
  /** @type {[string, boolean][]} */
  const cases = [
    ['graft pr approve 7 --as alice --head abc', true],
    ['graft -C /x pr approve 7', true],
    ['cambium answer o/r#50 "yes"', true],
    ["bash -c 'cambium answer o/r#50 yes'", true],
    ['graft pr approval 7', false],
    ['graft pr merge 7', false],
    ['echo "cambium answer o/r#50 yes"', false],
    ['cambium status', false],
  ]
  for (const [command, want] of cases) assert.equal(answersForPerson(command), want, command)
})
