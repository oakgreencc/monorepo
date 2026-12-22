// @ts-check
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { costByDay, costIndex, withCosts } from '../src/cost.mjs'
import { judge } from '../src/heartbeat.mjs'
import { facetsOf, inboxGroups, inboxItems, inboxStats } from '../src/inbox.mjs'
import { paneParts, whyOf } from '../src/inbox-view.mjs'
import { costChipOf, costFigure, needsYou } from '../src/queue-view.mjs'
import { buildState } from '../src/server.mjs'
import { boardQueues, group } from './board.mjs'
import { graphqlAnswer, heartbeat, T0 } from './fixtures.mjs'

const REPO = 'oakgreencc/monorepo'

const tally = (/** @type {number} */ usd, runs = 1) => ({
  usd,
  input: 1,
  output: 1,
  cacheRead: 1,
  cacheCreation: 1,
  runs,
})
/** A heartbeat issue cost line as cambium writes it. */
const line = (
  /** @type {number} */ number,
  /** @type {Record<string, number>} */ by,
  flagged = false,
  labels = ['q:task'],
) => {
  const t = Object.values(by).reduce((n, v) => n + v, 0)
  return {
    number,
    title: `Issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    labels,
    cost: {
      total: tally(t, Object.keys(by).length),
      triage: tally(by.triage ?? 0, by.triage ? 1 : 0),
      task: tally(by.task ?? 0, by.task ? 1 : 0),
      rescue: tally(by.rescue ?? 0, by.rescue ? 1 : 0),
      lastLog: '/l/x.out.log',
    },
    flagged,
  }
}

const withCostRepos = () =>
  heartbeat({
    costFlagUsd: 10,
    repos: [
      {
        slug: REPO,
        ok: true,
        error: null,
        counts: null,
        cost: {
          issues: [
            line(2, { triage: 0.5, task: 3 }),
            line(4, { task: 1.25 }, false, ['q:human', 'why:budget']),
            line(17, { task: 14, triage: 0.5 }, true, ['q:task', 'priority:high']),
          ],
          days: [
            { day: '2026-11-15', triage: 0.5, task: 3, rescue: 0, total: 3.5 },
            { day: '2026-11-16', triage: 0.5, task: 15.25, rescue: 0.2, total: 15.95 },
            { day: '2026-11-01', triage: 9, task: 9, rescue: 9, total: 27 },
          ],
        },
      },
      {
        slug: 'oakgreencc/other',
        ok: true,
        error: null,
        counts: null,
        cost: { issues: [], days: [{ day: '2026-11-16', triage: 1, task: 0, rescue: 0, total: 1 }] },
      },
    ],
  })

test('the heartbeat keeps repos[].cost and costFlagUsd; an older one without them reads as none', () => {
  const d = judge(withCostRepos(), { now: T0 }).data
  assert.equal(d.costFlagUsd, 10)
  assert.equal(d.repos[0].cost.issues.length, 3)
  const old = judge(heartbeat(), { now: T0 }).data
  assert.deepEqual(old.repos[0].cost, { issues: [], days: [] })
  assert.equal(old.costFlagUsd, null)
})

test('costIndex and withCosts: items gain per-issue cost by phase; flagged ones outside the Inbox become candidates', () => {
  const d = judge(withCostRepos(), { now: T0 }).data
  assert.deepEqual(costIndex(d).get(`${REPO}#2`)?.cost, {
    usd: 3.5,
    triage: 0.5,
    task: 3,
    rescue: 0,
    runs: 2,
    flagged: false,
  })
  const gh = withCosts(group(graphqlAnswer(), REPO), d)
  const task2 = gh.columns.task.find((i) => i.number === 2)
  assert.equal(task2.cost.usd, 3.5)
  assert.equal(gh.columns.intake[0].cost, null, 'no cost reported')
  assert.equal(gh.columns.human[0].cost.task, 1.25)
  assert.deepEqual(
    gh.flagged.map((i) => [i.number, i.priority, i.cost.task, i.cost.flagged]),
    [[17, 'high', 14, true]],
  )
  assert.deepEqual(withCosts(group(graphqlAnswer(), REPO), null).flagged, [], 'no heartbeat: no costs')
})

test('a flagged issue held by an open blocker waits for that, not for you', () => {
  const d = judge(withCostRepos(), { now: T0 }).data
  const gh = group(graphqlAnswer(), REPO)
  const item = { repo: REPO, number: 17, wait: { kind: 'blocked', reason: null, until: null, blockers: [] } }
  const columns = /** @type {any} */ ({ ...gh.columns, waiting: [item] })
  assert.deepEqual(withCosts({ ...gh, columns }, d).flagged, [])
})

test('a flagged issue already in q:human is tagged flag:cost there, not listed twice', () => {
  const d = judge(withCostRepos(), { now: T0 }).data
  d.repos[0].cost.issues[1].flagged = true // #4, in q:human
  const gh = withCosts(group(graphqlAnswer(), REPO), d)
  const items = inboxItems(gh)
  assert.deepEqual(
    items.map((i) => [i.number, i.kind]),
    [
      [4, 'human'],
      [7, 'stranded'],
      [17, 'cost'],
    ],
  )
  assert.ok(items[0].tags.includes('flag:cost'))
  assert.ok(!items[1].tags.includes('flag:cost'), 'the stranded #7 reports no cost')
  assert.deepEqual(items[2].tags.slice(0, 2), ['kind:cost', 'flag:cost'])
  const kinds = facetsOf(items, new Set()).find((f) => f.facet === 'kind')
  assert.deepEqual(
    kinds?.tags.map((t) => t.id),
    ['kind:human', 'kind:stranded', 'kind:cost'],
  )
  const flag = facetsOf(items, new Set()).find((f) => f.facet === 'flag')
  assert.deepEqual(
    flag?.tags.map((t) => [t.id, t.n]),
    [['flag:cost', 2]],
  )
  assert.deepEqual(
    inboxGroups(items).map((g) => [g.id, g.items.map((i) => i.number)]),
    [
      ['session', [4, 17]],
      ['stranded', [7]],
    ],
    'session candidates, and a flagged q:human issue, go under Needs a session',
  )
  const st = inboxStats(items, T0)
  assert.equal(st.total, 3)
  assert.deepEqual(st.reasons.at(-1), { key: 'why:~cost', label: 'over budget', n: 1, tag: 'kind:cost' })
})

test('costByDay: the last N UTC days summed over repos, by phase, with no gaps', () => {
  const d = judge(withCostRepos(), { now: T0 }).data
  assert.deepEqual(costByDay(d, T0, 3), [
    { day: '2026-11-14', triage: 0, task: 0, rescue: 0, total: 0 },
    { day: '2026-11-15', triage: 0.5, task: 3, rescue: 0, total: 3.5 },
    { day: '2026-11-16', triage: 1.5, task: 15.25, rescue: 0.2, total: 16.95 },
  ])
  assert.equal(costByDay(null, T0).length, 7)
})

async function costState() {
  const path = join(mkdtempSync(join(tmpdir(), 'canopy-')), 'state.json')
  writeFileSync(path, JSON.stringify(withCostRepos()))
  return buildState({
    statePath: path,
    repos: [REPO],
    queues: boardQueues(() => graphqlAnswer()),
    now: () => T0,
  })
}

test('/api/state carries item costs, session candidates and the per-day cost by phase', async () => {
  const s = await costState()
  assert.equal(s.github.columns.task.find((i) => i.number === 2)?.cost?.usd, 3.5)
  assert.deepEqual(
    s.github.flagged.map((i) => i.number),
    [17],
  )
  assert.equal(s.cost.flagUsd, 10)
  assert.equal(s.cost.days.length, 7)
  assert.equal(s.cost.days.at(-1)?.task, 15.25)
})

test('the page draws cost chips, the per-day cost figure and session candidates from /api/state', async () => {
  const s = /** @type {any} */ (await costState())
  const task = s.github.columns.task.find((/** @type {any} */ i) => i.number === 2)
  assert.deepEqual(costChipOf(task.cost), {
    text: '$3.50',
    title: 'Spent on this issue so far: triage $0.50 · task $3.00',
    flagged: false,
  })
  const flagged = s.github.flagged[0]
  assert.equal(costChipOf(flagged.cost)?.flagged, true)
  assert.match(String(costChipOf(flagged.cost)?.title), /over the threshold with no merged PR\.$/)
  assert.equal(costChipOf(null), null)
  assert.equal(
    needsYou(s.github),
    s.github.columns.human.length + s.github.stranded.length + 1,
    'a session candidate needs you',
  )
  assert.deepEqual(whyOf({ kind: 'cost' }), ['why', 'session candidate'])

  const fig = costFigure(s.cost, s.cost.flagUsd)
  assert.equal(fig.days?.length, 7)
  assert.equal(fig.sub, 'last 7 days by phase · $20')
  assert.deepEqual(
    fig.days?.at(-1)?.segs.map((x) => x.c),
    ['var(--warn)', 'var(--flow-3)', 'var(--flow-1)'],
    'rescue on top, triage at the foot',
  )
  assert.equal(
    fig.days?.at(-1)?.segs.find((x) => x.c === 'var(--flow-3)')?.px,
    27,
    'heights are out of 30px for the biggest day total ($16.95)',
  )
  assert.deepEqual(
    fig.parts?.map((p) => [p.label, p.n]),
    [
      ['Triage', '$2.00'],
      ['Task', '$18'],
      ['Rescue', '$0.20'],
    ],
  )
  assert.equal(fig.flag, 'Task spend over $10 without a merged PR is flagged in the Inbox.')
  assert.deepEqual(costFigure(null, null), {
    note: 'This canopy server sends no cost figures; restart it to pick up the new version.',
  })
  assert.deepEqual(costFigure({ days: [], flagUsd: null }, null), { note: 'cambium reports no cost yet.' })

  const pane = paneParts({ ...flagged, kind: 'cost' }, null, undefined, 10, T0).find((p) => p.kind === 'cost')
  assert.equal(
    pane.text,
    'task workers have spent $14 on this issue, over the $10 threshold, with no merged PR. More attempts may not get it there; consider working it in a session.',
  )
})
