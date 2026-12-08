// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headersFrom, includeHead, runApi, runGraphql } from '../src/cli/api.mjs'
import { PublishError } from '../src/errors.mjs'
import { graphqlMergeField, mutationRootFields, restMergeTarget } from '../src/raw-merge.mjs'

/** @type {[string, string, boolean][]} */
const rest = [
  ['PUT', '/repos/o/r/pulls/30/merge', true],
  ['put', '/repos/o/r/pulls/30/merge', true],
  ['POST', '/repos/o/r/pulls/30/merge', true],
  ['PUT', 'https://api.github.com/repos/o/r/pulls/30/merge', true],
  ['PUT', 'https://api.github.com//repos/o/r/pulls/30/merge/?x=1', true],
  ['PUT', '/repos/o/r/pulls/30/merge#frag', true],
  ['PUT', 'repos/o/r/pulls/30/merge', true],
  ['PUT', '/repos/o/r/pulls/30/%6Derge', true],
  ['PUT', '/repos/o/r/pulls/$N/merge', true],
  // Reading merge state is not merging.
  ['GET', '/repos/o/r/pulls/30/merge', false],
  ['GET', 'https://api.github.com/repos/o/r/pulls/30/merge', false],
  // update-branch lands nothing on the base.
  ['PUT', '/repos/o/r/pulls/30/update-branch', false],
  ['PATCH', '/repos/o/r/pulls/30', false],
  ['POST', '/repos/o/r/merges', false],
  ['PUT', '/repos/o/r/pulls/30/merge/extra', false],
]
for (const [method, path, want] of rest) {
  test(`rest ${method} ${path} → ${want ? 'merge' : 'passes'}`, () =>
    assert.equal(restMergeTarget({ method, path }) !== null, want))
}

/** @type {[string, string | null][]} */
const gql = [
  ['mutation{mergePullRequest(input:{pullRequestId:"PR_1"}){clientMutationId}}', 'mergePullRequest'],
  [
    'mutation M { enablePullRequestAutoMerge(input:{pullRequestId:"PR_1"}) { clientMutationId } }',
    'enablePullRequestAutoMerge',
  ],
  ['mutation { enqueuePullRequest(input:{pullRequestId:"PR_1"}) { clientMutationId } }', 'enqueuePullRequest'],
  // An alias does not hide the field.
  ['mutation { ok: mergePullRequest(input:{pullRequestId:"PR_1"}) { clientMutationId } }', 'mergePullRequest'],
  // Second root field, after a harmless one.
  [
    'mutation { addComment(input:{subjectId:"x",body:"hi"}){clientMutationId} m: mergePullRequest(input:{pullRequestId:"PR_1"}){clientMutationId} }',
    'mergePullRequest',
  ],
  // A second operation in the document.
  [
    'query Q { viewer { login } } mutation { mergePullRequest(input:{pullRequestId:"PR_1"}){clientMutationId} }',
    'mergePullRequest',
  ],
  // Queries pass, even when they name the field.
  ['query { repository(owner:"o",name:"r") { pullRequest(number:1) { mergePullRequest: title } } }', null],
  ['{ viewer { login } }', null],
  // A string, a comment, or an alias NAMED like the field is not the field.
  ['mutation { addComment(input:{subjectId:"x",body:"mergePullRequest please"}){clientMutationId} }', null],
  ['mutation { addComment(input:{subjectId:"x",body:"""enqueuePullRequest"""}){clientMutationId} }', null],
  ['# mergePullRequest\nmutation { addComment(input:{subjectId:"x",body:"y"}){clientMutationId} }', null],
  ['mutation { mergePullRequest: addComment(input:{subjectId:"x",body:"y"}){clientMutationId} }', null],
  // Nested, not a root field.
  ['mutation { addComment(input:{subjectId:"x",body:"y"}){ commentEdge { node { mergePullRequest } } } }', null],
]
for (const [query, want] of gql) {
  test(`graphql ${query.slice(0, 60)} → ${want ?? 'passes'}`, () => assert.equal(graphqlMergeField(query), want))
}

test('mutationRootFields resolves aliases and skips arguments', () => {
  assert.deepEqual(mutationRootFields('mutation { a: b(x: { c: "d" }) { e } f { g } }'), ['b', 'f'])
})

/** Runs `fn` and returns the PublishError it throws; fails on anything else. */
async function refusal(fn) {
  try {
    await fn()
  } catch (err) {
    assert.ok(err instanceof PublishError, `expected a PublishError, got ${err}`)
    return err.message
  }
  assert.fail('expected a refusal')
}

test('graft api refuses a raw REST merge before any client, naming the verb', async () => {
  const msg = await refusal(() => runApi(['PUT', 'https://api.github.com/repos/o/r/pulls/30/merge', '--body', '{}']))
  assert.match(msg, /this call merges o\/r#30 through the REST API/)
  assert.match(msg, /graft pr merge 30/)
})

test('graft graphql refuses a merge mutation before any client', async () => {
  const msg = await refusal(() =>
    runGraphql(['mutation { m: enqueuePullRequest(input:{pullRequestId:"PR_1"}) { clientMutationId } }']),
  )
  assert.match(msg, /this call queues a PR for merge through GraphQL/)
  assert.match(msg, /graft pr merge <n>/)
  assert.match(
    await refusal(() => runGraphql(['mutation{mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}'])),
    /merges a PR through GraphQL/,
  )
})

for (const flags of [
  ['--raw', '--paginate'],
  ['--raw', '--out', 'f.zip'],
  ['--paginate', '--out', 'f.zip'],
  ['--raw', '--paginate', '--out', 'f.zip'],
]) {
  test(`graft api refuses ${flags.filter((f) => f.startsWith('--')).join(' + ')}`, async () => {
    const msg = await refusal(() => runApi(['GET', '/repos/o/r/issues', ...flags]))
    assert.match(msg, /cannot be combined/)
    assert.match(msg, /^usage: graft api/m)
  })
}

test('graft api --header: repeatable name:value pairs; a malformed one or Authorization is refused', async () => {
  assert.deepEqual(headersFrom(['GET', '/x', '--header', 'If-None-Match: "abc"', '--header', 'Accept:text/plain']), {
    'If-None-Match': '"abc"',
    Accept: 'text/plain',
  })
  assert.deepEqual(headersFrom(['GET', '/x']), {})
  assert.match(await refusal(async () => headersFrom(['--header', 'novalue'])), /name: value/)
  assert.match(await refusal(async () => headersFrom(['--header', 'Authorization: token x'])), /App token/)
})

test('graft api --include: the status line and the kept headers, then a blank line', () => {
  assert.equal(
    includeHead({ status: 304, headers: { etag: 'W/"a"', 'x-ratelimit-remaining': '10' } }),
    'HTTP 304\netag: W/"a"\nx-ratelimit-remaining: 10\n\n',
  )
  assert.equal(includeHead({ status: 200 }), 'HTTP 200\n\n')
})

for (const other of ['--paginate', '--out']) {
  test(`graft api refuses --include with ${other}`, async () => {
    const argv = ['GET', '/repos/o/r/issues', '--include', other, ...(other === '--out' ? ['f'] : [])]
    assert.match(await refusal(() => runApi(argv)), /--include shows one answer/)
  })
}

/** An HTTP failure as `request()` throws it. */
const httpError = (status) => Object.assign(new Error(`GET /graphql: ${status} (HTML page: ${status})`), { status })

/**
 * A client whose `method` answers each call with the next of `answers` (an Error is thrown), counting calls, and
 * the lines `console.log` printed while `fn` ran.
 */
async function withStub(method, answers, fn) {
  const calls = { n: 0 }
  const client = {
    [method]: async () => {
      const a = answers[Math.min(calls.n++, answers.length - 1)]
      if (a instanceof Error) throw a
      return a
    },
  }
  const stdout = []
  const stderr = []
  const log = console.log
  console.log = (line) => stdout.push(String(line))
  /** @type {any} */
  let outcome
  try {
    outcome = await fn({ client, sleep: async () => {}, report: (line) => stderr.push(line) }).then(
      (code) => ({ code }),
      (err) => ({ err }),
    )
  } finally {
    console.log = log
  }
  return { ...outcome, calls: calls.n, stdout, stderr }
}

test('graft graphql: a query that gets a 502 then a 200 exits 0 and prints the data; the retry line goes to stderr', async () => {
  const r = await withStub('graphql', [httpError(502), { viewer: { login: 'x' } }], (deps) =>
    runGraphql(['{ viewer { login } }', '--repo', 'o/r'], deps),
  )
  assert.equal(r.code, 0)
  assert.equal(r.calls, 2)
  assert.deepEqual(JSON.parse(r.stdout.join('\n')), { viewer: { login: 'x' } })
  assert.equal(r.stderr.length, 1)
  assert.match(r.stderr[0], /server error \(502\) on graphql: waiting 1s \(retry 1\/4\)/)
})

test('graft graphql: the default report writes the retry line to stderr, not stdout', async () => {
  const err = console.error
  const errs = []
  console.error = (line) => errs.push(String(line))
  try {
    const r = await withStub('graphql', [httpError(504), { ok: true }], ({ client, sleep }) =>
      runGraphql(['query { ok }', '--repo', 'o/r'], { client, sleep }),
    )
    assert.equal(r.code, 0)
    assert.deepEqual(JSON.parse(r.stdout.join('\n')), { ok: true })
    assert.match(errs.join('\n'), /server error \(504\) on graphql/)
    assert.doesNotMatch(r.stdout.join('\n'), /server error/)
  } finally {
    console.error = err
  }
})

for (const query of [
  'mutation { addComment(input:{subjectId:"x",body:"y"}){clientMutationId} }',
  '  # a comment\n  mutation M { addComment(input:{subjectId:"x",body:"y"}){clientMutationId} }',
  'query Q { viewer { login } } mutation { addComment(input:{subjectId:"x",body:"y"}){clientMutationId} }',
]) {
  test(`graft graphql: a mutation that gets a 502 is not retried (${query.slice(0, 30)})`, async () => {
    const r = await withStub('graphql', [httpError(502), { ok: true }], (deps) =>
      runGraphql([query, '--repo', 'o/r'], deps),
    )
    assert.equal(r.calls, 1)
    assert.equal(r.err?.status, 502)
    assert.deepEqual(r.stderr, [])
  })
}

test('graft graphql: a query whose comment or string says mutation is still retried', async () => {
  const r = await withStub('graphql', [httpError(503), { ok: true }], (deps) =>
    runGraphql(['# mutation\nquery { search(query:"mutation") { issueCount } }', '--repo', 'o/r'], deps),
  )
  assert.equal(r.code, 0)
  assert.equal(r.calls, 2)
})

for (const status of [401, 404]) {
  test(`graft graphql: a query that gets a ${status} is not retried`, async () => {
    const r = await withStub('graphql', [httpError(status), { ok: true }], (deps) =>
      runGraphql(['{ viewer { login } }', '--repo', 'o/r'], deps),
    )
    assert.equal(r.calls, 1)
    assert.equal(r.err?.status, status)
    assert.deepEqual(r.stderr, [])
  })
}

test('graft api: a GET that gets a 502 then a 200 exits 0 and prints the body', async () => {
  const r = await withStub('raw', [httpError(502), { status: 200, text: '{"a":1}', json: { a: 1 } }], (deps) =>
    runApi(['GET', '/repos/o/r/pulls/1'], deps),
  )
  assert.equal(r.code, 0)
  assert.equal(r.calls, 2)
  assert.deepEqual(JSON.parse(r.stdout.join('\n')), { a: 1 })
  assert.match(r.stderr[0], /server error \(502\) on GET \/repos\/o\/r\/pulls\/1/)
})

for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
  test(`graft api: a ${method} that gets a 502 is not retried`, async () => {
    const r = await withStub('raw', [httpError(502), { status: 200, text: '{}', json: {} }], (deps) =>
      runApi([method, '/repos/o/r/issues/1/comments', '--body', '{}'], deps),
    )
    assert.equal(r.calls, 1)
    assert.equal(r.err?.status, 502)
  })
}

test('graft api: a GET that gets a 404 is not retried', async () => {
  const r = await withStub('raw', [httpError(404), { status: 200, text: '{}', json: {} }], (deps) =>
    runApi(['GET', '/repos/o/r/pulls/1'], deps),
  )
  assert.equal(r.calls, 1)
  assert.equal(r.err?.status, 404)
})
