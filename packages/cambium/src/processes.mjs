// @ts-check
/**
 * The host's processes: trees by parent link, who works in a worktree, and which of those a finished worker left
 * behind ({@link classify}). Nothing here knows about issues or queues.
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { real } from './worktree-lock.mjs'

/**
 * @typedef {{ leftovers: number[], others: number[] }} Occupants
 *   `leftovers`: processes a finished worker left, to stop. `others`: processes in the worktree that are somebody
 *   else's (a terminal, an editor, a Claude Code session), never signalled; they keep the worktree.
 * @typedef {{
 *   occupants(worktree: string, run: string | null, protect: number[]): Promise<Occupants>,
 *   stop(pids: number[]): Promise<void>,
 *   stopNxDaemon(worktree: string): number | null,
 *   erase(dir: string): void,
 * }} WorktreeSys
 *   `occupants`: see {@link classify}; `run` is the worker's `CAMBIUM_RUN`, `protect` pids never to signal.
 *   `stop`: SIGKILL, then wait for them to be gone. `stopNxDaemon`: SIGTERM the worktree's own nx daemon,
 *   returning its pid. `erase`: delete a directory without waiting for it.
 */

/**
 * Every pid under `root` in a `pid ppid` process table (`ps -A -o pid=,ppid=`), deepest last.
 * @param {number} root @param {string} table @returns {number[]}
 */
export function descendants(root, table) {
  /** @type {Map<number, number[]>} */
  const children = new Map()
  for (const line of table.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid === ppid) continue
    children.set(ppid, [...(children.get(ppid) ?? []), pid])
  }
  const out = []
  const seen = new Set([root])
  for (let i = -1; i < out.length; i++) {
    for (const c of children.get(i < 0 ? root : out[i]) ?? []) {
      if (seen.has(c)) continue
      seen.add(c)
      out.push(c)
    }
  }
  return out
}

/** @param {number} target @param {NodeJS.Signals} [signal] */
export function sigkill(target, signal = 'SIGKILL') {
  try {
    process.kill(target, signal)
    return true
  } catch {
    return false
  }
}

export const psTable = () => {
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
  return ps.status === 0 ? ps.stdout : ''
}

/** The direct children of `pid` in a `pid ppid` table. @param {number} pid @param {string} table */
export const childrenOf = (pid, table) =>
  table
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([p, pp]) => pp === pid && p !== pid && Number.isInteger(p))
    .map(([p]) => p)

const NX_DAEMON_FILE = join('.nx', 'workspace-data', 'd', 'server-process.json')

/** A pid's command line, or '' when it has none (gone). @param {number} pid */
const commandOf = (pid) => {
  const ps = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  return ps.status === 0 ? ps.stdout.trim() : ''
}

/**
 * The nx daemon serving `worktree`: nx keys each daemon (pid file, socket) to its workspace root, so this one
 * serves nobody else. Null unless its pid file names a live process whose command runs from this worktree (a
 * reused pid is not ours).
 *
 * @param {string} worktree @param {{ read?: (p: string) => string, command?: (pid: number) => string }} [io]
 */
export function nxDaemonOf(worktree, { read = (p) => readFileSync(p, 'utf8'), command = commandOf } = {}) {
  let pid
  try {
    pid = JSON.parse(read(join(worktree, NX_DAEMON_FILE))).processId
  } catch {
    return null
  }
  if (!Number.isInteger(pid) || pid <= 0) return null
  return command(pid).includes(`${worktree}/`) ? pid : null
}

/**
 * Pids whose cwd is a root or inside it, from `lsof -F pn` output, less `except`.
 * @param {string} out @param {string[]} roots the worktree, and its realpath if different @param {Set<number>} except
 */
export function cwdHolders(out, roots, except) {
  /** @type {number[]} */
  const pids = []
  let pid = 0
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid && !except.has(pid)) {
      const cwd = line.slice(1)
      if (roots.some((r) => cwd === r || cwd.startsWith(`${r}/`)) && !pids.includes(pid)) pids.push(pid)
    }
  }
  return pids
}

/**
 * @typedef {{ pid: number, ppid: number, tty: boolean, command: string }} Row
 * @param {string} table `ps -A -ww -o pid=,ppid=,tty=,command=` @returns {Map<number, Row>}
 */
function rowsOf(table) {
  /** @type {Map<number, Row>} */
  const rows = new Map()
  for (const line of table.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), tty: !/^[?-]+$/.test(m[3]), command: m[4] })
  }
  return rows
}

/** A Claude Code process, by its command line. @param {string} command */
const isClaude = (command) =>
  basename(command.split(' ')[0]) === 'claude' || /\/claude\/versions\/|\/claude-code\/cli\.js/.test(command)

/** What adopts an orphan: pid 1, or a per-user init. @param {Row} r */
const isInit = (r) => r.pid <= 1 || ['launchd', 'systemd', 'init'].includes(basename(r.command.split(' ')[0]))

/** `pid`'s parents, nearest first, up to but not including init. @param {number} pid @param {Map<number, Row>} rows */
function ancestors(pid, rows) {
  /** @type {number[]} */
  const out = []
  let r = rows.get(rows.get(pid)?.ppid ?? -1)
  while (r && !isInit(r) && r.pid !== pid && !out.includes(r.pid)) {
    out.push(r.pid)
    r = rows.get(r.ppid)
  }
  return out
}

/**
 * Which processes a finished worker left behind, and which are somebody else's. A leftover is
 *
 * - one started by that worker's run (`marked`: it carries the run's `CAMBIUM_RUN`), wherever it works, or
 * - one working in the worktree whose whole parent chain is gone up to a process that also works there, without a
 *   terminal: nobody outside the worktree is waiting for it. Only while nobody else works in the worktree, since an
 *   orphan there could then be theirs;
 *
 * and what those started. Never `protect` and its parents, and never a Claude Code session that is not the run's
 * own, or anything under it.
 *
 * @param {string} table `ps -A -ww -o pid=,ppid=,tty=,command=`
 * @param {{ cwd: number[], marked: number[], except: Set<number>, protect: number[] }} o
 *   `cwd`: pids working in the worktree; `except`: pids that count as nothing (cambium itself, the nx daemon)
 * @returns {Occupants}
 */
export function classify(table, { cwd, marked, except, protect }) {
  const rows = rowsOf(table)
  const tree = (/** @type {number} */ pid) => [pid, ...descendants(pid, table)]
  const own = new Set(marked)
  const sessions = [...rows.values()].filter((r) => isClaude(r.command) && !own.has(r.pid))
  const spared = new Set([
    ...except,
    ...protect.flatMap((p) => [p, ...ancestors(p, rows)]),
    ...sessions.flatMap((r) => tree(r.pid)),
  ])
  const started = (/** @type {number[]} */ pids) => pids.flatMap(tree).filter((p) => !spared.has(p))
  const ours = new Set(started(marked))
  const here = new Set(cwd)
  const orphaned = (/** @type {number} */ pid) => {
    const top = ancestors(pid, rows).at(-1) ?? pid
    return here.has(top) && [pid, top].every((p) => rows.has(p) && !rows.get(p)?.tty)
  }
  const rest = cwd.filter((p) => !except.has(p) && !ours.has(p))
  const others = rest.filter((p) => spared.has(p) || !orphaned(p))
  if (others.length) return { leftovers: [...ours], others: rest }
  return { leftovers: [...new Set([...ours, ...started(rest)])], others: [] }
}

/**
 * A command's stdout whatever its exit code (`lsof` exits 1 over any process it may not read); null when it is not
 * installed. Throws when it timed out: half an answer is no evidence.
 * @param {string} cmd @param {string[]} args @returns {Promise<string | null>}
 */
export const capture = (cmd, args) =>
  new Promise((res, reject) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      if (/** @type {any} */ (err)?.code === 'ENOENT') res(null)
      else if (err && typeof err.code !== 'number') reject(new Error(`${cmd}: ${err.message}`))
      else res(stdout)
    })
  })

/**
 * Pids whose environment has `CAMBIUM_RUN=<run>`. Linux: `/proc`. macOS: `ps -E`, which hides the environment of
 * Apple's own binaries; those are found by their directory or their parent instead.
 * @param {string} run @returns {Promise<number[]>}
 */
async function markedBy(run) {
  const mark = `CAMBIUM_RUN=${run}`
  if (process.platform === 'linux')
    return readdirSync('/proc')
      .filter((d) => /^\d+$/.test(d))
      .filter((d) => {
        try {
          return readFileSync(`/proc/${d}/environ`, 'utf8').split('\0').includes(mark)
        } catch {
          return false
        }
      })
      .map(Number)
  const out = (await capture('ps', ['-A', '-E', '-ww', '-o', 'pid=,command='])) ?? ''
  return out
    .split('\n')
    .filter((l) => `${l} `.includes(` ${mark} `))
    .map((l) => Number.parseInt(l, 10))
}

/**
 * The `CAMBIUM_RUN` a process carries, or null: {@link markedBy} the other way round. On macOS the environment follows
 * the command line in one string, so the value is read up to the suffix every run's path has.
 * @param {number} pid @returns {Promise<string | null>}
 */
export async function runOf(pid) {
  if (process.platform === 'linux') {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
      return env.find((v) => v.startsWith('CAMBIUM_RUN='))?.slice('CAMBIUM_RUN='.length) ?? null
    } catch {
      return null
    }
  }
  const out = (await capture('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)])) ?? ''
  return / CAMBIUM_RUN=(.+?\.out\.log)(?=\s|$)/.exec(out)?.[1] ?? null
}

/** @param {number} pid */
export function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'EPERM'
  }
}

/** @type {WorktreeSys} */
export const realWorktreeSys = {
  async occupants(worktree, run, protect) {
    const roots = [...new Set([worktree, real(worktree)])]
    // No lsof: no evidence either way.
    const cwd = cwdHolders((await capture('lsof', ['-a', '-d', 'cwd', '-F', 'pn'])) ?? '', roots, new Set())
    const marked = run ? await markedBy(run) : []
    if (!cwd.length && !marked.length) return { leftovers: [], others: [] }
    const table = (await capture('ps', ['-A', '-ww', '-o', 'pid=,ppid=,tty=,command='])) ?? ''
    const daemon = nxDaemonOf(worktree)
    const except = new Set([process.pid, ...(daemon ? [daemon, ...descendants(daemon, table)] : [])])
    return classify(table, { cwd, marked, except, protect: [process.pid, ...protect] })
  },
  async stop(pids) {
    for (const p of pids) sigkill(p)
    for (let i = 0; i < 40 && pids.some(alive); i++) await sleep(50)
  },
  stopNxDaemon(worktree) {
    const pid = nxDaemonOf(worktree)
    if (pid) sigkill(pid, 'SIGTERM') // nx stops its plugin workers and removes its socket on SIGTERM
    return pid
  },
  erase(dir) {
    spawn('rm', ['-rf', dir], { detached: true, stdio: 'ignore' }).unref()
  },
}
