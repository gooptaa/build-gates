# Roadmap

## Current checkpoint

Build Gates is in the foundation phase of the [workspace architecture](architecture.md). The
original seed is retained locally and the public design seed preserves its
technical requirements and proposals. `build-gates` is the GitHub repository
name and remains a working npm name. The public npm registry returned HTTP 404
on December 3, 2026. Package ownership and trademark suitability are open.

The repository is licensed under [Apache License 2.0](../LICENSE). The npm
workspace has a lockfile, a pinned Node version in `.nvmrc`, and CI running the
packed-consumer checks.

## RFC-001 outcome

The declaration-only package entry passed the proof of concept for TypeScript,
Webpack, esbuild, strict Rollup, and Jest. The Vite dev server and a Rollup watch
rebuild were also exercised. Stock Rollup's warning-only behavior produced a
residual import, so a later Rollup adapter must document and verify the strict
host profile before claiming support. See the [compatibility record](compatibility.md)
and [ADR 0001](adr/0001-compile-time-entry-point.md).

## RFC-002 outcome

[ADR 0002](adr/0002-config-and-target-resolution.md) defines the config and
target contract. `packages/core` implements discovery, validation, target
precedence, diagnostics `BG001`–`BG006`, and the cache key, with unit tests.
`build-gates/config` exports `defineConfig`. The fixture's bundler and Jest
cases now resolve a discovered consumer config through the core, including
unknown, miscased, duplicate-config, and missing-config controls.

## Compiler MVP outcome

[ADR 0003](adr/0003-compiler-transform.md) defines the compiler. `transform` in
`packages/core` resolves the imported `env` binding through lexical scope,
replaces valid calls with Boolean literals, removes the import, and reports
`BG101`–`BG104` for every unsupported use. It emits a source map and checks the
output for a residual import (`BG201`). JS, JSX, TS, and TSX parse. The
fixture's text rewrite is gone: every host now runs the compiler, and a config
without `E3` fails each host with `BG102`.

## Webpack adapter outcome

[ADR 0004](adr/0004-webpack-adapter.md) defines `build-gates/webpack`.
`BuildGatesPlugin` resolves the config and target, registers its own
pre-loader, keys the filesystem cache by target and config, reloads the config
in watch mode, and refuses to emit a build with a Build Gates error. The core
ships inside `build-gates`. [examples/webpack](../examples/webpack/README.md)
is the runnable example, and `npm run test:webpack` proves it through the
webpack CLI with a packed install. Webpack 5.113.0 is the supported version.

## Rollup and Vite adapter outcome

[ADR 0005](adr/0005-rollup-vite-adapter.md) defines `build-gates/rollup` and
`build-gates/vite`, built from one plugin. The plugin resolves on every build,
rejects a compile-time import that reaches module resolution, and recompiles
modules that Rollup's cache option would reuse across targets or configs. The
Rollup profile requires `onwarn: failOnUnresolvedImport`. The Vite dev server
reloads the config. [examples/rollup](../examples/rollup/README.md) and
[examples/vite](../examples/vite/README.md) are runnable, and
`npm run test:rollup` and `npm run test:vite` prove them with packed installs.

## esbuild adapter outcome

[ADR 0006](adr/0006-esbuild-adapter.md) defines `build-gates/esbuild`. The
plugin resolves in `onStart` on every build and rebuild, loads only files that
use Build Gates, requires `bundle: true`, and fails with `BG301` when another
plugin loads a Build Gates file first or a file is excluded.
[examples/esbuild](../examples/esbuild/README.md) is runnable, and
`npm run test:esbuild` proves it with a packed install.

## Browser integration tests outcome

`npm run test:browser` runs the browser checks in headless Chromium with
Playwright 1.65.2, in a separate CI job with a cached browser download. The
packed-consumer checks in Node remain the primary gates and still run in
`npm test`, so `npm test` needs no browser.

- Webpack, Rollup, esbuild, and Vite each build the Vite example's page for
  E2 and E3, and the page renders the expected result without errors.
- The Vite dev server reloads the page on a config edit, shows `BG102` and
  `BG003` in its error overlay, recovers when the config is restored, and
  updates the page on a source edit.
- esbuild `serve` with its documented live reload reloads on source edits,
  stops serving the bundle after a broken config without reloading the page,
  and reloads when the config is fixed.
- For each bundler and the Vite dev server, an error thrown on the same line as
  a replaced call is traced from Chromium's stack, through the source map
  Chromium reports, to its original line and column.

## Contract checks and source languages outcome

`npm run test:contract` runs 16 build profiles (Webpack, Rollup, esbuild, and
a Vite SSR build, each with JavaScript, JSX, TypeScript, and TSX entries)
through the same cases: E2 and E3 builds, the adapter removed, missing and
unknown targets, a compiler diagnostic, and a column-sensitive source map. The
host checks keep their CLI, watch, cache, and dev server checks, and
`vite build --watch` is verified. The RFC-001 bundler cases now use the packed
adapters. The new profiles found two bugs, both fixed: removing a module's only
import made it a script (sloppy mode in Webpack), and diagnostics after
`@rollup/plugin-typescript`'s load hook pointed into TypeScript's output. See
the [compatibility record](compatibility.md#contract-checks).

## Test runners outcome

Tests that import Build Gates code now run against code compiled for the
target. `npm run test:vitest` proves `vitest run` and watch mode through the
Vite plugin, including target and config isolation in Vitest's module cache.
`npm run test:jest` proves `build-gates/jest` (TEST-001) before `babel-jest`
and `@swc/jest`, in CommonJS and ESM modes, with a shared cache, omission and
target failures that leave unrelated tests running, and original columns in
stack traces. The RFC-001 Jest cases use the packed transformer. See the
[compatibility record](compatibility.md#vitest) and [ADR 0007](adr/0007-jest-transformer.md).

## CLI outcome

DX-001: the `build-gates` command ships as the package's `bin`. `validate`
compiles every module that uses Build Gates for one target or all of them,
`test -- <command>` runs a command once per target and reports each result,
and `doctor` reports setup problems. `test` passes its target to hosts so
that it outranks a target pinned in adapter options. `npm run test:cli` proves
each command with the installed bin and Vitest. See
[ADR 0008](adr/0008-cli.md) and the [compatibility record](compatibility.md#cli).

## Build report outcome

DX-002: the production adapters take an opt-in `manifest` option that writes
the target, environments, config digest, compiler version, and an optional
source revision into the output of a successful build. `build-gates report`
prints the same bytes, and `report --verify` checks a manifest against the
config and target. The contract profiles prove it for every host and source
language. See [ADR 0009](adr/0009-build-manifest.md) and the
[compatibility record](compatibility.md#build-manifest).

## Supported versions outcome

`engines` is `^22.18.0 || ^24.11.0`, the floors of Babel 8, and the peer ranges start at the oldest
host versions the checks pass with: Webpack 5.101.0, Rollup 4.0.0, Vite
8.0.0, esbuild 0.28.0, Jest 30.2.0, and Vitest 5.1.2. The CI matrix runs
`npm test` on Node 22.18.0, 22.23.5, 24.11.0, and 24.23.0, with
`--engine-strict` consumer installs, and the oldest hosts
on the oldest and newest Node. The floors come from the evidence: webpack-cli
7 needs Webpack 5.101, babel-jest needs Jest 30.2 for Babel 8, and npm 10.9
cannot install Vitest before 5.1.2. See
[ADR 0010](adr/0010-supported-versions.md).

## User documentation outcome

The README leads with a quick start that builds two targets and shows the
build failing without a target and without the plugin, with output from a
real build. The [guide](guide) covers setup for each host and the CLI, the
`env()` rules, optimizer and side-effect semantics, and every error code.
`npm run test:optimizer` records what each bundler removes once Build Gates
has run, which the semantics page reports, and fails if that behavior changes
or a module's top-level side effect is lost.

## Release outcome

`build-gates` is the one published package, unscoped; the `@build-gates`
scope is held. Versions go `0.1.0-alpha.N` (dist-tag `alpha`), then
`0.1.0-beta.N` (`beta`), then `0.1.0` (`latest`). `scripts/pack-package.mjs`
packs a reproducible tarball and checks its file list, every consumer check
can install a tarball or a published version through `BUILD_GATES_PACKAGE`,
and `.github/workflows/release.yml` tests the tarball on the full matrix,
stages it with npm trusted publishing and provenance for a maintainer to
approve with 2FA, and tests it again from the registry. See [ADR 0011](adr/0011-release-and-distribution.md) and
[releasing](releasing.md).

`0.1.0-alpha.0` is published, byte for byte the tarball the matrix tested,
and the release workflow's verify job passed against the registry copy.
`0.1.0-alpha.1` is the first version released end to end by the workflow:
staged by the stage-only trusted publisher with provenance, approved with
2FA, and verified from the registry. `npm audit signatures` verifies its
registry signature and provenance attestation. Next: the beta.

Since alpha.1, `env()` takes several names (issue #18) and
`build-gates/eslint` adds an optional ESLint plugin (issue #20); both are
unreleased. An external review of alpha.1 for multi-target deployments led to
the source-map and monorepo guidance in the [setup](guide/setup.md) and
[semantics](guide/semantics.md) guides, and to candidates for after the beta:
a check of the published output for leftover compile-time imports (#23),
named environment groups (#24), and pnpm and Module Federation consumer
checks (#25). The first is now `build-gates scan`, also unreleased. The
pnpm, Webpack Module Federation, and Nx checks now run in CI; Rspack Module
Federation and Turborepo remain (#40).

## After the beta

Rspack ([seed section 11.5](design-seed.md#115-rspack): first test whether the
Webpack plugin and loader work as they are), framework plugins, Firefox and
WebKit, and the optional features in seed phase 7.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
