// @ts-check
/**
 * A change as Forgejo's `POST /repos/{owner}/{repo}/contents` takes it: a list of files to create, update or delete.
 *
 * The endpoint has no file mode, no symlinks, no submodules and no parent list. An update keeps the mode a file
 * already has (checked against Forgejo 17.0.5), so content edits, adds, deletes and renames of ordinary files are
 * exact. The rest is refused here, by path, before anything is sent. The caller still compares the tree Forgejo
 * built with the local one (publish.mjs).
 */
import { PublishError } from '../errors.mjs'
import { parseDiffTree } from '../publish/tree.mjs'

const NONE = '000000'
const REGULAR = '100644'
const EXECUTABLE = '100755'
const SYMLINK = '120000'
const SUBMODULE = '160000'

/** @typedef {{ operation: 'create' | 'update' | 'delete', path: string, sha?: string, content?: string }} FileOperation */

/** Why the API cannot carry this entry, or `null`. @param {ReturnType<typeof parseDiffTree>[number]} e */
function unsupported({ srcMode, dstMode }) {
  if (srcMode === SUBMODULE || dstMode === SUBMODULE) return 'a submodule'
  if (srcMode === SYMLINK || dstMode === SYMLINK) return 'a symlink'
  if (dstMode === NONE) return null
  if (srcMode === NONE) return dstMode === EXECUTABLE ? 'a new executable file (a rename counts as one)' : null
  if (srcMode !== dstMode) return `a mode change (${srcMode} to ${dstMode})`
  return [REGULAR, EXECUTABLE].includes(dstMode) ? null : `file mode ${dstMode}`
}

/** The paths Git LFS stores, by the attributes `tree` holds: Forgejo would write a pointer of its own for them. */
function lfsPaths(git, tree, paths) {
  if (!paths.length) return []
  const out = git(['check-attr', `--source=${tree}`, '-z', '--stdin', 'filter'], {
    input: paths.map((/** @type {string} */ p) => `${p}\0`).join(''),
  }).split('\0')
  return paths.filter((_, i) => out[i * 3 + 2] === 'lfs')
}

/**
 * The operations that turn `base`'s tree into `tree`, or a refusal naming every path that cannot be carried.
 *
 * @param {{ git: Function, base: string, tree: string }} input
 * @returns {FileOperation[]}
 */
export function planFiles({ git, base, tree }) {
  const entries = parseDiffTree(git(['diff-tree', '-r', '--no-renames', '-z', base, tree]))
  /** @type {Map<string, string>} */
  const refused = new Map()
  for (const e of entries) {
    const why = unsupported(e)
    if (why) refused.set(e.path, why)
  }
  const written = entries.filter((e) => e.dstMode !== NONE).map((e) => e.path)
  // The server reads the attributes of the branch as it is; the tree's say what the content should be.
  for (const source of [base, tree]) for (const p of lfsPaths(git, source, written)) refused.set(p, 'a Git LFS file')
  const gone = new Set(entries.filter((e) => e.dstMode === NONE).map((e) => e.path))
  const parents = (/** @type {string} */ p) =>
    p
      .split('/')
      .slice(0, -1)
      .map((_, i, dirs) => dirs.slice(0, i + 1).join('/'))
  for (const p of written) if (parents(p).some((d) => gone.has(d))) refused.set(p, 'a file replaced by a directory')
  const emptied = new Set([...gone].flatMap(parents))
  for (const p of written) if (emptied.has(p)) refused.set(p, 'a directory replaced by a file')

  if (refused.size)
    throw new PublishError(
      `refusing to publish: Forgejo's API cannot carry ${refused.size} path${refused.size === 1 ? '' : 's'} exactly:\n\n` +
        `${[...refused].map(([p, why]) => `  ${p}: ${why}`).join('\n')}\n\n` +
        'Nothing was committed. Leave them out with --paths, or have a person push them.',
    )
  return entries.map(({ path, srcMode, dstMode, srcSha, dstSha }) => {
    if (dstMode === NONE) return { operation: 'delete', path, sha: srcSha }
    const content = git(['cat-file', 'blob', dstSha], { encoding: 'buffer' }).toString('base64')
    return srcMode === NONE
      ? { operation: 'create', path, content }
      : { operation: 'update', path, content, sha: srcSha }
  })
}
