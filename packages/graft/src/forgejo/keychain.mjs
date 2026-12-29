// @ts-check
/**
 * A Forgejo host's credentials in the macOS login keychain, through `/usr/bin/security`:
 *
 *   `graft-forgejo:<host>`          the person's entry: account = client ID, password = client secret (empty for a
 *                                   public client). graft only reads it.
 *   `graft-forgejo-tokens:<host>`   graft's entry: account `graft-oauth-tokens`, the access and refresh tokens.
 *
 * Secrets never go into a child process's arguments, where `ps` shows them: a write is a command line on the stdin
 * of `security -i`. That reader cuts a line at 4096 bytes and ECHOES the rest as an unknown command, so an oversized
 * write is refused before it is sent, and nothing `security` prints is ever repeated.
 */
import { spawnSync } from 'node:child_process'
import { PublishError } from '../errors.mjs'

/** @typedef {{ access: string, refresh: string, expiresAt: number }} Tokens   `expiresAt`: epoch ms */
/** @typedef {(args: string[], input?: string) => { status: number | null, stdout: string }} Security */

const SECURITY = '/usr/bin/security'
const NOT_FOUND = 44
const MAX_LINE = 4000
const TOKENS_ACCOUNT = 'graft-oauth-tokens'
/** RFC 6750's token characters: none needs quoting, and none is the `:` that separates the stored fields. */
const TOKEN = /^[\w.~+/=-]+$/

/** @type {Security} */
const runSecurity = (args, input) => {
  const r = spawnSync(SECURITY, args, { input: input ?? '', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  return { status: r.status, stdout: r.stdout ?? '' }
}

export const clientService = (/** @type {string} */ host) => `graft-forgejo:${host}`
export const tokensService = (/** @type {string} */ host) => `graft-forgejo-tokens:${host}`

/** @param {unknown} token */
export const isToken = (token) => typeof token === 'string' && TOKEN.test(token)

/** @param {{ security?: Security, platform?: NodeJS.Platform }} [deps] */
export function loginKeychain({ security = runSecurity, platform = process.platform } = {}) {
  const supported = () => {
    if (platform !== 'darwin')
      throw new PublishError(
        `Forgejo sign-in is not supported on ${platform}: graft keeps its credentials in the macOS login keychain.`,
      )
  }
  /** @param {string[]} args @param {string} what @returns {string | null} */
  const find = (args, what) => {
    supported()
    const r = security(['find-generic-password', ...args])
    if (r.status === 0) return r.stdout
    if (r.status === NOT_FOUND) return null
    throw new PublishError(
      `could not read ${what} from the login keychain (security exited ${r.status}). ` +
        'If the keychain is locked, as over SSH, unlock it: security unlock-keychain',
    )
  }
  return {
    supported,

    /** The client the person registered: `secret` is `null` for a public one. @param {string} host */
    readClient(host) {
      const service = clientService(host)
      const item = find(['-s', service], `"${service}"`)
      const id = item && /^\s*"acct"<blob>="([^"]+)"/m.exec(item)?.[1]
      if (!id)
        throw new PublishError(
          `no OAuth client for ${host} in the login keychain: add a generic password with service "${service}", ` +
            'the client ID as its account and the client secret as its password (empty for a public client).',
        )
      const secret = find(['-s', service, '-a', id, '-w'], `"${service}"`)
      return { id, secret: secret?.replace(/\r?\n$/, '') || null }
    },

    /** @param {string} host @returns {Tokens | null} */
    readTokens(host) {
      const service = tokensService(host)
      const text = find(['-s', service, '-a', TOKENS_ACCOUNT, '-w'], `"${service}"`)
      const [version, expiresAt, access, refresh] = (text ?? '').trim().split(':')
      if (version !== 'v1' || !isToken(access) || !isToken(refresh)) return null
      return { access, refresh, expiresAt: Number(expiresAt) || 0 }
    },

    /** @param {string} host @param {Tokens} tokens */
    writeTokens(host, { access, refresh, expiresAt }) {
      supported()
      const service = tokensService(host)
      const value = `v1:${expiresAt}:${access}:${refresh}`
      const line = `add-generic-password -U -s ${service} -a ${TOKENS_ACCOUNT} -w ${value}\n`
      const failed = (/** @type {string} */ why) =>
        new PublishError(`could not save the ${host} sign-in to the login keychain: ${why}`)
      if (!isToken(access) || !isToken(refresh)) throw failed('the host sent a token in an unexpected form')
      if (line.length > MAX_LINE) throw failed('its tokens are too long for `security` to store')
      const r = security(['-i'], line)
      // `security -i` does not promise a failing exit code, so what was stored is read back.
      if (r.status !== 0 || find(['-s', service, '-a', TOKENS_ACCOUNT, '-w'], `"${service}"`)?.trim() !== value)
        throw failed('`security` did not store it. If the keychain is locked, unlock it: security unlock-keychain')
    },
  }
}

/** @typedef {ReturnType<typeof loginKeychain>} Keychain */
