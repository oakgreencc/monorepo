import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkPage, launch, loadPlaywright } from '../skills/oakgreen-visual-review/scripts/check.mjs'
import { samplePage, starterPath } from './sample-page.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const checker = fileURLToPath(new URL('../skills/oakgreen-visual-review/scripts/check.mjs', import.meta.url))
const starter = readFileSync(starterPath, 'utf8')

/** Runs the checker's command line without blocking the browser tests beside it. */
const run = (...args) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [checker, ...args],
      { env: { ...process.env, NODE_PATH: '' } },
      (error, stdout, stderr) => done({ status: error?.code ?? 0, output: stdout + stderr }),
    ),
  )

test('the starter page is one neutral file', () => {
  assert.doesNotMatch(starter, /(?:src|href)=["']?(?!["'])|url\(|@import|https?:/i, 'loads nothing')
  for (const name of ['title', 'page', 'preview', 'review'])
    assert.match(starter, new RegExp(`EDIT ${name}:[\\s\\S]*END ${name} `), `${name} is marked`)
})

test('without playwright the checker says nothing was checked, and does not pass', async () => {
  const { status, output } = await run(starterPath, '--playwright', '/nowhere')
  assert.equal(status, 2)
  assert.match(output, /NOT CHECKED: playwright not found/)
  assert.equal((await run()).status, 2)
})

const playwright = loadPlaywright(root)
const { browser, skipped } = playwright
  ? await launch(playwright, 'chromium')
  : { skipped: 'playwright-core is not installed' }
// CI has Chrome, so a missing browser there is a fault and not a reason to skip.
if (!browser && process.env.CI) throw new Error(`no browser in CI: ${skipped}`)

describe('the check, in Chromium', { skip: browser ? false : skipped, concurrency: 2 }, () => {
  before(() => assert.ok(browser))
  after(() => browser.close())

  test('passes the starter page', async () => assert.deepEqual(await checkPage(browser, starter), []))
  test('passes the docs sample', async () => {
    const sizes = [
      [1440, 900],
      [1024, 600],
      [390, 600],
    ]
    assert.deepEqual(await checkPage(browser, samplePage(), { sizes, sandbox: false }), [])
  })

  const broken = [
    [
      'an answer filled in at the start',
      'let chosen = {}',
      "let chosen = { button: 'B' }",
      /on first load: highlight says "1B", expected "nothing"/,
    ],
    [
      'a preview that starts on the agent’s pick',
      "['yours', pick]",
      "['yours', { ...pick, button: chosen.button ?? 'B' }]",
      /on first load: yours is not today's look/,
    ],
    [
      'a Today side that shows the agent’s pick',
      '|| q.today ||',
      '|| q.pick ||',
      /every Today option does not give today's look/,
    ],
    [
      'a tap that does not reach the code',
      "$('code').textContent = code ||",
      "$('code').textContent =",
      /after tapping 1A: code says "nothing", expected "1A"/,
    ],
    [
      'a tap that does not reach the preview',
      "pick.button === 'B' ?",
      'false ?',
      /1A and 1B look the same on every screen/,
    ],
    [
      'answers lost on a theme change',
      'theme = nextTheme()\n',
      'theme = nextTheme(), (chosen = {})\n',
      /after a theme change: highlight says "nothing"/,
    ],
    ['a preview taller than the window', 'h = Math.min(h, (H - 36) / k)', 'h = frame.height', /is cut off/],
    ['a file that is not inside the page', '</body>', '<img src="logo.png" alt=""></body>', /loads \/logo\.png/],
  ]
  for (const [name, from, to, problem] of broken)
    test(`fails ${name}`, async () => {
      assert.ok(starter.includes(from), 'the starter still has the line this breaks')
      const problems = await checkPage(browser, starter.replace(from, to), { sizes: [[1440, 600]], sandbox: false })
      assert.match(problems.join('\n'), problem)
    })
})
