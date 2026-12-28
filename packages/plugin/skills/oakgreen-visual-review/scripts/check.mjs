#!/usr/bin/env node
// Checks a visual review page before it is published: every option of every question, inside an iframe,
// at wide, middle, narrow and short sizes, in every theme, in Chromium and WebKit.
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `usage: node check.mjs <page.html> [--playwright <dir>]
       node check.mjs <page.html> --shots <dir> [--codes "1B 2A"] [--playwright <dir>]

Exit 0: the page passed. 1: it failed, with reasons. 2: nothing could be checked.
--shots saves a picture of every screen and theme, wide and narrow, with the codes tapped. It checks nothing.
--playwright is a folder whose node_modules has playwright (default: the current folder).`

export const SIZES = [
  [1440, 900],
  [1440, 600],
  [1024, 768],
  [1024, 600],
  [390, 844],
  [390, 600],
]
const BROWSERS = ['chromium', 'webkit']
const URL_HOST = 'http://review.test'
const TAP = { timeout: 8000 }
const AT_ONCE = 5

export function loadPlaywright(dir = process.cwd()) {
  const require = createRequire(join(resolve(dir), 'package.json'))
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try {
      return require(name)
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e
    }
  }
  return null
}

/** Playwright's own build first, then an installed Chrome or Edge. */
export async function launch(playwright, name) {
  const tries = name === 'chromium' ? [{}, { channel: 'chrome' }, { channel: 'msedge' }] : [{}]
  let first
  for (const options of tries) {
    try {
      return { browser: await playwright[name].launch(options) }
    } catch (e) {
      first ??= e.message.split('\n').find((l) => /[a-z]/i.test(l)) ?? e.message
    }
  }
  return { skipped: first.trim() }
}

/** The page in a frame smaller than the browser window, the way a published page is shown. */
async function openFramed(browser, html, [width, height], { sandbox = false, onProblem = () => {} } = {}) {
  const context = await browser.newContext({
    viewport: { width: width + 40, height: height + 90 },
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => onProblem(`script error: ${e.message}`))
  await page.addInitScript(() => {
    const clipboard = {
      writeText: async (text) => {
        window.copiedText = text
      },
    }
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
  })
  const host = `<!doctype html><body style="margin:60px 0 0 20px"><iframe name="review" src="/page" ${sandbox ? 'sandbox="allow-scripts"' : ''} style="border:0;width:${width}px;height:${height}px"></iframe>`
  await page.route('**/*', (route) => {
    const url = route.request().url()
    const body = { [`${URL_HOST}/`]: host, [`${URL_HOST}/page`]: html }[url]
    if (body) return route.fulfill({ contentType: 'text/html; charset=utf-8', body })
    if (!url.endsWith('/favicon.ico')) onProblem(`loads ${url.replace(URL_HOST, '')}: put it inside the file`)
    return route.abort()
  })
  await page.goto(`${URL_HOST}/`)
  return { context, page, frame: () => page.frame({ name: 'review' }) }
}

/** What the page says right now: highlighted options, code line, and both sides' markup. */
const readPage = () => {
  const markup = (side) => {
    const app = document.querySelector(`#vr-${side} .vr-app`)
    const copy = app.cloneNode(true)
    const drawings = app.querySelectorAll('canvas')
    for (const [i, el] of copy.querySelectorAll('canvas').entries()) el.dataset.drawing = drawings[i].toDataURL()
    for (const el of copy.querySelectorAll('*'))
      for (const a of ['id', 'for', 'aria-labelledby', 'aria-controls', 'aria-describedby']) el.removeAttribute(a)
    return copy.innerHTML
  }
  const pressed = [...document.querySelectorAll('[data-option][aria-pressed="true"]')]
  const lit = [...document.querySelectorAll('[data-option].vr-on')]
  const codes = (els) => els.map((b) => b.dataset.question + b.dataset.option).join(' ')
  return {
    pressed: codes(pressed),
    lit: codes(lit),
    code: (document.querySelector('#vr-code').textContent.match(/\b\d+[A-Z]\b/g) ?? []).join(' '),
    theme: document.documentElement.dataset.theme,
    today: markup('today'),
    yours: markup('yours'),
  }
}

/** Everything in the preview column that a person could not see, even by scrolling. */
const findLayoutFaults = async (pinned) => {
  const faults = new Set()
  const frames = () => new Promise((r) => requestAnimationFrame(r))
  const wide = innerWidth >= 900
  const column = document.querySelector('.vr-preview')
  const describe = (el) =>
    `<${el.localName}> "${(el.getAttribute('aria-label') || el.textContent || el.id).trim().replace(/\s+/g, ' ').slice(0, 40)}"`
  const seen = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const matters = (el) =>
    el.matches('button, a, input, select, textarea, img, svg, canvas, video') ||
    [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())

  if (document.documentElement.scrollWidth > innerWidth + 1 || document.body.scrollWidth > innerWidth + 1)
    faults.add('the page scrolls sideways')
  for (const el of document.querySelectorAll('.vr-controls *')) {
    const r = el.getBoundingClientRect()
    if (r.width && seen(el) && (r.right > innerWidth + 1 || r.left < -1))
      faults.add(`${describe(el)} runs off the side`)
  }

  for (const el of column.querySelectorAll('*')) {
    if (!matters(el) || !seen(el) || el.parentElement.closest('svg, [data-clip-ok]') || el.matches('[data-clip-ok]'))
      continue
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const box = { x: [r.left, r.right], y: [r.top, r.bottom] }
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const style = getComputedStyle(p)
      const b = p.getBoundingClientRect()
      const scale = p.offsetWidth ? b.width / p.offsetWidth : 1
      const axes = {
        x: [style.overflowX, b.left, b.right, p.scrollLeft],
        y: [style.overflowY, b.top, b.bottom, p.scrollTop],
      }
      for (const [axis, [overflow, from, to, scrolled]] of Object.entries(axes)) {
        if (overflow === 'visible') continue
        const [start, end] = box[axis]
        if (overflow === 'auto' || overflow === 'scroll') {
          if (start + scrolled * scale < from - 2) faults.add(`${describe(el)} sits before the start of its scroller`)
          box[axis] = [Math.max(start, from), Math.min(Math.max(end, from), to)]
          if (start >= to || end <= from) box[axis] = [from, to]
        } else if (start < from - 2 || end > to + 2) {
          faults.add(`${describe(el)} is cut off`)
          box[axis] = [from, to]
        }
      }
    }
  }

  const [today, yours] = ['today', 'yours'].map((s) =>
    document.querySelector(`#vr-${s} .vr-window`).getBoundingClientRect(),
  )
  if (
    Math.abs(today.width - yours.width) > 1 ||
    Math.abs(today.height - yours.height) > 1 ||
    Math.abs(today.top - yours.top) > 1
  )
    faults.add('before and after differ in size or height on the page')
  if (wide && yours.left < today.right) faults.add('before and after are not side by side')
  if (yours.width < 40 || yours.height < 40) faults.add('the preview is too small to see')

  const was = scrollY
  for (const y of pinned ? [0, document.documentElement.scrollHeight] : []) {
    scrollTo(0, y)
    await frames()
    const c = column.getBoundingClientRect()
    if (c.top < -1 || c.left < -1 || c.bottom > innerHeight + 1 || c.right > innerWidth + 1)
      faults.add('the preview leaves the window when the page scrolls')
  }
  scrollTo(0, was)

  for (const side of ['today', 'yours']) {
    const other = side === 'today' ? 'yours' : 'today'
    for (const el of document.querySelectorAll(`#vr-${side} [data-scroll]`)) {
      const end = el.scrollHeight - el.clientHeight
      if (end < 2 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue
      el.scrollTo({ top: end, behavior: 'instant' })
      await frames()
      if (el.scrollTop < end - 2) faults.add(`${side}: "${el.dataset.scroll}" cannot be scrolled to its end`)
      const twin = document.querySelector(`#vr-${other} [data-scroll="${el.dataset.scroll}"]`)
      const want = twin && Math.min(el.scrollTop, twin.scrollHeight - twin.clientHeight)
      if (twin && Math.abs(twin.scrollTop - want) > 2)
        faults.add(`"${el.dataset.scroll}" does not scroll both sides together`)
      el.scrollTo({ top: 0, behavior: 'instant' })
      await frames()
    }
  }
  return [...faults]
}

/** Pictures of "yours" from top to end, to tell options apart by what is seen. */
async function pictures(frame) {
  const shots = []
  const scroller = await frame.evaluateHandle(() => {
    const els = [...document.querySelectorAll('#vr-yours [data-scroll]')]
    return (
      els
        .reverse()
        .find((el) => el.scrollHeight - el.clientHeight > 2 && /auto|scroll/.test(getComputedStyle(el).overflowY)) ??
      null
    )
  })
  for (let i = 0; i < 20; i++) {
    shots.push((await frame.locator('#vr-yours .vr-window').screenshot({ animations: 'disabled' })).toString('base64'))
    const more = await scroller.evaluate(async (el) => {
      if (!el || el.scrollTop + el.clientHeight >= el.scrollHeight - 2) return false
      el.scrollBy({ top: el.clientHeight, behavior: 'instant' })
      await new Promise((r) => requestAnimationFrame(r))
      return true
    })
    if (!more) break
  }
  await scroller.evaluate((el) => el?.scrollTo({ top: 0, behavior: 'instant' }))
  return shots.join()
}

async function checkRun(browser, html, { size, sandbox = false, looks = false, theme = 0 }) {
  const problems = new Set()
  let where = ''
  const say = (text) => problems.add(where + text)
  const { context, page, frame } = await openFramed(browser, html, size, { sandbox, onProblem: say })
  try {
    const read = () => frame().evaluate(readPage)
    const { options, screens } = await frame().evaluate(() => ({
      options: [...document.querySelectorAll('[data-option]')].map((b) => [
        Number(b.dataset.question),
        b.dataset.option,
      ]),
      screens: [...document.querySelectorAll('#vr-screens [data-screen]')].map((b) => b.dataset.screen),
    }))
    const count = Math.max(0, ...options.map(([q]) => q))
    const lettersOf = (q) => options.filter(([n]) => n === q).map(([, letter]) => letter)
    const themeButton = () => frame().locator('#vr-theme')
    const button = (q, letter) => frame().locator(`[data-question="${q}"][data-option="${letter}"]`)

    let want = {}
    const expected = async () => {
      const on = await frame().evaluate(() =>
        [...document.querySelectorAll('[data-option]:not(:disabled)')].map((b) => Number(b.dataset.question)),
      )
      return Object.entries(want)
        .filter(([q]) => on.includes(Number(q)))
        .map(([q, letter]) => q + letter)
        .join(' ')
    }
    const agree = async (after) => {
      const now = await read()
      const code = await expected()
      if (now.pressed !== code || now.lit !== code)
        say(`after ${after}: highlight says "${now.lit || 'nothing'}", expected "${code || 'nothing'}"`)
      if (now.code !== code)
        say(`after ${after}: code says "${now.code || 'nothing'}", expected "${code || 'nothing'}"`)
      return now
    }
    const tap = async (locator, name) => {
      try {
        await locator.click(TAP)
        return true
      } catch {
        say(`${name} can't be tapped`)
        return false
      }
    }
    /** Visit every screen; the same codes must always draw the same thing. */
    const drawn = new Map()
    let at = 0
    const visit = async (after, { picture = false, pinned = false } = {}) => {
      const views = {}
      const states = []
      for (let i = 0; i < screens.length; i++) {
        const s = screens[(at + i) % screens.length]
        const selector = frame().locator(`#vr-screens [data-screen="${s}"]`)
        // A real tap once per run, then the faster scripted one.
        if (i > 0) await (pinned ? tap(selector, `screen ${s}`) : selector.evaluate((b) => b.click()))
        const now = await agree(after)
        for (const [side, key] of [
          ['today', 'today'],
          ['yours', now.code],
        ]) {
          const id = `${now.theme}|${s}|${side}|${key}`
          if (drawn.has(id) && drawn.get(id) !== now[side])
            say(`after ${after}: ${side} on ${s} is not what "${key || 'nothing chosen'}" drew before`)
          drawn.set(id, now[side])
        }
        for (const fault of await frame().evaluate(findLayoutFaults, pinned)) say(`${s}, ${after}: ${fault}`)
        // Narrow windows show one side at a time, and no option changes today's.
        if (pinned && size[0] < 900) {
          await tap(frame().locator('[data-side="today"]'), 'Today')
          for (const fault of await frame().evaluate(findLayoutFaults)) say(`${s}, today: ${fault}`)
          await tap(frame().locator('.vr-which [data-side="yours"]'), 'Yours')
        }
        views[s] = picture ? await pictures(frame()) : now.yours
        states.push(now)
      }
      at = (at + screens.length - 1) % screens.length
      return { look: screens.map((s) => views[s]).join('\n'), states }
    }
    const untouched = async (after) => {
      for (const now of (await visit(after, { pinned: true })).states)
        if (now.yours !== now.today) say(`${after}: yours is not today's look, though nothing is chosen`)
    }

    for (let i = 0; i < theme; i++) await tap(themeButton(), 'the theme switch')
    where = `${(await read()).theme}: `
    await untouched('on first load')

    for (let q = 1; q <= count; q++) {
      const letters = lettersOf(q)
      if (await button(q, letters[0]).isDisabled()) {
        // A question that hangs on an earlier answer: find one that opens it.
        search: for (let p = 1; p < q; p++)
          for (const letter of lettersOf(p)) {
            if (await button(p, letter).isDisabled()) continue
            if (!(await tap(button(p, letter), `${p}${letter}`))) continue
            want[p] = letter
            if (await button(q, letters[0]).isEnabled()) break search
          }
        if (await button(q, letters[0]).isDisabled()) {
          say(`question ${q} is never open`)
          continue
        }
      }
      const lookOf = {}
      for (const letter of letters) {
        if (!(await tap(button(q, letter), `${q}${letter}`))) continue
        want[q] = letter
        lookOf[letter] = (await visit(`tapping ${q}${letter}`, { picture: looks })).look
      }
      const tapped = Object.keys(lookOf)
      for (const [i, a] of tapped.entries())
        for (const b of tapped.slice(i + 1))
          if (lookOf[a] === lookOf[b]) say(`${q}${a} and ${q}${b} look the same on every screen`)
    }

    const before = await expected()
    await tap(frame().locator('#vr-copy'), 'Copy')
    const copied = (await frame().evaluate(() => window.copiedText)) ?? ''
    if (
      (
        copied
          .split(': ')
          .pop()
          .match(/\b\d+[A-Z]\b/g) ?? []
      ).join(' ') !== before
    )
      say(`Copy gives "${copied}", expected "${before}"`)

    if (await themeButton().isVisible()) {
      const start = (await read()).theme
      for (let i = 0; i < 9; i++) {
        if (!(await tap(themeButton(), 'the theme switch'))) break
        await visit('a theme change')
        if ((await read()).theme === start) break
      }
    }

    await page.reload()
    at = 0
    if (sandbox && !(await read()).code) {
      want = {} // storage is blocked, so the answers are gone: the page must say so everywhere
      await untouched('after a reload without storage')
    } else await visit('a reload')

    if (await expected()) await tap(frame().locator('#vr-clear'), 'Clear')
    want = {}
    await untouched('after Clear')

    for (const [q, letter] of await frame().evaluate(() =>
      [...document.querySelectorAll('[data-today]')].map((b) => [b.dataset.question, b.dataset.option]),
    ))
      if (await tap(button(q, letter), `${q}${letter}`)) want[q] = letter
    for (const now of (await visit("choosing today's options")).states)
      if (now.yours !== now.today) say("choosing every Today option does not give today's look")
  } catch (e) {
    say(`the check stopped: ${e.message.split('\n')[0]}`)
  } finally {
    await context.close()
  }
  return [...problems]
}

/** Check a page in one browser. Resolves to a list of problems; empty means it passed. */
export async function checkPage(browser, html, { sizes = SIZES, sandbox = true } = {}) {
  const probe = await openFramed(browser, html, sizes[0])
  const themes = await probe.frame().evaluate(() => {
    const button = document.querySelector('#vr-theme')
    const seen = new Set()
    while (button && !seen.has(document.documentElement.dataset.theme)) {
      seen.add(document.documentElement.dataset.theme)
      button.click()
    }
    return seen.size
  })
  await probe.context.close()
  if (!themes) return ['this page is not built from the starter page: its hooks are missing']

  const runs = sizes.flatMap((size, i) =>
    Array.from({ length: themes }, (_, theme) => ({ size, theme, looks: i === 0, name: size.join('x') })),
  )
  if (sandbox) runs.push({ size: [1024, 768], sandbox: true, name: 'sandboxed 1024x768' })
  const queue = runs.entries()
  const found = []
  const work = async () => {
    for (const [i, run] of queue) found[i] = (await checkRun(browser, html, run)).map((p) => `${run.name} ${p}`)
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
  return found.flat()
}

/** Pictures for a person or an issue: every screen and theme, wide and narrow, with the codes tapped. */
export async function takeShots(browser, html, dir, codes = '') {
  mkdirSync(dir, { recursive: true })
  const files = []
  for (const [name, size] of [
    ['wide', [1440, 900]],
    ['narrow', [390, 844]],
  ]) {
    const { context, page, frame } = await openFramed(browser, html, size)
    for (const [, q, letter] of codes.matchAll(/(\d+)([A-Z])/g))
      await frame().locator(`[data-question="${q}"][data-option="${letter}"]`).click(TAP)
    await frame().evaluate(() => scrollTo(0, 0))
    const screens = await frame()
      .locator('#vr-screens [data-screen]')
      .evaluateAll((els) => els.map((b) => b.dataset.screen))
    const seen = new Set()
    for (;;) {
      const theme = await frame().evaluate(() => document.documentElement.dataset.theme)
      if (seen.has(theme)) break
      seen.add(theme)
      for (const s of screens) {
        if (screens.length > 1) await frame().locator(`#vr-screens [data-screen="${s}"]`).click(TAP)
        const file = join(dir, `${name}-${theme}-${s}.png`)
        await page.locator('iframe').screenshot({ path: file })
        files.push(file)
      }
      if (!(await frame().locator('#vr-theme').isVisible())) break
      await frame().locator('#vr-theme').click(TAP)
      await frame().evaluate(() => scrollTo(0, 0))
    }
    await context.close()
  }
  return files
}

async function main(argv) {
  const options = {}
  const files = []
  for (let i = 0; i < argv.length; i++) {
    const flag = /^--(playwright|shots|codes)$/.exec(argv[i])?.[1]
    if (flag && argv[i + 1] !== undefined) options[flag] = argv[++i]
    else files.push(argv[i])
  }
  if (files.length !== 1 || files[0].startsWith('-')) {
    console.error(USAGE)
    return 2
  }
  const html = readFileSync(files[0], 'utf8')
  const playwright = loadPlaywright(options.playwright)
  if (!playwright) {
    console.error(`NOT CHECKED: playwright not found. Install it outside the project, then pass its folder:
  npm install --prefix /tmp/visual-review playwright
  (cd /tmp/visual-review && npx playwright install chromium webkit)
  node check.mjs ${files[0]} --playwright /tmp/visual-review`)
    return 2
  }

  if (options.shots) {
    for (const name of BROWSERS) {
      const { browser } = await launch(playwright, name)
      if (!browser) continue
      const saved = await takeShots(browser, html, options.shots, options.codes)
      await browser.close()
      console.log(saved.join('\n'))
      return 0
    }
    console.error('no browser could start')
    return 2
  }

  const results = await Promise.all(
    BROWSERS.map(async (name) => {
      const { browser, skipped } = await launch(playwright, name)
      if (!browser) return { name, skipped }
      const problems = await checkPage(browser, html)
      await browser.close()
      return { name, problems }
    }),
  )
  for (const { name, skipped, problems } of results) {
    if (skipped) console.log(`SKIPPED ${name}: ${skipped}`)
    else if (!problems.length) console.log(`PASSED  ${name}`)
    else {
      console.log(`FAILED  ${name}: ${problems.length} problems`)
      for (const p of problems.slice(0, 40)) console.log(`  ${p}`)
      if (problems.length > 40) console.log(`  … and ${problems.length - 40} more`)
    }
  }
  if (results.every((r) => r.skipped)) {
    console.log('NOT CHECKED: no browser could start')
    return 2
  }
  return results.some((r) => r.problems?.length) ? 1 : 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2))
