// @ts-check
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeReceipt } from '../src/gates/validated-base.mjs'
import {
  codeownersFindings,
  mainCheckout,
  stateFindings,
  nodeFinding,
  permissionFindings,
  processFindings,
  render,
  rulesFindings,
} from '../src/setup/doctor.mjs'
import { closingNotes, lineDiff, missingCodeownersLines, newCodeowners } from '../src/setup/project.mjs'

const levels = (fs) => fs.map((f) => f.level)

test('nodeFinding: 22 passes, 20 fails', () => {
  assert.equal(nodeFinding('22.1.0').level, 'ok')
  assert.equal(nodeFinding('20.9.0').level, 'fail')
})

test('permissionFindings: write path required; withheld permissions warned', () => {
  assert.deepEqual(levels(permissionFindings({ contents: 'write', pull_requests: 'write' })), ['ok', 'ok', 'ok'])
  const bad = permissionFindings({
    contents: 'read',
    pull_requests: 'write',
    workflows: 'write',
    administration: 'read',
  })
  assert.deepEqual(levels(bad), ['fail', 'ok', 'warn', 'warn'])
  assert.match(render(bad), /✗ App permission contents: read/)
})

test('rulesFindings: code owner review, signatures, force pushes, status checks', () => {
  const none = rulesFindings([], 'main')
  assert.deepEqual(levels(none), ['warn', 'warn', 'warn', 'warn'])
  assert.match(render(none), /Run: graft setup project/)
  const good = [
    { type: 'pull_request', parameters: { require_code_owner_review: true } },
    { type: 'required_signatures' },
    { type: 'non_fast_forward' },
    { type: 'required_status_checks', parameters: {} },
  ]
  assert.deepEqual(levels(rulesFindings(good, 'main')), ['ok', 'ok', 'ok', 'ok'])
  const noOwners = rulesFindings([{ type: 'pull_request', parameters: { require_code_owner_review: false } }], 'main')
  assert.match(noOwners[0].label, /code owner review not required/)
})

test('codeownersFindings: missing file fails; unowned self-protected paths warn', () => {
  assert.equal(codeownersFindings({ path: null, text: '' })[0].level, 'fail')
  const partial = codeownersFindings({ path: '.github/CODEOWNERS', text: '/.github/CODEOWNERS @me\n' })
  assert.deepEqual(
    partial.filter((f) => f.level === 'warn').map((f) => f.label),
    ['CODEOWNERS does not own .graft.json', 'CODEOWNERS does not own .claude/settings.json'],
  )
  const full = codeownersFindings({
    path: 'CODEOWNERS',
    text: '/CODEOWNERS @me\n/.graft.json @me\n/.claude/ @me\n',
  })
  assert.deepEqual(levels(full), ['ok'])
})

test('processFindings: in a Claude Code session, the session verdict; in a human shell, one ok line', () => {
  const ssh = { url: 'git@github.com:o/r.git', helpers: [], processEnv: {}, settingsEnv: null }
  const inSession = processFindings({ ...ssh, claude: true })
  assert.deepEqual(levels(inSession), ['fail'])
  assert.match(inSession[0].label, /^this session: raw `git fetch` goes over SSH/)
  const human = processFindings({ ...ssh, claude: false })
  assert.deepEqual(levels(human), ['ok'])
  assert.match(human[0].label, /not a Claude Code session/)
  assert.match(human[0].label, /SSH/)
})

test('missingCodeownersLines: only what is not already owned, hooks dir included', () => {
  const lines = missingCodeownersLines({
    text: '/.graft.json @me\n',
    codeownersPath: '.github/CODEOWNERS',
    hooksDir: '.githooks',
    owner: '@me',
  })
  assert.deepEqual(lines, ['/.github/CODEOWNERS  @me', '/.claude/settings.json  @me', '/.githooks/  @me'])
  // A later un-owning line means the path is NOT owned: last match wins.
  const unowned = missingCodeownersLines({
    text: '* @me\n/.graft.json\n',
    codeownersPath: 'CODEOWNERS',
    hooksDir: null,
    owner: '@me',
  })
  assert.deepEqual(unowned, ['/.graft.json  @me'])
  assert.match(newCodeowners(lines), /^# Paths a human must approve/)
})

test('lineDiff and the closing notes', () => {
  assert.deepEqual(lineDiff('a\nb\n', 'a\nc\n'), ['- b', '+ c'])
  assert.deepEqual(lineDiff(null, 'x\n'), ['+ x'])
  const notes = closingNotes({ requiredCheck: 'ci', slug: 's' }).join('\n')
  assert.doesNotMatch(notes, /settings\/rules|auto-merge/, 'setup asks about the optional steps; it does not list them')
  assert.doesNotMatch(notes, /--required-check/)
  assert.match(notes, /apps\/s\/installations\/new/)
  assert.match(closingNotes({ requiredCheck: null, slug: null }).join('\n'), /--required-check <job>/)
  assert.deepEqual(closingNotes({ requiredCheck: 'ci', slug: null }), [])
})

test('stateFindings: a clean worktree has none', (t) => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'graft-doc-')))
  t.after(() => rmSync(main, { recursive: true, force: true }))
  const common = join(main, '.git')
  mkdirSync(common)
  const found = stateFindings({ root: main, gitDir: common, gitCommonDir: common })
  assert.deepEqual(levels(found), ['ok'])
  assert.equal(mainCheckout(common), main)
  assert.equal(mainCheckout('/srv/repo.git'), null)
})

test('stateFindings: flags inherited in-tree state, a foreign receipt, orphaned grants, missing skills', (t) => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'graft-doc-')))
  t.after(() => rmSync(main, { recursive: true, force: true }))
  const common = join(main, '.git')
  const wt = join(main, '.claude', 'worktrees', 'desk')
  const gitDir = join(common, 'worktrees', 'desk')
  mkdirSync(gitDir, { recursive: true })
  mkdirSync(join(main, '.claude', 'skills'), { recursive: true })
  mkdirSync(join(wt, '.claude', 'maintainer-mode'), { recursive: true })
  writeFileSync(join(wt, '.claude', 'ci-validated-base.json'), '{}')
  writeReceipt({ gitDir, ref: 'origin/main', baseSha: 'a'.repeat(40), worktree: '/elsewhere' })
  mkdirSync(join(common, 'graft', 'maintainer'), { recursive: true })
  writeFileSync(
    join(common, 'graft', 'maintainer', 'old.json'),
    JSON.stringify({ reason: 'long ago', scopes: ['merge'], expiresAt: '2026-01-01T00:00:00Z', session: 'old' }),
  )

  const found = stateFindings({ root: wt, gitDir, gitCommonDir: common, now: Date.parse('2026-12-01T00:00:00Z') })
  assert.deepEqual(levels(found), ['warn', 'warn', 'warn', 'warn'])
  const text = render(found)
  assert.match(
    text,
    /inherited session state in this worktree: \.claude\/maintainer-mode, \.claude\/ci-validated-base\.json/,
  )
  assert.match(text, /receipt was recorded in another worktree \(\/elsewhere\)/)
  assert.match(text, /orphaned maintainer grant files: old/)
  assert.match(text, /no \.claude\/skills in this worktree/)
  assert.match(text, /\.worktreeinclude/)
})
