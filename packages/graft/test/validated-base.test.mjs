// @ts-check
/**
 * The validated-base gate through the real verbs: `graft validate` writes the receipt, `graft publish` and
 * `graft merge` judge it, over a bare repo standing in for GitHub (fixtures.mjs).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAdvance, runMerge, runPublish } from '../src/cli/publish.mjs'
import { run as runValidate } from '../src/cli/validate.mjs'
import { receiptPath, writeReceipt } from '../src/gates/validated-base.mjs'
import { commitOn, run, scenario } from './fixtures.mjs'

process.env.OAKGREEN_FOREST_CONFIG_PATH = join(tmpdir(), 'graft-no-such-forest.json')

/** A worktree on `develop`'s head (A), with the verbs bound to it. */
function setup(t) {
  const s = scenario()
  t.after(s.cleanup)
  const { wt, bare, client } = s
  const flags = ['--base', 'develop', '--repo', 'o/r', '-C', wt]
  const said = async (/** @type {() => Promise<any>} */ fn) => {
    /** @type {string[]} */
    const lines = []
    const { log, error } = console
    console.log = console.error = (...args) => void lines.push(args.join(' '))
    try {
      await fn()
    } finally {
      Object.assign(console, { log, error })
    }
    return lines.join('\n')
  }
  return {
    ...s,
    write: (/** @type {string} */ path, text = 'changed\n') => writeFileSync(join(wt, path), text),
    head: () => run(wt, ['rev-parse', 'HEAD']).trim(),
    remote: (/** @type {string} */ branch) => run(bare, ['rev-parse', `refs/heads/${branch}`]).trim(),
    receipt: receiptPath(join(wt, '.git')),
    validate: () => said(async () => assert.equal(await runValidate([...flags, '--', 'true']), 0)),
    publish: (/** @type {string} */ branch, /** @type {string} */ paths, /** @type {string[]} */ ...more) =>
      said(() =>
        runPublish([branch, 'feat: x', '--paths', paths, ...more, ...flags], {
          client,
        }),
      ),
    merge: (/** @type {string} */ branch) => said(() => runMerge([branch, ...flags], { client })),
    advance: (/** @type {string} */ branch) => said(() => runAdvance([branch, '--repo', 'o/r', '-C', wt], { client })),
  }
}

test('publish: validated with HEAD behind the base is refused; the commands it names clear it', async (t) => {
  const s = setup(t)
  commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' }) // B: no overlap with the edit below
  s.write('a.txt')
  await s.validate()

  await assert.rejects(s.publish('agent/x', 'a.txt'), (/** @type {Error} */ e) => {
    assert.match(e.message, /does not contain/)
    assert.match(e.message, /graft advance develop\n\s+graft validate\n/)
    return true
  })
  assert.throws(() => s.remote('agent/x'), 'nothing reached GitHub')

  await s.advance('develop')
  await assert.rejects(s.publish('agent/x', 'a.txt'), /graft validate/, 'advancing alone validates nothing')
  await s.validate()
  await s.publish('agent/x', 'a.txt')
  assert.ok(s.remote('agent/x'))
})

test('publish: a base that moved after validation is stale; --stale-base-ok skips the check and says so', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  await s.validate()
  commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' })
  await assert.rejects(s.publish('agent/x', 'a.txt'), /validation ran against a different origin\/develop/)
  assert.match(await s.publish('agent/x', 'a.txt', '--stale-base-ok'), /--stale-base-ok: publishing without checking/)
})

test('publish to an existing branch is judged against its head, not the base', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  await s.publish('agent/x', 'a.txt')
  assert.equal(s.head(), s.remote('agent/x'))
  commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' })
  s.write('b.txt')
  await s.validate()
  commitOn(s.bare, 'develop', { 'theirs.txt': 'again\n' }) // and once more, after the validation
  await s.publish('agent/x', 'b.txt')

  // Someone else's commit on the branch is content the validation did not have.
  commitOn(s.bare, 'agent/x', { 'other.txt': 'other\n' })
  s.write('b.txt', 'again\n')
  await assert.rejects(
    s.publish('agent/x', 'b.txt'),
    /different origin\/agent\/x[\s\S]*graft advance agent\/x\n\s+graft validate\n/,
  )
})

test('publish: a receipt follows what this worktree publishes, so publishing again needs no new validation', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  s.write('b.txt')
  await s.validate()
  const { validatedAt } = JSON.parse(readFileSync(s.receipt, 'utf8'))
  await s.publish('agent/x', 'a.txt')
  await s.publish('agent/x', 'b.txt')
  s.write('a.txt', 'again\n')
  await s.publish('agent/x', 'a.txt')
  assert.equal(JSON.parse(readFileSync(s.receipt, 'utf8')).validatedAt, validatedAt)
})

test('publish: a retry after a lost response is not refused for the commit the first run made', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  s.write('new.txt')
  await s.validate()
  const lost = readFileSync(s.receipt)
  await s.publish('agent/x', 'a.txt,new.txt', '--no-advance')
  writeFileSync(s.receipt, lost) // the first run never got as far as updating it
  assert.match(await s.publish('agent/x', 'a.txt,new.txt'), /nothing to publish/)
})

test('publish: stacked on a parent branch, with HEAD on its tip, passes', async (t) => {
  const s = setup(t)
  commitOn(s.bare, 'develop', {
    '.graft.json': '{"mergeableBases":["develop","agent/parent"]}',
  })
  await s.advance('develop')
  s.write('a.txt')
  await s.publish('agent/parent', 'a.txt')
  commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' })
  s.write('b.txt')
  await s.validate()
  // `flag` reads the first --base, so this one wins over the default.
  await s.publish('agent/child', 'b.txt', '--base', 'agent/parent')
  assert.equal(run(s.bare, ['rev-parse', 'agent/child^']).trim(), s.remote('agent/parent'))
})

test('merge: the base merged in, uncommitted, then validated passes; validated before the merge does not', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  await s.publish('agent/x', 'a.txt')
  const base = commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' })
  await s.validate() // knows of the base's new commit, but ran without it
  run(s.wt, ['merge', '-q', '--no-commit', 'origin/develop'])
  assert.equal(run(s.wt, ['rev-parse', 'MERGE_HEAD']).trim(), run(s.bare, ['rev-parse', 'develop']).trim())
  await assert.rejects(s.merge('agent/x'), (/** @type {Error} */ e) => {
    assert.match(e.message, /does not contain/)
    assert.match(e.message, /graft validate/)
    assert.doesNotMatch(e.message, /graft advance/, 'advance refuses in the middle of a merge')
    return true
  })

  await s.validate()
  await s.merge('agent/x')
  assert.equal(run(s.bare, ['rev-parse', 'agent/x^2']).trim(), run(s.bare, ['rev-parse', 'develop']).trim(), base)

  s.write('b.txt')
  await s.publish('agent/x', 'b.txt') // the receipt followed the merge
})

test('merge: validated before the merge was committed locally passes', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  await s.publish('agent/x', 'a.txt')
  commitOn(s.bare, 'develop', { 'theirs.txt': 'theirs\n' })
  run(s.wt, ['fetch', '-q', 'origin'])
  run(s.wt, ['merge', '-q', '--no-commit', 'origin/develop'])
  await s.validate()
  run(s.wt, ['commit', '-q', '-m', 'merge'])
  await s.merge('agent/x')
})

test('publish: no receipt does not block; a foreign one is pruned and ignored', async (t) => {
  const s = setup(t)
  s.write('a.txt')
  await s.publish('agent/x', 'a.txt')
  writeReceipt({
    gitDir: join(s.wt, '.git'),
    ref: 'origin/develop',
    baseSha: 'a'.repeat(40),
    worktree: '/elsewhere',
  })
  s.write('b.txt')
  await s.publish('agent/x', 'b.txt')
  assert.equal(existsSync(s.receipt), false)
})
