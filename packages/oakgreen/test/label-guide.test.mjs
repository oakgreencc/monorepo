// @ts-check
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as cambium from '@oakgreencc/cambium/labels'
import { LABEL_GUIDE_PATH, labelGuide, withPointer } from '../src/label-guide.mjs'
import { QUEUE_LABELS } from '../src/stack.mjs'
import { ALL_LABELS, fakeExec, fakeGithub, run, tempDir } from './helpers.mjs'

const cambiumSrc = join(dirname(fileURLToPath(import.meta.url)), '../../cambium/src')
const git = (/** @type {string} */ url) => fakeExec({ git: () => ({ stdout: `${url}\n` }) })

/**
 * Every fixed label cambium's source names, found by shape so a new one needs no edit here: each string
 * labels.mjs exports, each `*_LABEL = '…'` constant, each prefixed literal (`q:`, `why:`, …), and whatever constant
 * or literal stands in a list of labels to add (`labels: […]`, `add: […]`, `extra: […]`).
 */
function cambiumLabels() {
  const src = readdirSync(cambiumSrc, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => readFileSync(join(cambiumSrc, f), 'utf8'))
    .join('\n')
  const all = (/** @type {RegExp} */ re, text = src) => [...text.matchAll(re)].map((m) => m[1])
  const constants = new Map([...src.matchAll(/const ([A-Z][A-Z_]*) = '([^']+)'/g)].map((m) => [m[1], m[2]]))
  // COLUMNS are the board's columns, not labels.
  const { COLUMNS, ...exported } = cambium
  const lists = all(/\b(?:labels|add|extra)\s*[:=]\s*\[((?:[^[\]]|\[[^\]]*\])*)\]/g)
  return new Set([
    ...Object.values(exported)
      .flatMap((v) => (typeof v === 'object' ? Object.values(v) : [v]))
      .filter((v) => typeof v === 'string'),
    ...[...constants].filter(([name]) => name.endsWith('_LABEL')).map(([, label]) => label),
    ...all(/'((?:q|why|wait|ask|needs):[a-z-]+)'/g),
    ...lists.flatMap((l) => all(/'([^']+)'/g, l)),
    ...lists.flatMap((l) => all(/\b([A-Z][A-Z_]+)\b/g, l)).flatMap((name) => constants.get(name) ?? []),
    // A needs-human ask adds `ask:<kind>`.
    ...all(/'([a-z-]+)'/g, /ASK_KINDS = [^[]*\[([^\]]*)\]/.exec(src)?.[1]).map((kind) => `ask:${kind}`),
  ])
}

test('the queue labels cover every label cambium writes', () => {
  const written = cambiumLabels()
  for (const l of ['q:intake', 'running', 'ask:chore', 'needs:approval', 'red-base', 'rescue', 'stall', 'watch'])
    assert.ok(written.has(l), `${l} found in cambium's source`)
  const ours = QUEUE_LABELS.map((l) => l.name)
  assert.deepEqual(
    [...written].filter((l) => !ours.includes(l)),
    [],
  )
})

test('the guide names every queue label and the configured priorities', () => {
  const md = labelGuide({ priorityLabels: ['p:hi', 'p:lo'] })
  for (const l of QUEUE_LABELS) assert.ok(md.includes(`\`${l.name}\``), l.name)
  assert.match(md, /Priority, at most one: `p:hi`, `p:lo`\./)
  assert.match(md, /\| `ready-for-agent` \| `q:intake`/)
})

test('the guide tells agents to hand the person the cambium answer line, never to answer for them', () => {
  const md = labelGuide()
  assert.match(md, /## Answering a `q:human` ask in a session/)
  assert.match(md, /hand them the one line to run themselves/)
  assert.match(md, /! cambium answer <owner\/repo>#<n> "<their answer>"/)
  assert.match(md, /Never record the answer yourself: a comment you post through graft is the App's/)
  assert.match(md, /Never write a `cambium:answer` marker/)
})

test('the guide says when to use needs:approval, who may set it, and that agents never lift it', () => {
  const md = labelGuide()
  assert.match(md, /## `needs:approval`\n\nA person must approve the PR before it merges\. It is not a queue label/)
  assert.match(md, /\*\*When\.\*\*/)
  assert.match(md, /Anyone may add it, when filing or later\. Only a person takes it off/)
  assert.match(md, /never take the label off to get a merge through/)
  assert.doesNotMatch(md, /\| `needs:approval`/, 'not in the table of labels nobody touches by hand')
})

test('the pointer joins an existing Agent skills block, else ends the file, once', () => {
  const fresh = withPointer('# Repo\n\nRules.')
  assert.match(fresh ?? '', /Rules\.\n\n## Agent skills\n\n### Triage labels\n\n.*q:intake/)
  assert.equal(withPointer(fresh ?? ''), null)

  const block = withPointer('# R\n\n## Agent skills\n\n### Issue tracker\n\nGitHub.\n') ?? ''
  assert.match(block, /## Agent skills\n\n### Triage labels\n\n.*\n\n### Issue tracker/)
  assert.equal(block.match(/## Agent skills/g)?.length, 1)
})

test('setup from the repo writes the guide and the pointer, then leaves both alone', async () => {
  const home = tempDir()
  const cwd = tempDir({ '.git/HEAD': '', 'AGENTS.md': '# Working here\n' })
  const gh = fakeGithub({ 'o/r': ALL_LABELS.slice() })
  const ports = { home, cwd, env: {}, exec: git('git@github.com:o/r.git').exec, github: gh.client }

  const dry = await run(['setup', '--dry-run'], ports)
  assert.match(dry.out, /would write label guide docs\/agents\/triage-labels\.md/)
  assert.match(dry.out, /would add a Triage labels pointer to AGENTS\.md/)
  assert.equal(existsSync(join(cwd, LABEL_GUIDE_PATH)), false)

  const first = await run(['setup'], ports)
  assert.equal(first.code, 0, first.out)
  assert.match(readFileSync(join(cwd, LABEL_GUIDE_PATH), 'utf8'), /Add `q:intake` and no other label/)
  assert.match(readFileSync(join(cwd, 'AGENTS.md'), 'utf8'), /### Triage labels/)
  assert.match(first.out, /Commit docs\/agents\/triage-labels\.md and AGENTS\.md/)

  const agents = readFileSync(join(cwd, 'AGENTS.md'), 'utf8')
  const second = await run(['setup'], ports)
  assert.match(second.out, /= label guide .* exists/)
  assert.match(second.out, /= AGENTS\.md points at the label guide/)
  assert.equal(readFileSync(join(cwd, 'AGENTS.md'), 'utf8'), agents)
})

test('setup keeps a guide from another vocabulary and says to replace it', async () => {
  const cwd = tempDir({ '.git/HEAD': '', 'CLAUDE.md': '', [LABEL_GUIDE_PATH]: '| ready-for-agent |' })
  const gh = fakeGithub({ 'o/r': ALL_LABELS.slice() })
  const r = await run(['setup'], {
    home: tempDir(),
    cwd,
    env: {},
    exec: git('https://github.com/o/r').exec,
    github: gh.client,
  })
  assert.match(r.out, /exists but does not name q:intake; left as is/)
  assert.match(r.out, /Replace docs\/agents\/triage-labels\.md/)
  assert.equal(readFileSync(join(cwd, LABEL_GUIDE_PATH), 'utf8'), '| ready-for-agent |')
})

test('setup outside a clone of the repo writes no guide and says where to run it', async () => {
  const cwd = tempDir({ '.git/HEAD': '' })
  const gh = fakeGithub({ 'o/r': ALL_LABELS.slice() })
  const r = await run(['setup', '--repo', 'o/r'], {
    home: tempDir(),
    cwd,
    env: {},
    exec: git('https://github.com/x/y').exec,
    github: gh.client,
  })
  assert.equal(existsSync(join(cwd, LABEL_GUIDE_PATH)), false)
  assert.match(r.out, /Run oakgreen setup from a clone of o\/r/)
})
