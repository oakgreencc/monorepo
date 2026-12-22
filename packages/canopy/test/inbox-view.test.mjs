// @ts-check
/** The Inbox tab's model beyond the list: the calm states, the selection, the menus, the figures and the pane. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { facetsOf, inboxItems, inboxStats } from '../src/inbox.mjs'
import {
  askCard,
  chosenTags,
  filterMenus,
  inboxCalm,
  inboxFigures,
  lensOf,
  paneHead,
  paneParts,
  panePrs,
  pickSelected,
  tagText,
  whyOf,
} from '../src/inbox-view.mjs'
import { iso, T0, viewState } from './fixtures.mjs'

test('inboxCalm: null while something needs you; else no repos, a failed read, or calm with the queue', () => {
  const gh = viewState().github
  assert.equal(inboxCalm(gh), null)
  const calm = { ...gh, columns: { ...gh.columns, human: [] }, stranded: [], flagged: [] }
  assert.deepEqual(inboxCalm(calm), {
    title: 'Nothing needs you.',
    text: '7 issues queued · 3 agent PRs open · ',
    queue: true,
  })
  assert.deepEqual(inboxCalm({ ...calm, repos: [] }), {
    title: 'No repositories to read.',
    text: "Pass --repo owner/name to canopy, or list repos in cambium's config.",
    queue: false,
  })
  assert.deepEqual(inboxCalm({ ...calm, repos: [{ slug: 'a/b', ok: false }] }), {
    title: 'The inbox may be incomplete.',
    text: 'GitHub read failed for a/b; see the error above.',
    queue: false,
  })
})

test('pickSelected: the selection holds, a read issue that left stays open, else the first shown', () => {
  const all = [{ key: 'a' }, { key: 'b' }, { key: 'c' }]
  const shown = all.slice(1)
  assert.deepEqual(pickSelected(all, shown, 'c', false), { sel: shown[1], key: 'c', gone: false, moved: false })
  assert.deepEqual(pickSelected(all, shown, 'gone', true), { sel: null, key: 'gone', gone: true, moved: false })
  assert.deepEqual(
    pickSelected(all, shown, 'gone', false),
    { sel: shown[0], key: 'b', gone: false, moved: true },
    'never read: move on',
  )
  assert.deepEqual(
    pickSelected(all, shown, 'a', true),
    { sel: shown[0], key: 'b', gone: false, moved: true },
    'filtered out, still in the inbox',
  )
  assert.deepEqual(pickSelected(all, [], null, false), { sel: null, key: null, gone: false, moved: true })
})

test('tagText, whyOf, lensOf: the words for tags, reasons and lenses', () => {
  assert.equal(tagText({ id: 'kind:human' }), 'q:human')
  assert.equal(tagText({ id: 'kind:cost' }), 'session candidate')
  assert.equal(tagText({ id: 'flag:cost' }), 'over budget')
  assert.equal(tagText({ id: 'label:bug', value: 'bug' }), 'bug')
  assert.equal(tagText({ id: 'why:budget', value: 'budget' }), 'why:budget')
  assert.deepEqual(whyOf({ kind: 'stranded' }), ['why', 'PR closed'])
  assert.deepEqual(whyOf({ why: 'budget' }), ['why', 'why:budget'])
  assert.deepEqual(whyOf({}), ['faint', 'no why: label'])
  assert.equal(lensOf({ decide: { lens: 'product' } }), 'lens:product')
  assert.equal(lensOf({}), null)
})

test('filterMenus and chosenTags: a menu per facet, its button summary, and chips for the tags on', () => {
  const items = inboxItems(viewState().github)
  const tags = new Set(['kind:human', 'why:budget', 'why:decide', 'label:gone'])
  const facets = facetsOf(items, tags)
  const menus = filterMenus(facets)
  const kind = menus.find((m) => m.facet === 'kind')
  assert.deepEqual([kind?.name, kind?.on, kind?.summary], ['Kind', 1, 'q:human'])
  assert.equal(kind?.opts.find((o) => o.id === 'kind:human')?.title, 'In the Human Queue (q:human)')
  const why = menus.find((m) => m.facet === 'why')
  assert.deepEqual([why?.name, why?.on, why?.summary], ['Reason', 2, '2'])
  assert.deepEqual(chosenTags([...tags], facets), [
    { id: 'kind:human', text: 'q:human' },
    { id: 'why:budget', text: 'why:budget' },
    { id: 'why:decide', text: 'why:decide' },
    { id: 'label:gone', text: 'gone' },
  ])
})

test('inboxFigures: the total and oldest, coloured reasons and priorities, and issue age columns', () => {
  const items = inboxItems(viewState().github)
  const m = inboxFigures(inboxStats(items, T0), true, T0)
  assert.equal(m.total, 4)
  assert.equal(m.oldest?.text, 'oldest opened 9h ago')
  assert.deepEqual(m.repos, [{ n: 4, owner: ' oakgreencc' }])
  const colour = Object.fromEntries(m.reasons.map((p) => [p.key, p.c]))
  assert.equal(colour['why:~stranded'], 'var(--err)')
  assert.ok(
    m.priorities.every((p) => p.c === 'var(--bar)'),
    'no priority: the empty colour',
  )
  assert.equal(m.opened.find((p) => p.n)?.px, 30, 'the tallest column fills its 30px')
  assert.ok(m.opened.filter((p) => !p.n).every((p) => p.px === null))
  assert.equal(inboxFigures(inboxStats(items, T0), false, T0).repos, null)
})

test('paneParts: the parts the pane shows, from the item and its read', () => {
  const gh = viewState().github
  const [budget, decide] = gh.columns.human
  const kinds = (/** @type {any} */ sel, /** @type {any} */ d, gone = null) =>
    paneParts(sel, gone, d, 10, T0).map((p) => p.kind)
  assert.deepEqual(kinds(decide, undefined), ['decide', 'reading'])
  const brief = { path: '/b/issue-3.md', command: 'claude x', link: null }
  assert.deepEqual(paneParts({ ...budget, brief }, null, undefined, 10, T0)[0], {
    kind: 'session',
    command: 'claude x',
    link: null,
    path: '/b/issue-3.md',
  })
  const stranded = paneParts(gh.stranded[0], null, undefined, 10, T0)
  assert.equal(stranded[0].text.slice(0, 40), 'agent PR #30 closed unmerged 2h ago and ')
  const data = { body: ' ', status: { body: 's' }, comments: [{}, {}], earlier: 3 }
  assert.deepEqual(paneParts(budget, null, { data, fetchedAt: iso(T0) }, 10, T0), [
    { kind: 'status' },
    { kind: 'description', empty: true },
    { kind: 'comments', count: 'latest 2 of 5', earlier: '3 earlier comments on GitHub' },
  ])
  assert.deepEqual(paneParts(budget, null, { data: null, error: 'boom', loading: false }, 10, T0), [
    { kind: 'error', lead: "Couldn't read this issue from cambium: ", error: 'boom', shown: '. ' },
  ])
  assert.deepEqual(paneParts(budget, null, { data, error: 'boom', fetchedAt: iso(T0 - 60_000) }, 10, T0)[0], {
    kind: 'error',
    lead: "Couldn't refresh this issue: ",
    error: 'boom',
    shown: '. Showing what cambium read 60s ago. ',
  })
  assert.deepEqual(
    paneParts(budget, null, { data, stale: 'cambium is down.', fetchedAt: iso(T0 - 120_000) }, 10, T0)[0],
    {
      kind: 'stale',
      error: 'cambium is down.',
      shown: ' Read 2m ago.',
    },
  )
  assert.deepEqual(kinds(null, { data: null, loading: true }, /** @type {any} */ ({ number: 3 })), ['gone', 'reading'])
})

test('paneHead: why it is here, who opened it, when it moved, and a stranded issue’s closed PR', () => {
  const gh = viewState().github
  const m = paneHead(gh.stranded[0], { author: 'ann', createdAt: iso(T0 - 60_000) }, T0)
  assert.deepEqual(m.why, ['why', 'PR closed'])
  assert.deepEqual(m.opened, { author: 'ann', ago: '60s ago', at: iso(T0 - 60_000) })
  assert.equal(m.moved?.text.startsWith('PR closed '), true)
  assert.deepEqual(m.pr, { url: 'https://github.com/oakgreencc/monorepo/pull/30', text: '#30', branch: 'agent/8' })
  assert.equal(m.read, null, 'no read time given')
  const read = paneHead(gh.stranded[0], { author: 'ann' }, T0, iso(T0 - 30_000)).read
  assert.equal(read?.text, 'read by cambium 30s ago')
  const left = paneHead(null, null, T0)
  assert.deepEqual(
    [left.why, left.lens, left.opened, left.moved, left.pr],
    [['why', 'left the inbox'], null, null, null, null],
  )
})

test('panePrs: every open PR of the issue, with its state and checks; none from another repo, none when there is none', () => {
  const repo = 'oakgreencc/monorepo'
  const pr = (/** @type {number} */ number, /** @type {number[]} */ closes, extra = {}) => ({
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    closes,
    draft: false,
    checks: 'SUCCESS',
    tally: { passed: 3, failed: 0, pending: 0 },
    ...extra,
  })
  const prs = [
    pr(20, [1]),
    pr(21, [2]),
    pr(22, [5, 2], { checks: 'FAILURE', tally: { passed: 1, failed: 1, pending: 0 } }),
    pr(23, [3], { draft: true, checks: null, tally: null }),
    pr(24, [1, 4], { repo: 'oakgreencc/other' }),
  ]
  const of = (/** @type {number} */ number) => panePrs(prs, { repo, number })
  assert.deepEqual(of(1), [
    {
      url: `https://github.com/${repo}/pull/20`,
      number: 20,
      title: 'PR 20',
      state: 'open',
      checks: [['ok', '3 of 3 checks pass']],
    },
  ])
  assert.deepEqual(
    of(2).map((p) => [p.number, p.checks]),
    [
      [21, [['ok', '3 of 3 checks pass']]],
      [
        22,
        [
          [null, '1 of 2 checks pass'],
          ['err', '1 failing'],
        ],
      ],
    ],
  )
  assert.deepEqual(
    of(3).map((p) => [p.state, p.checks]),
    [['draft', [['faint', 'no checks reported']]]],
  )
  assert.deepEqual(of(4), [])
})

test('askCard: a decision leads with its question and choices, a chore or check with its steps', () => {
  const options = [
    { label: 'Small', detail: 'Name only' },
    { label: 'Full', detail: 'With OAuth' },
  ]
  const d = askCard('comment', { kind: 'decide', question: 'Which scope?', options, recommendation: 'Small' })
  assert.equal(d.title, 'Decide')
  assert.equal(d.question, 'Which scope?')
  assert.deepEqual(d.options, options)
  assert.equal(d.recommendation, 'Small')
  assert.equal(d.after, null)
  assert.equal(d.steps, false)

  const steps = '1. Open the Console\n2. Add testers'
  const c = askCard('chores', { kind: 'chore', question: steps, options: [], recommendation: null })
  assert.equal(c.title, 'What to do')
  assert.equal(c.question, steps)
  assert.equal(c.steps, true)
  assert.match(String(c.after), /Mark it done/)
  assert.equal(c.text, null)

  const v = askCard('chores', { kind: 'verify', question: 'Does the push arrive?', options: [], recommendation: null })
  assert.equal(v.title, 'Check this')
  assert.match(String(v.after), /what you saw/)
})

test('askCard: with no typed ask, one sentence for the group and the hand-off reason folded under it', () => {
  const reading = askCard('chores', undefined)
  assert.equal(reading.title, 'What to do')
  assert.equal(reading.question, null)
  assert.match(String(reading.text), /description below/)
  assert.equal(reading.more, null)
  assert.equal(reading.steps, false, 'no steps to lay out until the ask is read')

  const note = 'deferred 8 times. Long note.'
  const untyped = askCard('other', { kind: null, question: note, options: [], recommendation: null })
  assert.equal(untyped.title, 'What is needed')
  assert.equal(untyped.question, null)
  assert.match(String(untyped.text), /without a specific question/)
  assert.equal(untyped.more, note)

  assert.equal(askCard('stranded', null).title, 'Send it back, or let it go')
  assert.equal(askCard('session', null).placeholder, 'Your answer, as cambium should read it…')
})
