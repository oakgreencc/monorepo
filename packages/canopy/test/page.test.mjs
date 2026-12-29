// @ts-check
/** The page as served: self-contained, and its inlined view functions really use nothing but each other. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import * as format from '../src/format.mjs'
import * as graphsView from '../src/graphs-view.mjs'
import * as healthView from '../src/health-view.mjs'
import * as inboxActs from '../src/inbox-acts.mjs'
import * as inboxView from '../src/inbox-view.mjs'
import * as intakeView from '../src/intake-view.mjs'
import { INLINED, PAGE } from '../src/page.mjs'
import * as queueView from '../src/queue-view.mjs'
import * as tracesView from '../src/traces-view.mjs'
import * as boardView from '../src/board-view.mjs'
import * as censusView from '../src/census.mjs'
import { iso, viewState, T0 } from './fixtures.mjs'

const VIEWS = {
  format,
  healthView,
  queueView,
  inboxView,
  inboxActs,
  intakeView,
  tracesView,
  graphsView,
  boardView,
  censusView,
}
const script = PAGE.split('<script>')[1].split('</script>')[0]

test('the page is one self-contained document: inline CSS and JS, no outside requests', () => {
  assert.ok(PAGE.startsWith('<!doctype html>'))
  assert.ok(PAGE.includes('<style>') && PAGE.includes('<script>'))
  assert.doesNotMatch(PAGE, /<(script|link)[^>]+(src|href)=/)
  assert.doesNotMatch(PAGE, /https?:\/\/(?!github\.com)[a-z]/i)
  assert.doesNotThrow(() => new Function(script))
  // The rail holds the three jobs; Debug's views are pills drawn into the page.
  for (const v of ['inbox', 'status', 'debug']) assert.ok(PAGE.includes(`id="nav-${v}" data-nav="${v}"`), v)
  for (const t of ['health', 'live', 'graphs', 'traces', 'intake']) assert.ok(script.includes(`'${t}'`), t)
})

test('every view module function and constant is inlined into the page script', () => {
  for (const [name, m] of Object.entries(VIEWS))
    for (const [k, v] of Object.entries(m)) {
      const src = typeof v === 'function' ? String(v) : `const ${k} = ${JSON.stringify(v)}`
      assert.ok(script.includes(src), `${name}.${k}`)
    }
})

test('the inlined view functions run on their own, with nothing from the page around them, as the modules do', () => {
  const names = Object.values(VIEWS).flatMap((m) => Object.keys(m))
  // A context with no DOM and no page helpers: a view function that reached for one would throw here.
  const fns = runInNewContext(`${INLINED}\n;({ ${names.join(', ')} })`, {})
  const s = viewState()
  const json = (/** @type {unknown} */ x) =>
    JSON.parse(JSON.stringify(x, (_, v) => (Object.prototype.toString.call(v) === '[object Map]' ? [...v] : v)))
  const a = queueView.activeWork(s)
  const calls = /** @type {[string, unknown[]][]} */ ([
    ['healthOf', [s]],
    ['headerOf', [s, T0]],
    ['bannersOf', [s, T0]],
    ['tickOf', [s.heartbeat.data, T0]],
    ['slotsOf', [s.heartbeat.data]],
    ['watchRows', [s.heartbeat.data, T0]],
    ['serviceRows', [{ status: 'ok', list: [] }]],
    ['repoRows', [s.heartbeat.data, T0]],
    ['workerRows', [s.heartbeat.data, 5000]],
    ['eventRows', [s.heartbeat.data]],
    ['tabsOf', [s]],
    ['activeWork', [s]],
    ['queueFigures', [s, a, 1, T0]],
    ['costFigure', [s.cost, 10]],
    ['inboxCalm', [s.github]],
    ['panePrs', [s.github.prs, { repo: s.github.prs[0].repo, number: 12 }]],
    ['intakeBadge', [s]],
    ['intakeFigures', [s, T0]],
    ['sourceRows', [s, T0]],
    ['filingRows', [s, T0]],
    ['loopIssues', [s.github]],
    ['census', [s, T0]],
    ['timelineModel', [{ ticks: [{ at: new Date(T0 - 6e4).toISOString(), ok: true }] }, T0 - 864e5, T0]],
    ['backlogAge', [s.github.columns, T0]],
    ['inboxActs', [{}, { type: 'send', key: 'o/r#1', kind: 'done', at: iso(T0) }]],
    ['actionsOf', ['comment', { labels: ['q:human'] }]],
  ])
  for (const [name, args] of calls) {
    const mod = Object.values(VIEWS).find((m) => name in m)
    assert.deepEqual(json(fns[name](...args)), json(/** @type {any} */ (mod)[name](...args)), name)
  }
})

test('a click in the reading pane or answer box does not reselect the row and steal focus back to the list', () => {
  // The pane <section> and the answer <textarea> carry data-key as rows do; only a list row's click selects.
  assert.match(script, /closest\('[^']*\.row\[data-key\][^']*'\)/)
  assert.doesNotMatch(script, /closest\('(?:[^']*,)?\[data-key\][^']*'\)/)
})
