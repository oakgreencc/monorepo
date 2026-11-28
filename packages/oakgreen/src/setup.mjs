// @ts-check
import { existsSync } from 'node:fs'
import { envFilePath, writeAtomic } from '@oakgreencc/graft/forest'
import { DEFAULT_PRIORITY_LABELS, writeLabelGuide } from './label-guide.mjs'
import {
  QUEUE_LABELS,
  cambiumSkeleton,
  configuredRepos,
  projectSkeleton,
  forestConfigPath,
  gitRoot,
  myceliumSources,
  readForestFile,
  slugFromRemote,
} from './stack.mjs'

/**
 * @typedef {{
 *   env: import('./stack.mjs').Env,
 *   home: string,
 *   cwd: string,
 *   config?: string,
 *   repo?: string,
 *   dryRun: boolean,
 *   exec: import('./tools.mjs').Exec,
 *   github: import('./github.mjs').GithubClient,
 *   print: (line: string) => void,
 *   myceliumProjects?: { slug: string, env: import('./stack.mjs').Env }[],
 * }} Context
 */

/** @param {Context} ctx @returns {Promise<string | null>} */
async function originSlug(ctx) {
  const r = await ctx.exec('git', ['remote', 'get-url', 'origin'], { cwd: ctx.cwd })
  return r.code === 0 ? slugFromRemote(r.stdout) : null
}

/**
 * Idempotent: creates only what is missing. Never rewrites an existing file, except to add the `cambium` section and
 * this repo's `projects` entry to forest.json (other sections kept) and the label-guide pointer block to the repo's CLAUDE.md or AGENTS.md. Creates an
 * empty `~/.oakgreen/env` (0600) for secrets.
 *
 * @param {Context} ctx
 * @returns {Promise<{ ok: boolean, created: string[], steps: string[] }>}
 */
export async function runSetup(ctx) {
  const { print, dryRun } = ctx
  const created = []
  const steps = []
  let ok = true

  const file = forestConfigPath(ctx)
  const existing = readForestFile(file)
  let config = existing.config
  /** @type {Record<string, any>} */
  let forest = existing.forest ?? {}
  if (existing.error) {
    print(`! ${file} is not a JSON object (${existing.error}); left as is`)
    ok = false
  } else {
    const slug = ctx.repo ?? (await originSlug(ctx))
    const projects = forest.projects && typeof forest.projects === 'object' ? forest.projects : {}
    const addProject = slug && !(slug in projects)
    if (existing.present) print(`= "cambium" section in ${file} exists; left as is`)
    else config = cambiumSkeleton()
    if (!slug && !Object.keys(projects).length)
      steps.push(`Add your repo to ${file}: "projects": { "owner/name": { "path": "<its clone>" } }`)
    if (!existing.present || addProject) {
      forest = {
        ...forest,
        ...(addProject ? { projects: { ...projects, [slug]: projectSkeleton(gitRoot(ctx.cwd) ?? ctx.cwd) } } : {}),
        cambium: config,
      }
      const what = [!existing.present && 'the "cambium" section', addProject && `projects["${slug}"]`]
        .filter(Boolean)
        .join(' and ')
      if (dryRun) print(`+ would write ${what} of ${file}`)
      else {
        writeAtomic(file, `${JSON.stringify(forest, null, 2)}\n`)
        print(`+ wrote ${what} of ${file}`)
        created.push(file)
      }
    }
  }
  const envFile = envFilePath({ home: ctx.home, env: ctx.env })
  if (!existsSync(envFile)) {
    if (dryRun) print(`+ would create ${envFile} (0600, for secrets)`)
    else {
      writeAtomic(envFile, '# Secrets for the oakgreen stack: KEY=value, one per line. Never in forest.json.\n', 0o600)
      print(`+ created ${envFile} (0600, for secrets)`)
      created.push(envFile)
    }
  }

  const repos = configuredRepos({ repo: ctx.repo, forest })
  if (!repos.length) steps.push('Re-run `oakgreen setup --repo owner/name` to create the queue labels')
  for (const repo of repos) {
    try {
      const have = new Set(await ctx.github.listLabels(repo))
      for (const label of QUEUE_LABELS) {
        if (have.has(label.name)) continue
        if (dryRun) print(`+ would create label ${label.name} on ${repo}`)
        else {
          await ctx.github.createLabel(repo, label)
          print(`+ created label ${label.name} on ${repo}`)
          created.push(`${repo}#${label.name}`)
        }
      }
      if (QUEUE_LABELS.every((l) => have.has(l.name))) print(`= queue labels on ${repo} all present`)
    } catch (err) {
      ok = false
      print(`! labels on ${repo}: ${/** @type {Error} */ (err).message}`)
    }
  }

  const root = gitRoot(ctx.cwd)
  const here = root ? await originSlug(ctx) : null
  if (root && here && repos.includes(here)) {
    const priorityLabels = Array.isArray(config?.priorityLabels) ? config.priorityLabels : DEFAULT_PRIORITY_LABELS
    const guide = writeLabelGuide({ root, priorityLabels, dryRun, print })
    created.push(...guide.created)
    steps.push(...guide.steps)
  } else if (repos.length) {
    steps.push(`Run oakgreen setup from a clone of ${repos.join(' or ')} to write its label guide for agents`)
  }

  steps.push(
    'Create the GitHub Apps (cambium and workers) and install them on the repo: graft setup app',
    `Name the App in ${file}: each project's "app" (or cambium.graft.app, cambium.graft.botLogin and cambium.worker.graftApp for every repo)`,
    'Start the services: oakgreen start (installs the launchd agents on first run)',
  )
  if (!ctx.myceliumProjects?.length && !myceliumSources(ctx.env).length)
    steps.push(
      `Optional: a project's mycelium settings in projects["owner/name"].mycelium of ${file}, credentials in ${envFile} (see the mycelium README), then: oakgreen start mycelium`,
    )
  print('\nRemaining human steps:')
  for (const [i, s] of steps.entries()) print(`  ${i + 1}. ${s}`)
  print('Then run: oakgreen doctor')
  return { ok, created, steps }
}
