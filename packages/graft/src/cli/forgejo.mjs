// @ts-check
/**
 * `graft forgejo login <host>` — sign in to a Forgejo host. For a person: it needs one approval in a browser.
 */
import { flag, has, positionals } from '../context.mjs'
import { PublishError } from '../errors.mjs'
import { parseHost } from '../forgejo/hosts.mjs'
import { signIn } from '../forgejo/oauth.mjs'

const USAGE =
  'usage: graft forgejo login <host> [--port <port>]\n\n' +
  'Signs in to a Forgejo host through its OAuth2 application, whose client ID and secret are in the macOS login\n' +
  'keychain (service graft-forgejo:<host>). Open the printed URL and approve. If the browser runs on another\n' +
  'machine, paste the URL it was redirected to. --port: the redirect port a confidential client registered.\n\n' +
  'The token has no scopes: graft can do whatever the user who approves can. Use a separate bot user.'

/**
 * One line from the terminal, never echoed: the pasted URL holds the authorization code. Without a terminal it
 * reads a line of stdin.
 * @param {AbortSignal} signal
 * @param {{ isTTY?: boolean, setRawMode?: (on: boolean) => unknown } & NodeJS.ReadableStream} [input]
 * @returns {Promise<string>}
 */
export function pastedLine(signal, input = process.stdin) {
  return new Promise((resolve, reject) => {
    let text = ''
    const raw = Boolean(input.isTTY && input.setRawMode)
    const done = () => {
      input.off('data', onData)
      if (raw) input.setRawMode?.(false)
      input.pause()
    }
    const onData = (/** @type {Buffer | string} */ chunk) => {
      for (const c of String(chunk)) {
        if (raw && c === '\u0003') {
          done()
          return reject(new PublishError('sign-in cancelled. Nothing was saved.'))
        }
        if (raw && (c === '\u007f' || c === '\b')) text = text.slice(0, -1)
        else if (c !== '\r' && c !== '\n') text += c
        else if (text.trim()) {
          done()
          // A terminal that brackets pastes wraps them in escape sequences.
          return resolve(text.replaceAll('\u001b[200~', '').replaceAll('\u001b[201~', ''))
        }
      }
    }
    if (raw) input.setRawMode?.(true)
    input.on('data', onData)
    input.resume()
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * @param {string[]} argv
 * @param {Partial<Parameters<typeof signIn>[0]>} [deps]
 */
export async function run(argv, deps = {}) {
  if (has(argv, '--help')) {
    console.log(USAGE)
    return 0
  }
  const [sub, name, ...extra] = positionals(argv, ['--port'])
  if (sub !== 'login' || !name || extra.length) throw new PublishError(USAGE)
  const port = has(argv, '--port') ? Number(flag(argv, '--port')) : 0
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new PublishError(`--port takes a port number\n\n${USAGE}`)
  const { host, url } = parseHost(name)
  const say = deps.say ?? console.log
  const { user } = await signIn({
    host,
    url,
    port,
    paste: (signal) => {
      say('Waiting. If that browser is on another machine, paste the URL it was redirected to (not shown), then enter:')
      return pastedLine(signal)
    },
    ...deps,
  })
  say(
    `signed in to ${host} as ${user}. graft now has all of ${user}'s access there: Forgejo's OAuth tokens have no scopes.`,
  )
  return 0
}
