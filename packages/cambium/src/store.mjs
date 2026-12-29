// @ts-check
/**
 * Local bookkeeping in SQLite: worker processes and their leases (lease.mjs), the daemon's mode, the cost ledger (cost.mjs).
 * Never a queue — GitHub labels are the queue. Losing this file costs at most
 * a requeue (the sweep returns `running` issues with no tracked worker).
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * @typedef {'running' | 'paused' | 'draining'} Mode
 * @typedef {{
 *   repo: string, issue: number, phase: string, pid: number, worktree: string, branch: string,
 *   attempt: number, startedAt: number, host: string, stdout: string, stderr: string, killedReason: string | null,
 *   traceparent: string | null, failures: number, retryAt: number | null, traced: boolean, waitedMs: number,
 * }} Worker
 *   `traceparent`: the span of the step that started it, when traced; its `claude.*` spans go under it on exit.
 *   `failures`, `retryAt`: consecutive failed reconciles of this row and when the next may run (tick-ctx.mjs `eachWorker`).
 *   `traced`: its `claude.*` spans were emitted; they are emitted once, however often the row is polled.
 *   `waitedMs`: how long it has waited for a device slot, which its wall-clock cap leaves out.
 * @typedef {{
 *   repo: string, issue: number, phase: string, state: 'starting' | 'running' | 'ending', token: string,
 *   ownerPid: number | null, since: number, pid: number | null,
 * }} Lease
 *   This host's hold on an issue (lease.mjs has the rules). `ownerPid`: the process starting the worker; `pid`: the
 *   worker; `since`: when it got into `state`.
 * @typedef {'exact' | 'prefix'} ClaimKind
 * @typedef {'waiting' | 'held' | 'released' | 'ended'} ClaimState
 * @typedef {{
 *   id: number, run: string, kind: ClaimKind, key: string, state: ClaimState, at: number, seenAt: number,
 *   owned: boolean,
 * }} Claim
 *   A run's claim on a device slot (device-slots.mjs has the rules). `run`: the worker's `CAMBIUM_RUN`. `at`: when it
 *   got into `state`; waiters are served in that order. `seenAt`: when its waiting command last asked. `owned`: the
 *   run has held it before.
 */

export const MODES = /** @type {const} */ (['running', 'paused', 'draining'])

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workers (
  repo TEXT NOT NULL, issue INTEGER NOT NULL, phase TEXT NOT NULL, pid INTEGER NOT NULL,
  worktree TEXT NOT NULL, branch TEXT NOT NULL, attempt INTEGER NOT NULL, started_at INTEGER NOT NULL,
  host TEXT NOT NULL, stdout TEXT NOT NULL, stderr TEXT NOT NULL, killed_reason TEXT, traceparent TEXT,
  failures INTEGER NOT NULL DEFAULT 0, retry_at INTEGER, traced INTEGER NOT NULL DEFAULT 0,
  waited_ms INTEGER NOT NULL DEFAULT 0, waited_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (repo, issue)
);
CREATE TABLE IF NOT EXISTS leases (
  repo TEXT NOT NULL, issue INTEGER NOT NULL, phase TEXT NOT NULL, state TEXT NOT NULL, token TEXT NOT NULL,
  owner_pid INTEGER, since INTEGER NOT NULL, pid INTEGER,
  PRIMARY KEY (repo, issue)
);
CREATE TABLE IF NOT EXISTS device_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
  state TEXT NOT NULL, at INTEGER NOT NULL, seen_at INTEGER NOT NULL, owned INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run, kind, key)
);
CREATE TABLE IF NOT EXISTS device_notices (
  run TEXT NOT NULL, device TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY (run, device)
);
CREATE TABLE IF NOT EXISTS control (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS costs (
  repo TEXT NOT NULL, day TEXT NOT NULL, phase TEXT NOT NULL, usd REAL NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
  cache_creation INTEGER NOT NULL DEFAULT 0, runs INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (repo, day, phase)
);
`

/** @param {any} r @returns {Worker} */
const toWorker = (r) => ({
  repo: r.repo,
  issue: Number(r.issue),
  phase: r.phase,
  pid: Number(r.pid),
  worktree: r.worktree,
  branch: r.branch,
  attempt: Number(r.attempt),
  startedAt: Number(r.started_at),
  host: r.host,
  stdout: r.stdout,
  stderr: r.stderr,
  killedReason: r.killed_reason ?? null,
  traceparent: r.traceparent ?? null,
  failures: Number(r.failures ?? 0),
  retryAt: r.retry_at == null ? null : Number(r.retry_at),
  traced: Boolean(r.traced),
  waitedMs: Number(r.waited_ms ?? 0),
})

/** @param {any} r @returns {Lease} */
const toLease = (r) => ({
  repo: r.repo,
  issue: Number(r.issue),
  phase: r.phase,
  state: r.state,
  token: r.token,
  ownerPid: r.owner_pid == null ? null : Number(r.owner_pid),
  since: Number(r.since),
  pid: r.pid == null ? null : Number(r.pid),
})

/** @param {any} r @returns {Claim} */
const toClaim = (r) => ({
  id: Number(r.id),
  run: r.run,
  kind: r.kind,
  key: r.key,
  state: r.state,
  at: Number(r.at),
  seenAt: Number(r.seen_at),
  owned: Boolean(r.owned),
})

/** @typedef {<T>(fn: () => T) => T} Atomically */

/** @param {string} path a file, or `:memory:` */
export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA)
  // Databases from before these columns existed.
  const cols = /** @type {{ name: string }[]} */ (db.prepare('PRAGMA table_info(workers)').all())
  const added = {
    traceparent: 'TEXT',
    failures: 'INTEGER NOT NULL DEFAULT 0',
    retry_at: 'INTEGER',
    traced: 'INTEGER NOT NULL DEFAULT 0',
    waited_ms: 'INTEGER NOT NULL DEFAULT 0',
    waited_at: 'INTEGER NOT NULL DEFAULT 0',
  }
  for (const [name, type] of Object.entries(added))
    if (!cols.some((c) => c.name === name)) db.exec(`ALTER TABLE workers ADD COLUMN ${name} ${type}`)
  // A version from before leases wrote only the worker rows: make the `running` leases match them.
  db.exec(`
    DELETE FROM leases WHERE state = 'running' AND NOT EXISTS
      (SELECT 1 FROM workers w WHERE w.repo = leases.repo AND w.issue = leases.issue);
    INSERT OR REPLACE INTO leases (repo, issue, phase, state, token, since, pid)
      SELECT repo, issue, phase, 'running', lower(hex(randomblob(16))), started_at, pid FROM workers w
      WHERE NOT EXISTS (SELECT 1 FROM leases l
        WHERE l.repo = w.repo AND l.issue = w.issue AND l.state = 'running' AND l.pid = w.pid);
  `)
  /** @type {Atomically} */
  const atomically = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  /** @param {string} repo @param {number} issue @returns {Lease | null} */
  const lease = (repo, issue) => {
    const r = db.prepare('SELECT * FROM leases WHERE repo = ? AND issue = ?').get(repo, issue)
    return r ? toLease(r) : null
  }
  /** @param {Lease} l */
  const putLease = (l) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO leases (repo, issue, phase, state, token, owner_pid, since, pid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(l.repo, l.issue, l.phase, l.state, l.token, l.ownerPid, l.since, l.pid)
  const get = (/** @type {string} */ key) =>
    /** @type {any} */ (db.prepare('SELECT value FROM control WHERE key = ?').get(key))?.value ?? null
  const set = (/** @type {string} */ key, /** @type {string} */ value) =>
    db
      .prepare('INSERT INTO control (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)

  return {
    /** @returns {Worker[]} */
    workers: () => db.prepare('SELECT * FROM workers ORDER BY started_at').all().map(toWorker),
    /** @param {string} repo @param {number} issue @returns {Worker | null} */
    worker(repo, issue) {
      const r = db.prepare('SELECT * FROM workers WHERE repo = ? AND issue = ?').get(repo, issue)
      return r ? toWorker(r) : null
    },
    /** Every lease. @returns {Lease[]} */
    leases: () => db.prepare('SELECT * FROM leases').all().map(toLease),
    lease,
    /**
     * Take the lease for a start; false when the issue has a start or a worker already.
     * @param {Pick<Lease, 'repo' | 'issue' | 'phase' | 'token' | 'since'> & { ownerPid: number }} l
     */
    takeLease: (l) =>
      atomically(() => {
        const now = lease(l.repo, l.issue)
        if (now && now.state !== 'ending') return false
        putLease({ ...l, state: 'starting', pid: null })
        return true
      }),
    /** Drop the lease if it is still `token`'s; whether it was. @param {string} repo @param {number} issue @param {string} token */
    dropLease: (repo, issue, token) =>
      db.prepare('DELETE FROM leases WHERE repo = ? AND issue = ? AND token = ?').run(repo, issue, token).changes > 0,
    /**
     * Track a started worker, its lease `running`. With a `token`, only while the lease is still that start's: false,
     * and nothing written, when it is not. Without one (a phase that takes no lease before its start), always.
     * @param {Omit<Worker, 'killedReason' | 'traceparent' | 'failures' | 'retryAt' | 'traced' | 'waitedMs'> & { traceparent?: string | null }} w
     * @param {string} [token]
     */
    addWorker: (w, token) =>
      atomically(() => {
        if (token && lease(w.repo, w.issue)?.token !== token) return false
        const { repo, issue, phase, pid } = w
        putLease({
          repo,
          issue,
          phase,
          state: 'running',
          token: token ?? randomUUID(),
          ownerPid: null,
          since: w.startedAt,
          pid,
        })
        db.prepare(
          `INSERT OR REPLACE INTO workers (repo, issue, phase, pid, worktree, branch, attempt, started_at, host, stdout, stderr, killed_reason, traceparent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        ).run(
          w.repo,
          w.issue,
          w.phase,
          w.pid,
          w.worktree,
          w.branch,
          w.attempt,
          w.startedAt,
          w.host,
          w.stdout,
          w.stderr,
          w.traceparent ?? null,
        )
        return true
      }),
    /** @param {string} repo @param {number} issue @param {string} reason */
    markKilled(repo, issue, reason) {
      db.prepare('UPDATE workers SET killed_reason = ? WHERE repo = ? AND issue = ?').run(reason, repo, issue)
    },
    /**
     * One more failed reconcile of the row; it is not reconciled again before `retryAt`.
     * @param {string} repo @param {number} issue @param {number} retryAt @returns {number} the failures so far
     */
    noteFailure(repo, issue, retryAt) {
      db.prepare('UPDATE workers SET failures = failures + 1, retry_at = ? WHERE repo = ? AND issue = ?').run(
        retryAt,
        repo,
        issue,
      )
      const r = /** @type {any} */ (
        db.prepare('SELECT failures FROM workers WHERE repo = ? AND issue = ?').get(repo, issue)
      )
      return Number(r?.failures ?? 0)
    },
    /** @param {string} repo @param {number} issue */
    markTraced(repo, issue) {
      db.prepare('UPDATE workers SET traced = 1 WHERE repo = ? AND issue = ?').run(repo, issue)
    },
    /**
     * The worker is over: its row goes, and its lease is `ending` until {@link dropLease} with the token returned.
     * @param {string} repo @param {number} issue @param {number} [since] @returns {string | null}
     */
    removeWorker: (repo, issue, since = Date.now()) =>
      atomically(() => {
        db.prepare('DELETE FROM workers WHERE repo = ? AND issue = ?').run(repo, issue)
        const l = lease(repo, issue)
        if (l?.state !== 'running') return null
        putLease({ ...l, state: 'ending', since, pid: null })
        return l.token
      }),
    /**
     * The run waited for a device slot from `from` to `to`. Time already counted (two commands waiting at once) is
     * not counted again. @param {string} run @param {number} from @param {number} to
     */
    addWaited(run, from, to) {
      db.prepare(
        'UPDATE workers SET waited_ms = waited_ms + MAX(0, ? - MAX(?, waited_at)), waited_at = MAX(?, waited_at) WHERE stdout = ?',
      ).run(to, from, to, run)
    },
    /**
     * Run `fn` holding the database's write lock, so no other process changes anything between its reads and writes.
     */
    atomically,
    /** Every claim on a device slot, the longest in its state first. @returns {Claim[]} */
    claims: () => db.prepare('SELECT * FROM device_claims ORDER BY at, id').all().map(toClaim),
    /** Write a run's claim, replacing the one it has on the same key. @param {Omit<Claim, 'id'>} c */
    putClaim(c) {
      db.prepare(
        `INSERT INTO device_claims (run, kind, key, state, at, seen_at, owned) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run, kind, key) DO UPDATE SET state = excluded.state, at = excluded.at, seen_at = excluded.seen_at,
           owned = excluded.owned`,
      ).run(c.run, c.kind, c.key, c.state, c.at, c.seenAt, Number(c.owned))
    },
    /** @param {number} id */
    dropClaim(id) {
      db.prepare('DELETE FROM device_claims WHERE id = ?').run(id)
    },
    /** Something to tell a run about one of its devices, the next time it asks. @param {string} run @param {string} device @param {string} message */
    putNotice(run, device, message) {
      db.prepare('INSERT OR REPLACE INTO device_notices (run, device, message) VALUES (?, ?, ?)').run(
        run,
        device,
        message,
      )
    },
    /** A run's notices, each returned once. @param {string} run @returns {string[]} */
    takeNotices: (run) =>
      db
        .prepare('DELETE FROM device_notices WHERE run = ? RETURNING message')
        .all(run)
        .map((/** @type {any} */ r) => r.message),
    /**
     * Add one worker run to a repo's ledger for `day` (`YYYY-MM-DD`, UTC) and phase.
     * @param {string} repo @param {string} day @param {string} phase @param {import('./cost.mjs').Tally} run
     */
    addCost(repo, day, phase, run) {
      db.prepare(
        `INSERT INTO costs (repo, day, phase, usd, input, output, cache_read, cache_creation, runs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo, day, phase) DO UPDATE SET usd = usd + excluded.usd, input = input + excluded.input,
           output = output + excluded.output, cache_read = cache_read + excluded.cache_read,
           cache_creation = cache_creation + excluded.cache_creation, runs = runs + excluded.runs`,
      ).run(repo, day, phase, run.usd, run.input, run.output, run.cacheRead, run.cacheCreation, run.runs)
    },
    /**
     * The ledger from `since` (`YYYY-MM-DD`) on, oldest first.
     * @param {string} since @returns {{ repo: string, day: string, phase: string, usd: number, runs: number }[]}
     */
    costs: (since) =>
      db
        .prepare('SELECT repo, day, phase, usd, runs FROM costs WHERE day >= ? ORDER BY day, repo, phase')
        .all(since)
        .map((/** @type {any} */ r) => ({
          repo: r.repo,
          day: r.day,
          phase: r.phase,
          usd: Number(r.usd),
          runs: Number(r.runs),
        })),
    /** @returns {Mode} */
    mode: () => /** @type {Mode} */ (get('mode') ?? 'running'),
    /** @param {Mode} mode */
    setMode(mode) {
      if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`)
      set('mode', mode)
    },
    get,
    set,
    close: () => db.close(),
  }
}

/** @typedef {ReturnType<typeof openStore>} Store */
