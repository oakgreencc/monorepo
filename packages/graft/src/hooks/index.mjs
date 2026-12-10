// @ts-check
/**
 * `graft hook <name>` — the Claude Code hook entry points, and their host.
 *
 * They are verbs of the one binary so the settings that wire them name
 * `graft hook …` and nothing machine-specific: the same `.claude/settings.json`
 * works on every contributor's machine that has graft on its PATH, and in the
 * plugin's hooks.json.
 *
 *   guard-credentials   PreToolUse Bash                 keep off human credentials
 *   guard-protected     PreToolUse Bash, Write|Edit|…   CODEOWNERS paths need a grant
 *   check-protected     PostToolUse Bash                after the call: changed CODEOWNERS paths
 *                                                       need a grant (blocks; never reverts)
 *   guard-pr-writes     PreToolUse Bash                 merges go through `graft pr merge`
 *   sync-worktree       PostToolUse EnterWorktree       record the entry commit, fast-forward a new worktree
 *   finish-worktree     PreToolUse ExitWorktree         `graft worktree done` before a remove (CLI)
 *   warn-worktree       Stop                            desktop sessions only (no ExitWorktree there):
 *                                                       warn, read-only, while the worktree holds work
 *                                                       GitHub lacks, before the app deletes it
 *   session-check       SessionStart                    is raw git bound to the App?
 *   bootstrap-worktree  SessionStart                    desktop worktree: sync + worktreeSetup, once
 *
 * THE HOST owns what every hook would otherwise repeat: reading the event
 * JSON on stdin, the failure posture, and the answer's envelope. A hook is a
 * module exporting
 *
 *   event                    'PreToolUse' (a guard: its message DENIES the call)
 *                            or 'PostToolUse' / 'SessionStart' / 'Stop' (a
 *                            notice: its message is shown, nothing blocks)
 *   blocks                   optional, PostToolUse only: its message is a
 *                            block decision fed back to the agent
 *   decide(event, { env })   the message, or null for no opinion
 *
 * FAILURE POSTURE: open. An unreadable event, a hook that cannot load, or a
 * `decide` that throws answers nothing — a hook that wedges every Bash call
 * gets removed, and then guards nothing. A guard that must deny after it has
 * matched (guard-pr-writes) does so inside its own `decide`.
 */

import { readFileSync } from 'node:fs'

export const HOOKS = {
  'guard-credentials': () => import('./guard-credentials.mjs'),
  'guard-protected': () => import('./guard-protected.mjs'),
  'check-protected': () => import('./check-protected.mjs'),
  'guard-pr-writes': () => import('./guard-pr-writes.mjs'),
  'sync-worktree': () => import('./sync-worktree.mjs'),
  'finish-worktree': () => import('./finish-worktree.mjs'),
  'warn-worktree': () => import('./warn-worktree.mjs'),
  'session-check': () => import('./session-check.mjs'),
  'bootstrap-worktree': () => import('./bootstrap-worktree.mjs'),
}

/**
 * @typedef {{
 *   event: 'PreToolUse' | 'PostToolUse' | 'SessionStart' | 'Stop',
 *   blocks?: boolean,
 *   decide: (event: any, opts: { env: NodeJS.ProcessEnv }) => string | null | Promise<string | null>,
 * }} Hook
 */

/** The JSON Claude Code reads back, for a hook of `kind` saying `message`. */
export function envelope(kind, message, { blocks = false } = {}) {
  // Stop takes no hookSpecificOutput: the message is for the human.
  if (kind === 'Stop') return { systemMessage: message }
  // A PostToolUse block: the call already ran; the reason goes to the agent.
  if (kind === 'PostToolUse' && blocks)
    return {
      decision: 'block',
      reason: message,
      hookSpecificOutput: { hookEventName: kind, additionalContext: message },
    }
  return kind === 'PreToolUse'
    ? {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: message,
        },
      }
    : { systemMessage: message, hookSpecificOutput: { hookEventName: kind, additionalContext: message } }
}

/**
 * One hook call, as a function: the event's text in, the answer line out
 * (`null`: say nothing). Never throws.
 *
 * @param {Hook} hook
 * @param {string} input   what arrived on stdin
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<string | null>}
 */
export async function respond(hook, input, { env = process.env } = {}) {
  // No event is no event: acting on `{}` would guess one (sync-worktree would
  // fall back to the cwd and move it).
  if (!input || !input.trim()) return null
  let event
  try {
    event = JSON.parse(input)
  } catch {
    return null // unreadable event: no opinion
  }
  let message = null
  try {
    message = await hook.decide(event, { env })
  } catch {
    return null // a bug in a hook must not wedge the session
  }
  return message ? JSON.stringify(envelope(hook.event, message, { blocks: !!hook.blocks })) : null
}

/**
 * What `graft hook <name> --help` prints: what the hook is for, the event it
 * expects, and what it may change. Kept here, not in the modules, so help
 * never loads a hook (loading is cheap, but help must not depend on it).
 */
export const HELP = {
  'guard-credentials': {
    purpose: "Deny Bash commands that would use a human's credentials (git push, gh auth, an SSH key, …).",
    event: 'PreToolUse, matcher Bash',
    changes: 'Nothing. It may deny the tool call.',
  },
  'guard-protected': {
    purpose: 'Deny writes to CODEOWNERS-protected paths unless a maintainer grant covers them.',
    event: 'PreToolUse, matchers Bash and Write|Edit|MultiEdit|NotebookEdit',
    changes: 'Nothing. It may deny the tool call.',
  },
  'check-protected': {
    purpose:
      'After a Bash call, block on CODEOWNERS-protected paths `git status` shows changed without a maintainer grant, whatever shell shape wrote them.',
    event: 'PostToolUse, matcher Bash',
    changes: 'Nothing. It never reverts; its block tells the agent which paths to revert or get a grant for.',
  },
  'guard-pr-writes': {
    purpose: 'Deny PR merges that do not go through `graft pr merge`.',
    event: 'PreToolUse, matcher Bash',
    changes: 'Nothing. It may deny the tool call.',
  },
  'sync-worktree': {
    purpose:
      'Record the commit a new worktree starts on, then fast-forward it (and the main checkout) to the base branch.',
    event: 'PostToolUse, matcher EnterWorktree',
    changes:
      'Fetches origin; writes graft-entered-at in the worktree git dir; fast-forwards the new worktree and the main checkout base branch. Never discards: dirty or diverged trees are left as they are. In a linked worktree, then runs the policy worktreeSetup and writes graft-bootstrapped; a worktree already bootstrapped is left alone.',
  },
  'finish-worktree': {
    purpose: 'Run `graft worktree done` before an ExitWorktree remove (CLI sessions).',
    event: 'PreToolUse, matcher ExitWorktree',
    changes:
      'May rewind the worktree branch to its entry commit once GitHub holds its work. Denies the remove when the worktree holds work GitHub lacks.',
  },
  'warn-worktree': {
    purpose: 'Warn when a Claude desktop session worktree holds work GitHub lacks (desktop sessions only).',
    event: 'Stop',
    changes: 'Nothing. It reads GitHub and shows a warning.',
  },
  'session-check': {
    purpose: 'Warn when raw git in the session is not bound to the App, or graft is older than minVersion.',
    event: 'SessionStart',
    changes: 'Nothing. It shows a warning.',
  },
  'bootstrap-worktree': {
    purpose:
      'Bootstrap a Claude desktop session worktree, which the app creates without EnterWorktree (desktop sessions only).',
    event: 'SessionStart',
    changes:
      'Once per linked worktree: what sync-worktree does, and moves a worktree with no commits of its own onto the base when it cannot fast-forward; runs the policy worktreeSetup; writes graft-bootstrapped in the worktree git dir.',
  },
}

/** @param {keyof typeof HELP} name */
export function hookHelp(name) {
  const h = HELP[name]
  return `usage: graft hook ${name} < event.json

${h.purpose}

Event:   ${h.event}
Changes: ${h.changes}

Claude Code runs this with the event JSON on stdin; \`graft setup project\`
wires it into .claude/settings.json. With stdin on a terminal it refuses to
run; with empty stdin it does nothing.`
}

const USAGE = `usage: graft hook <${Object.keys(HOOKS).join('|')}> [--help]

Claude Code hook entry points; they read the event JSON on stdin.
\`graft setup project\` wires them into .claude/settings.json.`

const HELP_FLAGS = new Set(['--help', '-h', 'help'])

/**
 * @param {string[]} argv
 * @param {{ stdinIsTTY?: boolean }} [opts]
 */
export async function run(argv, { stdinIsTTY = Boolean(process.stdin.isTTY) } = {}) {
  const name = argv[0]
  const wantsHelp = argv.some((a) => a === '--help' || a === '-h')
  if (!name || HELP_FLAGS.has(name)) {
    if (name || wantsHelp) {
      console.log(USAGE)
      process.exit(0)
    }
    console.error(USAGE)
    process.exit(1)
  }
  const load = HOOKS[/** @type {keyof typeof HOOKS} */ (name)]
  if (!load) {
    console.error(USAGE)
    process.exit(1)
  }
  // Help never reads stdin and never acts.
  if (wantsHelp) {
    console.log(hookHelp(/** @type {keyof typeof HELP} */ (name)))
    process.exit(0)
  }
  // A terminal on stdin is a human, not Claude Code: refuse rather than guess an event.
  if (stdinIsTTY) {
    console.error(
      `graft hook ${name}: refusing to run: stdin is a terminal, not a Claude Code event.\n\n${hookHelp(/** @type {keyof typeof HELP} */ (name))}`,
    )
    process.exit(1)
  }
  let hook
  let input = ''
  try {
    hook = /** @type {Hook} */ (await load())
    input = readFileSync(0, 'utf8')
  } catch {
    process.exit(0) // a hook that cannot load or read has no opinion — fail open
  }
  const out = await respond(hook, input)
  if (out) process.stdout.write(`${out}\n`)
  process.exit(0)
}
