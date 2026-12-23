// @ts-check
/**
 * The target repo's cleanup commands (convention.mjs `cleanup`): run in a worktree when its worker ends and before
 * the worktree is removed. What they delete is the repo's business; a failure is logged and stops nothing.
 */
import { spawn } from 'node:child_process'
import { descendants, psTable, sigkill } from './processes.mjs'

/** How long one cleanup command may run before it is killed. */
export const CLEANUP_LIMIT_MS = 5 * 60 * 1000

/** How much of a command's output its log line quotes. */
const TAIL = 400

/**
 * @typedef {'worker-end' | 'before-remove'} Moment
 * @param {string} cmd @param {{ cwd: string, env: NodeJS.ProcessEnv, limitMs: number }} o
 * @returns {Promise<string | null>} what went wrong, or null
 */
function runOne(cmd, { cwd, env, limitMs }) {
  return new Promise((res) => {
    let out = ''
    let late = false
    // Its own process group, so a kill takes what it started.
    const child = spawn('sh', ['-c', cmd], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const keep = (/** @type {Buffer} */ d) => {
      out = `${out}${d}`.slice(-TAIL)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    const stop = () => {
      if (!child.pid) return
      const tree = late ? descendants(child.pid, psTable()) : []
      for (const p of [-child.pid, ...tree]) sigkill(p)
    }
    const timer = setTimeout(() => {
      late = true
      stop()
    }, limitMs)
    const done = (/** @type {string | null} */ why) => {
      clearTimeout(timer)
      child.stdout.destroy()
      child.stderr.destroy()
      const tail = out.trim()
      res(why && tail ? `${why}: ${tail}` : why)
    }
    child.on('error', (err) => done(err.message))
    // `exit`, not `close`: something it left in the background may hold its output open.
    child.on('exit', (code, signal) => {
      if (!late) stop()
      done(late ? `killed after ${limitMs / 1000} s` : code === 0 ? null : `exited ${code ?? signal}`)
    })
  })
}

/**
 * Run `commands` in order, `sh -c` in the worktree, each for at most `limitMs`. One that fails is logged and the
 * next still runs. Never throws.
 *
 * @param {string[]} commands
 * @param {{ moment: Moment, worktree: string, repo: string, issue: number | null, branch: string,
 *   log: import('./tick-ctx.mjs').Deps['log'], limitMs?: number }} o
 */
export async function runCleanup(commands, { moment, worktree, repo, issue, branch, log, limitMs = CLEANUP_LIMIT_MS }) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    CAMBIUM_REPO: repo,
    CAMBIUM_ISSUE: issue === null ? '' : String(issue),
    CAMBIUM_BRANCH: branch,
    CAMBIUM_WORKTREE: worktree,
    CAMBIUM_CLEANUP: moment,
  }
  for (const cmd of commands) {
    const failed = await runOne(cmd, { cwd: worktree, env, limitMs })
    if (failed)
      log('warn', `cleanup (${moment}) \`${cmd}\` in ${worktree} ${failed}`, { repo, ...(issue ? { issue } : {}) })
  }
}
