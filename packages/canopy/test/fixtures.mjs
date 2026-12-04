// @ts-check

export const T0 = Date.parse('2026-11-16T12:00:00.000Z')
export const iso = (/** @type {number} */ ms) => new Date(ms).toISOString()

export function heartbeat(overrides = {}) {
  return {
    version: 1,
    host: 'mac',
    pid: 81234,
    mode: 'running',
    daemon: { startedAt: iso(T0 - 3_600_000), tickSeconds: 30 },
    tick: { n: 42, startedAt: iso(T0 - 1000), finishedAt: iso(T0), durationMs: 812, nextAt: iso(T0 + 30_000) },
    steps: [
      { name: 'read', ok: true, ms: 640, error: null },
      { name: 'reconcile', ok: false, ms: 20_000, error: 'timed out' },
    ],
    counts: { intake: 0, task: 3, human: 1, promote: 0, running: 2, review: 1, workers: 2 },
    caps: { task: 2, dispatch: 0 },
    repos: [
      {
        slug: 'oakgreencc/monorepo',
        ok: true,
        error: null,
        counts: { intake: 0, task: 3, human: 1, promote: 0, running: 2, review: 1 },
      },
    ],
    workers: [
      {
        repo: 'oakgreencc/monorepo',
        issue: 12,
        phase: 'task',
        pid: 90210,
        alive: true,
        attempt: 2,
        branch: 'agent/issue-12',
        worktree: '/tmp/wt/issue-12-a2',
        startedAt: iso(T0 - 1_260_000),
        elapsedMs: 1_260_000,
        wallClockMs: 3_600_000,
        killedReason: null,
        logs: { stdout: '/tmp/logs/a2.out.log', stderr: '/tmp/logs/a2.err.log' },
      },
    ],
    events: [{ at: iso(T0), level: 'info', msg: 'started task worker', repo: 'oakgreencc/monorepo', issue: 12 }],
    ...overrides,
  }
}

const issue = (/** @type {number} */ number, /** @type {string[]} */ labels) => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/oakgreencc/monorepo/issues/${number}`,
  createdAt: iso(T0 - number * 1000),
  updatedAt: iso(T0),
  labels: { nodes: labels.map((name) => ({ name })) },
})

/** A `graft graphql` answer as the queues query returns it. */
export function graphqlAnswer() {
  return {
    repository: {
      issues: {
        nodes: [
          issue(1, ['q:intake']),
          issue(2, ['q:task', 'priority:high']),
          issue(3, ['q:task', 'running']),
          issue(4, ['q:human', 'why:budget']),
          issue(5, ['q:promote']),
          issue(6, ['bug']),
        ],
      },
      // Closed, merged, not yet promoted; 5 is also open above and is listed once.
      awaiting: { nodes: [issue(11, ['q:promote']), issue(5, ['q:promote'])] },
      pullRequests: {
        nodes: [
          {
            number: 20,
            title: 'feat: thing',
            url: 'https://github.com/oakgreencc/monorepo/pull/20',
            headRefName: 'agent/issue-3',
            isDraft: false,
            isInMergeQueue: true,
            createdAt: iso(T0 - 7_200_000),
            updatedAt: iso(T0),
            mergeStateStatus: 'CLEAN',
            additions: 424,
            deletions: 9,
            changedFiles: 8,
            autoMergeRequest: { enabledAt: iso(T0) },
            mergeQueueEntry: { position: 2, state: 'AWAITING_CHECKS' },
            closingIssuesReferences: { nodes: [{ number: 3 }] },
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      state: 'SUCCESS',
                      contexts: {
                        checkRunCountsByState: [
                          { state: 'SUCCESS', count: 6 },
                          { state: 'SKIPPED', count: 1 },
                          { state: 'COMPLETED', count: 0 },
                        ],
                        statusContextCountsByState: [{ state: 'SUCCESS', count: 1 }],
                      },
                    },
                  },
                },
              ],
            },
          },
          {
            number: 21,
            title: 'human branch',
            url: 'https://github.com/oakgreencc/monorepo/pull/21',
            headRefName: 'jl/fix',
            commits: { nodes: [] },
          },
          {
            number: 22,
            title: 'no checks yet',
            url: 'https://github.com/oakgreencc/monorepo/pull/22',
            headRefName: 'agent/issue-9',
            closingIssuesReferences: { nodes: [{ number: 9 }] },
            isDraft: true,
            commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
          },
        ],
      },
      closed: {
        nodes: [
          closedPr(30, 'agent/issue-7', [stray(7, 'OPEN', ['priority:low']), stray(8, 'CLOSED', [])]),
          closedPr(31, 'agent/issue-7-old', [stray(7, 'OPEN', [])]),
          closedPr(32, 'agent/issue-2', [stray(2, 'OPEN', ['q:task'])]),
          closedPr(33, 'agent/issue-9-old', [stray(9, 'OPEN', [])]),
          closedPr(34, 'jl/abandoned', [stray(10, 'OPEN', [])]),
        ],
      },
    },
  }
}

/** An issue as a closed PR's `closingIssuesReferences` returns it. */
const stray = (/** @type {number} */ number, /** @type {string} */ state, /** @type {string[]} */ labels) => ({
  ...issue(number, labels),
  state,
})

const closedPr = (/** @type {number} */ number, /** @type {string} */ headRefName, /** @type {any[]} */ issues) => ({
  number,
  title: `closed ${number}`,
  url: `https://github.com/oakgreencc/monorepo/pull/${number}`,
  headRefName,
  closedAt: iso(T0 - number * 60_000),
  closingIssuesReferences: { nodes: issues },
})

const R = 'oakgreencc/monorepo'
const MIN = 60_000
const viewItem = (
  /** @type {string} */ repo,
  /** @type {number} */ number,
  /** @type {string[]} */ labels,
  extra = {},
) => ({
  repo,
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  createdAt: iso(T0 - number * 3_600_000),
  updatedAt: iso(T0 - number * MIN),
  labels,
  why: null,
  priority: null,
  cost: null,
  ...extra,
})

/**
 * A whole /api/state as the view models read it: a heartbeat with a failed step, a red and a paused repo and two
 * workers; every queue column, a stranded and an over-budget issue, three agent PRs; traces; mycelium; cost.
 * @returns {any}
 */
export function viewState() {
  return {
    now: iso(T0),
    pollMs: 5000,
    cacheMs: 30_000,
    notes: ['a note'],
    heartbeat: {
      status: 'ok',
      stale: false,
      ageMs: 2000,
      message: null,
      data: {
        mode: 'running',
        host: 'mac',
        pid: 81234,
        engine: 'graph',
        graphs: null,
        tick: { n: 42, finishedAt: iso(T0 - 2000), durationMs: 812, nextAt: iso(T0 + 30_000) },
        steps: [
          { name: 'read', ok: true, ms: 640, error: null },
          { name: 'reconcile', ok: false, ms: 20_000, error: 'timed out' },
        ],
        counts: { intake: 1, task: 2, running: 1, human: 2, promote: 1, review: 0, workers: 2 },
        caps: { task: 2, dispatch: 1 },
        repos: [
          {
            slug: R,
            ok: true,
            error: null,
            pausedUntil: null,
            rateLimit: { remaining: 4321, cost: 3, resetAt: iso(T0 + 20 * MIN) },
            watch: [
              {
                workflow: 'ci',
                branch: 'main',
                state: 'red',
                run: { url: 'https://github.com/x/runs/1', conclusion: 'failure' },
                issue: 77,
                checkedAt: iso(T0 - MIN),
                error: null,
              },
              {
                workflow: 'nightly',
                branch: null,
                state: 'odd',
                run: null,
                issue: null,
                checkedAt: null,
                error: 'not found',
              },
            ],
          },
          {
            slug: 'oakgreencc/other',
            ok: false,
            error: 'GraphQL budget spent',
            pausedUntil: iso(T0 + 12 * MIN),
            rateLimit: null,
            watch: [],
          },
          { slug: 'o/third', ok: false, error: null, pausedUntil: null, rateLimit: null, watch: [] },
        ],
        workers: [
          {
            repo: R,
            issue: 12,
            phase: 'task',
            pid: 90210,
            alive: true,
            attempt: 2,
            branch: 'agent/issue-12',
            elapsedMs: 50 * MIN,
            wallClockMs: 60 * MIN,
            killedReason: null,
            logs: { stdout: '/Users/someone/logs/a2.out.log', stderr: null },
          },
          {
            repo: R,
            issue: 99,
            phase: 'dispatch',
            pid: 90211,
            alive: false,
            attempt: 1,
            branch: null,
            elapsedMs: 70 * MIN,
            wallClockMs: 60 * MIN,
            killedReason: 'wall clock',
            logs: { stdout: null, stderr: null },
          },
        ],
        events: [
          { at: iso(T0 - 2 * MIN), level: 'error', msg: 'bad', repo: null, issue: null },
          { at: iso(T0), level: 'info', msg: 'started task worker', repo: R, issue: 12 },
        ],
      },
    },
    github: {
      source: 'cambium',
      fetchedAt: iso(T0 - 3000),
      fallback: null,
      repos: [{ slug: R, ok: true, fetchedAt: iso(T0) }],
      columns: {
        intake: [viewItem(R, 40, ['q:intake'])],
        waiting: [
          viewItem(R, 41, ['q:intake', 'wait:deferred'], {
            wait: { kind: 'deferred', reason: 'later', until: iso(T0 + 7_200_000), blockers: [] },
          }),
        ],
        task: [
          viewItem(R, 2, ['q:task'], { cost: { usd: 3.5, triage: 0.5, task: 3, rescue: 0, flagged: false } }),
          viewItem(R, 5, ['q:task']),
        ],
        running: [viewItem(R, 12, ['running', 'q:task']), viewItem(R, 13, ['running', 'q:intake'])],
        human: [
          viewItem(R, 3, ['q:human', 'why:budget'], { why: 'budget' }),
          viewItem(R, 4, ['q:human', 'ask:decide'], {
            why: 'decide',
            decideCommand: `claude "/oakgreen:decide ${R}#4"`,
          }),
        ],
        promote: [viewItem(R, 7, ['q:promote'])],
      },
      stranded: [
        viewItem(R, 8, [], {
          kind: 'stranded',
          pr: { number: 30, url: `https://github.com/${R}/pull/30`, branch: 'agent/8', closedAt: iso(T0 - 7_200_000) },
        }),
      ],
      flagged: [viewItem(R, 9, ['q:task'], { cost: { usd: 14, task: 14, flagged: true } })],
      prs: [
        {
          repo: R,
          number: 20,
          title: 'feat: a',
          closes: [12],
          draft: false,
          checks: 'SUCCESS',
          tally: { passed: 3, failed: 0, pending: 0 },
          autoMerge: true,
          inMergeQueue: true,
          queue: { position: 2 },
          mergeState: 'CLEAN',
        },
        {
          repo: R,
          number: 22,
          title: 'fix: b',
          closes: [2],
          draft: false,
          checks: 'FAILURE',
          tally: { passed: 1, failed: 1, pending: 1 },
          autoMerge: false,
          inMergeQueue: false,
          mergeState: 'DIRTY',
        },
        {
          repo: R,
          number: 23,
          title: 'chore: c',
          closes: [],
          draft: true,
          checks: null,
          tally: null,
          autoMerge: false,
          inMergeQueue: false,
          mergeState: 'BEHIND',
        },
      ],
    },
    traces: {
      status: 'ok',
      total: 3,
      errored: 1,
      byIssue: {},
      progress: {},
      recent: {
        sinceMs: 86_400_000,
        runs: 7,
        errored: 1,
        costUsd: 4.25,
        byNode: [
          { node: 'worker-running', n: 2 },
          { node: 'to-human', n: 1 },
          { node: null, n: 1 },
          { node: 'a', n: 1 },
          { node: 'b', n: 1 },
          { node: 'c', n: 1 },
        ],
      },
      flow: null,
    },
    intake: {
      status: 'ok',
      message: null,
      running: true,
      data: {
        pid: 555,
        startedAt: iso(T0 - 5 * 3_600_000),
        stoppedAt: null,
        repos: [R],
        notify: { channels: ['discord', 'zulip'], last: { ok: false, error: 'nope' } },
        sources: [
          {
            project: R,
            name: 'discord',
            configured: true,
            state: 'ok',
            target: '#bugs',
            intervalMs: 5 * MIN,
            nextAt: iso(T0 + 3 * MIN),
            last: { at: iso(T0 - 2 * MIN), ms: 1200, ok: true, created: 1, commented: 2, skipped: 3, error: null },
          },
          {
            project: R,
            name: 'asc',
            configured: true,
            state: 'overdue',
            target: null,
            intervalMs: 10 * MIN,
            nextAt: iso(T0 - 20 * MIN),
            last: {
              at: iso(T0 - 30 * MIN),
              ms: null,
              ok: false,
              created: null,
              commented: null,
              skipped: null,
              error: 'HTTP 401',
            },
          },
          { project: R, name: 'play', configured: false, state: 'stopped', needs: 'not configured; set PLAY_KEY' },
        ],
      },
      activity: {
        bySource: {
          discord: { day: { created: 2, commented: 1, failed: 1 }, week: { created: 4, commented: 1, failed: 1 } },
        },
        recent: [
          {
            at: T0 - 20 * MIN,
            source: 'discord',
            action: 'create',
            failed: false,
            repo: null,
            issue: 40,
            traceId: 'b'.repeat(32),
            externalId: 'disc-1',
          },
          {
            at: T0 - 30 * MIN,
            source: 'asc',
            action: 'comment',
            failed: true,
            repo: R,
            issue: null,
            traceId: 'c'.repeat(32),
            externalId: null,
          },
        ],
      },
    },
    cost: {
      flagUsd: 10,
      days: [
        { day: '2026-11-15', triage: 1, task: 4, rescue: 0, total: 5 },
        { day: '2026-11-16', triage: 0, task: 15.25, rescue: 2, total: 17.25 },
      ],
    },
  }
}
