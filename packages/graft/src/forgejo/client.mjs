// @ts-check
/**
 * The client for a Forgejo host: GitHub's client (github/app.mjs, for its paging, retries and errors) over a `fetch`
 * that signs in as the user, and that will send that sign-in to one place only, the host's own `/api/v1/`.
 */
import { PublishError } from '../errors.mjs'
import { createClient } from '../github/app.mjs'
import { notSupported } from './hosts.mjs'
import { loginKeychain } from './keychain.mjs'
import { accessToken, signInAgain } from './oauth.mjs'

/**
 * @param {{
 *   record: import('./hosts.mjs').HostRecord, env?: NodeJS.ProcessEnv, keychain?: import('./keychain.mjs').Keychain,
 *   fetch?: typeof globalThis.fetch, report?: (line: string) => void, sleep?: (ms: number) => Promise<void>,
 * }} input
 * @returns {import('../github/app.mjs').Client}
 */
export function forgejoClient({
  record,
  env = process.env,
  keychain = loginKeychain(),
  fetch = globalThis.fetch,
  report,
  sleep,
}) {
  const { host, url } = record
  const api = `${url}/api/v1`
  /** @type {string | null} */
  let token = null
  const renew = async (/** @type {string | null} */ rejected) => {
    token = await accessToken({ record, env, keychain, fetch, rejected })
  }

  /** @type {any} */
  const signedIn = async (/** @type {string} */ target, /** @type {RequestInit} */ init = {}) => {
    const u = new URL(target)
    if (u.origin !== url || !u.pathname.startsWith('/api/v1/'))
      throw new PublishError(`refusing to send the ${host} sign-in to ${u.origin}${u.pathname}`)
    const { 'X-GitHub-Api-Version': _, ...headers } = /** @type {Record<string, string>} */ (init.headers ?? {})
    const send = () =>
      fetch(u.href, {
        ...init,
        redirect: 'manual',
        headers: { ...headers, Accept: 'application/json', Authorization: `Bearer ${token}` },
      })
    if (!token) await renew(null)
    let res = await send()
    if (res.status === 401) {
      // Refused before it did anything, so repeating it is safe.
      await renew(token)
      res = await send()
      if (res.status === 401) throw new PublishError(`${host} does not accept the sign-in. ${signInAgain(host)}`)
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304)
      throw new PublishError(
        `${host} answered ${u.pathname} with a redirect, which graft does not follow. ` +
          'If the repository was renamed or moved, update the `origin` remote.',
      )
    return res
  }

  const base = createClient({ token: undefined, fetch: signedIn, report, ...(sleep ? { sleep } : {}) })
  const absolute = (/** @type {string} */ path) => (/^https?:\/\//.test(path) ? path : `${api}${path}`)

  /** Name the path as the caller did, and never repeat the token should a host echo it. @param {any} err */
  const cleaned = (err) => {
    if (err instanceof PublishError) return err
    let message = String(err?.message ?? err).replaceAll(api, '')
    if (token) message = message.replaceAll(token, '[token]')
    return Object.assign(new PublishError(`${host}: ${message}`), {
      status: err?.status,
      headers: err?.headers,
      cause: err?.cause,
    })
  }
  /** @param {(path: string, ...rest: any[]) => Promise<any>} call @returns {any} */
  const on =
    (call) =>
    async (/** @type {string} */ path, /** @type {any[]} */ ...rest) => {
      try {
        return await call(absolute(path), ...rest)
      } catch (err) {
        throw cleaned(err)
      }
    }
  return {
    api: on(base.api),
    json: on(base.json),
    raw: on(base.raw),
    getOrNull: on(base.getOrNull),
    paginate: on(base.paginate),
    download: on(base.download),
    graphql: async () => {
      throw notSupported(record, 'GraphQL')
    },
  }
}
