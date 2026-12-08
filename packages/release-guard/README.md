# release-guard

Refuses history in which a published package's shipped files changed while no commit would release them.

nx releases a package only when a commit since its last tag (`<project>@<version>`) that touches it is `feat`, `fix` or `perf`, or is marked breaking. A `refactor:` or `chore:` commit that changes shipped code leaves npm serving the old tarball under the same version. Dependents released from the new source pin that version and break on install. This happened to `oakgreen update` 0.0.117: cambium gained `./layout` under `refactor(...)` commits and was never released.

## What counts as shipped

- Every path under the package's `files`.
- `package.json` fields an install reads: `exports`, `bin`, `files`, `type`, `main`, `engines`, and the dependency maps.

README, LICENSE and CHANGELOG don't count, so `docs:` commits stay free. Tests and dev-only manifest fields such as `scripts` and `devDependencies` don't count either.

## Where it runs

| Where                                                   | How                                                                                                                                                        |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI on every PR, and the release job before `nx release` | `test/repo.test.mjs`. It implicitly depends on every released package, so `nx affected` runs it whenever one of them changes, and it is never cached.      |
| `pnpm verify` and the pre-commit hook                   | The same test, on the history up to `HEAD`.                                                                                                                |
| By hand, or as a git pre-push hook                      | `node packages/release-guard/bin/release-guard.mjs [--head <rev>]`, or `… pre-push`, which reads git's pre-push stdin and checks each commit being pushed. |

A refusal names the package, the release tag it is compared against, the changed files and the commits. The fix is to give the commit that changes the shipped files a releasing type.

## Tests

```sh
npm test
```

They build throwaway git monorepos covering the cambium `./layout` case, docs, tests and dev-only fields, commits across packages, new tags, and the CLI as a pre-push hook. One test also checks this repository.
