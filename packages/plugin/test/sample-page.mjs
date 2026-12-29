// A sample review page for this repo's docs site: the starter page with the docs' own guide, styles and copy put in.
// `node test/sample-page.mjs <out.html>` writes it.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const docs = join(here, '..', '..', '..', 'docs')
export const starterPath = join(here, '..', 'skills', 'oakgreen-visual-review', 'assets', 'starter.html')

/** Swap what sits between the starter's `EDIT <name>` and `END <name>` marks. */
export function fill(page, name, content) {
  const parts = new RegExp(
    `((?:/\\*|<!--) EDIT ${name}:[\\s\\S]*?(?:\\*/|-->)\\n)[\\s\\S]*?((?:/\\*|<!--) END ${name} )`,
  )
  if (!parts.test(page)) throw new Error(`no "${name}" part in the starter page`)
  return page.replace(parts, (_, open, close) => `${open}${content}\n${close}`)
}

// Starlight 0.42's icons and the base styles its components have in a narrow window; the site's own CSS goes on top.
const ICONS = {
  pencil:
    '<path d="M22 7.24a1 1 0 0 0-.29-.71l-4.24-4.24a1 1 0 0 0-1.1-.22 1 1 0 0 0-.32.22l-2.83 2.83L2.29 16.05a1 1 0 0 0-.29.71V21a1 1 0 0 0 1 1h4.24a1 1 0 0 0 .76-.29l10.87-10.93L21.71 8c.1-.1.17-.2.22-.33a1 1 0 0 0 0-.24v-.14l.07-.05ZM6.83 20H4v-2.83l9.93-9.93 2.83 2.83L6.83 20ZM18.17 8.66l-2.83-2.83 1.42-1.41 2.82 2.82-1.41 1.42Z"/>',
  random:
    '<path d="M8.7 10a1 1 0 0 0 1.41 0 1 1 0 0 0 0-1.41l-6.27-6.3a1 1 0 0 0-1.42 1.42ZM21 14a1 1 0 0 0-1 1v3.59L15.44 14A1 1 0 0 0 14 15.44L18.59 20H15a1 1 0 0 0 0 2h6a1 1 0 0 0 .38-.08 1 1 0 0 0 .54-.54A1 1 0 0 0 22 21v-6a1 1 0 0 0-1-1Zm.92-11.38a1 1 0 0 0-.54-.54A1 1 0 0 0 21 2h-6a1 1 0 0 0 0 2h3.59L2.29 20.29a1 1 0 0 0 0 1.42 1 1 0 0 0 1.42 0L20 5.41V9a1 1 0 0 0 2 0V3a1 1 0 0 0-.08-.38Z"/>',
  'comment-alt':
    '<path d="M19 2H5a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h11.6l3.7 3.7a1 1 0 0 0 .7.3.8.8 0 0 0 .4 0 1 1 0 0 0 .6-1V5a3 3 0 0 0-3-3m1 16.6-2.3-2.3a1 1 0 0 0-.7-.3H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1Z"/>',
  laptop:
    '<path d="M21 14h-1V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v7H3a1 1 0 0 0-1 1v2a3 3 0 0 0 3 3h14a3 3 0 0 0 3-3v-2a1 1 0 0 0-1-1ZM6 7a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v7H6V7Zm14 10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-1h16v1Z"/>',
  'approve-check':
    '<path d="M18.71 7.21a1 1 0 0 0-1.42 0l-7.45 7.46-3.13-3.14A1.02 1.02 0 1 0 5.29 13l3.84 3.84a1.001 1.001 0 0 0 1.42 0l8.16-8.16a1 1 0 0 0 0-1.47Z"/>',
  setting:
    '<path d="m21.32 9.55-1.89-.63.89-1.78A1 1 0 0 0 20.13 6L18 3.87a1 1 0 0 0-1.15-.19l-1.78.89-.63-1.89A1 1 0 0 0 13.5 2h-3a1 1 0 0 0-.95.68l-.63 1.89-1.78-.89A1 1 0 0 0 6 3.87L3.87 6a1 1 0 0 0-.19 1.15l.89 1.78-1.89.63a1 1 0 0 0-.68.94v3a1 1 0 0 0 .68.95l1.89.63-.89 1.78A1 1 0 0 0 3.87 18L6 20.13a1 1 0 0 0 1.15.19l1.78-.89.63 1.89a1 1 0 0 0 .95.68h3a1 1 0 0 0 .95-.68l.63-1.89 1.78.89a1 1 0 0 0 1.13-.19L20.13 18a1 1 0 0 0 .19-1.15l-.89-1.78 1.89-.63a1 1 0 0 0 .68-.94v-3a1 1 0 0 0-.68-.95ZM20 12.78l-1.2.4A2 2 0 0 0 17.64 16l.57 1.14-1.1 1.1-1.11-.6a2 2 0 0 0-2.79 1.16l-.4 1.2h-1.59l-.4-1.2A2 2 0 0 0 8 17.64l-1.14.57-1.1-1.1.6-1.11a2 2 0 0 0-1.16-2.82l-1.2-.4v-1.56l1.2-.4A2 2 0 0 0 6.36 8l-.57-1.11 1.1-1.1L8 6.36a2 2 0 0 0 2.82-1.16l.4-1.2h1.56l.4 1.2A2 2 0 0 0 16 6.36l1.14-.57 1.1 1.1-.6 1.11a2 2 0 0 0 1.16 2.79l1.2.4v1.59ZM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 6a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"/>',
  'right-arrow':
    '<path d="M17.92 11.62a1.001 1.001 0 0 0-.21-.33l-5-5a1.003 1.003 0 1 0-1.42 1.42l3.3 3.29H7a1 1 0 0 0 0 2h7.59l-3.3 3.29a1.002 1.002 0 0 0 .325 1.639 1 1 0 0 0 1.095-.219l5-5a1 1 0 0 0 .21-.33 1 1 0 0 0 0-.76Z"/>',
  magnifier:
    '<path d="M21.71 20.29 18 16.61A9 9 0 1 0 16.61 18l3.68 3.68a.999.999 0 0 0 1.42 0 1 1 0 0 0 0-1.39ZM11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"/>',
}

const STARLIGHT = `
* { box-sizing: border-box }
a { color: inherit }
.icon { flex: none; width: 1em; height: 1em; overflow: visible }
.sl-link-button { display: inline-flex; align-items: center; gap: .5em; padding: .4375rem 1.125rem; border: 1px solid transparent; font-size: .875rem; line-height: 1.1875; text-decoration: none }
.sl-link-button.minimal { padding-inline: 0; color: var(--sl-color-white) }
.card { display: flex; flex-direction: column }
.card p, .card div { margin: 0 }
.card .title { display: flex; align-items: center; line-height: 1.2 }
.card .icon, .sl-link-card .icon { font-size: 1.333em }
.sl-link-card { display: grid; grid-template-columns: 1fr auto; gap: .5rem; margin-bottom: 1rem; padding: 1rem; border: 1px solid; line-height: 1.2 }
.sl-link-card span { display: block }
.sl-link-card .title { margin-bottom: .5rem; font-size: 1.125rem; color: var(--sl-color-white) }
.sl-link-card .description { line-height: 1.5; color: var(--sl-color-gray-3) }
.sl-link-card .icon { color: var(--sl-color-gray-3) }
.header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; height: 3.5rem; padding: 0 1rem; border-bottom: 1px solid }
site-search button { display: flex; align-items: center; height: 2.5rem; border: 0; font-size: 1.25rem; color: var(--sl-color-gray-1) }
.site-title { display: flex; align-items: center; gap: .75rem; min-width: 0; color: var(--og-brand); text-decoration: none; white-space: nowrap }
.site-title svg { flex: none; width: 1.75rem; height: 1.75rem }
.site-title span { overflow: hidden; font-weight: 300; letter-spacing: .28em; text-transform: uppercase; color: var(--sl-color-white) }
.page { overflow: hidden; padding: 0 1rem 2rem }
h2 { margin: 2rem 0 1rem; font-size: 1.625rem; line-height: 1.2 }`

const WIDTH = 390

function siteParts() {
  const css = readFileSync(join(docs, 'src/styles/oakgreen.css'), 'utf8')
  const hero = readFileSync(join(docs, 'src/components/Hero.astro'), 'utf8')
  const { extensions } = JSON.parse(readFileSync(join(docs, '.impeccable/design.json'), 'utf8'))
  const ring = readFileSync(join(docs, 'src/components/Ring.astro'), 'utf8')
    .match(/<svg[\s\S]*<\/svg>/)[0]
    .replace('class={className}', 'class="ring" data-clip-ok')
    .replace('{strokeWidth}', '"35"')
  const tokens = (selector) => css.slice(css.indexOf(`${selector} {`) + selector.length + 2).split('}')[0]
  // The preview is a narrow window: drop the wide rules, and measure vw against the frame.
  const narrow = (text) =>
    text
      .replace(/@media \(min-width[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
      .replace(/(-?[\d.]+)vw/g, (_, n) => `${(n * WIDTH) / 100}px`)
  return {
    colour: (name) => extensions.colorMeta[name].canonical,
    dark: tokens(':root'),
    light: tokens(":root[data-theme='light']"),
    css: narrow(css)
      .replace(/^:root(\[data-theme='light'\])? \{[^}]*\}/gm, '')
      .replaceAll(':root', ':scope'),
    heroCss: narrow(hero.match(/<style>([\s\S]*)<\/style>/)[1]).replace(/:global\(([^)]*)\)/g, '$1'),
    stage: hero
      .match(/<div class="stage"[\s\S]*<\/div>(?=\s*<\/section>)/)[0]
      .replace('<Ring class="ring" />', ring)
      .replaceAll('class="orbiter', 'data-clip-ok class="orbiter'),
    ring,
  }
}

export function samplePage() {
  const { colour, dark, light, css, heroCss, stage, ring } = siteParts()
  const chrome = (page, well, line, text, quiet, on) =>
    `--vr-page: ${colour(page)}; --vr-well: ${colour(well)}; --vr-line: ${colour(line)}; --vr-text: ${colour(text)}; --vr-quiet: ${colour(quiet)}; --vr-on: ${colour(on)}; --vr-on-text: ${colour(text)}`
  const pageColours = `:root { ${dark}
  --vr-font: ui-sans-serif, system-ui, -apple-system, sans-serif;
  ${chrome('rail', 'raised', 'hairline-light', 'mint-ink', 'ink-2', 'deep-green')} }
:root[data-theme='light'] { ${light}
  ${chrome('moss-rail', 'moss-raised', 'moss-hairline', 'forest-ink', 'forest-ink-2', 'moss-accent-low')} }`

  const preview = `@scope (.vr-app) {
:scope { background: var(--sl-color-black); color: var(--sl-color-gray-2); font: 400 16px/1.7 var(--vr-font); outline: 1px solid var(--sl-color-hairline-light) }
${STARLIGHT}
${css}
${heroCss}
/* The options */
.pill .sl-link-button, .pill site-search button { border-radius: 999px }
.bare .card .icon { display: none }
.tiles .card { margin-bottom: 1rem; padding: 1rem; border: 1px solid var(--sl-color-hairline-light); border-radius: .75rem }
.tiles.square .card { border-radius: 0 }
.raised .sl-link-card { border-color: transparent; background: var(--sl-color-gray-6) }
}`

  const review = `const PARTS = ${JSON.stringify({ ICONS, stage, ring }).replaceAll('</', '<\\/')}
const REVIEW = {
  agent: 'Claude',
  preview: 'markup',
  guide: 'docs/DESIGN.md and its design.json',
  notes: ['The guide’s two files disagree on question 1: DESIGN.md and the site say 6px, design.json says pill.'],
  themes: { dark: 'Dark', light: 'Light' },
  screens: { home: 'Home', tools: 'Tools', next: 'Find your way' },
  frame: { width: 390, height: 760 },
  questions: [
    {
      key: 'corners', ask: 'Which corners do buttons get?', today: 'A', pick: 'A', why: 'the site and DESIGN.md agree on it.',
      options: {
        A: { label: '6px', cost: 'No work on the site; design.json gets corrected.' },
        B: { label: 'Pill', cost: 'Buttons and search change.', breaks: '6px corners for anything pressed.' },
      },
    },
    {
      key: 'tools', ask: 'How is the tools list drawn?', today: 'A', pick: 'C', why: 'all six fit in fewer screens.',
      options: {
        A: { label: 'Ruled, with icons', cost: 'No work.' },
        B: { label: 'Tiles', cost: 'Longer page.', breaks: 'don’t box the tools index.' },
        C: { label: 'Ruled, no icons', cost: 'Loses the only pictures in the list.' },
      },
    },
    {
      key: 'tile', ask: 'Which corners do tiles get?', standIn: 'A', pick: 'A', why: 'same as the link cards.',
      needs: (pick) => pick.tools === 'B', needsText: 'Counts only with 2B.',
      options: {
        A: { label: 'Soft', cost: 'Reuses the card corner.' },
        B: { label: 'Square', cost: 'A new corner to keep.', breaks: 'containers have soft corners.' },
      },
    },
    {
      key: 'links', ask: 'How do link cards stand out?', today: 'A', pick: 'A', why: 'clearer on the light theme.',
      options: {
        A: { label: 'Hairline', cost: 'No work.' },
        B: { label: 'Raised ground', cost: 'Edges are faint on the light theme.' },
      },
    },
  ],
  draw(el, { screen, pick }) {
    const icon = (name) => '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + PARTS.ICONS[name] + '</svg>'
    const tools = [
      ['graft', 'pencil', 'Lets an agent write to GitHub as a GitHub App. Commits land Verified, your git hooks still run, and CODEOWNERS decides what needs a human.'],
      ['cambium', 'random', 'The scheduler. Reads the q:* labels every tick, runs headless Claude Code workers in their own worktrees, and moves each issue through triage, work, review and release.'],
      ['mycelium', 'comment-alt', 'Intake. Turns Discord posts, App Store and Google Play reviews, TestFlight feedback and crash reports into deduplicated q:intake issues.'],
      ['canopy', 'laptop', 'A local, read-only page over the queues: what needs you, what is running, and how each issue moved.'],
      ['canker and deadwood', 'approve-check', 'Quality gates for agent-written code: complex untested functions, stray markdown and comment bloat.'],
      ['oakgreen', 'setting', 'One CLI to check a machine, set up what is missing and run the services.'],
    ]
    const links = [
      ['Tutorials', 'Learn by doing: a first Verified commit, then a first task run by an agent.'],
      ['How-to guides', 'Install the stack, approve protected changes, turn on triage, releases and tracing.'],
      ['Reference', 'Every command, config key, label and refusal.'],
      ['Explanation', 'Why GitHub is the boundary, why labels are the queue, and how the pieces fit.'],
    ]
    const list = { A: '', B: 'tiles' + (pick.tile === 'B' ? ' square' : ''), C: 'bare' }[pick.tools]
    const body = {
      home: () => '<section class="hero"><div class="copy"><h1>forest</h1><p class="tagline">Coding agents that work a GitHub repository the way a careful team member would. Every write is a Verified commit, every queue is a label, and a human approves what matters.</p><div class="actions"><a href="#" class="sl-link-button primary">Make your first Verified commit' + icon('right-arrow') + '</a><a href="#" class="sl-link-button minimal">How it fits together</a></div></div>' + PARTS.stage + '</section>',
      tools: () => '<div class="' + list + '"><h2>The tools</h2>' + tools.map(([name, i, text]) => '<article class="card"><p class="title">' + icon(i) + name + '</p><div class="body">' + text + '</div></article>').join('') + '</div>',
      next: () => '<div class="' + (pick.links === 'B' ? 'raised' : '') + '"><h2>Find your way</h2>' + links.map(([name, text]) => '<div class="sl-link-card"><div><span class="title">' + name + '</span><span class="description">' + text + '</span></div>' + icon('right-arrow') + '</div>').join('') + '</div>',
    }[screen]()
    el.innerHTML = '<div data-has-hero class="' + (pick.corners === 'B' ? 'pill' : '') + '"><div class="header"><a href="#" class="site-title">' + PARTS.ring.replace('class="ring"', '').replace('"35"', '"40"') + '<span>forest | oakgreen.cc</span></a><site-search><button type="button" data-open-modal aria-label="Search">' + icon('magnifier') + '</button></site-search></div><div class="page sl-markdown-content not-content">' + body + '</div></div>'
  },
}`

  let page = readFileSync(starterPath, 'utf8')
  for (const [name, content] of Object.entries({
    title: '<title>Docs home review</title>',
    page: pageColours,
    preview,
    review,
  }))
    page = fill(page, name, content)
  return page
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(process.argv[2], samplePage())
