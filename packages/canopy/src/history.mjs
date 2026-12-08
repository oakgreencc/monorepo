// @ts-check
/**
 * canopy's own timeline, so the page can draw the last day (or week) without traces: samples of the census, cambium's
 * ticks, warnings and errors, when each item first needed you, merges, worker lifetimes, and canopy's own actions.
 * Kept 7 days in memory and in `<oakgreen home>/canopy/history.jsonl` (one record per line, appended as they come,
 * rewritten without the expired ones about once an hour). Nothing here touches the disk synchronously.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { census as censusOf } from './census.mjs'

export const KEEP_MS = 7 * 24 * 3_600_000
/** A sample is written when a figure changes, else at least this often. */
export const SAMPLE_EVERY_MS = 5 * 60_000
/** The file is rewritten without expired records about this often. */
export const COMPACT_EVERY_MS = 3_600_000
export const MAX_HOURS = 168

/**
 * @typedef {{ at: string, needsYou: number, working: number, ready: number, parked: number, release: number,
 *   readOk: boolean }} Sample
 * @typedef {{ at: string, n: number | null, ok: boolean, ms: number | null }} Tick
 * @typedef {{ at: string, level: string, message: string, repo?: string, issue?: number }} HistoryEvent
 * @typedef {{ at: string, key: string }} Mark
 * @typedef {Mark & { repo: string, number: number, title: string }} Merge
 *   `at`: the issue's closedAt, else when canopy saw it enter promote.
 * @typedef {{ key: string, phase: string | null, from: string, to: string | null }} WorkerSpan
 * @typedef {{ since: string, recordingSince: string | null, samples: Sample[], ticks: Tick[],
 *   events: HistoryEvent[], asked: Mark[], merged: Merge[], workers: WorkerSpan[] }} History
 */

const FIGURES = /** @type {const} */ (['needsYou', 'working', 'ready', 'parked', 'release', 'readOk'])
const ms = (/** @type {string | null | undefined} */ t) => (t ? Date.parse(t) : Number.NaN)
const iso = (/** @type {number} */ t) => new Date(t).toISOString()

/**
 * @param {{
 *   path: string,
 *   now?: () => number,
 *   keepMs?: number,
 *   fs?: {
 *     readFile: (p: string) => Promise<string>,
 *     appendFile: (p: string, s: string) => Promise<unknown>,
 *     writeFile: (p: string, s: string) => Promise<unknown>,
 *     rename: (a: string, b: string) => Promise<unknown>,
 *     mkdir: (p: string) => Promise<unknown>,
 *   },
 * }} opts
 */
export function historyStore({
  path,
  now = Date.now,
  keepMs = KEEP_MS,
  fs = {
    readFile: (p) => readFile(p, 'utf8'),
    appendFile: (p, s) => appendFile(p, s),
    writeFile: (p, s) => writeFile(p, s),
    rename,
    mkdir: (p) => mkdir(p, { recursive: true }),
  },
}) {
  /** @type {Sample[]} */
  let samples = []
  /** @type {Tick[]} */
  let ticks = []
  /** @type {HistoryEvent[]} */
  let events = []
  /** @type {Mark[]} */
  let asked = []
  /** @type {Merge[]} */
  let merged = []
  /** @type {WorkerSpan[]} */
  let workers = []
  /** @type {string | null} */
  let recordingSince = null
  const tickKeys = new Set()
  const eventKeys = new Set()
  const askedKeys = new Set()
  const mergedKeys = new Set()
  /** Repos whose promote column canopy has read once: an issue new to it after that is a merge seen now. */
  const seenRepos = new Set()
  /** Open worker spans by issue key. @type {Map<string, WorkerSpan>} */
  const open = new Map()
  /** @type {string[]} */
  let pending = []
  /** @type {Promise<void>} */
  let chain = Promise.resolve()
  let lastCompact = 0
  let dirReady = false
  /** @type {string | null} */
  let lastError = null

  const since = (/** @type {string} */ at) => {
    if (!recordingSince || ms(at) < ms(recordingSince)) recordingSince = at
  }
  const tickKey = (/** @type {Tick} */ t) => `${t.n}|${t.at}`
  const eventKey = (/** @type {HistoryEvent} */ e) => `${e.at}|${e.message}`

  /** Take one record into memory (from the file or as it is made). @param {any} r */
  function apply(r) {
    if (!r || typeof r !== 'object' || typeof r.k !== 'string') return
    switch (r.k) {
      case 'sample':
        if (typeof r.at !== 'string') return
        samples.push({
          at: r.at,
          needsYou: r.needsYou,
          working: r.working,
          ready: r.ready,
          parked: r.parked,
          release: r.release,
          readOk: r.readOk,
        })
        since(r.at)
        return
      case 'tick': {
        const t = { at: r.at, n: r.n ?? null, ok: !!r.ok, ms: r.ms ?? null }
        if (typeof t.at !== 'string' || tickKeys.has(tickKey(t))) return
        tickKeys.add(tickKey(t))
        ticks.push(t)
        return
      }
      case 'event': {
        if (typeof r.at !== 'string' || typeof r.message !== 'string') return
        /** @type {HistoryEvent} */
        const e = { at: r.at, level: String(r.level ?? 'info'), message: r.message }
        if (typeof r.repo === 'string') e.repo = r.repo
        if (Number.isInteger(r.issue)) e.issue = r.issue
        if (eventKeys.has(eventKey(e))) return
        eventKeys.add(eventKey(e))
        events.push(e)
        return
      }
      case 'asked':
        if (typeof r.at !== 'string' || typeof r.key !== 'string' || askedKeys.has(r.key)) return
        askedKeys.add(r.key)
        asked.push({ at: r.at, key: r.key })
        return
      case 'merged': {
        if (typeof r.at !== 'string' || typeof r.key !== 'string' || mergedKeys.has(r.key)) return
        mergedKeys.add(r.key)
        const hash = r.key.lastIndexOf('#')
        merged.push({
          at: r.at,
          key: r.key,
          repo: typeof r.repo === 'string' ? r.repo : r.key.slice(0, hash),
          number: Number.isInteger(r.number) ? r.number : Number(r.key.slice(hash + 1)),
          title: typeof r.title === 'string' ? r.title : '',
        })
        return
      }
      case 'worker': {
        if (typeof r.key !== 'string' || typeof r.from !== 'string') return
        const w = { key: r.key, phase: r.phase ?? null, from: r.from, to: r.to ?? null }
        const same = workers.find((x) => x.key === w.key && x.from === w.from)
        if (same) same.to = w.to ?? same.to
        else workers.push(w)
        const cur = same ?? w
        if (cur.to === null) open.set(cur.key, cur)
        else if (open.get(cur.key) === cur) open.delete(cur.key)
        return
      }
    }
  }

  /** @param {any} r */
  function put(r) {
    apply(r)
    pending.push(JSON.stringify(r))
  }

  /** Drop what is older than the window, from memory and the dedupe sets. */
  function prune() {
    const cut = now() - keepMs
    const keep = (/** @type {{ at: string }} */ x) => !(ms(x.at) < cut)
    samples = samples.filter(keep)
    ticks = ticks.filter(keep)
    events = events.filter(keep)
    asked = asked.filter(keep)
    merged = merged.filter(keep)
    workers = workers.filter((w) => w.to === null || !(ms(w.to) < cut))
    for (const k of tickKeys) if (ms(k.slice(k.indexOf('|') + 1)) < cut) tickKeys.delete(k)
    for (const k of eventKeys) if (ms(k.slice(0, k.indexOf('|'))) < cut) eventKeys.delete(k)
    if (recordingSince && ms(recordingSince) < cut) recordingSince = iso(cut)
  }

  /** Every record now in memory, as lines: the compacted file. */
  function allLines() {
    return [
      ...samples.map((s) => ({ k: 'sample', ...s })),
      ...ticks.map((t) => ({ k: 'tick', ...t })),
      ...events.map((e) => ({ k: 'event', ...e })),
      ...asked.map((a) => ({ k: 'asked', ...a })),
      ...merged.map((a) => ({ k: 'merged', ...a })),
      ...workers.map((w) => ({ k: 'worker', ...w })),
    ].map((r) => JSON.stringify(r))
  }

  /** Write what is pending, compacting about once an hour. One write at a time. */
  function flush() {
    chain = chain.then(async () => {
      try {
        if (!dirReady) {
          await fs.mkdir(dirname(path))
          dirReady = true
        }
        if (now() - lastCompact >= COMPACT_EVERY_MS) {
          prune()
          pending = []
          const tmp = `${path}.tmp`
          const lines = allLines()
          await fs.writeFile(tmp, lines.length ? `${lines.join('\n')}\n` : '')
          await fs.rename(tmp, path)
          lastCompact = now()
        } else if (pending.length) {
          const lines = pending
          pending = []
          await fs.appendFile(path, `${lines.join('\n')}\n`)
        }
        lastError = null
      } catch (err) {
        lastError = /** @type {Error} */ (err).message
      }
    })
    return chain
  }

  return {
    path,
    /** Read the file back in. A missing file is an empty history; a bad line is skipped. */
    async load() {
      let text = ''
      try {
        text = await fs.readFile(path)
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 'ENOENT') lastError = /** @type {Error} */ (err).message
      }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          apply(JSON.parse(line))
        } catch {}
      }
      /** @type {{ at: string }[]} */ for (const list of [samples, ticks, events, asked, merged])
        list.sort((a, b) => ms(a.at) - ms(b.at))
      prune()
      // The next flush rewrites the file without what expired while canopy was down.
      lastCompact = 0
    },

    /**
     * Take what changed from one `/api/state`, then write it behind the caller.
     * @param {any} state /api/state, with or without its census
     */
    record(state) {
      const t = now()
      const at = iso(t)
      const c = state.census ?? censusOf(state, t)
      if (!recordingSince) recordingSince = at
      /** @type {Sample} */
      const s = {
        at,
        needsYou: c.needsYou.n,
        working: c.working.n,
        ready: c.ready.n,
        parked: c.parked.n,
        release: c.release.n,
        readOk: !!c.github.ok,
      }
      const last = samples.at(-1)
      if (!last || FIGURES.some((f) => last[f] !== s[f]) || t - ms(last.at) >= SAMPLE_EVERY_MS)
        put({ k: 'sample', ...s })

      const d = state.heartbeat?.status === 'ok' ? state.heartbeat.data : null
      if (d) {
        const fin = d.tick?.finishedAt
        if (typeof fin === 'string' && Number.isFinite(ms(fin))) {
          const tick = {
            at: fin,
            n: d.tick.n ?? null,
            ok: (d.steps ?? []).every((/** @type {any} */ x) => x.ok),
            ms: d.tick.durationMs ?? null,
          }
          if (!tickKeys.has(tickKey(tick))) put({ k: 'tick', ...tick })
        }
        for (const e of d.events ?? []) {
          if (!e || (e.level !== 'error' && e.level !== 'warn') || typeof e.at !== 'string') continue
          const ev = { at: e.at, level: e.level, message: String(e.msg ?? '') }
          if (eventKeys.has(eventKey(ev))) continue
          put({
            k: 'event',
            ...ev,
            ...(typeof e.repo === 'string' ? { repo: e.repo } : {}),
            ...(Number.isInteger(e.issue) ? { issue: e.issue } : {}),
          })
        }
        // Worker lifetimes, by issue: a new phase closes the old span; a worker gone from the heartbeat closes too.
        /** @type {Map<string, any>} */
        const live = new Map()
        for (const w of d.workers ?? [])
          if (w && w.alive !== false && w.repo && w.issue) live.set(`${w.repo}#${w.issue}`, w)
        if (!state.heartbeat.stale) {
          for (const [key, span] of [...open])
            if (!live.has(key) || (live.get(key).phase ?? null) !== span.phase) put({ k: 'worker', ...span, to: at })
          for (const [key, w] of live)
            if (!open.has(key)) {
              const from = typeof w.startedAt === 'string' && Number.isFinite(ms(w.startedAt)) ? w.startedAt : at
              put({ k: 'worker', key, phase: w.phase ?? null, from, to: null })
            }
        }
      }

      const gh = state.github ?? {}
      const cols = gh.columns ?? {}
      const cut = t - keepMs
      const nowAsked = new Set()
      for (const i of [...(cols.human ?? []), ...(gh.stranded ?? []), ...(gh.flagged ?? [])]) {
        const key = `${i.repo}#${i.number}`
        nowAsked.add(key)
        if (!askedKeys.has(key)) put({ k: 'asked', at, key })
      }
      const nowMerged = new Set()
      for (const i of cols.promote ?? []) {
        const key = `${i.repo}#${i.number}`
        nowMerged.add(key)
        if (mergedKeys.has(key)) continue
        // Only a real merge time: the issue's closedAt (from cambium's queue view), else the moment canopy saw it
        // enter promote. updatedAt is no merge time: cambium touches promote issues every tick. What was already in
        // promote when canopy started, with no closedAt, is remembered but not drawn: its merge time is unknown.
        const closed = typeof i.closedAt === 'string' && Number.isFinite(ms(i.closedAt)) ? i.closedAt : null
        const when = closed ?? (seenRepos.has(i.repo) ? at : null)
        if (!when || ms(when) < cut) mergedKeys.add(key)
        else put({ k: 'merged', at: when, key, repo: i.repo, number: i.number, title: i.title ?? '' })
      }
      for (const r of gh.repos ?? []) if (r.ok) seenRepos.add(r.slug)
      // An item is forgotten once it has left and its mark has expired; one that left and came back inside the
      // window is not new. A failed read must not look like everything leaving.
      if (c.github.ok) {
        for (const k of askedKeys) if (!nowAsked.has(k) && !asked.some((a) => a.key === k)) askedKeys.delete(k)
        for (const k of mergedKeys) if (!nowMerged.has(k) && !merged.some((a) => a.key === k)) mergedKeys.delete(k)
      }
      if (pending.length || t - lastCompact >= COMPACT_EVERY_MS) {
        prune()
        flush()
      }
    },

    /** One line of canopy's own (an action taken), into the timeline. @param {HistoryEvent} e */
    event(e) {
      put({ k: 'event', ...e })
      flush()
    },

    /**
     * The last `hours` (1 to 168) of everything recorded.
     * @param {number} hours @returns {History}
     */
    query(hours) {
      const h = Math.min(MAX_HOURS, Math.max(1, Number.isFinite(hours) ? hours : 24))
      const cut = now() - h * 3_600_000
      const after = (/** @type {{ at: string }} */ x) => ms(x.at) >= cut
      return {
        since: iso(cut),
        recordingSince,
        samples: samples.filter(after),
        ticks: ticks.filter(after),
        events: events.filter(after),
        asked: asked.filter(after),
        merged: merged.filter(after),
        workers: workers.filter((w) => w.to === null || ms(w.to) >= cut),
      }
    },

    /** Wait for every write so far. */
    flush,
    /** The last write's error, if it failed. */
    get error() {
      return lastError
    },
  }
}

/** @typedef {ReturnType<typeof historyStore>} HistoryStore */
