// @ts-check
/**
 * `graft issue` — read and write issues as the App. Bodies come from files,
 * answers are JSON on stdout.
 *
 *   graft issue read <n>             the issue and its comments, oldest first
 *   graft issue create --title <t> --body-file <f> [--labels a,b] [--blocked-by m,owner/repo#m]
 *   graft issue comment <n> --body-file <f>
 *   graft issue close <n> --body-file <f> [--reason completed|not_planned|duplicate]
 *   graft issue edit <n> --body-file <f> --etag <etag from issue read>
 *   graft issue assign <n> --login <l>
 *   graft issue label <n> [--add a,b] [--remove c,d]
 *   graft issue block <n> --by <m | owner/repo#m>    n is blocked by m (a GitHub issue dependency)
 *   graft issue unblock <n> --by <m | owner/repo#m>
 *
 * An inline `--body` is refused: a body on a command line is where the shell
 * eats the backticks. `--body-file -` reads stdin. A read that cannot
 * complete is one line on stderr and exit 1, with nothing on stdout — so a
 * caller piping the JSON never parses a failure as an issue.
 */

import { readFileSync } from 'node:fs'
import { flag, has, positionals } from '../context.mjs'
import { PublishError } from '../errors.mjs'
import { refuseForgedApproval } from '../human-approval.mjs'
import {
  assignIssue,
  closeIssue,
  commentOnIssue,
  createIssue,
  editIssueBody,
  blockIssue,
  labelIssue,
  parseIssueRef,
  readIssue,
  unblockIssue,
  UNREADABLE,
} from '../github/issues.mjs'
import { COMMON_VALUE_FLAGS, contextFrom } from './common.mjs'

const USAGE = `usage: graft issue read <n>
       graft issue create --title <t> --body-file <f> [--labels a,b] [--blocked-by m,owner/repo#m]
       graft issue comment <n> --body-file <f>
       graft issue close <n> --body-file <f> [--reason completed|not_planned|duplicate]
       graft issue edit <n> --body-file <f> --etag <etag from issue read>
       graft issue assign <n> --login <login>
       graft issue label <n> [--add a,b] [--remove c,d]
       graft issue block <n> --by <m | owner/repo#m>
       graft issue unblock <n> --by <m | owner/repo#m>
(--body-file - reads stdin; common: -C <dir>, --repo <owner/repo>)`

const VALUE_FLAGS = [
  ...COMMON_VALUE_FLAGS,
  '--title',
  '--body-file',
  '--labels',
  '--reason',
  '--etag',
  '--login',
  '--add',
  '--remove',
  '--blocked-by',
  '--by',
  '--body',
]

const usage = () => new PublishError(USAGE)

/** `12` or `#12` → 12; anything else → null. @param {string | undefined} arg */
const issueNumber = (arg) => (/^#?\d+$/.test(arg ?? '') ? Number(String(arg).replace('#', '')) : null)

/** A blocker as given: `m`, `#m` or `owner/repo#m`. Checked here, resolved against the repo at run time. */
const isRef = (/** @type {string} */ arg) => parseIssueRef(arg, { owner: '_', repo: '_' }) !== null

/** @param {string[]} argv @param {string} name */
const list = (argv, name) =>
  (flag(argv, name) ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

/**
 * The command line → what to do, or a usage refusal before anything runs.
 *
 * @param {string[]} argv
 */
export function parse(argv) {
  // Bodies come from files: an inline body is refused with the flag to use.
  if (has(argv, '--body'))
    throw new PublishError(
      `refusing: --body — write the body to a file and pass --body-file (or --body-file - for stdin)\n${USAGE}`,
    )
  const [action, numberArg, ...extra] = positionals(argv, VALUE_FLAGS)
  const bodyFile = flag(argv, '--body-file')
  if (action === 'create') {
    const title = flag(argv, '--title')
    if (numberArg !== undefined || !title || !bodyFile) throw usage()
    const blockedBy = list(argv, '--blocked-by')
    if (!blockedBy.every(isRef)) throw usage()
    return { action, title, bodyFile, labels: list(argv, '--labels'), ...(blockedBy.length ? { blockedBy } : {}) }
  }
  const number = issueNumber(numberArg)
  if (number === null || extra.length) throw usage()
  switch (action) {
    case 'read':
      return { action, number }
    case 'comment':
      if (!bodyFile) throw usage()
      return { action, number, bodyFile }
    case 'close':
      if (!bodyFile) throw usage()
      return { action, number, bodyFile, reason: flag(argv, '--reason') ?? 'completed' }
    case 'edit': {
      // No --etag, no write: a blind body replace is the clobber this verb exists to prevent.
      const etag = flag(argv, '--etag')
      if (!bodyFile || !etag) throw usage()
      return { action, number, bodyFile, etag }
    }
    case 'assign': {
      const login = flag(argv, '--login')
      if (!login) throw usage()
      return { action, number, login }
    }
    case 'label': {
      const add = list(argv, '--add')
      const remove = list(argv, '--remove')
      if (!add.length && !remove.length) throw usage()
      return { action, number, add, remove }
    }
    case 'block':
    case 'unblock': {
      const by = flag(argv, '--by')
      if (!by || !isRef(by)) throw usage()
      return { action, number, by }
    }
  }
  throw usage()
}

/**
 * @param {string[]} argv
 * @param {{ client?: import('../github/app.mjs').Client, readFile?: (path: string) => string,
 *   stdin?: () => string, say?: (line: string) => void }} [deps]
 */
export async function run(
  argv,
  {
    client: given,
    readFile = (p) => readFileSync(p, 'utf8'),
    stdin = () => readFileSync(0, 'utf8'),
    say = console.log,
  } = {},
) {
  const intent = /** @type {any} */ (parse(argv))
  // The body is read before any request: a missing file writes nothing.
  const body = intent.bodyFile ? (intent.bodyFile === '-' ? stdin() : readFile(intent.bodyFile)) : null
  refuseForgedApproval(body)
  const ctx = contextFrom(argv, { needRoot: false, client: given, onForgejo: 'graft issue' })
  const { owner, repo } = ctx.repo()
  const client = await ctx.client()
  const at = { client, owner, repo }
  const print = (/** @type {unknown} */ value) => say(JSON.stringify(value, null, 2))
  const { number } = intent
  const ref = (/** @type {string} */ arg) =>
    /** @type {import('../github/issues.mjs').IssueRef} */ (parseIssueRef(arg, { owner, repo }))

  switch (intent.action) {
    case 'read': {
      /** @type {import('../github/issues.mjs').Failure[]} */
      const failures = []
      const issue = await readIssue({ ...at, number, failures })
      if (issue === UNREADABLE) {
        const [{ what, error }] = failures
        throw new PublishError(`issue read: ${what} is unreadable: ${error}`)
      }
      return print(issue)
    }
    case 'create':
      return print(
        await createIssue({
          ...at,
          title: intent.title,
          body,
          labels: intent.labels,
          blockedBy: (intent.blockedBy ?? []).map(ref),
        }),
      )
    case 'comment':
      return print(await commentOnIssue({ ...at, number, body }))
    case 'close':
      return print(await closeIssue({ ...at, number, body, reason: intent.reason }))
    case 'edit':
      return print(await editIssueBody({ ...at, number, body, etag: intent.etag }))
    case 'assign':
      return print(await assignIssue({ ...at, number, login: intent.login }))
    case 'label':
      return print(await labelIssue({ ...at, number, add: intent.add, remove: intent.remove }))
    case 'block':
      return print(await blockIssue({ ...at, number, by: ref(intent.by) }))
    case 'unblock':
      return print(await unblockIssue({ ...at, number, by: ref(intent.by) }))
  }
}
