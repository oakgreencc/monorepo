// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  judge,
  judgeReceipt,
  readReceipt,
  receiptPath,
  refusalMessage,
  writeReceipt,
} from '../src/gates/validated-base.mjs'
import { VERSION, compareVersions, versionRefusal } from '../src/gates/version.mjs'
import { stackedBaseRefusal } from '../src/gates/stacked-base.mjs'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)

test('compareVersions: numeric per part, a pre-release sorts before its release', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0)
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('v1.2.3', '1.2.4'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-a', '1.0.0-b'), -1)
})

test('versionRefusal: silent without a floor or at/above it; names both versions below it', () => {
  assert.equal(versionRefusal(null), null)
  assert.equal(versionRefusal(VERSION), null)
  assert.equal(versionRefusal('0.1.0', '0.2.0'), null)
  const refusal = String(versionRefusal('9.0.0', '0.1.0'))
  assert.match(refusal, /requires graft >= 9\.0\.0, and this is 0\.1\.0/)
})

test('judge: one verdict for each way a receipt relates to the commit a publish builds on', () => {
  const receipt = { ref: 'origin/main', baseSha: B, headSha: A, worktree: '/w/one' }
  const target = { sha: B, worktree: '/w/one', contained: false }
  assert.equal(judge(null, target), 'none')
  assert.equal(judge({ ref: 'origin/main' }, target), 'none')
  assert.equal(judge(receipt, { ...target, worktree: '/w/two', contained: true }), 'foreign')
  assert.equal(judge(receipt, target), 'behind-base')
  assert.equal(judge(receipt, { ...target, sha: C }), 'stale')
  assert.equal(judge(receipt, { ...target, contained: true }), 'valid')
  assert.equal(judge({ baseSha: B }, target), 'valid', 'a receipt that names no HEAD is taken at its word')
})

test('validated base: a refusal names both commits, the fix and the override', () => {
  const receipt = { ref: 'origin/main', baseSha: A, headSha: B, validatedAt: '2026-09-23T00:00:00Z' }
  const stale = refusalMessage({ verdict: 'stale', receipt, sha: C, branch: 'main' })
  assert.match(stale, /validation ran against a different origin\/main/)
  assert.match(stale, /on HEAD bbbbbbbbbbbb/)
  assert.match(stale, /cccccccccccc/)
  assert.match(stale, /graft advance main\n\s+graft validate/)
  assert.match(stale, /--stale-base-ok/)
  const behind = refusalMessage({ verdict: 'behind-base', receipt, sha: A, branch: 'main' })
  assert.match(behind, /a worktree that does not contain origin\/main/)
  assert.match(behind, /graft advance main\n\s+graft validate/)
})

test('receipt: written under the git dir, read back; garbage or a missing baseSha reads as none', (t) => {
  const gitDir = mkdtempSync(join(tmpdir(), 'graft-receipt-'))
  t.after(() => rmSync(gitDir, { recursive: true, force: true }))
  assert.equal(readReceipt({ gitDir }), null)
  assert.equal(writeReceipt({ gitDir, ref: 'origin/main', baseSha: null }), null)

  const written = writeReceipt({ gitDir, ref: 'origin/main', baseSha: A, headSha: B, command: 'npm test' })
  assert.deepEqual(readReceipt({ gitDir }), written)
  assert.equal(written?.headSha, B)

  mkdirSync(join(gitDir, 'graft'), { recursive: true })
  writeFileSync(receiptPath(gitDir), '{not json')
  assert.equal(readReceipt({ gitDir }), null)
  writeFileSync(receiptPath(gitDir), JSON.stringify({ ref: 'origin/main' }))
  assert.equal(readReceipt({ gitDir }), null)
})

test('receipt: bound to its worktree; one recorded elsewhere is ignored and pruned', (t) => {
  const gitDir = mkdtempSync(join(tmpdir(), 'graft-receipt-'))
  t.after(() => rmSync(gitDir, { recursive: true, force: true }))
  const written = writeReceipt({ gitDir, ref: 'origin/main', baseSha: A, worktree: '/w/one' })
  assert.equal(written?.worktree, '/w/one')
  assert.deepEqual(readReceipt({ gitDir, worktree: '/w/one' }), written)
  assert.equal(judgeReceipt({ gitDir, worktree: '/w/two' }).state, 'foreign')
  assert.ok(existsSync(receiptPath(gitDir)), 'judging never deletes')
  assert.equal(readReceipt({ gitDir, worktree: '/w/two' }), null)
  assert.ok(!existsSync(receiptPath(gitDir)), 'reading a foreign receipt prunes it')
  // A receipt from before the binding names no worktree and is trusted as before.
  writeReceipt({ gitDir, ref: 'origin/main', baseSha: A })
  assert.equal(readReceipt({ gitDir, worktree: '/w/two' })?.baseSha, A)
})

test('stacked base: a new branch or PR on a mergeable base passes', () => {
  const allowedBases = ['develop']
  assert.equal(stackedBaseRefusal({ base: 'develop', allowedBases, newBranch: true, newPr: true }), null)
})

test('stacked base: a new PR against another branch is refused, naming the base and the fix', () => {
  const refusal = String(
    stackedBaseRefusal({ base: 'agent/1-a', allowedBases: ['develop'], newBranch: true, newPr: true }),
  )
  assert.match(refusal, /open a PR against `agent\/1-a`/)
  assert.match(refusal, /agents merge only into `develop`/)
  assert.match(refusal, /two issues, the second blocked/)
  assert.match(refusal, /`graft issue block <n> --by <m>`/)
})

test('stacked base: a new branch cut from another branch is refused even without a PR', () => {
  const refusal = stackedBaseRefusal({ base: 'agent/1-a', allowedBases: ['main'], newBranch: true, newPr: false })
  assert.match(String(refusal), /cut a new branch from `agent\/1-a`/)
})

test('stacked base: publishing to an existing branch with no new PR is left alone', () => {
  assert.equal(stackedBaseRefusal({ base: 'agent/1-a', allowedBases: ['main'], newBranch: false, newPr: false }), null)
})

test('stacked base: an empty mergeableBases refuses every new branch', () => {
  assert.match(
    String(stackedBaseRefusal({ base: 'main', allowedBases: [], newBranch: true, newPr: false })),
    /agents merge only into no branch/,
  )
})
