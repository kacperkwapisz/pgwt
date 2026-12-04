# Contributing to pgwt

Bug reports, fixes and ideas are welcome. For anything bigger than a small fix, open an issue first so we can agree
on the approach before you write the code. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).
Report security problems privately, as [`SECURITY.md`](SECURITY.md) describes, not in an issue.

## Setup

pgwt is TypeScript on [Bun](https://bun.sh). Use the Bun version in `.bun-version` (1.4.5 at the time of writing);
the typecheck needs that one, and CI installs it from the same file.

```sh
git clone https://github.com/kacperkwapisz/pgwt && cd pgwt
bun install          # also installs the git hooks (hk, see hk.pkl)
bun run pgwt up      # run the CLI from source
```

macOS and glibc Linux, on arm64 or x64, are the platforms pgwt supports, so they're the ones you can develop on.

## Checks

```sh
bun run check        # lint, typecheck and every test, the same command CI runs
```

The pre-commit hook lints the staged files, and the pre-push hook runs the checks your unpushed commits can affect.
Never skip them with `--no-verify`; if a hook is wrong, fix the hook. [`AGENTS.md`](AGENTS.md) lists what the lint
rules ask for: comments only as TSDoc on exported API, no explicit return types, zod at the boundary for outside data.
[`src/README.md`](src/README.md) explains how the code fits together and why.

## Tests

- Most tests are integration tests: they start real Postgres servers, run real `git` and serve downloads from a
  local HTTP server. There are no mocks.
- Before the tests run, `bun run test` calls `tools/test-binaries.ts`, which downloads Postgres 17 and 18 into
  `.cache/pgwt` in the repo, checked against their pinned SHA-256. The first run fetches 14–71 MB per version; later
  runs reuse the cache. `PGWT_TEST_VERSIONS=17` limits it to one version.
- Tests never touch your home folder. `bun run test` runs them with a temporary `HOME` (`tools/temp-home.ts`), and a
  plain `bun test` refuses to start without one. Run one file with `bun run test src/doctor.test.ts`.
- Each test file gets its own data folder from `createSandbox()` in `src/cli.test-utils.ts` and stops its servers
  when it finishes.
- Tests wait on signals rather than sleeping, and never raise timeouts or add retries. If tests time out while the
  machine is busy (load average well above the core count), rerun with `TEST_WORKERS=2` before treating it as a bug.

## Commits and pull requests

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`,
  `chore:`, `ci:`, `perf:`, `refactor:`, `test:`.
- Keep a pull request to one change, with tests for new behavior. Run `bun run check` before you push.
- Add a line to the top section of [`CHANGELOG.md`](CHANGELOG.md) for anything a user would notice.
- When a command, flag, error code or config key changes, update `README.md`, and `skills/pgwt/SKILL.md` if agents use it.

## Releases

The maintainer cuts releases:

1. Bump `version` in `package.json` and `src/version.ts` together (a test checks they match).
2. Replace `unreleased` in that version's `CHANGELOG.md` heading with the date. `tools/release-notes.sh X.Y.Z` prints
   the notes the release will get.
3. Commit, then `git tag vX.Y.Z && git push origin main vX.Y.Z`.

The tag runs `.github/workflows/release.yml`. It runs the checks, builds the four binaries, smoke tests each on its
platform, and publishes them with `SHA256SUMS` and `install.sh` as a GitHub release whose notes are the version's
changelog section.
