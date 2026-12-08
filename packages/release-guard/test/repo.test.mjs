// @ts-check
/**
 * This repository, as it stands: no released package may ship changes that nothing would release. CI runs this
 * on every PR (the project depends on every released package, so it is always affected) and the release job runs
 * it before `nx release`, so a refactor that changes a published package's code fails there, not in a user's
 * `oakgreen update`. The target is not cached: the answer depends on git history and tags, not on files.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check, report } from '../src/guard.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('every released package whose shipped files changed has a releasing commit since its last release', (t) => {
  const env = { ...process.env }
  // A git hook (pre-commit runs this suite) points these at the hook's own repo state; read the checkout itself.
  for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete env[k]
  const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8', env })
  if (shallow.status !== 0) return t.skip('not a git checkout')
  assert.equal(shallow.stdout.trim(), 'false', 'a shallow clone has no release tags to compare against: fetch-depth 0')
  const vs = check({ cwd: root })
  assert.deepEqual(vs, [], `\n${report(vs)}`)
})
