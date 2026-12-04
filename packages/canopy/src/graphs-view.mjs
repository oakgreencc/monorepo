// @ts-check
// The Graphs and Live tabs' model beyond the layout (graph-layout.mjs) and who is where (live.mjs): which issues are
// still in the loop and where each last stepped, the drawer's list, the replay's schedule, a node's details card, and
// the Live tab's words. Pure functions of their arguments, format.mjs and queue-view.mjs, because page.mjs inlines
// their source with `toString()`; tests call them directly.
import { ago, dur, plural } from './format.mjs'
import { issueKey, strandedOf } from './queue-view.mjs'

/** An edge's id: `from>to`, either side empty for the entry or the end. @param {string | null} from @param {string | null} to */
export function edgeId(from, to) {
  return (from || '') + '>' + (to || '')
}

/** The traces' graph flow, or null when tracing is off or unreadable. @param {any} s /api/state */
export function traceFlow(s) {
  return s.traces && s.traces.status === 'ok' && s.traces.flow ? s.traces.flow : null
}

/**
 * Issues still in the loop, by `owner/name#n`: queued, running, waiting on a human, stranded, or closed by an open
 * agent PR (that one named by the PR's title).
 * @param {any} gh /api/state's `github`
 * @returns {Map<string, any>}
 */
export function loopIssues(gh) {
  const m = new Map()
  for (const k of ['intake', 'waiting', 'task', 'running', 'human', 'promote'])
    for (const i of gh.columns[k] || []) m.set(issueKey(i.repo, i.number), i)
  for (const i of strandedOf(gh)) m.set(issueKey(i.repo, i.number), i)
  for (const p of gh.prs)
    for (const n of p.closes || [])
      if (!m.has(issueKey(p.repo, n)))
        m.set(issueKey(p.repo, n), {
          repo: p.repo,
          number: n,
          title: p.title,
          url: 'https://github.com/' + p.repo + '/issues/' + n,
        })
  return m
}

/**
 * Per node of `graph`, the issues still in the loop whose newest traced step was there, newest first.
 * @param {any} flow traces' flow, or null @param {string} graph @param {Map<string, unknown>} inLoop
 * @returns {Record<string, { key: string, at: number }[]>}
 */
export function hereNow(flow, graph, inLoop) {
  /** @type {Record<string, { key: string, at: number }[]>} */
  const by = {}
  if (!flow) return by
  for (const [k, st] of Object.entries(flow.at || {})) {
    const s = /** @type {any} */ (st)
    if (s.graph !== graph || !inLoop.has(k)) continue
    if (!by[s.node]) by[s.node] = []
    by[s.node].push({ key: k, at: s.at })
  }
  for (const xs of Object.values(by)) xs.sort((a, b) => b.at - a.at)
  return by
}

/** @param {Record<string, unknown[]>} by */
export function countHere(by) {
  return Object.values(by).reduce((n, xs) => n + xs.length, 0)
}

/** A node whose only way on is the end: a move into it carries on through its stub. @param {any} g @param {string} node */
export function onlyEnds(g, node) {
  const outs = g.edges.filter((/** @type {any} */ e) => e.from === node)
  return outs.length > 0 && outs.every((/** @type {any} */ e) => e.to === null)
}

/** Moves along each edge in the window, by edge id, and the most on any one. @param {any} gf the graph's flow, or null */
export function trafficOf(gf) {
  const by = new Map((gf ? gf.edges : []).map((/** @type {any} */ e) => [edgeId(e.from, e.to), e.n]))
  return { by, max: Math.max(1, ...by.values()) }
}

/**
 * The drawer's list: each graph's name, version, about, size, how many issues in the loop last stepped in it, and
 * its moves today.
 * @param {any[]} graphs @param {any} flow @param {Map<string, unknown>} inLoop
 */
export function drawerItems(graphs, flow, inLoop) {
  return graphs.map((g) => {
    const gf = flow && flow.graphs[g.name],
      here = countHere(hereNow(flow, g.name, inLoop)),
      waits = g.nodes.filter((/** @type {any} */ n) => n.kind === 'wait').length
    return {
      name: g.name,
      version: g.version != null ? 'v' + g.version : null,
      about: g.about || null,
      size: plural(g.nodes.length, 'node', 'nodes') + (waits ? ' · ' + plural(waits, 'wait', 'waits') : ''),
      here: here || null,
      moves: gf ? plural(gf.total, 'move', 'moves') + ' today' : null,
    }
  })
}

/**
 * What the replay plays: the real moves in the window, each at its place in a `loopMs` loop, or, with none, a walk
 * along every edge breadth-first from the entry, one every 650ms.
 * @param {any} gf the graph's flow, or null @param {any} flow @param {any} g @param {number} now @param {number} loopMs
 */
export function replaySchedule(gf, flow, g, now, loopMs) {
  if (gf && gf.moves.length) {
    const t0 = now - flow.sinceMs
    return {
      mode: 'replay',
      loop: loopMs,
      moves: gf.moves.map((/** @type {any} */ m) => ({
        ...m,
        phase: Math.max(0, Math.min(1, (m.at - t0) / flow.sinceMs)) * loopMs,
      })),
    }
  }
  /** @type {{ from: string | null, to: string | null }[]} */
  const order = [{ from: null, to: g.entry.node }]
  const seen = new Set([null, g.entry.node]),
    queue = [g.entry.node]
  while (queue.length) {
    const v = queue.shift()
    for (const e of g.edges.filter((/** @type {any} */ x) => x.from === v)) {
      if (order.some((o) => o.from === e.from && o.to === e.to)) continue
      order.push({ from: e.from, to: e.to })
      if (e.to !== null && !seen.has(e.to)) {
        seen.add(e.to)
        queue.push(e.to)
      }
    }
  }
  const STEP = 650
  return {
    mode: 'paths',
    loop: order.length * STEP + 1600,
    moves: order.map((m, i) => ({ ...m, phase: i * STEP, walk: true })),
  }
}

/**
 * The replay bar's words and timeline ticks; with no moves to replay, `why` says so.
 * @param {any} gf @param {any} flow @param {string | null} tracesMessage @param {number} now
 */
export function replayBar(gf, flow, tracesMessage, now) {
  if (gf && gf.moves.length) {
    const span = flow.sinceMs,
      t0 = now - span
    return {
      why: null,
      span: dur(span),
      ticks: gf.moves.map((/** @type {any} */ m) => ({
        err: !!m.error,
        left: Math.max(0, Math.min(100, ((m.at - t0) / span) * 100)).toFixed(2) + '%',
      })),
      shown:
        gf.total > gf.moves.length
          ? 'the newest ' + gf.moves.length + ' of ' + gf.total + ' moves'
          : plural(gf.total, 'move', 'moves'),
    }
  }
  const why = !flow
    ? (tracesMessage || 'Tracing is off') + ', so there are no real moves to replay.'
    : 'No moves through this graph were traced in the last ' + dur(flow.sinceMs) + '.'
  return { why: why + ' Showing every path an issue can take instead.' }
}

/**
 * A node's details card: its kind and about, the labels an issue resting there carries, its visits, who last stepped
 * there (the newest six), and the edges out (tried in order) and in, each with its moves. The entry's card says
 * where issues enter and how many did.
 * @param {any} g @param {any} gf @param {any} flow @param {string} id a node, or "\u0000start" for the entry
 * @param {{ key: string, at: number }[]} here @param {Map<string, any>} issues @param {number} now
 */
export function nodeTip(g, gf, flow, id, here, issues, now) {
  const SHOW = 6
  const { by } = trafficOf(gf)
  if (id === '\u0000start') {
    const n = gf
      ? gf.edges
          .filter((/** @type {any} */ e) => e.from === null)
          .reduce((/** @type {number} */ s, /** @type {any} */ e) => s + e.n, 0)
      : null
    return {
      entry: true,
      node: g.entry.node,
      queue: g.entry.queue || null,
      window: flow ? 'Last ' + dur(flow.sinceMs) : null,
      n,
      word: n != null ? (n === 1 ? 'entry' : 'entries') : null,
    }
  }
  const d = g.nodes.find((/** @type {any} */ x) => x.name === id)
  const st = gf && gf.nodes[id]
  const cond = (/** @type {any} */ e) => e.when || null
  return {
    entry: false,
    name: d.name,
    kind: d.kind,
    isEntry: g.entry.node === id,
    about: d.about || null,
    queue: d.queue || null,
    running: !!d.running,
    window: flow ? 'Last ' + dur(flow.sinceMs) : 'Traffic',
    visits: !flow
      ? { note: 'Tracing is off, so there are no visits to count.' }
      : !st
        ? { note: 'No visits in the last ' + dur(flow.sinceMs) + '.' }
        : {
            note: null,
            n: st.visits,
            word: st.visits === 1 ? 'visit' : 'visits',
            errors: st.errors || null,
            median:
              st.medianMs != null
                ? {
                    text: dur(st.medianMs),
                    word: d.kind === 'wait' ? 'median wait' : 'median run',
                    title: d.kind === 'wait' ? 'Median time an issue waited here' : 'Median time this step took',
                  }
                : null,
            last: st.lastAt
              ? { text: 'last ' + ago(new Date(st.lastAt).toISOString(), now), at: new Date(st.lastAt).toISOString() }
              : null,
          },
    here: here.slice(0, SHOW).map((x) => {
      const i = issues.get(x.key),
        [repo, n] = x.key.split('#')
      return {
        url: (i && i.url) || null,
        n: '#' + n + ' ',
        title: i ? i.title : repo,
        hover: i ? i.title : x.key,
        ago: ago(new Date(x.at).toISOString(), now),
        at: new Date(x.at).toISOString(),
      }
    }),
    hereN: here.length,
    more: here.length > SHOW ? here.length - SHOW + ' more' : null,
    outs: g.edges
      .filter((/** @type {any} */ e) => e.from === id)
      .map((/** @type {any} */ e) => ({ to: e.to, when: cond(e), n: by.get(edgeId(id, e.to)) || null })),
    ins: [
      ...(g.entry.node === id
        ? [{ from: null, entry: g.entry.queue || '', when: null, n: by.get(edgeId(null, id)) || null }]
        : []),
      ...g.edges
        .filter((/** @type {any} */ e) => e.to === id)
        .map((/** @type {any} */ e) => ({
          from: e.from,
          entry: null,
          when: cond(e),
          n: by.get(edgeId(e.from, id)) || null,
        })),
    ],
  }
}

/**
 * A Live panel's head figures: when it last moved, in words.
 * @param {{ hourN: number, lastAt: number | null }} lg a liveModel graph @param {number} now
 */
export function liveWhen(lg, now) {
  return lg.hourN
    ? plural(lg.hourN, 'move', 'moves') + ' in the last hour'
    : lg.lastAt
      ? 'last move ' + ago(new Date(lg.lastAt).toISOString(), now)
      : 'no moves traced'
}

/**
 * A Live node's label: its name, who is worked on there now, who rests there (the newest three) and its last move.
 * @param {string} name @param {{ key: string }[]} live @param {{ key: string }[]} rest @param {number | undefined} t
 * @param {number} now
 */
export function liveNodeLabel(name, live, rest, t, now) {
  const num = (/** @type {{ key: string }} */ w) => '#' + w.key.split('#')[1]
  const parts = [name]
  if (live.length)
    parts.push(plural(live.length, 'issue', 'issues') + ' being worked here now: ' + live.map(num).join(', '))
  if (rest.length) parts.push(rest.length + ' resting here (last step), newest ' + rest.slice(0, 3).map(num).join(', '))
  if (t) parts.push('last move ' + ago(new Date(t).toISOString(), now))
  return parts.join(' · ')
}

/**
 * A live worker's flag tip: the issue, its title (unless an orphan), the attempt and when it started.
 * @param {{ key: string, attempt: number | null, startedAt: string | null }} w @param {any} i the issue in the loop, or undefined
 * @param {number} now
 */
export function liveFlagTip(w, i, now) {
  return (
    w.key +
    (i && i.title && !i.orphan ? ': ' + i.title : '') +
    (w.attempt != null ? ' · attempt ' + w.attempt : '') +
    (w.startedAt ? ' · started ' + ago(w.startedAt, now) : '')
  )
}
