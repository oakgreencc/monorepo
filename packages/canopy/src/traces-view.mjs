// @ts-check
// The Traces tab's model: the list of workflow runs, one trace's head, its spans as waterfall rows, its sessions and
// its flame graph. Pure functions of their arguments, format.mjs and flame.mjs, because page.mjs inlines their source
// with `toString()`; tests call them directly.
import { autoApproved, flameFrames, flameTree } from './flame.mjs'
import { ago, dur, plural, preview, usd } from './format.mjs'

/** A run's name: `repo#n` for an issue's, else its root span. @param {any} t a trace summary */
export function runName(t) {
  return t.repo && t.issue ? t.repo.split('/')[1] + '#' + t.issue : t.root
}
/** @param {any} t a trace summary */
export function runUrl(t) {
  return t.repo && t.issue ? 'https://github.com/' + t.repo + '/issues/' + t.issue : null
}

/** What the trace file said about itself: lines skipped, rotated files read. Null when nothing. @param {any} f */
export function traceFileNote(f) {
  const bits = []
  if (f.malformed) bits.push(plural(f.malformed, 'line', 'lines') + " couldn't be parsed and were skipped")
  if (f.files > 1) bits.push('read from ' + f.files + ' files (the current one and its rotated backups)')
  return bits.length ? 'Spans ' + bits.join('; ') + '.' : null
}

/**
 * The list of workflow runs, or why there is none (`calm`). `count` is "shown of total" when the list is cut.
 * @param {any} f /api/traces @param {number} now
 */
export function runRows(f, now) {
  const OUTCOME = { ok: 'ok', merged: 'ok', error: 'err', failed: 'err', stalled: 'warn', budgetSpent: 'warn' }
  if (f.status !== 'ok')
    return { calm: [f.status === 'missing' ? 'No traces yet.' : "Can't read the trace file.", f.message] }
  if (!f.traces.length) return { calm: null, empty: f.path }
  return {
    calm: null,
    count: f.total > f.traces.length ? f.traces.length + ' of ' + f.total : f.total,
    rows: f.traces.map((/** @type {any} */ t) => ({
      id: t.id,
      name: runName(t),
      tone: t.errors ? 'err' : 'ok',
      graph: t.graph || null,
      services: t.services.join(', ') || '–',
      node: t.node || '–',
      outcome: t.outcome
        ? { text: t.outcome, tone: /** @type {Record<string, string>} */ (OUTCOME)[t.outcome] || '' }
        : null,
      started: new Date(t.start).toISOString(),
      ago: ago(new Date(t.start).toISOString(), now),
      took: dur(t.durationMs),
      spans: t.spans,
      failed: t.errors ? ' · ' + t.errors + ' failed' : null,
      cost: usd(t.costUsd),
    })),
    note: traceFileNote(f),
  }
}

/** One trace's head: where it got to, its size, when it started and what it cost. @param {any} t a trace summary */
export function traceHead(t) {
  return {
    name: runName(t),
    url: runUrl(t),
    graph: t.graph || null,
    node: t.node || null,
    outcome: t.outcome ? ' · ' + t.outcome : '',
    spans: plural(t.spans, 'span', 'spans') + (t.errors ? ' · ' + t.errors + ' failed' : ''),
    failed: !!t.errors,
    startedAt: new Date(t.start).toISOString(),
    started: new Date(t.start).toLocaleString(),
    took: dur(t.durationMs),
    cost: t.costUsd != null ? usd(t.costUsd) : null,
    id: t.id,
  }
}

/** Which part of the stack a span (or frame) belongs to, by its name's prefix; null for any other. @param {unknown} name */
export function familyOf(name) {
  const f = String(name).split('.')[0]
  return ['cambium', 'claude', 'mycelium'].includes(f) ? f : null
}

/**
 * The waterfall's legend: the span families present, then other, waiting and failed when any span is one.
 * @param {any[]} spans
 * @returns {[cls: string, label: string][]}
 */
export function legendOf(spans) {
  /** @type {[string, string][]} */
  const out = ['cambium', 'claude', 'mycelium']
    .filter((f) => spans.some((sp) => familyOf(sp.name) === f))
    .map((f) => ['f-' + f, f + '.*'])
  if (spans.some((sp) => familyOf(sp.name) === null)) out.push(['', 'other'])
  if (spans.some((sp) => sp.name === 'cambium.wait')) out.push(['wait', 'waiting'])
  if (spans.some((sp) => sp.status === 'error')) out.push(['err', 'failed'])
  return out
}

/** The few words beside a span's name that say what it did. @param {any} sp */
export function spanDetail(sp) {
  const a = sp.attrs
  /** @type {unknown[]} */
  let out = []
  if (sp.name === 'claude_code.tool.blocked_on_user')
    out = [a.decision === 'reject' ? 'rejected' : 'accepted', a.source ? 'by ' + a.source : null]
  else if (a.tool_name) out = [a.tool_name]
  else if (a['cambium.node'])
    out = [
      a['cambium.node'],
      a['cambium.edge'] ? '→ ' + a['cambium.edge'] : null,
      a['cambium.attempt'] != null ? 'attempt ' + a['cambium.attempt'] : null,
    ]
  else if (a['claude.tool.name']) out = [a['claude.tool.name'], a['claude.tool.command']]
  else if (a['claude.task.description']) out = [a['claude.task.description']]
  else if (a['claude.thinking'] || a['claude.text'])
    out = [a['claude.turn.tools'] || null, preview(a['claude.thinking'] || a['claude.text'])]
  else if (a['claude.model']) out = [a['claude.model'], a['claude.cost_usd'] != null ? usd(a['claude.cost_usd']) : null]
  else if (a['mycelium.source']) out = [a['mycelium.source'], a['mycelium.action']]
  else if (a['cambium.graph']) out = [a['cambium.graph']]
  return out.filter((x) => x != null && x !== '')
}

/**
 * A permission check a person answered, or one that was refused, is the one worth a pill; null for any other span.
 * @param {any} sp
 * @returns {[tone: string, text: string] | null}
 */
export function askOf(sp) {
  if (sp.name !== 'claude_code.tool.blocked_on_user' || autoApproved(sp)) return null
  if (sp.attrs.decision === 'reject') return ['err', 'refused']
  return ['warn', 'asked you · ' + dur(sp.end - sp.start)]
}

/**
 * The waterfall: permission checks approved with nobody asked are hidden unless `showQuiet`; each row's bar sits at
 * its share of the trace's time.
 * @param {any} d /api/traces/<id> @param {boolean} showQuiet
 */
export function spanRows(d, showQuiet) {
  const t = d.summary,
    span = Math.max(1, t.end - t.start)
  const quiet = d.spans.filter(autoApproved).length
  const shown = showQuiet ? d.spans : d.spans.filter((/** @type {any} */ sp) => !autoApproved(sp))
  return {
    ticks: [0, 0.25, 0.5, 0.75, 1].map((f) => (f ? '+' + dur(span * f) : '0')),
    quiet: quiet ? plural(quiet, 'permission check', 'permission checks') : null,
    rows: shown.map((/** @type {any} */ sp) => {
      const fam = familyOf(sp.name)
      return {
        sp,
        title: sp.name + ' · at +' + dur(sp.start - t.start) + ' · took ' + dur(sp.end - sp.start),
        indent: sp.depth * 14,
        failed: sp.status === 'error',
        detail: spanDetail(sp).join(' · '),
        ask: askOf(sp),
        bar:
          [fam ? 'f-' + fam : '', sp.name === 'cambium.wait' ? 'wait' : '', sp.status === 'error' ? 'err' : '']
            .join(' ')
            .trim() || null,
        left: (((sp.start - t.start) / span) * 100).toFixed(3) + '%',
        width: (((sp.end - sp.start) / span) * 100).toFixed(3) + '%',
        took: dur(sp.end - sp.start),
        session: sp.name === 'claude.session' ? sp.attrs['claude.session_id'] || null : null,
      }
    }),
  }
}

/** A value as the attribute list shows it: strings bare, the rest as JSON. @param {unknown} v */
export function showValue(v) {
  return typeof v === 'string' ? v : JSON.stringify(v)
}

/** An opened span's attributes and events, as label and value. @param {any} sp @returns {[string, string][]} */
export function spanAttrs(sp) {
  /** @type {[string, unknown][]} */
  const kv = [
    ['service', sp.service],
    ['status', sp.status + (sp.statusMessage ? ': ' + sp.statusMessage : '')],
    ['started', new Date(sp.start).toISOString()],
    ['span id', sp.spanId],
    ...Object.entries(sp.attrs),
  ]
  /** @type {[string, string][]} */
  const out = kv.filter(([, v]) => v != null).map(([k, v]) => [k, showValue(v)])
  for (const e of sp.events)
    out.push([
      'event · ' + e.name,
      (isFinite(e.at) ? '+' + dur(e.at - sp.start) + ' ' : '') +
        Object.entries(e.attrs)
          .map(([k, v]) => k + '=' + showValue(v))
          .join(' '),
    ])
  return out
}

/**
 * One row per Claude session in a trace, oldest first: the cambium step it ran under, when, how long, turns, cost,
 * a result other than success, the model, and how often cambium traced it (a worker's spans emitted again on a later
 * tick repeat its session id).
 * @param {any} d /api/traces/<id>
 */
export function sessionRows(d) {
  const t = d.summary
  const byId = new Map(d.spans.map((/** @type {any} */ sp) => [sp.spanId, sp]))
  const times = new Map(),
    first = new Map()
  for (const sp of d.spans) {
    const sid = sp.name === 'claude.session' ? sp.attrs['claude.session_id'] : null
    if (!sid) continue
    times.set(sid, (times.get(sid) || 0) + 1)
    if (!first.has(sid) || sp.start < first.get(sid).start) first.set(sid, sp)
  }
  return [...first.values()]
    .sort((a, b) => a.start - b.start)
    .map((sp) => {
      const a = sp.attrs
      let up = byId.get(sp.parentSpanId),
        step = null
      while (up && !step) {
        step = up.attrs['cambium.node'] || null
        up = byId.get(up.parentSpanId)
      }
      return {
        sid: a['claude.session_id'],
        start: sp.start,
        failed: sp.status === 'error',
        step: step || 'worker',
        at: '+' + dur(sp.start - t.start),
        atTitle: new Date(sp.start).toISOString(),
        took: dur(sp.end - sp.start),
        turns: a['claude.turns'] != null ? plural(a['claude.turns'], 'turn', 'turns') : null,
        cost: a['claude.cost_usd'] != null ? usd(a['claude.cost_usd']) : null,
        result: a['claude.result'] && a['claude.result'] !== 'success' ? a['claude.result'] : null,
        model: a['claude.model'] || null,
        traced: times.get(a['claude.session_id']) > 1 ? 'traced ' + times.get(a['claude.session_id']) + '×' : null,
      }
    })
}

/**
 * The flame graph zoomed to `key`: the crumbs back up to every span, and each frame's box (left, width and row) with
 * its share of the zoomed frame's time. The zoomed frame's own box zooms back out.
 * @param {any[]} spans @param {string} key
 */
export function flameModel(spans, key) {
  const tree = flameTree(spans)
  const { top, frames } = flameFrames(tree, key)
  const crumbs = []
  let at = tree
  for (const part of top.key.split('/').slice(1)) {
    at = at.kids.find((/** @type {any} */ k) => k.label === part)
    if (!at) break
    crumbs.push({ label: part, key: at === top ? null : at.key })
  }
  const share = (/** @type {any} */ f) => (top.ms ? Math.round((f.ms / top.ms) * 1000) / 10 : 0) + '%'
  return {
    crumbs,
    levels: frames.reduce((n, f) => Math.max(n, f.level), 0) + 1,
    boxes: frames.map((f) => {
      const fam = familyOf(f.label)
      const out = f === frames[0] && top !== tree
      return {
        cls: ['fr', fam ? 'f-' + fam : '', f.errors ? 'err' : ''].join(' ').trim(),
        key: out ? top.key.slice(0, top.key.lastIndexOf('/')) : f.key,
        left: (f.left * 100).toFixed(3) + '%',
        width: (f.width * 100).toFixed(3) + '%',
        level: f.level,
        title:
          f.label +
          '\n' +
          dur(f.ms) +
          ' · ' +
          share(f) +
          ' · ' +
          plural(f.count, 'span', 'spans') +
          (f.errors ? ' · ' + f.errors + ' failed' : '') +
          (out ? '\nclick to zoom out' : ''),
        text: f.label + ' · ' + dur(f.ms),
      }
    }),
  }
}
