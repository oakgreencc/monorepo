// @ts-check
/** The Inbox tab's model beyond the list: the calm states, the selection, the menus, the figures and the pane. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { facetsOf, inboxItems, inboxStats } from '../src/inbox.mjs'
import {
  chosenTags,
  filterMenus,
  inboxCalm,
  inboxFigures,
  lensOf,
  paneHead,
  paneParts,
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
    { kind: 'error', lead: "Couldn't read this issue from GitHub: ", error: 'boom', shown: '. ' },
  ])
  assert.deepEqual(paneParts(budget, null, { data, error: 'boom', fetchedAt: iso(T0 - 60_000) }, 10, T0)[0], {
    kind: 'error',
    lead: "Couldn't refresh this issue: ",
    error: 'boom',
    shown: '. Showing what canopy read 60s ago. ',
  })
  assert.equal(paneParts(budget, null, { data, stale: 'rate limited', fetchedAt: iso(T0) }, 10, T0)[0].kind, 'stale')
  assert.deepEqual(kinds(null, { data: null, loading: true }, /** @type {any} */ ({ number: 3 })), ['gone', 'reading'])
})

test('paneHead: why it is here, who opened it, when it moved, and a stranded issue’s closed PR', () => {
  const gh = viewState().github
  const m = paneHead(gh.stranded[0], { author: 'ann', createdAt: iso(T0 - 60_000) }, T0)
  assert.deepEqual(m.why, ['why', 'PR closed'])
  assert.deepEqual(m.opened, { author: 'ann', ago: '60s ago', at: iso(T0 - 60_000) })
  assert.equal(m.moved?.text.startsWith('PR closed '), true)
  assert.deepEqual(m.pr, { url: 'https://github.com/oakgreencc/monorepo/pull/30', text: '#30', branch: 'agent/8' })
  const left = paneHead(null, null, T0)
  assert.deepEqual(
    [left.why, left.lens, left.opened, left.moved, left.pr],
    [['why', 'left the inbox'], null, null, null, null],
  )
})
