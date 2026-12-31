# Contributing

Ask questions and report bugs in
[issues](https://github.com/gooptaa/build-gates/issues/new/choose), and report
vulnerabilities [privately](SECURITY.md). Everyone follows the
[code of conduct](CODE_OF_CONDUCT.md).

Use the [roadmap](docs/roadmap.md) to pick a work package. Design feedback and
reproducible fixture plans can be proposed in a GitHub issue. Include the ADR
affected, the expected behavior, and how to verify it.

For a pull request, include the commands run, tool versions, expected failure
cases, and any unverified behavior. Preserve the original fixture and show
both the build with the adapter and the same build with the adapter omitted.
Use fresh output directories so a failed build cannot be mistaken for a
successful earlier artifact.

## Milestone pull requests

1. Fetch `origin` and branch from `origin/main` for each milestone. After
   verifying the change, push the topic branch and open a PR against `main`.
2. Once the PR is ready, check whether automatic Codex review has already
   started. Otherwise post `@codex review` as a PR comment. Confirm Codex
   reacts or posts a review. If there is no response, report that the review
   request is unverified and check the repository connection and code review
   settings.
3. Address review findings on the topic branch. If changes warrant another
   pass, check for a review of the latest revision before requesting one.
   Report the PR link, CI result, and review status. The maintainer merges
   through GitHub under the repository rules.

Manual review requests can be sent with
`gh pr comment <PR-number> --body '@codex review'`. Codex review requires
the repository to be connected with code review enabled. See the
[GitHub review integration guide](https://learn.chatgpt.com/docs/third-party/github).

## Local checks

Use the Node version in `.nvmrc`. Run `npm ci` followed by `npm test` from
the repository root. `npm test` copies the core into `build-gates` (`npm run build`), then
runs the core unit tests (`npm run test:core`), the shared consumer fixture
(`npm run test:consumer`), and the Webpack, Rspack, Rollup, Vite, and esbuild
example checks (`npm run test:webpack`, `npm run test:rspack`,
`npm run test:rollup`, `npm run test:vite`, `npm run test:esbuild`), the contract checks (`npm run test:contract`),
which run every build profile through the same cases, and the test runner
checks (`npm run test:vitest`, `npm run test:jest`), the CLI check
(`npm run test:cli`), the TypeScript 7, Rollup 5, and previous
majors checks (`npm run test:typescript7`, `npm run test:rollup5`,
`npm run test:previous`),
the ESLint plugin check (`npm run test:eslint`), the pnpm, Module Federation,
Nx, and Turborepo checks (`npm run test:pnpm`, `npm run test:federation`,
`npm run test:nx`, `npm run test:turborepo`), the groups example check
(`npm run test:groups`), and the optimizer check (`npm run test:optimizer`),
whose results the [guide](docs/guide/semantics.md#what-the-supported-bundlers-do)
reports: update both together. The removal table in that guide is generated
from `fixtures/consumer/optimizer/removal.json`: when a bundler change makes
the check fail, review the difference, then run
`npm run test:optimizer -- --update` with the host set that changed
(`BUILD_GATES_HOSTS=oldest` for the oldest, after installing it).
`npm run test:mutation` isn't part of `npm test`. It [changes the core's code one
place at a time](scripts/mutation/run.mjs) and fails when more of those changes than
before go unnoticed by the core's tests. It runs
[weekly](.github/workflows/mutation.yml) and takes several minutes. Run it for the
file you changed, such as `npm run test:mutation -- outputs.js`, when you change what
the core decides.

`npm run test:release` runs the release workflow's packing and version
checks, and syntax-checks every workflow's shell scripts, which otherwise
run only when a version tag is pushed.
`BUILD_GATES_PACKAGE` makes every consumer check install a given tarball or
published version instead of packing the workspace; see
[releasing](docs/releasing.md). A new supported build profile belongs in the
contract table. The browser checks run separately: install Chromium
once with `npx playwright install --only-shell chromium`, then run
`npm run test:browser`. The fixtures pack `build-gates`, install it
in isolated consumers, and exercise real build and test tools.
It also binds a Vite dev server to an ephemeral loopback port for one check.

The checks run against the newest supported hosts by default. To run them
against the oldest, as CI does, install that set into the workspace without
changing the lockfile, then select it:
`node scripts/install-hosts.mjs oldest && BUILD_GATES_HOSTS=oldest npm test`.
`npm ci` restores the newest set. CI runs the suite on Node 22.18.0, 22.23.5,
24.11.0, 24.23.0, 26.13.0, and 26.15.1 ([ADR 0010](docs/adr/0010-supported-versions.md)).

## Keeping up with host releases

The newest host versions every check runs against are the root
`package.json` `devDependencies`, pinned exactly, and the checks read the
other tools they install (TypeScript, Babel, SWC, typescript-eslint) from
there too. [Dependabot](.github/dependabot.yml) proposes newer releases
weekly, one PR per host or tool family, and GitHub Actions in one PR.

- **`test` jobs pass:** Build Gates works with the release. The
  [Dependabot docs workflow](.github/workflows/dependabot-docs.yml) updates
  the tested versions in
  [docs/compatibility.md](docs/compatibility.md#supported-versions) and the
  pins in `examples/*/package.json` on the Dependabot branch, then runs CI on
  that commit, so the `docs` job passes too. After that commit, Dependabot no
  longer rebases the branch; use **Update branch** instead. Run
  `npm run test:docs -- --fix` to make the same update by hand.
- **`test` jobs fail:** an incompatibility. Open an issue linked from the PR,
  then fix the adapter, or keep the pin and record the limit in the
  compatibility record and the peer range. The undocumented host behavior in
  [ADR 0015](docs/adr/0015-host-behavior.md) is the first place to look.
- **A new major** is outside the peer range in `packages/build-gates`.
  Supporting it is a decision: widen the peer range, the docs, and
  [ADR 0010](docs/adr/0010-supported-versions.md), and consider adding the
  previous major's newest release to the tested set. Dependabot may also
  rewrite that peer range to the new major alone: keep the old major in it.

The oldest set, `fixtures/consumer/hosts.json`, changes only when a floor
does, which is a breaking change. TypeScript 7 is pinned in
`fixtures/consumer/typescript7/package.json`, which Dependabot also updates,
until the workspace can move to it (#38). Rollup 5 is pinned the same way in
`fixtures/consumer/rollup5/package.json`: it requires Node 22.22.0, so the
workspace stays on Rollup 4 while Build Gates supports older Node 22
releases, and Dependabot does not propose Rollup 5 for the workspace. The
newest Vite 7 and Jest 29, and the Babel 7 that Jest 29 needs, are pinned in
`fixtures/consumer/previous/package.json`, and the earlier esbuild lines in
`fixtures/consumer/hosts.json`. Rsbuild, Rslib, Rolldown, tsdown and tsup are
pinned in `fixtures/consumer/tools/package.json`, Next.js in
`fixtures/consumer/next/package.json`, and Vue and Svelte in
`fixtures/consumer/components/package.json`.

The checks install nothing published less than a day earlier
(`minimumReleaseAgeDays` in `fixtures/consumer/hosts.mjs`). If you pin a
release by hand sooner than that, installs fail with `ETARGET`.

## Dependencies with known vulnerabilities

`npm run test:audit` fails on any `npm audit` advisory, of any severity, in
the workspace lockfile (dev dependencies included) and in `build-gates` as a
consumer installs it, and checks registry signatures. CI runs it on every
pull request, on `main`, weekly, and in the release workflow against the
tarball to be published, so a release cannot stage with a known
vulnerability. It needs the network, so it is not part of `npm test`.

When it fails, in order of preference:

1. Update the dependency, or the lockfile (`npm audit fix`).
2. If the package that depends on it cannot reach a fixed version, force one
   with `overrides` in the root `package.json`, and run the whole suite. The
   current overrides lift Jest 30's `glob` and `minimatch` to fixed
   majors; remove them once Jest allows those versions.
3. If no fixed version exists, accept the advisory in
   `scripts/audit-allowlist.json` as `{ "advisory": "GHSA-…", "reason": "…" }`,
   explaining why it does not affect Build Gates or its users. An entry that
   no longer matches an advisory fails the check, so remove it once fixed.

Overrides apply only to this workspace. A vulnerability in the published
package's own dependencies needs a new release.

Contributions are licensed under [Apache License 2.0](LICENSE).
