// @ts-check
/**
 * The five inbox actions canopy can take, each one `graft` call as the App: answer, done, approve, requeue, close.
 * Everything else canopy does is a read. An answer is a comment carrying cambium's answer marker
 * (cambium human-reply.mjs `renderAnswerMarker`) naming the person, because a comment the App posts counts as a
 * human reply only with it; cambium then wakes the issue for triage.
 *
 * On an issue labelled `needs:approval` (or whose PR cambium holds for a person), approve records the person's approval
 * of the head they were shown (`graft pr approve`) instead of merging; cambium merges once CI is green.
 */
import { execFile } from 'node:child_process'
import { meaningOf } from '@oakgreencc/cambium/approval'
import { NEEDS_APPROVAL, WHY } from '@oakgreencc/cambium/labels'

export const KINDS = /** @type {const} */ (['answer', 'done', 'approve', 'requeue', 'close'])
/** Longest comment canopy posts. */
export const MAX_TEXT = 60_000

/**
 * @typedef {(cmd: string, args: string[], o?: { input?: string }) => Promise<string>} Exec
 * @typedef {{
 *   comment(slug: string, number: number, body: string): Promise<unknown>,
 *   label(slug: string, number: number, change: { add: string[], remove: string[] }): Promise<unknown>,
 *   close(slug: string, number: number, body: string): Promise<unknown>,
 *   merge(slug: string, pr: number, o?: { auto?: boolean }): Promise<unknown>,
 *   approve(slug: string, pr: number, by: { login: string, head: string }): Promise<unknown>,
 * }} GraftWriter
 * @typedef {{ repo: string, number: number, kind: typeof KINDS[number], text?: string, pr?: number, head?: string }} ActionRequest
 *   `head`: the commit of the PR the page showed, for an approval.
 */

/** @type {Exec} */
const defaultExec = (cmd, args, { input } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { maxBuffer: 8 * 1024 * 1024, timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.slice(0, 2).join(' ')}: ${String(stderr || err.message).trim()}`))
      else resolve(stdout)
    })
    child.stdin?.end(input ?? '')
  })

/**
 * The writes, through graft. Bodies go on stdin (`--body-file -`), never on the command line.
 * @param {{ exec?: Exec, bin?: string }} [opts]
 * @returns {GraftWriter}
 */
export function graftWriter({ exec = defaultExec, bin = 'graft' } = {}) {
  return {
    comment: (slug, number, body) =>
      exec(bin, ['issue', 'comment', String(number), '--body-file', '-', '--repo', slug], { input: body }),
    label: (slug, number, { add, remove }) =>
      exec(bin, [
        'issue',
        'label',
        String(number),
        ...(add.length ? ['--add', add.join(',')] : []),
        ...(remove.length ? ['--remove', remove.join(',')] : []),
        '--repo',
        slug,
      ]),
    close: (slug, number, body) =>
      exec(bin, ['issue', 'close', String(number), '--body-file', '-', '--reason', 'not_planned', '--repo', slug], {
        input: body,
      }),
    merge: (slug, pr, { auto = false } = {}) =>
      exec(bin, ['pr', 'merge', String(pr), ...(auto ? ['--auto'] : []), '--repo', slug]),
    approve: (slug, pr, { login, head }) =>
      exec(bin, ['pr', 'approve', String(pr), '--as', login, '--head', head, '--repo', slug]),
  }
}

/**
 * cambium's answer marker (human-reply.mjs `renderAnswerMarker`, same shape and escaping): the comment is the
 * person's reply though the App posts it.
 * @param {{ graph: string | null, decideAt: string | null, answerer: string }} a
 */
export const answerMarker = (a) => `<!-- cambium:answer ${JSON.stringify(a).replace(/--/g, '-\\u002d')} -->`

/** A reply as `login`: the text, then the marker. @param {string} text @param {string} login @param {string} at */
export const answerBody = (text, login, at) =>
  `${text.trim()}\n\n${answerMarker({ graph: 'canopy', decideAt: at, answerer: login })}`

/**
 * The person's GitHub login, the `answerer` of their replies. The first of: forest.json's `canopy.login`,
 * `$GITHUB_USER` (what cambium's `decide --as` falls back to), the first of cambium's `decide.answerers.github`,
 * `gh api user` (the person's own gh session; graft acts as an App and has no user), then `$USER` (cambium's last
 * fallback too). null when none answers.
 *
 * @param {{ configured?: unknown, answerers?: unknown, env?: Record<string, string | undefined>, exec?: Exec }} o
 * @returns {Promise<string | null>}
 */
export async function resolveLogin({ configured, answerers, env = process.env, exec = defaultExec }) {
  const ok = (/** @type {unknown} */ v) =>
    typeof v === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(v.trim()) ? v.trim() : null
  const first = ok(configured) ?? ok(env.GITHUB_USER) ?? (Array.isArray(answerers) ? ok(answerers[0]) : null)
  if (first) return first
  try {
    const out = ok((await exec('gh', ['api', 'user', '--jq', '.login'])).trim())
    if (out) return out
  } catch {}
  return ok(env.USER)
}

/**
 * Check an `/api/action` body. Returns the request, or a string saying what is wrong.
 * @param {unknown} body @param {string[]} watched
 * @returns {ActionRequest | string}
 */
export function parseAction(body, watched) {
  const b = /** @type {any} */ (body)
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'body must be a JSON object'
  if (typeof b.repo !== 'string' || !watched.includes(b.repo)) return `repo must be a watched repository`
  if (!Number.isInteger(b.number) || b.number <= 0) return 'number must be a positive integer'
  if (!KINDS.includes(b.kind)) return `kind must be one of ${KINDS.join(', ')}`
  if (b.text !== undefined && typeof b.text !== 'string') return 'text must be a string'
  if (typeof b.text === 'string' && b.text.length > MAX_TEXT) return `text is over ${MAX_TEXT} characters`
  if (b.pr !== undefined && b.pr !== null && (!Number.isInteger(b.pr) || b.pr <= 0))
    return 'pr must be a positive integer'
  if (b.head !== undefined && b.head !== null && !/^[0-9a-f]{40}$/.test(b.head)) return 'head must be a commit sha'
  if (b.kind === 'answer' && !(typeof b.text === 'string' && b.text.trim())) return 'an answer needs text'
  return {
    repo: b.repo,
    number: b.number,
    kind: b.kind,
    ...(typeof b.text === 'string' && b.text.trim() ? { text: b.text } : {}),
    ...(b.pr ? { pr: b.pr } : {}),
    ...(b.head ? { head: b.head } : {}),
  }
}

/**
 * Do one action. `labels` are the issue's labels as canopy last read them (null when it is not in the view).
 * Returns the line the page shows; throws with graft's own error.
 *
 * @param {ActionRequest} a
 * `waits`: cambium holds the issue's PR for a person's approval (its queue view's `approval`).
 * @param {{ graft: GraftWriter, login: string | null, at: string, labels: string[] | null, waits?: boolean }} ctx
 */
export async function runAction(a, { graft, login, at, labels, waits = false }) {
  const ref = `${a.repo}#${a.number}`
  const needLogin = () => {
    if (!login) throw new Error('canopy does not know your GitHub login: set "login" in forest.json\'s canopy section')
    return login
  }
  const approve = async () => {
    const { pr, head } = a
    if (!pr || !head) throw new Error('canopy did not say which commit you saw: reload the page and approve again')
    await graft.approve(a.repo, pr, { login: needLogin(), head })
    const done = `recorded your approval of ${a.repo}#${pr} at ${head.slice(0, 7)}`
    if (waits) return `${done}; cambium merges it once CI is green`
    // Not waiting on this approval alone (a merge refused for another reason): try the merge too.
    try {
      await graft.merge(a.repo, pr, { auto: true })
    } catch (err) {
      throw new Error(`${done}, but it did not merge: ${/** @type {Error} */ (err).message}`)
    }
    return `${done} and merged it`
  }
  switch (a.kind) {
    case 'answer':
      // "Yes" typed in the answer box is the same yes as the button's.
      if (waits && meaningOf(a.text ?? '') === 'approve') return approve()
      await graft.comment(a.repo, a.number, answerBody(a.text ?? '', needLogin(), at))
      return `answered ${ref}; cambium sends it back to ${waits ? 'a worker' : 'triage'} on its next tick`
    case 'done':
      await graft.comment(a.repo, a.number, answerBody(a.text ?? 'Done.', needLogin(), at))
      return `marked ${ref} done; cambium sends it back to triage on its next tick`
    case 'approve':
      if (a.pr && (waits || labels?.includes(NEEDS_APPROVAL))) return approve()
      if (a.pr) {
        await graft.merge(a.repo, a.pr)
        return `merged ${a.repo}#${a.pr} for ${ref}`
      }
      await graft.comment(a.repo, a.number, answerBody(a.text ?? 'Approved.', needLogin(), at))
      return `approved ${ref}; cambium sends it back to triage on its next tick`
    case 'requeue': {
      const why = labels ? labels.filter((l) => l.startsWith('why:')) : Object.values(WHY)
      await graft.label(a.repo, a.number, { add: ['q:task'], remove: ['q:human', ...why] })
      return `requeued ${ref} to q:task`
    }
    case 'close':
      await graft.close(a.repo, a.number, a.text?.trim() || 'Closed from canopy: not planned.')
      return `closed ${ref} as not planned`
  }
  throw new Error(`unknown action ${a.kind}`)
}
