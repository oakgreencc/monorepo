// @ts-check
/**
 * The release guard: refuses history in which a published package's shipped files changed while nothing would
 * release them.
 *
 * nx releases a package (nx.json `release`) only when a commit since its last tag `<project>@<version>` that
 * touches it is a releasing type: `feat`, `fix`, `perf`, or any type marked breaking. A `refactor:` or `chore:`
 * commit that changes a shipped file leaves npm serving the old tarball under the same version, while dependents
 * released from the new source pin that version and expect the change. `oakgreen update` then installs a stack
 * that cannot start (it happened: cambium's `./layout` export, oakgreen 0.0.117). The guard finds that state, per
 * released project: the shipped files that differ from its last release, and whether any commit since would
 * release it.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

/** Commit types that make nx bump a version: its defaults (feat, fix) plus nx.json's `perf`. */
export const RELEASING_TYPES = ['feat', 'fix', 'perf']

/**
 * package.json fields that change what an install gets or how it runs. The rest (scripts, devDependencies, nx)
 * change nothing a user installs, and `version` is the release's own business.
 */
export const MANIFEST_FIELDS = [
  'name',
  'type',
  'main',
  'module',
  'exports',
  'imports',
  'bin',
  'files',
  'engines',
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'os',
  'cpu',
]

/**
 * Whether a commit message releases what it touches: a releasing type, or any type marked breaking (`type!:` or
 * a `BREAKING CHANGE:` footer). A message that is not a conventional commit releases nothing.
 * @param {string} message the whole message, subject first
 */
export function releases(message) {
  const [subject = '', ...rest] = message.split('\n')
  const m = /^(\w+)(?:\([^)]*\))?(!)?:\s/.exec(subject.trim())
  if (!m) return false
  if (m[2] || /^BREAKING[ -]CHANGE:/m.test(rest.join('\n'))) return true
  return RELEASING_TYPES.includes(m[1])
}

/**
 * Whether a path inside a package ships code or config an install runs: package.json, and what `files` lists (a
 * directory entry ships everything under it; without `files`, everything but node_modules). README and LICENSE
 * ship too but run nothing, so a stale copy on npm breaks no one: `docs:` commits may change them freely.
 * @param {string} rel path relative to the package root, posix separators
 * @param {string[] | undefined} files the manifest's `files`
 */
export function isShipped(rel, files) {
  if (rel === 'package.json') return true
  if (/^(README|LICEN[CS]E|CHANGELOG)(\.[^/]*)?$/i.test(rel)) return false
  if (!files) return !rel.startsWith('node_modules/')
  return files.some((f) => {
    const p = f.replace(/^\.\//, '').replace(/\/+$/, '')
    if (p.includes('*')) return posix.matchesGlob(rel, p) || posix.matchesGlob(rel, `${p}/**`)
    return rel === p || rel.startsWith(`${p}/`)
  })
}

/**
 * Whether two package.json texts differ in a field an install sees (MANIFEST_FIELDS).
 * @param {string | null} a @param {string | null} b
 */
export function manifestChanged(a, b) {
  if (a == null || b == null) return a !== b
  const pick = (/** @type {string} */ t) => {
    const j = JSON.parse(t)
    return JSON.stringify(MANIFEST_FIELDS.map((k) => [k, j[k] ?? null]))
  }
  return pick(a) !== pick(b)
}

/**
 * @typedef {{ name: string, dir: string }} Project a released nx project and its directory, repo-relative
 * @typedef {{ project: string, tag: string, files: string[], commits: string[] }} Violation
 */

/** @param {string} cwd @param {string[]} args @returns {string | null} git's output, null when it fails */
function gitOut(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return r.status === 0 ? r.stdout : null
}
/** @param {string} cwd @param {string[]} args @returns {string} */
function git(cwd, args) {
  const out = gitOut(cwd, args)
  if (out == null) throw new Error(`git ${args.join(' ')} failed in ${cwd}`)
  return out
}

/**
 * The released projects: nx.json's `release.projects`, each matched to its directory under packages/ by its nx
 * project name (`nx.name` in package.json, else the package name).
 * @param {string} cwd repo root @returns {Project[]}
 */
export function releasedProjects(cwd) {
  const nx = JSON.parse(readFileSync(join(cwd, 'nx.json'), 'utf8'))
  const names = /** @type {string[]} */ (nx.release?.projects || [])
  /** @type {Map<string, string>} */
  const dirs = new Map()
  const root = join(cwd, 'packages')
  for (const d of existsSync(root) ? readdirSync(root) : []) {
    const f = join(root, d, 'package.json')
    if (!existsSync(f)) continue
    const p = JSON.parse(readFileSync(f, 'utf8'))
    dirs.set(p.nx?.name || p.name, `packages/${d}`)
  }
  return names.flatMap((name) => {
    const dir = dirs.get(name)
    return dir ? [{ name, dir }] : []
  })
}

/**
 * The project's newest release tag reachable from `head`, or null before its first release.
 * @param {string} cwd @param {string} name @param {string} head
 */
export function lastTag(cwd, name, head) {
  const out = git(cwd, ['tag', '--merged', head, '--list', `${name}@*`, '--sort=-v:refname'])
  return out.split('\n').find(Boolean) || null
}

/**
 * Every released project whose shipped files at `head` differ from its last release, with no commit between
 * that would release it.
 * @param {{ cwd: string, head?: string }} o @returns {Violation[]}
 */
export function check({ cwd, head = 'HEAD' }) {
  /** @type {Violation[]} */
  const out = []
  for (const p of releasedProjects(cwd)) {
    const tag = lastTag(cwd, p.name, head)
    if (!tag) continue
    const changed = git(cwd, ['diff', '--name-only', tag, head, '--', p.dir]).split('\n').filter(Boolean)
    if (!changed.length) continue
    const now = gitOut(cwd, ['show', `${head}:${p.dir}/package.json`])
    const then = gitOut(cwd, ['show', `${tag}:${p.dir}/package.json`])
    const files = now ? JSON.parse(now).files : undefined
    const shipped = changed
      .map((f) => f.slice(p.dir.length + 1))
      .filter((rel) => isShipped(rel, files))
      .filter((rel) => rel !== 'package.json' || manifestChanged(then, now))
    if (!shipped.length) continue
    const commits = git(cwd, ['log', '--no-merges', '--format=%h%x1f%B%x1e', `${tag}..${head}`, '--', p.dir])
      .split('\x1e')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const [sha, msg = ''] = x.split('\x1f')
        return { sha, msg }
      })
    if (commits.some((c) => releases(c.msg))) continue
    out.push({
      project: p.name,
      tag,
      files: shipped.map((rel) => `${p.dir}/${rel}`),
      commits: commits.map((c) => `${c.sha} ${c.msg.split('\n')[0]}`),
    })
  }
  return out
}

/** What a failing check prints. @param {Violation[]} vs */
export function report(vs) {
  return vs
    .map((v) =>
      [
        `${v.project}: shipped files changed since ${v.tag}, and no commit since would release it.`,
        `  changed: ${v.files.slice(0, 8).join(', ')}${v.files.length > 8 ? `, and ${v.files.length - 8} more` : ''}`,
        `  commits: ${v.commits.length ? v.commits.join(' | ') : '(none)'}`,
        `  npm would keep serving ${v.tag} while dependents released from this source expect the change.`,
        `  Fix: the commit that changes ${v.project}'s shipped files must be feat, fix or perf (or breaking).`,
      ].join('\n'),
    )
    .join('\n\n')
}
