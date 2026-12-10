// @ts-check
/**
 * PostToolUse hook — after a Bash call, report protected paths it left changed
 * without a grant.
 *
 *   graft hook check-protected      (matcher: Bash)
 *
 * guard-protected reads a command's text before it runs, so a write it does
 * not recognise — from inside an interpreter heredoc, a script, a build — gets
 * through. This judges the effect instead: `git status` in the call's checkout,
 * each changed path asked of the same policy and grant (guard-protected's
 * `dirtyVerdict`). Its answer blocks: Claude Code shows the agent the reason
 * and the paths to revert. It never touches a file, so no work is lost.
 */
import { currentSession } from '../maintainer.mjs'
import { dirtyVerdict, makeLookup } from './guard-protected.mjs'

/** A PostToolUse check whose message is a block decision (see hooks/index.mjs). */
export const event = 'PostToolUse'
export const blocks = true

/** @param {any} input  @param {{ env: NodeJS.ProcessEnv }} opts */
export function decide(input, { env }) {
  if (input.tool_name !== 'Bash') return null
  const cwd = input.cwd ?? process.cwd()
  return dirtyVerdict({ cwd, lookup: makeLookup(currentSession(env, input), { env }) })
}
