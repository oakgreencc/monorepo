// @ts-check
// The Live tab's model: where every piece of work is in cambium's graphs right now. The function uses nothing but
// its arguments (no imports, no module state) because page.mjs embeds its source in the page with `toString()`;
// tests call it directly.

/**
 * @typedef {{ key: string, phase: string | null, attempt: number | null, startedAt: string | null }} LiveWork
 * @typedef {{ key: string, at: number }} Resting
 * @typedef {{
 *   name: string, live: Record<string, LiveWork[]>, resting: Record<string, Resting[]>,
 *   edges: Record<string, number>, nodes: Record<string, number>,
 *   liveN: number, restingN: number, recentN: number, hourN: number, lastAt: number | null,
 * }} LiveGraph
 *   `live`: per node, the issues a live worker is on there. `resting`: per node, the other issues still in the loop
 *   whose newest traced step was there, newest first. `edges` (`from>to`, `from` empty for an entry, `to` empty for
 *   an ending) and `nodes`: when each was last moved along or into within `recentMs`. `hourN`: moves in the last hour.
 * @typedef {{ graphs: LiveGraph[], quiet: string[], unplaced: string[], liveN: number, restingN: number, hourN: number }} LiveModel
 *   `graphs`: those holding or moving work, most live workers first, then most resting, then most recent move.
 *   `quiet`: the rest, by name. `unplaced`: issues a live worker is on that no graph could place.
 */

/**
 * @param {{ name: string, entry: { node: string }, nodes: { name: string, running?: boolean }[] }[]} graphs cambium's, from the heartbeat
 * @param {{ graphs: Record<string, { moves: { from: string | null, to: string | null, at: number }[] }>,
 *   at: Record<string, { graph: string, node: string, at: number }> } | null} flow traces' flow, or null with tracing off
 * @param {{ repo: string, issue: number, phase?: string, alive?: boolean, attempt?: number, startedAt?: string }[]} workers the heartbeat's
 * @param {Set<string>} inLoop `owner/name#n` of every issue still in the loop
 * @param {number} now epoch ms
 * @param {{ recentMs?: number }} [opts]
 * @returns {LiveModel}
 */
export function liveModel(graphs, flow, workers, inLoop, now, opts = {}) {
  const recentMs = opts.recentMs ?? 30 * 60_000
  const HOUR = 3_600_000
  /** @type {Map<string, LiveGraph>} */
  const by = new Map()
  for (const g of graphs) {
    by.set(g.name, {
      name: g.name,
      live: {},
      resting: {},
      edges: {},
      nodes: {},
      liveN: 0,
      restingN: 0,
      recentN: 0,
      hourN: 0,
      lastAt: null,
    })
  }
  const at = flow?.at || {}
  /** @type {string[]} */
  const unplaced = []
  const liveKeys = new Set()

  // A live worker runs in a phase named after its graph (task, dispatch, rescue, decide…), held at the graph's
  // `running` node. A graph with no such node places it where its trace last stepped; a phase with no graph of
  // its name falls back to the trace's graph.
  for (const w of workers || []) {
    if (w.alive === false) continue
    const key = `${w.repo}#${w.issue}`
    if (liveKeys.has(key)) continue
    const st = at[key]
    const g = graphs.find((x) => x.name === w.phase) || (st && graphs.find((x) => x.name === st.graph))
    const held = g?.nodes.find((n) => n.running)
    const node = held
      ? held.name
      : g && st && st.graph === g.name && g.nodes.some((n) => n.name === st.node)
        ? st.node
        : null
    if (!g || !node) {
      unplaced.push(key)
      continue
    }
    liveKeys.add(key)
    const lg = /** @type {LiveGraph} */ (by.get(g.name))
    lg.live[node] ??= []
    lg.live[node].push({
      key,
      phase: w.phase || null,
      attempt: w.attempt ?? null,
      startedAt: w.startedAt || null,
    })
    lg.liveN++
  }

  for (const [key, st] of Object.entries(at)) {
    if (liveKeys.has(key) || !inLoop.has(key)) continue
    const lg = by.get(st.graph)
    if (!lg) continue
    lg.resting[st.node] ??= []
    lg.resting[st.node].push({ key, at: st.at })
    lg.restingN++
  }
  for (const lg of by.values()) for (const xs of Object.values(lg.resting)) xs.sort((a, b) => b.at - a.at)

  for (const lg of by.values()) {
    const gf = flow?.graphs?.[lg.name]
    for (const m of gf?.moves || []) {
      if (lg.lastAt == null || m.at > lg.lastAt) lg.lastAt = m.at
      if (m.at >= now - HOUR) lg.hourN++
      if (m.at < now - recentMs) continue
      lg.recentN++
      const id = `${m.from || ''}>${m.to || ''}`
      if (!(lg.edges[id] >= m.at)) lg.edges[id] = m.at
      if (m.to && !(lg.nodes[m.to] >= m.at)) lg.nodes[m.to] = m.at
    }
  }

  const all = [...by.values()]
  const busy = all.filter((x) => x.liveN || x.restingN || x.recentN || x.hourN)
  busy.sort(
    (a, b) =>
      b.liveN - a.liveN || b.restingN - a.restingN || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.name.localeCompare(b.name),
  )
  return {
    graphs: busy,
    quiet: all
      .filter((x) => !busy.includes(x))
      .map((x) => x.name)
      .sort(),
    unplaced,
    liveN: busy.reduce((n, x) => n + x.liveN, 0),
    restingN: busy.reduce((n, x) => n + x.restingN, 0),
    hourN: busy.reduce((n, x) => n + x.hourN, 0),
  }
}
