// @ts-check
/**
 * The Forgejo hosts this machine is signed in to, and the remotes that belong to them.
 *
 * `graft forgejo login <host>` writes one record per host, `$GRAFT_HOME/forgejo/<host>.json`. It holds no secret:
 * the host, its URL, the OAuth client ID and who signed in. The record is what makes a remote "a Forgejo host the
 * user set up": without one, graft refuses the remote, and never sends it anything.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { graftHome, parseRemote } from '../config.mjs'
import { PublishError } from '../errors.mjs'

/**
 * @typedef {{ host: string, url: string, clientId: string, user: string }} HostRecord
 *   `host` is `name[:port]`; `url` is its origin, the only one its credentials are sent to.
 * @typedef {HostRecord & { owner: string, repo: string, ssh: string | null }} ForgejoRemote
 *   `ssh`: the remote's URL when it is an SSH one, which graft reads over HTTPS instead.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * `codeberg.org` or `https://codeberg.org` as `{ host, url }`. HTTPS only, except on this machine.
 * @param {string} input
 */
export function parseHost(input) {
  const text = String(input ?? '').trim()
  let u
  try {
    u = new URL(text.includes('://') ? text : `https://${text}`)
    if (!text.includes('://') && LOOPBACK.has(u.hostname)) u = new URL(`http://${text}`)
  } catch {
    throw new PublishError(`not a Forgejo host: ${JSON.stringify(text)}. Give its name, e.g. codeberg.org`)
  }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash)
    throw new PublishError('give the Forgejo host alone, e.g. codeberg.org: no user, path or query')
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname)))
    throw new PublishError(`refusing ${u.protocol}//${u.host}: credentials go over HTTPS only (HTTP on loopback only)`)
  if (/(^|\.)github\.com$/.test(u.hostname))
    throw new PublishError('github.com is not a Forgejo host. graft works there as a GitHub App: graft setup')
  return { host: u.host, url: u.origin }
}

/** Where the host records and their refresh locks live. */
export const hostsDir = (env = process.env) => join(graftHome(env), 'forgejo')

/** @param {string} host @param {NodeJS.ProcessEnv} [env] @param {string} [ext] */
export const hostFile = (host, env = process.env, ext = 'json') =>
  join(hostsDir(env), `${encodeURIComponent(host)}.${ext}`)

/** Every host signed in to. @param {NodeJS.ProcessEnv} [env] @returns {HostRecord[]} */
export function loadHosts(env = process.env) {
  /** @type {string[]} */
  let names
  try {
    names = readdirSync(hostsDir(env)).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  return names.map((name) => {
    const file = join(hostsDir(env), name)
    try {
      const r = JSON.parse(readFileSync(file, 'utf8'))
      // The URL decides where credentials go: held to the same rule as at sign-in, and to the file's own name.
      const { host, url } = parseHost(r.url)
      if (`${encodeURIComponent(host)}.json` !== name || !r.clientId || !r.user) throw new Error('does not match')
      return { host, url, clientId: String(r.clientId), user: String(r.user) }
    } catch {
      throw new PublishError(
        `${file} is not a valid Forgejo host record. Delete it and run: graft forgejo login <host>`,
      )
    }
  })
}

/** @param {HostRecord} record @param {NodeJS.ProcessEnv} [env] */
export function saveHost(record, env = process.env) {
  mkdirSync(hostsDir(env), { recursive: true, mode: 0o700 })
  writeFileSync(hostFile(record.host, env), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
}

/**
 * A remote URL's parts, or `null` when it does not name an `owner/repo` on a host. An SSH remote has no `origin`.
 * @param {string} url
 * @returns {{ hostname: string, origin: string | null, owner: string, repo: string } | null}
 */
function remoteParts(url) {
  const text = String(url ?? '').trim()
  const scp = /^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(text)
  let u
  try {
    u = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : text)
  } catch {
    return null
  }
  if (!['https:', 'http:', 'ssh:'].includes(u.protocol) || !u.hostname) return null
  const path = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname)
  if (!path) return null
  return { hostname: u.hostname, origin: u.protocol === 'ssh:' ? null : u.origin, owner: path[1], repo: path[2] }
}

/**
 * The Forgejo repository a remote names, when its host is one the user signed in to. A GitHub remote answers `null`
 * before any record is read.
 * @param {string} url @param {NodeJS.ProcessEnv} [env]
 * @returns {ForgejoRemote | null}
 */
export function forgejoRemote(url, env = process.env) {
  if (parseRemote(url)) return null
  const r = remoteParts(url)
  if (!r) return null
  const record = loadHosts(env).find((h) => (r.origin ? h.url === r.origin : new URL(h.url).hostname === r.hostname))
  return record ? { ...record, owner: r.owner, repo: r.repo, ssh: r.origin ? null : url.trim() } : null
}

/** The host of a remote graft has no way to work with, for the refusal's wording. @param {string} url */
export function unknownHost(url) {
  if (parseRemote(url)) return null
  const r = remoteParts(url)
  return r ? (r.origin ? new URL(r.origin).host : r.hostname) : null
}

/** @param {{ host: string }} forgejo @param {string} what */
export const notSupported = (forgejo, what) =>
  new PublishError(`${what}: not supported on Forgejo (${forgejo.host}). Nothing was checked or changed.`)
