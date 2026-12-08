#!/usr/bin/env node
// @ts-check
/**
 * release-guard [--head <rev>]   check the history up to <rev> (default HEAD); exit 1 with a report on a violation
 * release-guard pre-push         as a git pre-push hook: check each commit about to be pushed (git's stdin lines)
 */
import { readFileSync } from 'node:fs'
import { check, report } from '../src/guard.mjs'

const ZERO = /^0+$/
const args = process.argv.slice(2)
const cwd = process.cwd()

/** @type {string[]} */
let heads = []
if (args[0] === 'pre-push') {
  const input = readFileSync(0, 'utf8')
  heads = input
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[1])
    .filter((sha) => sha && !ZERO.test(sha))
} else {
  const i = args.indexOf('--head')
  heads = [i >= 0 && args[i + 1] ? args[i + 1] : 'HEAD']
}

let failed = false
for (const head of heads) {
  const vs = check({ cwd, head })
  if (!vs.length) continue
  failed = true
  process.stderr.write(
    `release-guard: refusing ${head === 'HEAD' ? 'this history' : head.slice(0, 12)}.\n\n${report(vs)}\n`,
  )
}
process.exit(failed ? 1 : 0)
