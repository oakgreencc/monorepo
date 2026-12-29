// @ts-check
/**
 * The turn driver: one subject's turn through any graph (task, pr, dispatch, rescue, release-prepare,
 * release-promote). The `*-engine` modules only choose which subjects get a turn and where it starts.
 *
 * A turn advances one transition at a time (graph/advance.mjs) and, after each:
 *
 * - writes the target node's `enter` when an edge lands on it (a wait's labels and marker);
 * - stops at END (`end`), or at a wait that is not ready (`waiting`);
 * - stops on reaching the entry node again (`gated`): only a scheduler admits entries, under its caps;
 * - stops on entering a wait (`waiting`, polled next tick), unless the wait is `pollOnEntry`;
 * - stops before the next node once its step is over its limit (`aborted`, the ctx's `signal`).
 *
 * A node error is rethrown as the node's own error (the step logs it). A worker whose running node the turn left
 * is torn down only after the turn's writes succeeded.
 */
import { projectOf } from './config.mjs'
import { endRun } from './device-slots.mjs'
import { advance, END } from './graph/index.mjs'
import { markerTrace, turnTracer } from './tracing.mjs'

/**
 * @typedef {import('./tick-ctx.mjs').Deps} Deps
 * @typedef {import('./graph/define.mjs').Graph} Graph
 * @typedef {import('./graph/advance.mjs').Transition} Transition
 * @typedef {{ node: string, input: unknown }} Position
 * @typedef {'waiting' | 'gated' | 'end' | 'aborted'} TurnReason
 * @typedef {{ transitions: Transition[], reason: TurnReason, node: string, input: unknown }} Turn
 *   `node`/`input` is where the turn stopped.
 * @typedef {{ node: string, phase: string, readOnly: boolean }} WorkerSpec
 *   The graph's running node, and the phase and kind of checkout of the worker that runs there.
 * @typedef {{ slug: string, number?: number, issue?: import('./github.mjs').Issue, traceparent?: string | null }} TurnSubject
 * @typedef {Omit<import('./tracing.mjs').TraceInfo, 'graph' | 'graphVersion'> & { enteredAt?: string | null }} TraceSubject
 */

/** @param {Graph} g @param {string} name */
const nodeIn = (g, name) => {
  const node = g.nodes.find((n) => n.name === name)
  if (!node) throw new Error(`${g.name} graph has no node "${name}"`)
  return /** @type {import('./graph/define.mjs').GraphNode & { enter?: (input: unknown, ctx: any) => Promise<void>, pollOnEntry?: boolean }} */ (
    node
  )
}

/** The trace fields of an issue subject: its number, body and marker. @param {TurnSubject} s @returns {TraceSubject} */
export const issueTraceOf = (s) => ({
  repo: s.slug,
  issue: s.number,
  issueBody: s.issue?.body ?? null,
  ...markerTrace(s.issue?.stateComment?.marker),
})

/**
 * One turn of `g` from `at`.
 *
 * @param {Graph} g
 * @param {Deps & { subject: TurnSubject }} c the nodes' ctx (deps, `tick`, `subject`)
 * @param {Position} at
 * @param {{ worker?: WorkerSpec, trace?: TraceSubject }} [opts] `worker`: torn down once the turn leaves its node;
 *   `trace`: what the turn is traced on (default: the subject's issue, {@link issueTraceOf})
 * @returns {Promise<Turn>}
 */
export async function driveTurn(g, c, at, { worker, trace } = {}) {
  const traced = turnTracer(c.telemetry, c.subject, {
    graph: g.name,
    graphVersion: g.version,
    ...(trace ?? issueTraceOf(c.subject)),
  })
  /** @type {Transition[]} */
  const transitions = []
  let pos = at
  /** @type {TurnReason} */
  let reason
  for (;;) {
    const r = await advance(g, pos, c, { maxTransitions: 1, instrument: traced.instrument, signal: c.signal })
    if (r.error) throw r.error.cause instanceof Error ? r.error.cause : r.error
    transitions.push(...r.transitions)
    traced.sync()
    const t = r.transitions[0]
    if (t && t.to !== END) await nodeIn(g, t.to).enter?.(t.next, c)
    pos = { node: r.node, input: r.input }
    if (r.reason !== 'limit') {
      reason = r.reason === 'waiting' || r.reason === 'aborted' ? r.reason : 'end'
      break
    }
    if (r.node === g.entry.node) {
      reason = 'gated'
      break
    }
    const next = nodeIn(g, r.node)
    if (next.kind === 'wait' && !next.pollOnEntry) {
      reason = 'waiting'
      break
    }
  }
  // Aborted: the node that writes the worker's outcome has not run, so its row stays for the next tick.
  if (worker && reason !== 'aborted' && transitions.some((t) => t.from === worker.node))
    releaseWorker(c, c.subject, worker)
  return { transitions, reason, ...pos }
}

/**
 * The subject's `phase` worker is over: {@link endWorker}. A worker of another phase is left alone.
 * @param {Deps} deps @param {TurnSubject} s @param {{ phase: string, readOnly: boolean }} spec
 */
export function releaseWorker(deps, s, { phase, readOnly }) {
  if (s.number === undefined) return
  const w = deps.store.worker(s.slug, s.number)
  if (w?.phase === phase) endWorker(deps, w, readOnly)
}

/**
 * Drop a finished worker's row (its lease is `ending` meanwhile), shut down its devices, stop what it left running and
 * clean up its checkout, kept with a warning when it holds local-only work. Not awaited: it may take minutes.
 * @param {Deps} deps @param {import('./store.mjs').Worker} w @param {boolean} readOnly
 */
export function endWorker(deps, w, readOnly) {
  const token = deps.store.removeWorker(w.repo, w.issue, deps.clock.now())
  const ended = () => token && deps.store.dropLease(w.repo, w.issue, token)
  const at = { repo: w.repo, issue: w.issue }
  const devices = (last = false) =>
    endRun(deps, w.stdout, { last }).catch((err) => deps.log('warn', `devices: ${err?.message ?? err}`, at))
  const first = devices()
  const repo = projectOf(deps.config, w.repo)
  if (!repo) {
    ended()
    return
  }
  const kept = (/** @type {string | null} */ why) => deps.log('warn', `kept worktree ${w.worktree}: ${why}`, at)
  deps.spawner
    .end({ repo, worktree: w.worktree, branch: w.branch, issue: w.issue, readOnly, run: w.stdout })
    .then((t) => !t.removed && kept(t.reason))
    .catch((err) => kept(err?.message ?? String(err)))
    .then(ended)
    // `cambium run` may have closed the store by now; the row then goes by its age.
    .catch(() => {})
    // Again once its processes are gone: one of them may have been booting a device.
    .then(() => first)
    .then(() => devices(true))
}
