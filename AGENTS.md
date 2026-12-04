# pgwt

One native Postgres server per git worktree. TypeScript on Bun, shipped as `bun build --compile` binaries (not an npm
package). `README.md` is for people; `skills/pgwt/SKILL.md` teaches agents to use pgwt in other repos; `src/README.md` explains how
the code fits together and why.

## Checks

Run `bun run check` (lint, typecheck and tests) before committing; `bun install` installs git hooks with hk (`hk.pkl`)
that lint staged files and run `bun run check:changed` before a push. Typechecks need the Bun in `.bun-version`. Tests
start real Postgres servers from binaries cached in `.cache/pgwt` (`tools/test-binaries.ts` downloads them first).
What the lint rules mean here:

- Comments are only TSDoc on exported API and single-line `// WARNING:` footguns; rationale goes in `src/README.md`.
- No explicit return types: pin a contract with `satisfies` or a typed variable.
- Parse outside data with zod at the boundary (no `typeof` checks, `unknown` parameters except an error named `cause`,
  or type assertions without a `SAFETY:` comment).
- Data shapes are `type` aliases, so `--json` can print them.
- Tests use real implementations (real Postgres, real git, a local HTTP server for downloads), wait on signals instead
  of sleeping, and never raise timeouts or add retries. A test that times out on a loaded machine (load average far
  above the core count) is the machine: rerun with `TEST_WORKERS=2`.
- Tests never touch the real home folder: `bun run test` gives them a temporary `HOME`, and plain `bun test` refuses
  to start without one. Each test file makes its own data folder with `createSandbox()` (`src/cli.test-utils.ts`).

An exception is a rule's own option, `// oxlint-disable-next-line <rule> -- <reason>` on the one line, or a path
override in `.oxlintrc.json` when a rule can't model the layout; never a rule turned off everywhere without a reason
next to it.

## Releases

`git tag vX.Y.Z && git push origin vX.Y.Z` runs `.github/workflows/release.yml`: it builds the four binaries, smoke
tests them, and attaches them with `SHA256SUMS` to a GitHub release whose notes are the version's section of
`CHANGELOG.md`. Before tagging, bump `version` in `package.json` and `src/version.ts` together (a test checks they
match) and give the version's `CHANGELOG.md` heading its date; `tools/release-notes.sh X.Y.Z` prints the notes and fails
while the heading still says `unreleased`. Commits follow Conventional Commits.
