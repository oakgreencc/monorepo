// @ts-check
/**
 * Signing in to a Forgejo host: OAuth2's authorization code flow with PKCE (S256), then refreshing by itself.
 *
 * Forgejo's OAuth tokens have no scopes. An access token can do anything the user who approved can, so it is handled
 * as a full account credential: kept in the keychain, sent to that host alone, and never part of a message. The
 * same goes for the code, the PKCE verifier and the client secret. A token endpoint's answer is reduced to its
 * status and its `error` code before it reaches an error message.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { PublishError } from '../errors.mjs'
import { hostFile, saveHost } from './hosts.mjs'
import { isToken, loginKeychain } from './keychain.mjs'
import { withLock } from './lock.mjs'

/** @typedef {import('./hosts.mjs').HostRecord} HostRecord */
/** @typedef {import('./keychain.mjs').Keychain} Keychain */
/** @typedef {import('./keychain.mjs').Tokens} Tokens */

const REQUEST_TIMEOUT_MS = 30_000
const APPROVAL_TIMEOUT_MS = 10 * 60_000
/** A token this close to its end is refreshed first, so it does not lapse mid-request. */
const EXPIRY_MARGIN_MS = 30_000

const random = () => randomBytes(32).toString('base64url')

/** @param {string} verifier */
export const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url')

export const signInAgain = (/** @type {string} */ host) => `Sign in again: graft forgejo login ${host}`

/** The token endpoint said no, as opposed to not answering. */
class Refused extends Error {}

/**
 * @param {{ url: string, host: string, form: Record<string, string>, fetch: typeof globalThis.fetch }} input
 * @returns {Promise<Tokens>}
 */
async function requestTokens({ url, host, form, fetch }) {
  let status = 0
  /** @type {any} */
  let body = null
  try {
    const res = await fetch(`${url}/login/oauth/access_token`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    status = res.status
    body = await res.json().catch(() => null)
  } catch (err) {
    const code = /** @type {any} */ (err)?.cause?.code ?? /** @type {any} */ (err)?.name
    throw new PublishError(`could not reach ${host} to get a token (${code}). Try again.`)
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 429)
    throw new Refused(/^[a-z_]{1,40}$/.test(body?.error) ? body.error : `HTTP ${status}`)
  if (status !== 200) throw new PublishError(`${host} answered HTTP ${status} to a token request. Try again.`)
  if (!isToken(body?.access_token) || !(body.refresh_token === undefined || isToken(body.refresh_token)))
    throw new PublishError(`${host} answered a token request with something that is not a token.`)
  return {
    access: body.access_token,
    refresh: body.refresh_token ?? form.refresh_token ?? '',
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
  }
}

/** @param {{ id: string, secret: string | null }} client */
const clientForm = ({ id, secret }) => ({ client_id: id, ...(secret ? { client_secret: secret } : {}) })

/**
 * A usable access token for `record`'s host, refreshed when it has lapsed or when the host `rejected` it.
 *
 * Forgejo invalidates a refresh token once it is used, so two processes refreshing at once would lose the sign-in:
 * the refresh happens under a lock, and whoever waited for it reads the keychain again and uses what the other saved.
 *
 * @param {{ record: HostRecord, env?: NodeJS.ProcessEnv, keychain?: Keychain, fetch?: typeof globalThis.fetch, rejected?: string | null }} input
 * @returns {Promise<string>}
 */
export async function accessToken({
  record,
  env = process.env,
  keychain = loginKeychain(),
  fetch = globalThis.fetch,
  rejected = null,
}) {
  const { host, url } = record
  const read = () => {
    const tokens = keychain.readTokens(host)
    if (!tokens) throw new PublishError(`not signed in to ${host}. ${signInAgain(host)}`)
    return tokens
  }
  const usable = (/** @type {Tokens} */ t) => t.access !== rejected && t.expiresAt - EXPIRY_MARGIN_MS > Date.now()
  const held = read()
  if (usable(held)) return held.access
  return withLock(hostFile(host, env, 'lock'), async () => {
    const now = read()
    if (usable(now)) return now.access
    const client = keychain.readClient(host)
    if (client.id !== record.clientId)
      throw new PublishError(`the OAuth client for ${host} changed since you signed in. ${signInAgain(host)}`)
    try {
      const form = { ...clientForm(client), grant_type: 'refresh_token', refresh_token: now.refresh }
      const fresh = await requestTokens({ url, host, form, fetch })
      keychain.writeTokens(host, fresh)
      return fresh.access
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      throw new PublishError(`${host} refused to refresh the sign-in (${err.message}). ${signInAgain(host)}`)
    }
  })
}

/**
 * The authorization code in a redirected URL. Refused unless its `state` is the one this sign-in sent: anything else
 * is another sign-in's answer, or somebody else's.
 * @param {string} text @param {string} state @returns {string}
 */
export function codeFrom(text, state) {
  let query
  try {
    query = new URL(text.trim()).searchParams
  } catch {
    throw new PublishError('sign-in refused: that is not the redirected URL. Nothing was saved; run the command again.')
  }
  const got = Buffer.from(query.get('state') ?? '')
  const want = Buffer.from(state)
  if (got.length !== want.length || !timingSafeEqual(got, want))
    throw new PublishError(
      'sign-in refused: the redirect carries a missing or wrong `state`, so it does not answer this sign-in. ' +
        'Nothing was saved; run the command again.',
    )
  const code = query.get('code')
  if (!code) throw new PublishError('sign-in refused: it was not approved in the browser. Nothing was saved.')
  return code
}

/**
 * Sign in to a Forgejo host. A person approves once in a browser; the redirect comes back to a listener on
 * 127.0.0.1, or, when the browser runs on another machine, is pasted into the terminal (`paste`).
 *
 * @param {{
 *   host: string, url: string, port?: number, env?: NodeJS.ProcessEnv, keychain?: Keychain,
 *   fetch?: typeof globalThis.fetch, say?: (line: string) => void, timeoutMs?: number,
 *   paste?: (signal: AbortSignal) => Promise<string>,
 * }} input `port`: 0 for any free one. `paste`: resolves with a pasted line; never, when there is no terminal.
 * @returns {Promise<HostRecord>}
 */
export async function signIn({
  host,
  url,
  port = 0,
  env = process.env,
  keychain = loginKeychain(),
  fetch = globalThis.fetch,
  say = console.log,
  timeoutMs = APPROVAL_TIMEOUT_MS,
  paste = () => new Promise(() => {}),
}) {
  const client = keychain.readClient(host)
  const state = random()
  const verifier = random()

  /** @type {(url: string) => void} */
  let arrived = () => {}
  /** @type {Promise<string>} */
  const callback = new Promise((resolve) => {
    arrived = resolve
  })
  const server = createServer((req, res) => {
    const target = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || target.pathname !== '/callback') return void res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    })
    res.end('graft received the answer. Go back to the terminal; you can close this tab.\n')
    arrived(target.href)
  })
  await new Promise((resolve, reject) => {
    server.once('error', (err) =>
      reject(new PublishError(`could not listen on 127.0.0.1:${port} (${/** @type {any} */ (err).code})`)),
    )
    server.listen(port, '127.0.0.1', () => resolve(undefined))
  })
  const redirect = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/callback`

  const stop = new AbortController()
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  let code
  try {
    const authorize = new URL(`${url}/login/oauth/authorize`)
    authorize.search = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirect,
      response_type: 'code',
      state,
      code_challenge: challengeOf(verifier),
      code_challenge_method: 'S256',
    }).toString()
    say(`Open this in a browser, signed in to ${host} as the user graft should act as:\n\n  ${authorize.href}\n`)
    if (!port)
      say(
        'If Forgejo says the redirect URI is not registered, the application is a confidential client: register\n' +
          'http://127.0.0.1:<port>/callback and pass --port <port>.\n',
      )
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new PublishError(`nobody approved within ${Math.round(timeoutMs / 60_000)} minutes.`)),
        timeoutMs,
      )
    })
    code = codeFrom(await Promise.race([callback, paste(stop.signal), timeout]), state)
  } finally {
    clearTimeout(timer)
    stop.abort()
    server.close()
    server.closeIdleConnections()
  }

  /** @type {Tokens} */
  let tokens
  try {
    tokens = await requestTokens({
      url,
      host,
      fetch,
      form: {
        ...clientForm(client),
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
      },
    })
  } catch (err) {
    if (!(err instanceof Refused)) throw err
    throw new PublishError(
      `${host} refused the sign-in (${err.message}). Check the client ID and secret, and try again.`,
    )
  }
  const who = await fetch(`${url}/api/v1/user`, {
    redirect: 'manual',
    headers: { Accept: 'application/json', Authorization: `Bearer ${tokens.access}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => null)
  const user = who?.status === 200 ? (await who.json().catch(() => null))?.login : null
  if (typeof user !== 'string' || !user) throw new PublishError(`${host} did not say who signed in. Nothing was saved.`)

  const record = { host, url, clientId: client.id, user }
  await withLock(hostFile(host, env, 'lock'), async () => {
    keychain.writeTokens(host, tokens)
    saveHost(record, env)
  })
  return record
}
