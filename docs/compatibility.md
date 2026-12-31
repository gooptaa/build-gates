# Compatibility

What is supported, and the evidence for it. [Supported versions](#supported-versions) is
what most readers need. Each section after it says what one check proves, for contributors
and for anyone who wants to see the details.

Every consumer check installs the packed package in a temporary consumer outside the
workspace and runs real host commands. Run `npm ci` and `npm test` from the repository root.

## Supported versions

The CI `test` matrix runs `npm test`, every check below except the browser
checks, on each supported Node line's oldest and newest release with the
newest hosts, and with the oldest hosts on Node 22.18.0 and 26.15.1
([ADR 0010](adr/0010-supported-versions.md)). Each job uses the npm that
ships with its Node, and installs every consumer with `--engine-strict`. Every
check passes on the whole matrix. The other sections do not repeat these
versions. [ADR 0015](adr/0015-host-behavior.md) lists the host behavior the
adapters rely on, and which of it the hosts do not document.

The newest versions are the root `package.json` `devDependencies`, and the
oldest are `fixtures/consumer/hosts.json`. The examples pin the newest
versions too. Every install a check makes skips versions published less
than a day before (npm's `--before`, pnpm's `minimumReleaseAge`, Yarn's `npmMinimalAgeGate`, Bun's `minimumReleaseAge`): the registry
can list a new version before it serves its tarball. The pinned versions are
older, since Dependabot waits three days. Dependabot proposes newer releases
([contributing](../CONTRIBUTING.md#keeping-up-with-host-releases)).
`npm run test:docs` fails when these tables, or an example's pins, differ from those files.

| | Supported | Tested |
| --- | --- | --- |
| Node | `^22.18.0 \|\| ^24.11.0 \|\| ^26.13.0` | 22.18.0 (npm 10.9.3), 22.23.5 (npm 10.9.9), 24.11.0 (npm 11.6.1), 24.23.0 (npm 11.21.3), 26.13.0 (npm 11.20.0), 26.15.1 (npm 11.21.3) |
| Operating system | Linux, macOS and Windows | CI: Ubuntu with every Node and host set, and Windows Server and macOS with Node 24.23.0 and the newest hosts. |
| Webpack | `^5.101.0`, with webpack-cli 7 or 8 | 5.101.0 with webpack-cli 7.0.0; 5.114.4 with webpack-cli 8.0.0 |
| Rspack | `^2.2.0`, through the Webpack plugin | 2.2.0 with @rspack/cli 2.2.0; 2.3.7 with @rspack/cli 2.3.7 |
| Rollup | `^4.0.0 \|\| ^5.0.0` | 4.0.0 with @rollup/plugin-node-resolve 16.0.0; 4.71.1 with 16.1.0; 5.2.1 with 16.1.0, on Node 22.22.0 and later |
| Vite | `^7.0.0 \|\| ^8.0.0` | 7.0.0, 7.3.8, 8.0.0, 8.4.6 |
| Vitest | `^5.1.2`, through the Vite plugin | 5.1.2 |
| esbuild | `^0.25.0 \|\| ^0.26.0 \|\| ^0.27.0 \|\| ^0.28.0` | 0.25.0, 0.25.12, 0.26.0, 0.27.7, 0.28.0, 0.28.2 |
| Jest | `^29.0.0 \|\| ^30.2.0` | 29.0.0, 29.7.0 with Babel 7.29.21; 30.2.0, 30.5.2 |
| ESLint | `^9.0.0 \|\| ^10.0.0` | 9.0.0, 10.17.0 |

The checks also use these tools, at one version each:

| Tool | Tested |
| --- | --- |
| TypeScript | 6.0.3 |
| TypeScript 7, in its own consumer check | 7.1.2 |
| tslib | 2.9.1 |
| `@babel/core` | 8.1.9 |
| `@babel/preset-env` | 8.1.5 |
| `@babel/preset-typescript` | 8.1.8 |
| `@swc/core` | 1.16.32 |
| `@swc/jest` | 0.2.39 |
| `ts-jest` | 29.4.16 |
| `ts-loader` | 9.6.2 |
| `@rollup/plugin-typescript` | 12.4.0 |
| `@typescript-eslint/parser` | 8.77.0 |
| Playwright | 1.66.1 |
| pnpm | 12.31.0 |
| Yarn (`@yarnpkg/cli-dist`) | 4.19.0 |
| Bun | 1.5.0 |
| Nx | 24.2.1 |
| Turborepo | 2.11.17 |
| `@module-federation/runtime-tools`, for Rspack Module Federation | 2.9.7 |
| Rsbuild | 2.3.10 |
| Rslib | 1.1.4 |
| Rolldown | 1.6.0 |
| tsdown | 0.23.13 |
| tsup | 9.0.0 |
| Next.js, with React | 16.5.3 |
| Vue, with `@vitejs/plugin-vue` | 3.5.48 |
| Svelte, with `@sveltejs/vite-plugin-svelte` | 5.63.0 |

The browser checks run on Node 24.23.0 with the newest hosts.

Findings from adding the matrix:

- **Babel 8**, the compiler's parser, declares `^22.18.0 || >=24.11.0`, so
  those are the Node 22 and 24 floors. Node 26 starts at its first LTS
  release, 26.13.0, as Node 24 does. The checks passed on Node 22.12.0 and 24.0.0
  with npm's warning-only engine check; they now install with
  `--engine-strict`, which would have failed there.

- **webpack-cli 7** requires Webpack 5.101.0 or later, so that is the
  Webpack floor. webpack-cli 8 requires 5.112.0.
- **babel-jest** supports Babel 8 from Jest 30.2.0, so that is the Jest floor.
- **npm 10.9.0 and 10.9.9**, the npm of Node 22 releases, crash (`Cannot read
  properties of null (reading 'edgesOut')`) installing Vitest 5.0.0 through
  5.1.1, without `build-gates` too. Vitest 5.1.2 installs, so that is the
  Vitest floor.
- **Vite 8.0.0** names `esbuild ^0.27.0` as an optional peer, so the oldest
  set is installed with `--legacy-peer-deps` in the shared workspace.

## RFC-001 a declaration-only entry

The first check, RFC-001, tested whether a declaration-only package entry
makes a build without Build Gates fail
([ADR 0001](adr/0001-compile-time-entry-point.md)):

| Profile | RFC-001 result |
| --- | --- |
| TypeScript, `bundler` and `nodenext` | `noEmit` accepts the TS and TSX files. ESM and CommonJS transpilation preserve a runtime-visible dependency. |
| Node, ESM and CommonJS | Direct `import` and `require` exit nonzero with `ERR_PACKAGE_PATH_NOT_EXPORTED`. |
| Webpack, production mode, Node target | Minified configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| esbuild, bundled/minified, Node platform | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| Rollup + node-resolve, CommonJS output, fatal unresolved imports | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. A configured watch session rebuilds after a source edit. |
| Rollup + node-resolve, default warning policy | Omitted integration emits `UNRESOLVED_IMPORT` warnings and writes a bundle with a residual import. This profile fails the contract. |
| Jest, CommonJS and ESM, cache disabled | Both targets pass with the fixture transformer. Omitting or skipping the Build Gates step fails resolution. Missing and invalid targets fail validation. |
| Vite, dev server | A configured TS module request returns HTTP 200 with the transformed code. An omitted-integration request fails import analysis with HTTP 500. |

Positive bundler cases run the emitted artifact for E2 and E3, check the
observed marker, and inspect the bundle for a residual import or `env` call. The
fixture's `flags.ts` also has two TypeScript type-only re-exports of the
specifier, `export type { env as Env } from` and `export { type env as
EnvType } from`, which Build Gates removes (#71). Left in place, esbuild fails
the build with `BG301`: the second reaches module resolution.
Negative cases distinguish resolution errors from target errors and check that
the build did not write the unique output file. Exact host options and commands
are in the [fixture runner](../fixtures/consumer/rfc-001/check.mjs) and
[bundler profiles](../fixtures/consumer/rfc-001/bundlers.mjs).

All three production bundlers can emit an artifact containing the unresolved
import if that specifier is explicitly externalized, which is outside the
contract; aliasing it is not tested. The sections below cover the Vite production build, cache
isolation, watched configuration changes, browser bundles, Jest transformer
composition, and the CLI. [Rspack](#rspack) has its own check.

## RFC-002 config and target controls

The same fixture writes `build-gates.config.js` in the consumer root using
`defineConfig` from the packed `build-gates/config`. Each host resolves it
through `@build-gates/core` with the target supplied as the adapter option and
an empty environment, so the developer's shell cannot affect results.

| Check | Result on Node 24.23.0 |
| --- | --- |
| `build-gates/config` in the packed consumer | Node ESM `import` and CommonJS `require` load `defineConfig`. TypeScript type-checks the config with `checkJs` under `bundler` and `nodenext`. |
| Webpack, esbuild, strict Rollup, Jest CommonJS and ESM | E2 and E3 builds pass using the discovered config. A missing target fails with `BG001`, `E99` and `e3` fail with `BG002`, an explicit config with duplicate names fails with `BG003`, and a missing explicit config fails with `BG004`. No failed case writes an artifact. |
| Core unit tests (`npm run test:core`) | Config validation, discovery from `.js`, `.mjs`, `.cjs`, and `package.json`, parent search, ambiguity, load failures, target precedence, and cache keys pass. |

The adapter sections below cover config reloading in watch mode and cache
isolation.

## Compiler MVP

Since the compiler MVP, every fixture host runs `transform` from
`@build-gates/core` (Babel's parser and traverse, and magic-string)
instead of the RFC-001 text rewrite. Since the contract checks, the RFC-001
bundler cases build with the packed Webpack, Rollup, and esbuild adapters; only
the TypeScript transpiler and the Jest transformer remain fixtures. The RFC-001
Vite dev server and Rollup watch checks were retired: the adapter checks cover
both.

| Check | Result on Node 24.23.0 |
| --- | --- |
| Webpack, esbuild, strict Rollup, Jest CommonJS and ESM | All RFC-001 and RFC-002 cases still pass with compiler output. With a config that omits `E3`, the sources' `env('E3')` call fails each host with `BG102` and no artifact. Webpack and Rollup receive the compiler's source map. |
| Vite dev server | The configured request serves compiler output with `true ? "marker-E3"`. |
| Compiler unit tests (`npm run test:core`) | Binding resolution, aliases, shadowing, JSX and TSX, value contexts, every `BG101`–`BG104` form, and source-map positions after edits pass. |
| Generated modules (`compile-properties.test.js`, #160) | 800 JavaScript and TypeScript modules, made of shadowed and hoisted names, missing semicolons, tokens that touch the call, and type positions, compile for two targets. Each does what its source does with an ordinary `env()`, nothing else in it changes, and its map gives the original positions. 400 modules with one unsupported use fail. Up to 300 modules from this repository and its dependencies keep every byte. `npm test` repeats the same seeds, and CI tries new ones each week. |

The [contract](#contract-checks) and [browser](#browser-checks) checks verify
each host's source maps.

## Webpack adapter

`npm run test:webpack` packs `build-gates`, installs it into a
copy of [examples/webpack](../examples/webpack/README.md) outside the
workspace, and runs the webpack CLI. Every build writes to a fresh output
directory. The RFC-001 Webpack profile also uses the packed `BuildGatesPlugin`.

**Supported:** the [tested versions](#supported-versions), production
mode or `optimization.emitOnErrors: false`, `target: 'node'`, JavaScript
sources, and the filesystem or memory cache.

| Check | Result |
| --- | --- |
| E2 and E3 production builds | Exit 0. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. The minifier removes the unselected branch. |
| Target sources | `BUILD_GATES_TARGET` alone selects E2. With `--env target=E3` and `BUILD_GATES_TARGET=E2`, the bundle is E3, and the output has a `BG007` warning that names both. With `BUILD_GATES_CLI_TARGET=E2` instead, the bundle is E2, and the warning says how to remove the variables. Builds whose sources agree have no warning. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed, production | Fails resolving `build-gates/compile-time`. No output is written. |
| Build Gates error, development | A config without `E0`–`E2` fails with `BG102`. No output is written. |
| Plugin removed, development | Fails with a resolution error, but Webpack still writes the bundle. Outside the supported profile. |
| Source maps | In a development build, the token after a replaced `env()` call on the same line and the selected branch body map to their original line and column in `src/checkout.js`, with the original source content. |
| Filesystem cache | The first build stores the cache with no `Caching failed` warning. A second build for the same target reuses its modules (`[cached]`); a build for another target rebuilds them. Returning to E2 after E3 rebuilds nothing, from a second cache named for E2 beside E3's (#69); without the per-target name, the check fails. E2, E3, E2, E3 builds sharing one cache directory each produce the correct bundle, and so do E2, E3, E2 builds with a `cacheLocation` the config sets, which stays one cache and rebuilds on each change of target. Editing the config to drop `E0`, or editing a file the config imports its environments from, fails with `BG102` despite the warm cache. A config whose groups come from an environment variable gives the other result when the variable changes, after a warm build reused the cache. Without the target or the config's digest in the cache version, or without the config build dependency, the suite fails. |
| Node API cache | Through the Node API, with a `filesystem` cache that has no `buildDependencies`, the first build stores the cache with no warning and the second compiles no module. Webpack 5.111 and later store build dependencies as `{ dependency, optional }`, and with no entry to copy, the plugin chooses that form by Webpack's version. With the older form on 5.113, every store fails and the check fails. |
| `build-gates test` | `build-gates test --all-targets -- webpack` with a config that pins `target: 'E0'` builds each target correctly, twice, with the filesystem cache: the CLI target outranks the option in the cache version too. |
| Watch | After the initial build, editing the config to drop names fails the rebuild with `BG102`, a duplicate-name config fails with `BG003`, and deleting the config fails with `BG004`. None writes output. Restoring the config and editing source both rebuild correctly. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |
| Watch resolution errors | With an entry that never uses Build Gates and no target, the build fails with `BG001` and writes nothing. A session started in the same process with a target missing from the config fails with `BG002`, then rebuilds correctly once the config is fixed. |
| RFC-001 profile (TS and TSX through a fixture transpiler) | All ten cases pass with the packed plugin, including the skipped case (`test: /\.feature$/`). |
| A cache the plugin cannot key | Applied to stub compilers, the plugin fails with `BG301` for an unknown cache type, a `filesystem` cache whose `buildDependencies` is not an object, and a `persistent` cache whose `buildDependencies` is not an array or whose `version` is not a string. Webpack's schema rejects these configs before plugins run, so only a host change could produce one ([ADR 0015](adr/0015-host-behavior.md)). |

Until this check asserted that the cache was stored and reused, it passed
without a cache: Webpack 5.113 normalizes `cache.buildDependencies` entries to
`{ dependency, optional }` before plugins run, and the plugin added a bare
path, so storing the cache failed with only a warning. Builds were correct
but uncached. The plugin now adds an entry of the same form as the others.

`babel-loader` is not tested. The
[contract checks](#contract-checks) cover `ts-loader`, and the
[browser checks](#browser-checks) cover `target: 'web'`.

## Rspack

`npm run test:rspack` installs the packed package with `@rspack/core` and
`@rspack/cli` into a copy of [examples/rspack](../examples/rspack/README.md),
whose `rspack.config.js` adds `BuildGatesPlugin` from `build-gates/webpack`
and turns on the persistent cache, and runs `rspack build`. Every build
writes to a fresh output directory. A loader added after Build Gates records
each module Rspack compiles, as opposed to restoring from its cache
([ADR 0014](adr/0014-rspack.md)).

**Supported:** the [tested versions](#supported-versions), production
mode or `optimization.emitOnErrors: false`, and the persistent or memory
cache.

| Check | Result |
| --- | --- |
| E2 and E3 production builds | Exit 0. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. The minifier removes the unselected branch. |
| Target sources | `BUILD_GATES_TARGET` alone selects E2. With `--env=target=E3` and `BUILD_GATES_TARGET=E2`, the bundle is E3, and the output has a `BG007` warning that names both. With `BUILD_GATES_CLI_TARGET=E2` instead, the bundle is E2, and the warning says how to remove the variables. Builds whose sources agree have no warning. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed, production | Fails resolving `build-gates/compile-time`. No output is written. |
| Build Gates error, development | A config without `E0`–`E2` fails with `BG102`. No output is written. |
| Plugin removed, development | Fails with a resolution error, but Rspack still writes the bundle. Outside the supported profile. |
| Manifest | With `manifest: true`, each build's `build-gates.json` names its target and passes `report --verify` for it, and fails for the other target. |
| Source maps | In a development build, the token after a replaced `env()` call on the same line and the selected branch body map to their original line and column in `src/checkout.js`, with the original source content. |
| Persistent cache | The first build stores the cache. A second build for the same target compiles no module; a build for another target compiles both. Returning to E2 after E3 compiles nothing, from a cache named for E2 beside E3's (#69); without the per-target name, the check fails. E2, E3, E2, E3 builds produce the correct bundle, and so do E2, E3, E2 builds with a `storage.location` the config sets, which compile both modules on each change of target. Editing the config to drop `E0`, or editing a file the config imports its environments from, fails with `BG102` despite the warm cache. With a group, a warm build compiles nothing, and changing the group's members gives the other result. A config whose groups come from an environment variable gives the other result when the variable changes, after a warm build compiled nothing; without the config's digest in the cache version, the check fails. |
| `build-gates test` | `build-gates test --all-targets -- rspack build` with a config that pins `target: 'E0'` builds each target correctly, twice, with the persistent cache. |
| Watch | After the initial build, editing the config to drop names fails the rebuild with `BG102`, a duplicate-name config fails with `BG003`, and deleting the config fails with `BG004`. None writes the bundle. Restoring the config, changing a group's members, and editing source each rebuild correctly. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |
| Watch resolution errors | With an entry that never uses Build Gates and no target, the build fails with `BG001` and writes nothing. A session with a target missing from the config fails with `BG002`, then rebuilds correctly once the config is fixed. |
| `doctor` | Reports the Rspack version in the tested range, and that `rspack.config.js` uses `build-gates/webpack`. |

Findings from adding Rspack:

- **Persistent cache.** The plugin keyed only Webpack's `filesystem` cache.
  With Rspack's `persistent` cache, an E3 build after an E2 build restored
  the E2 modules, and an edit to a file the config imports was ignored. The
  plugin now keys the `persistent` cache by the target and adds the config as
  a build dependency. Without that, the check fails at its second build.
- **Errors in development builds.** Rspack keeps only the message of a
  loader's error, and in 2.0.0 `compilation.errors.some()` missed errors the
  array held, so a development build with `BG102` wrote output. The plugin now
  recognizes the message too, and copies the array first.
- **The floor.** Rspack 2.0 and 2.1 recompile every module that uses Build
  Gates on each warm build, because the config is both a loader dependency and
  a compilation file dependency. Rspack 2.2.0 fixed that, so it is the floor.
- **CLI and watch.** Rspack's CLI takes `--env=target=E3` and rejects
  `--env target=E3`. In watch mode Rspack 2.2 does not rewrite an unchanged
  output after it was deleted, so the watch steps compare the bundle's
  modification time instead of deleting it.

## Rollup adapter

`npm run test:rollup` packs `build-gates`, installs it with
`@rollup/plugin-node-resolve` into a copy of
[examples/rollup](../examples/rollup/README.md), and runs the rollup CLI and
API. Every build writes to a fresh output file.

**Supported:** the [tested versions](#supported-versions), with `buildGates()` before other
plugins and `onwarn: failOnUnresolvedImport`.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. Tree-shaking removes the unselected branch. |
| Target sources | `--environment BUILD_GATES_TARGET:E2` selects E2. `--configTarget E3` outranks `BUILD_GATES_TARGET=E2`, with one `BG007` warning. Builds whose sources agree have no warning. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed, supported profile | Fails on the unresolved `build-gates/compile-time` import. No output is written. |
| Plugin excluding the sources, stock warnings | The plugin fails resolution with `BG301`. No output is written. |
| Plugin added twice, `E2` then `E3` | Fails with `BG301`, naming the count. No output is written (#77). |
| Plugin removed, stock warnings | Writes a bundle with a residual import. Unsupported. |
| Source maps | Without tree-shaking, the token after a replaced call on the same line and the branch body map to their original line and column, with the original source content. |
| `cache` option | E2, E3, E2 builds passing the previous build's cache each produce the correct bundle. A config edit fails with `BG102` despite the cache. A plugin after Build Gates can still request recompilation of a cached module. Without the cache-key check, the E3 build reused the E2 module. |
| No Build Gates module, no target | Fails with `BG001` and no output. |
| Watch | Config edits fail rebuilds with `BG102` and `BG003`, and deleting the config fails with `BG004`. None writes output. Restoring the config and editing source both rebuild correctly. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |
| Config edited during a build (#128) | An edit between two modules leaves both, and the manifest, with the config the build started with, and the build warns. The next build uses the new config. |

## Vite adapter

`npm run test:vite` installs the packed package into a copy of
[examples/vite](../examples/vite/README.md) and runs `vite build` and the dev
server. Each build writes to a fresh directory, and the entry chunk runs in
Node with a minimal `document`.

**Supported:** the [tested versions](#supported-versions), `vite build` and
the dev server, JavaScript sources.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0. The entry chunk renders the expected result and contains neither `build-gates/compile-time` nor an `env(` call. The minifier removes the unselected branch. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed | Fails resolving `build-gates/compile-time`. No output is written. |
| Plugin excluding the sources | Fails with `BG301`. No output is written. |
| Library in the default formats, `es` and `umd` (#129) | The manifest of the one build lists both outputs. Without the plugin, the same build fails resolving `build-gates/compile-time` and writes neither. |
| Workers (#127) | An app with two workers that use `env()`, with the plugin in `plugins` and `worker.plugins`, as two plugins or one shared object, builds for E3 with only E3 code, and the app's manifest lists the workers' files, and its own when it uses `env()`. An inline worker (`?worker&inline`) in the app or in another worker is recorded under the chunk that holds its code. With the worker's plugin set to E2, the build fails with `BG301` and writes no output, also when either plugin has `manifest: false`; without it, resolving `build-gates/compile-time` fails. |
| Plugin added twice, `E2` then `E3` | `vite build` fails with `BG301`, naming the count, and writes no output. `createServer` rejects with it (#77). |
| Syntax the host builds (#70) | A `vite build` of a `.ts` module with a standard `@dec accessor` field and an `assert { type: 'json' }` import compiles for E3 with no specifier or `env(` left. Without the plugin, the build fails resolving the specifier and writes nothing. The plugin's `transform` returns `null` for a module it cannot parse (`import defer`) that only mentions the specifier. |
| Build source map | With `--minify false`, the selected branch maps to its original line and column, with the original source content. |
| Dev server | Serves the E3 module with an inline source map: the token after a replaced call and the branch body map to their original positions. Config edits are served as `BG102` and `BG003` errors, deleting the config as `BG004`, and restoring it recovers. A group membership change is served, as is an edit to a `./groups.js` the config imports (#67), and so is the second of two config saves made within the watcher's 50 ms throttle. |
| Dev server without a target | Fails to start with `BG001`. |
| Target override | `vite build` with `BUILD_GATES_CLI_TARGET=E3` and `BUILD_GATES_TARGET=E2` builds E3, with a `BG007` warning that says how to remove the variables. Builds whose sources agree have no warning. |
| Config edited during `vite build` (#128) | As with Rollup: one config for the whole build, and a warning. |
| `vite build --watch` | Config edits fail rebuilds with `BG102` and `BG003`, and deleting the config fails with `BG004`. None writes output. Restoring the config and editing source rebuild correctly. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |

Framework plugins (React, Vue) and SSR beyond the contract checks' Node build
are not tested. The
[contract checks](#contract-checks) cover TypeScript, TSX, and JSX sources.

For future results, record the fixture, exact versions and options, commands,
exit status or host error, diagnostic, and artifact inspection.

## Vitest

`npm run test:vitest` installs the packed package and Vitest into a copy
of [examples/vite](../examples/vite/README.md) and runs the example's test
with the Vitest CLI. Vitest runs the plugins from `vite.config.js`, so the
code under test is compiled for the selected target.

**Supported:** the [tested versions](#supported-versions), `vitest run` and
watch mode, in the default Node environment, JavaScript sources.

| Check | Result |
| --- | --- |
| E2 and E3 runs | Each run passes a test that asserts the release and result for its target. The runs share a `fsModuleCache`. |
| Missing and unknown targets | No target fails the run with `BG001`; `E9` and `e3` with `BG002`. |
| Plugin removed or excluding the sources | Fails resolving `build-gates/compile-time`, or with `BG301`. |
| Plugin added twice, `E2` then `E3` | The run fails with `BG301` (#77). |
| Compiler diagnostic | A config without E2 fails the run with `BG102` at the source file and line. |
| Stack traces | An error thrown on a line with a replaced call reports its original column. |
| Required Vitest APIs | Given a Vitest context without `defineCacheKeyGenerator` or `watcher.onFileChange`, the plugin fails with `BG301` ([ADR 0015](adr/0015-host-behavior.md)). |
| Watch mode | Run from a subdirectory, so the config is in the directory above, with modules already in the `fsModuleCache`. A config edit reruns the test and fails it with `BG102`, deleting the config fails it with `BG004`, recreating it without E2 fails it with `BG102`, restoring the config passes it, a group membership change, an edit to a `./groups.js` the config imports (#67), and the second of two config saves within 50 ms rerun it, and a source edit reruns it. |

Findings from adding Vitest:

- **The module cache ignored the target.** Vitest's `fsModuleCache`, on by
  default, reuses transformed modules across runs and processes. Its key
  includes plugin names but not their options, so an E3 run reused the E2
  run's modules and the E3 test failed. The plugin now adds the target and
  config to the key of every module it compiles, and opts a module out of the
  cache while its config is stale.
- **Config edits in watch mode were missed.** Vitest turns off HMR, so the
  plugin's `hotUpdate` never ran, and a rerun reused the cached modules. Under
  Vitest, editing, deleting, or recreating the config now reports every module the plugin compiled, or
  found in the cache, as changed through `vitest.watcher.onFileChange`, so
  Vitest invalidates them and reruns their tests. Replacing that call with a
  no-op fails the watch check.
- **The config was never added to the dev server's watcher.** The plugin
  added it in `configureServer`, which runs before `buildStart` locates the
  config. It now adds it after `buildStart`. No check fails without this on
  macOS, where the watcher already reports changes in the directory above the
  root, so it is not yet shown to be needed.
- **A recreated config was missed on Linux.** There the watcher stops
  watching a deleted file outside the watched root, so recreating the config
  triggered nothing. The plugin now adds the config path again when it is
  deleted, which watches for it to reappear. CI on Linux caught this; macOS
  does not show it.

Browser mode, other test environments (`jsdom`, `happy-dom`), TypeScript
sources, and coverage are not tested.

## Jest

`npm run test:jest` installs the packed package into a copy of
[examples/jest](../examples/jest/README.md), with TypeScript sources, and runs
the Jest CLI. Every run in a profile shares one Jest cache directory.

**Supported:** the [tested versions](#supported-versions), with `build-gates/jest` before
`babel-jest` (Babel with `@babel/preset-env` and
`@babel/preset-typescript`) or `@swc/jest`, in
CommonJS mode and in ESM mode (`--experimental-vm-modules`), in the `node`
test environment: four profiles.

| Check | Result for every profile |
| --- | --- |
| E2 and E3 runs | E2, E3, E2, E3 against the shared cache: each run passes the checkout test for its target and the unrelated test. |
| Missing and unknown targets | No target fails the checkout test suite with `BG001`; `E9` and `e3` with `BG002`. The suite that does not use Build Gates passes, though a comment in it names `build-gates/compile-time`. |
| Transformer removed | With the downstream transformer alone, the run fails resolving `build-gates/compile-time`. |
| Compiler diagnostic | After the cache held a passing E3 compile, a config without E2 fails with `BG102` at the source file and line. |
| Stack traces | An error thrown on a line with a replaced call reports its original column: the downstream chains Build Gates' inline map. |

A transformer exported as a plain object, with no `createTransformer`, that
reads its options from `transformerConfig` in `process`, also passes E2 and E3
in CommonJS mode. With that transformer, `BUILD_GATES_CLI_TARGET=E3` outranks
`BUILD_GATES_TARGET=E2`: the checkout test, which expects E2, fails, and the
run prints a `BG007` warning that names both variables. Jest has no warning
channel for transformers, so it is printed to standard error, once in each worker. The RFC-001 Jest cases now run the packed transformer before
the fixture's TypeScript transpiler, in both modes.

With Babel 8, npm warns that `babel-preset-current-node-syntax`, which
`babel-jest` loads, has Babel 7 syntax plugins with a `^7` peer range. Those
plugins only enable parser syntax, and every profile above passes with them.

`ts-jest` (#166) runs the same cases as `babel-jest` and `@swc/jest`, in
CommonJS and ESM, with `isolatedModules`. It does not chain the source map it is
given, so a stack trace names the source's line and the compiled code's column.
Without `isolatedModules`, a test file that calls `env()` fails to load.

Watch mode, Babel 7 with Jest 30, the `jsdom` environment, and coverage are
not tested.

## esbuild adapter

`npm run test:esbuild` packs `build-gates`, installs it with esbuild into
a copy of [examples/esbuild](../examples/esbuild/README.md), and runs its build
script and the esbuild API. Every build writes to a fresh output file.

**Supported:** the [tested versions](#supported-versions), `bundle: true`, with
`buildGates()` before plugins that load JavaScript or TypeScript files.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0 with no warnings. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. Minification removes the unselected branch. |
| Target sources | `BUILD_GATES_TARGET=E2` selects E2. The `target` option E3 outranks `BUILD_GATES_TARGET=E2`, with a `BG007` warning. `BUILD_GATES_CLI_TARGET=E2` outranks the option E3, with a warning that says how to remove the variables. In `build-gates test --all-targets`, a build pinned to E3 builds each target and warns for the three that differ; run with `env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET`, it builds E3 every time, without a warning. With `write: false`, the warning is in the result's `warnings`, and the manifest records `targetSource` and the overridden option. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed | Fails resolving `build-gates/compile-time`. No output is written. |
| Sources excluded, loaded first by another plugin, or `bundle: false` | Fails with `BG301`. No output is written. |
| Plugin added twice, `E2` then `E3`, each with `manifest: true` | Fails with `BG301`, naming the count. No output or manifest is written (#77). |
| Syntax the host builds (#70) | A module with a TC39 class decorator and an `assert { type: 'json' }` import compiles for E2 and E3, and runs with each target's value after esbuild lowers the decorators (`target: 'es2022'`). A decorated module that only mentions the specifier in a comment builds, and so does one Build Gates cannot parse (`import defer`, external) that only mentions it. A module importing the specifier written with escapes (`'build\x2dgates/compile\u{2d}time'`) compiles and runs with E3's value. Without the plugin, both modules fail resolving the specifier and write nothing. |
| `env('Eа')` with a Cyrillic `а` | Fails with `BG102`, showing the name as `"Eа" ("E\u0430")` (#80). |
| Compiler diagnostics | A config without E2 fails with `BG102` at `src/checkout.js` and the line of the `env('E2')` call. No output is written. |
| Source maps | Unminified, the selected branch maps to its original line and column, with the original source content. |
| `context().rebuild()` | Config edits fail with `BG102` and `BG003`, deleting the config fails with `BG004`, and none writes output. Restoring the config and editing source rebuild correctly. A target from `BUILD_GATES_TARGET` that changes between rebuilds fails with `BG301`. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |
| No Build Gates module, no target | Fails with `BG001` and no output. |
| Watch | Config edits fail rebuilds with `BG102` and `BG003`, and deleting the config fails with `BG004`. None writes output, and fixing recovers. An entry without Build Gates modules still rebuilds on a config edit. A first build without a target fails with `BG001`; recovering needs a restart. With a config whose group comes from `./groups.js`, editing only `groups.js` rebuilds with the new members (#67). |

Other `onLoad` plugins beyond the ordering check are not tested. The [contract checks](#contract-checks) cover TypeScript,
TSX, and JSX sources, and the [browser checks](#browser-checks) cover `serve`.

## ESLint plugin

`npm run test:eslint` packs `build-gates`, installs it with ESLint (9.0.0 or
10.17.0) and `@typescript-eslint/parser` 8.77.0 into a copy of
[examples/eslint](../examples/eslint/README.md), and lints it (ADR 0012).

| Case | Result |
| --- | --- |
| The example, with the `eslint` command | No problems. Cases with problems exit non-zero. |
| Compiler diagnostics, JavaScript and TypeScript | `BG101` and `BG102` at the compiler's line and column, with its message, through an aliased import. |
| Nested gates | Always-false calls under `if`, `else`, `?:`, `&&`, `\|\|`, `!`, and TypeScript `as`; always-true calls, including one naming every environment. Calls inside code no target reaches are not reported again. Conditions with non-gate parts narrow nothing. |
| `no-indirect-gate` | Off in the recommended config. Reports 12 ways to pass the value on, including those that the [removal cases](guide/semantics.md#how-gated-code-is-written) show kept, and none of 10 conditions (#168). |
| Config | The `build-gates.config` setting selects another config. A missing config is one `BG004` on the import, and the nesting rules report nothing. |
| A file that only mentions the specifier | No problems. |

Each nesting case was checked against a deliberately broken analysis (no
negation, a too-wide `\|\|`, `else` treated as `if`, no TypeScript
unwrapping, reports inside unreachable code, unknown conditions treated as
false): every one fails the check.

## Browser checks

`npm run test:browser` installs the packed package into a copy of
[examples/vite](../examples/vite/README.md) and checks the results in headless
Chromium, through Playwright. It runs in its own CI job.

| Check | Result |
| --- | --- |
| Builds for a browser target | Webpack (`target: 'web'`), Rollup (IIFE), esbuild (`platform: 'browser'`), and Vite build the page for E2 and E3. Each renders the expected result with no page or console errors. |
| Browser profiles without the adapter or target | Each of those profiles with the adapter removed fails resolving `build-gates/compile-time`; with no target it fails with `BG001`, and with `E9` with `BG002`. None writes `main.js` or `index.html`. The Rollup profile keeps `onwarn: failOnUnresolvedImport`; without it, the build with the adapter removed succeeds. |
| Vite dev server | A config edit reloads the page and shows `BG102`, then `BG003`, in the error overlay. Restoring the config renders the page and removes the overlay. A source edit updates the page. |
| esbuild `serve` | With esbuild's live-reload snippet, a source edit reloads the page. A broken config stops serving the bundle without reloading the page, and fixing it reloads. |
| Source maps in the browser | An error thrown on the same line as a replaced call is traced from Chromium's stack frame, through the source map Chromium reports over CDP, to its original line and column, for Webpack, Rollup, esbuild, and the Vite dev server. Without the Build Gates map, the frame maps to the compiled column. |

Other browsers, HMR that preserves module state, and framework plugins are not
yet tested.

## Contract checks

`npm run test:contract` installs the packed package into a fresh consumer and
runs every build profile through the same cases. A profile cannot skip a case.

**Profiles:** Webpack (`target: 'node'`, with `ts-loader` for
TypeScript and JSX), Rspack (`target: 'node'`, with its built-in SWC loader
for TypeScript and JSX), Rollup (with `@rollup/plugin-typescript`),
esbuild (`platform: 'node'`), and Vite (an SSR build that runs in
Node), each with a JavaScript, JSX, TypeScript, and TSX entry: 20 profiles.

| Case | Result for every profile |
| --- | --- |
| E2 and E3 builds | Run with the expected result. No `build-gates/compile-time` import or `env(` call remains. Each entry also throws unless it runs in strict mode. |
| Adapter removed | Fails resolving `build-gates/compile-time`. No output is written. |
| No target, `E9`, `e3` | Fail with `BG001`, `BG002`, and `BG002`. No output is written. |
| Compiler diagnostic | A config without E2 fails with `BG102` at the entry's file and the line of the `env('E2')` call. No output is written. |
| Group | With the entry's `env('E0', 'E1')` written as `env('EARLY')` and `EARLY: ['E0', 'E1']` in the config, E1 and E2 builds run with the same results, and their manifests record the group and pass `report --verify`. The group as the target fails with `BG002`, without output. |
| Source map | The selected branch shares a line with the replaced call, and maps to its original line and column, with the original source content. |
| Manifest | Written by default, as `build-gates report` writes it plus the build's `stamp` and its outputs. With `manifest: false`, no manifest and no stamp comment. |

**Compiled for another target (ADR 0016).** A library compiled for E2 by the
esbuild plugin, unminified, is bundled by each host's JavaScript entry in
five forms: beside its `build-gates.json`, without it, so only its stamp
comment records the target, beside its manifest without the comment, as a
minifier leaves it, that form in a directory below the manifest with a
`{ "type": "module" }` `package.json` (#130), and installed as a package under
`node_modules`.
For each, an E3 build fails with `BG302`: from the manifest, naming `"E2"`
and the manifest's path, or from the comment. An E2 build passes and runs
the library, and its manifest records the stamp although the build compiled
no module of its own, also for the library without its comment, so a later
build of that output can still tell. Without the plugin, the E3 build ships the library's E2 code,
which is the gap the check closes. The Vite profile is an SSR build, which
leaves `node_modules` packages external, so it bundles the installed library
with `ssr.noExternal`; an external dependency is never checked. Webpack,
Rspack, Rollup, and Vite also build the library with a later step that
removes the stamp comments, and the manifest still records the stamp; and a
module whose string holds the comment's text builds and runs on every host.

Each host also builds the library twice into one directory under two names
(#129). The manifest lists both, and with the first output's comment removed,
an E3 build that bundles it fails with `BG302` and an E2 build runs it. An E3
build into the same directory then lists its own output, and the first one
under `others` as E2's, so an E3 build that bundles that still fails with
`BG302` (#164). With 0.1.0-beta.3 it had no record. Two more E3 builds
that run in parallel, on every host but Vite, are both listed. With
0.1.0-beta.2, the second build's manifest listed only its own output.

**A library compiled again (#133).** `npm run test:webpack` and
`npm run test:rspack` bundle a minified library in `node_modules` that was
compiled for E2, then compile it for E3 with the same version and build the
E3 app again: with the cache of a build that failed with `BG302`, with that of
a build that passed because the library had no manifest, and in one watch
session. Each fails with `BG302` or reads the library again, and never runs
the E2 code. With the cache deleted, the build passes. With the detection
removed, both hosts ship the E2 code after the failed build.

Findings from adding these profiles:

- **Module syntax.** When the compile-time import was a module's only import
  or export, removing it turned the module into a script. Webpack, parsing
  `.js` as a project without `"type": "module"` does, then ran the bundle in
  sloppy mode, and TypeScript rejected `declare global` in the TSX entry. The
  compiler now leaves `export {};` in that case ([ADR 0003](adr/0003-compiler-transform.md)).
- **Diagnostics after a load hook.** `@rollup/plugin-typescript` compiles in
  its `load` hook, so Build Gates compiled TypeScript's output and reported
  positions in it. The plugin now reports the diagnostic from the file on disk
  ([ADR 0005](adr/0005-rollup-vite-adapter.md)).
- **TypeScript configuration.** With `@rollup/plugin-typescript`, the source
  map carries the original source only with `inlineSources: true`, TypeScript
  6 requires an explicit `rootDir`, and the plugin's `outDir` must be inside
  Rollup's output directory. Vite needs `/** @jsxRuntime classic */` for a
  classic `@jsx` pragma.

## Installed libraries

A library in `node_modules`, installed in pnpm's layout with its `env()` calls in
place, compiles for E2 and E3 when the `packages` option names it (issue #155): in
the contract check with Webpack, Rspack, Rollup, esbuild and a Vite SSR build, in the
Vite dev server, and in Vitest. Without the option, with the plugin removed, or for
a dependency it doesn't name, the build fails without output. Under Jest, the guide's
`transformIgnorePatterns` does the same with `babel-jest` and `@swc/jest`, and
with Build Gates removed the run fails. Yarn
Plug'n'Play and Bun were not checked with an installed library.

## CLI

`npm run test:cli` installs the packed package, Vite, Vitest, and
TypeScript into a copy of [examples/vite](../examples/vite/README.md),
and runs the installed `node_modules/.bin/build-gates` link
([ADR 0008](adr/0008-cli.md)).

| Command | Result |
| --- | --- |
| `init` | `npm run test:init` follows what it prints to the letter, on the newest and the oldest hosts: Webpack, Rspack, Rollup, Vite, Vitest, Jest and esbuild each build two environments, and fail once the plugin is removed. `doctor` accepts the Nx and Turborepo inputs. In a CommonJS package, the config is `.mjs` and an existing config that uses `module.exports` gets `require()`. It never changes an existing config, and without a terminal or `--environments` it exits with 2 (#147). |
| `validate` | `--all-targets`, `--target`, and `BUILD_GATES_TARGET` pass, and `--target` outranks the variable. No target fails with `BG001`; `E9` and `e3` with `BG002`. A module that only names the specifier in a comment, and a module under `node_modules`, are not checked. A TypeScript module with `env('E9')` fails with `BG102` at its file and line, once for all targets; a path that leaves it out passes. |
| `list` | Shows each `env()` call with its line, names and environments, in order, for a TypeScript module, an alias and a group. A local function with the same name isn't a call. `--target` and `--name` filter, and `BUILD_GATES_TARGET` doesn't. An unknown name exits with 2. A module that doesn't compile fails, and the text says that its calls are missing (#148). |
| `test` | `--all-targets -- vitest run` runs and passes once per target. It still does with a Vite config that sets `buildGates({ target: 'E0' })`: the CLI target outranks it in Vitest. A command that fails for E1 fails the run, after every target ran, and the summary names it. A missing command fails. `BG001` and `BG002` stop the run before the command starts. With `--config`, Vitest uses that config, and fails with `BG102` on an environment it lacks. |
| `doctor` | Reports the config, the target and its source, Vite in its tested range, `vite.config.js` using `build-gates/vite`, TypeScript resolving `build-gates/compile-time` with `moduleResolution: 'bundler'`, and the module that compiles. No target and a Vite config without the adapter are warnings. `moduleResolution: 'classic'`, an unknown target, and a missing config fail. In an Nx workspace with named inputs, target defaults, a negated pattern and a project in `package.json`, and in a Turborepo workspace with `globalDependencies`, an env wildcard and a package `turbo.json` that extends the root's with `$TURBO_EXTENDS$`, it warns only for the imported file a negated pattern leaves out, and names the input to add. Outside a workspace it has no such check (#62). |
| `report` | Prints the manifest for `--target` or `BUILD_GATES_TARGET`; no target fails with `BG001`, `E9` with `BG002`. `--output` writes the same bytes into a new directory, with `--source-revision`. `--verify` passes for the config, and for the matching target; it fails for another target, another config, a file that is not a manifest, and a missing file. |
| Config from above the repository (#81) | In a project whose directory has `.git` and no config, with a config two directories up, `doctor` warns that the config is outside the repository, and with `--config` naming it, reports `ok`. `report` records `"configFile": "../../build-gates.config.js"`, and `report --verify` prints it. In the project with its own config, the manifest records `"configFile": "build-gates.config.js"`. |
| `scan` | A Vite build of E2 with the plugin and `sourcemap: true` emits no specifier; its map embeds `src/checkout.js`, so the scan fails, and passes with `--allow-map-sources`. A build without the plugin that marks the specifier external fails at the import's line and column, and its inline map fails too. An indexed map whose section embeds the module fails. Maps without sources, a module that names the specifier only in a comment, and files under `node_modules` pass. `--forbid 'new checkout'` passes on the E2 code and fails on its map's sources; `--forbid 'classic checkout'` fails at its line and column. A missing path, a `package.json` argument, and an empty `--forbid` exit with 2, and a directory with nothing to scan fails. |
| `scan` stamps (ADR 0016) | Vite builds of E2 and E3 each pass with their one stamp, and a module with a stamp-shaped string passes. A directory holding the E3 build and the E2 build under `remote/` fails, naming both manifests, and so does the E3 build with the E2 manifest under `.next/server`; with `--target E3` it fails naming only the E2 one. `--target E2` on the E3 build fails, `--target E9` fails with `BG002`, and `--config` without `--target` exits with 2. |
| `doctor` workspace libraries (ADR 0016) | In an npm workspace, a library whose `vite.config.ts` imports `build-gates/vite` and that an app depends on is a warning naming both; the app's config and a library's `vitest.config.ts` are not. Without it, the check is `ok`. In an Nx workspace, a `project.json` library with a `rollup.config.mjs` that imports `build-gates/rollup` is a warning. A pnpm workspace with an inline `packages: ['packages/*']` whose root package depends on such a library is a warning that names the root. |
| `scan --forbid` | Beside a clean `main.js`, the forbidden text is found in `.json`, `.css`, `.svg`, `.rsc`, `.txt`, `.webmanifest` and `.jsx` files, in `.next/server/…` and `standalone/node_modules/…`, in a `.js.gz`, a `.css.br` and a two-frame `.js.zst` file (decompressed), and in a binary file by byte offset. Text under `.git` is not reported. Scanning `standalone`, which holds only `node_modules`, finds it. A `.gz` file that is not gzip fails the scan (#64), as does a `.zst` file that is truncated, empty, not Zstandard, or followed by other bytes (#132). |
| Usage errors | `--target` with `--all-targets`, a missing path, an unknown command, `--verify` with `--output`, and `scan` without a path or with a file it does not read exit with 2. |

TypeScript 6 resolves `build-gates/compile-time` with `moduleResolution:
'node10'` too, through the package's file layout rather than its exports.

`doctor` is also checked with Rspack and ESLint configs, in their own
checks, and runs without failures in the pnpm check's Webpack app. Yarn's bin links, and `doctor` with Rollup, esbuild, and Jest configs are not
tested.

### TypeScript 7

TypeScript 7, the native compiler, has no JavaScript compiler API. The
workspace stays on TypeScript 6 until the tools its checks use support 7
([#38](https://github.com/gooptaa/build-gates/issues/38)), so
`npm run test:typescript7` installs TypeScript 7 into its own consumer, at the
version in `fixtures/consumer/typescript7/package.json`.

| Check | Result |
| --- | --- |
| Types | The RFC-001 TypeScript and TSX sources and a `defineConfig` config with `checkJs` type-check under `bundler`, `node16`, and `nodenext`. `env()` with no name fails with `TS2555`. With a config registered (#145), a name outside it fails with `TS2345`: an ES module or CommonJS config, two configs, and names written out. |
| `doctor` | With a source that imports `build-gates/compile-time`, `tsc --listFilesOnly` resolves it, and doctor reports `ok`. With an import tsc cannot resolve (`moduleSuffixes: ['.native']`, which tsc reports as `TS2307`), it fails and names the importing file, since `--listFilesOnly` reports no error for it. With no import, it reads `moduleResolution` from `tsc --showConfig` and says so. `moduleResolution: 'classic'` (`TS5108`, removed in 7) and a config that extends a missing file (`TS5083`) fail with tsc's error. |

Before this check, `doctor` crashed with a `TypeError` in a project with
TypeScript 7.

### Vite 7, Jest 29 and esbuild 0.25 to 0.27

The workspace and both host sets have Vite 8, Jest 30 and esbuild 0.28. `npm run test:previous`
(#153) installs the previous majors into the consumers of the existing checks
and runs those checks unchanged: the newest releases, in
`fixtures/consumer/previous/package.json`, with the newest host set, and the
oldest, 7.0.0 and 29.0.0, with the oldest set. For esbuild, 0.25.12, 0.26.0 and
0.27.7 run with the newest set and 0.25.0 with the oldest; `hosts.json` lists them.

| Check | With |
| --- | --- |
| The Vite check: builds, workers, the dev server, watch, source maps, and the builds with the plugin missing or skipped | Vite 7 |
| The Vitest check | Vitest 5 on Vite 7 |
| The contract's four Vite profiles and the library cases | Vite 7 |
| The Jest check, with `babel-jest`, `@swc/jest` and `ts-jest` in CommonJS and ESM, and the runs with the transformer removed | Jest 29, with Babel 7, which its `babel-jest` needs |
| The esbuild check: the build script, watch and rebuild, `write: false`, syntax, and the builds with the plugin missing or skipped | esbuild 0.25, 0.26 and 0.27 |
| The contract's four esbuild profiles and the library cases | esbuild 0.25, 0.26 and 0.27 |

No plugin code changed for any of them. esbuild before 0.25.7 can't parse
`import defer`, with or without the plugin, so the check leaves that case out
there. Without the plugin, Vite 7 can word the
failure as `No known conditions for "./compile-time" specifier in "build-gates"
package`. npm installs `build-gates` beside Vite 7.0.0 and 7.3.8, which bring
their own older esbuild, without `--legacy-peer-deps`. The optimizer, groups,
browser and framework checks run with Vite 8 and esbuild 0.28 only, and the package manager
checks don't include these versions.

### Rollup 5

Rollup 5 requires Node 22.22.0, above the Node 22 floor Build Gates
supports, so the workspace and the newest host set stay on Rollup 4.
`npm run test:rollup5` runs the Rollup check (`npm run test:rollup`) with the
Rollup version in `fixtures/consumer/rollup5/package.json` installed in the
consumer, with the newest hosts, on each Node release in the matrix that
satisfies Rollup 5's `engines` (all but 22.18.0). It prints
that it skipped on the others, and fails if Rollup's Node floor changes.

| Check | Result |
| --- | --- |
| CLI | E2 and E3 builds pass. The plugin removed, a missing or unknown target, an excluded module that imports the compile-time API, and the plugin added twice (`BG301`) fail without output. |
| Source map | Tokens after replaced calls map to their original line and column. |
| `cache` and watch | Cached modules recompile for each target, config, and group membership. Config edits and deletion fail rebuilds without output, and a fix recovers. |
| Manifest | Each of two outputs from one bundle has a manifest for the target. |

The contract, optimizer, and browser checks run with Rollup 4. With
Rollup 5.0.2 in the workspace, on Node 24.23.0, `npm test` passed as well
(#101).

`npm run test:cli` also runs `validate`, `test`, `doctor`, `scan` and
`report --verify` with `--format json` and `--format github` (issue #149). It
parses all of stdout as one document, compares its fields, and asserts the exit
code of each kind of failure. The annotations were checked as text, not in a
GitHub pull request.

## Build manifest

With the `manifest` option ([ADR 0009](adr/0009-build-manifest.md)), every
contract profile (Webpack, Rspack, Rollup, esbuild, and a Vite SSR build,
each with JavaScript, JSX, TypeScript, and TSX entries) writes
`meta/build-gates.json` with a source revision for E2 and E3 builds. Each is
byte for byte what `build-gates report` prints for the same target and
revision, and `report --verify` accepts it for its target and rejects it for
the other. The no-target, unknown-target, and compiler-diagnostic cases have
the option too, and write no manifest. A build without the option writes
none. A manifest named like the build's own output file fails with `BG301`
and leaves that output unreplaced.

`npm run test:vite` checks a client `vite build` with `manifest: true`, which
writes `build-gates.json`. `npm run test:esbuild` checks that with
`write: false` the manifest is in `outputFiles` and not on disk, and that the
option without `outdir` or `outfile` fails with `BG301`. The result has no
`metafile` unless the build asks for one. Three builds that run in parallel
with `write: false` each list all three outputs, and a manifest that their
caller garbled is whole after the process exits (#165). By hand, on macOS with
Node 24.23.0, tsup 9 and esbuild 0.28 with `legalComments: 'none'`, 50 builds
of two formats and 150 of three each left a manifest with every format, and an
app for another target failed with `BG302` on each of two formats. tsup is not
part of the automated checks.

When a lower target source named another target, the manifest also records
`targetSource` and `overridden` (#63). `npm run test:core` checks the fields,
and that a source that agrees adds nothing; `npm run test:esbuild` checks
them in a build.

`npm run test:rollup` writes one bundle to an ES and a CommonJS output
directory, and each gets a manifest for the target. Watch-mode manifests are
not tested.

## Environment groups

[ADR 0013](adr/0013-environment-groups.md). Besides the
[contract checks'](#contract-checks) group case, every host that keeps
compiled modules between builds is checked with a group membership change:
the examples' `env('E3')` is written as `env('NEW')`, an E3 build with
`NEW: ['E3']` has the new checkout, and after the config changes to
`NEW: ['E2']`, the next E3 build or test run must not.

| Host | Check |
| --- | --- |
| Webpack | The filesystem cache, reused for the first config, and a watch session. |
| Rspack | The persistent cache, reused for the first config, and a watch session. |
| Rollup | The `cache` option, and a watch session. |
| esbuild | `context().rebuild()`. |
| Vite | The dev server serves the new result. |
| Vitest | `vitest run` with its module cache, which outlives the process, and watch mode. |
| Jest | The shared cache, with Babel and SWC, in CommonJS and ESM. |

With the config digest made to ignore groups, the Rollup, Vitest, and Jest
checks fail: those caches are keyed by the digest. Webpack also tracks the
config file as a build dependency, so it rebuilt regardless.

`npm run test:groups` installs the packed package with Webpack into a copy
of [examples/groups](../examples/groups/README.md), whose config has two
groups, `TEST: ['DEV', 'QA']` and `E3: ['E3-A', 'E3-B']`, and whose source
gates on `env('E3')`, `env('E3', 'QA')`, and `env('TEST')`.

| Check | Result |
| --- | --- |
| DEV, QA, E3-A, and E3-B builds | Each prints its result, contains neither `build-gates/compile-time` nor an `env(` call, and keeps only its own branch of each gate. Its manifest records the target and the groups, and passes `report --verify` for its target and fails for another. |
| Failures | A group as the target fails with `BG002`, no target with `BG001`, a group member that is not an environment with `BG003`, and `env('E4')` with `BG102`; the build with the plugin removed fails resolving `build-gates/compile-time`. None writes the bundle. |
| `validate --all-targets` | Checks the four environments, and neither group. |

`npm run test:cli` checks that `validate --all-targets` and `test` run
environments only, that a group as `--target` fails with `BG002` before
anything runs, that `doctor` lists the groups, and that `report --verify`
rejects a manifest after a membership change. `npm run test:eslint` checks
both nesting rules with groups. `npm run test:consumer` (TypeScript 6) and
`npm run test:typescript7` check that a config with groups type-checks with
`defineConfig`, and that a member that is not an environment, a group in a
group, and a group named like an environment are type errors.

## Recipes

`npm run test:recipes` writes each code block of the
[recipes guide](guide/recipes.md) that names its file into a consumer app, and
builds it.

| Case | Result |
| --- | --- |
| Webpack with `DefinePlugin` and `env()` from one variable | Both agree in dev, QA and production, and the other targets' code is gone. Without the variable the build fails with `BG001`. |
| Vite with the target from `--mode` | The gated page, component, stylesheet and image are only in their targets' builds. A mode that is not an environment fails with `BG002`, and the build with the plugin removed fails to resolve the import. |
| A stylesheet or image imported at the top of a file, or an image through `new URL()`, used only by a removed branch | Vite keeps it in the output, as the guide warns. |
| `build-gates test --all-targets -- vitest run` | The test file passes for every target, and `describe.runIf(env('prod'))` runs only in production. |

## Tools that run a supported bundler

`npm run test:tools` builds with the configs in the
[setup guide](guide/more-bundlers.md) (#154). The
versions are in `fixtures/consumer/tools/package.json`.

| Case | Result |
| --- | --- |
| Rsbuild, Rslib, Rolldown, tsdown and tsup, for two environments | Each output has only its environment's code, in every format, and the manifest lists every file. No target fails with `BG001`. |
| The same without the plugin, with `build-gates` as a dev dependency | Every build fails. |
| Rslib, tsdown and tsup without the plugin, with `build-gates` as a peer dependency | **The build passes and leaves the import in.** It fails with `autoExternal: false`, `deps.alwaysBundle` and `noExternal`. The guide says so. |
| Rslib with `bundle: false`, without the plugin | The build passes and leaves the import in. |
| tsup without `minify` or `treeshake` | Both branches of `env() ? a : b` stay in the output. |

## Next.js

`npm run test:next` builds an app with the config in the
[setup guide](guide/nextjs.md) and Next.js 16.5.3 (#152). It runs on Linux, macOS
and Windows, with the newest hosts. On Windows, Next.js loses the message of a build
without the plugin, which fails all the same (#211).

| Case | Result |
| --- | --- |
| `next build --webpack` for two environments, one after the other | The output and the served pages have only their own environment's code: server and client components, a module they share, a route handler, an edge page, the `pages` directory and `proxy.ts`. The three manifests name the target, and `scan --target` passes. |
| `next dev --webpack` | Compiles an edit, answers 500 with `BG002` when the config drops the target, and recovers. |
| No target; no plugin; Turbopack, with and without the `webpack` setting | Every build fails. |
| Two environments in one `distDir` | **The second build ships data that the first one's code computed,** from `unstable_cache`. The guide gives each its own. |

Turbopack isn't supported: it runs Webpack loaders but has no plugins, and the cache
keys, the watched config and the check for code compiled for another target all need one.

## Vue and Svelte components

`npm run test:components` builds with Vite 8 and the code in the
[setup guide](guide/components.md) (#151). The versions are in
`fixtures/consumer/components/package.json`. It runs with the newest hosts; earlier
versions of Vite and of the frameworks aren't tested.

| Case | Result |
| --- | --- |
| `env()` in a script, `v-if`, `{#if}`, `{{ }}`, an attribute, an event handler, a Vue style's `v-bind()`, and the Options API, in browser and server builds | Each environment ships only its own. |
| The plugin after the frameworks' plugins | The same. |
| Vue's `v-show`, and an imported boolean in a Vue template | **Every environment ships both.** The guide warns about them. |
| An imported boolean in Svelte's `{#if}` | Each environment ships only its own. |
| The dev server: an edit to a component, and a config without the environment | Serves the edit; answers with `BG102` and the position in the component. |
| Vitest, for two environments | Both render their own side. |
| Each of the builds above without the plugin | The build fails. |
| `env()` in a component with Rollup | The build fails with `BG301`. |

## Missing plugin messages

`npm run test:missing` runs Webpack, Rspack, Rollup, Vite (a browser and a server
build), Vitest, esbuild, Jest and Node.js on an app without the plugin. Every one
fails, on the newest and the oldest hosts, with the message that the
[errors guide](guide/errors.md#missing-integration) quotes (#146).

## Build time

`npm run test:performance` builds a generated app of 2,000 modules with every
bundler: 200 use `env()`, and 40 only mention the specifier in a comment. It counts
the modules that Build Gates parses (#159).

| Case | Result |
| --- | --- |
| First build with Webpack, Rspack, Rollup, esbuild and Vite | 240 modules parsed: each that names the specifier, once. |
| Rebuild with Webpack, Rspack, Rollup and esbuild | After an edit to a module with `env()`, that module only. After an edit to another, none. |

`npm run bench` also measures the time. The [guide](guide/performance.md) has the
results.

## Optimizer

`npm run test:optimizer` builds [one entry](../fixtures/consumer/optimizer/src)
with Webpack, Rspack, Rollup, esbuild, and a Vite SSR build, for E2 and E3 minified
and E2 unminified, runs each output, and asserts its output and which marker
strings remain. The entry uses a pure module, a module with a top-level side
effect, and a lazily imported module only behind `env('E3')`.

| Case | Result |
| --- | --- |
| Every build | The side-effect module's top-level code runs, for both targets. |
| Minified E2 | Every host removes the unselected branch, the unused pure module, the unused function of the side-effect module, and the module behind the false-branch `import()`. One output file. |
| E3 | Every host keeps all three modules. Webpack, Rspack, Rollup, and Vite emit the lazy module as a second file; esbuild, without `splitting`, inlines it. |
| Unminified E2 | Webpack and Rspack keep the unused function of the side-effect module, and esbuild keeps the unselected side of `false ? a : b`. Otherwise as minified. |
| Minified E2 with source maps | The code has no E3 branch, but every host's map has its text, in the original source. With Webpack's and Rspack's `nosources-source-map`, Rollup's and Vite's `sourcemapExcludeSources`, or esbuild's `sourcesContent: false`, the map has no E3 branch either, except with Vite 8.0.0, which rejects the option and keeps the sources (Rolldown added it in 1.0.0-rc.11, used from Vite 8.0.2). |

The removal cases (issue #28) build [one module per way of writing gated
code](../fixtures/consumer/optimizer/cases), 23 in all, with every host, for
E2 and E3, minified and unminified. Every E3 build keeps and prints every
case's E3-only text, and no E2 build prints any, on both host sets. Which
text remains in each E2 build is recorded in
[removal.json](../fixtures/consumer/optimizer/removal.json) for the newest
and oldest hosts; the [guide](guide/semantics.md#how-gated-code-is-written)
shows the newest, and the oldest where they differ, generated from that file
by `npm run test:optimizer -- --update`. A changed result fails the check.

These describe the bundlers, not Build Gates, which only replaces each
`env()` call; the [guide](guide/semantics.md) reports them to users.

## pnpm

`npm run test:pnpm` installs the packed package with pnpm into a workspace of
two apps, copies of the Webpack and Vite examples, with hoisting off and a
root config that lists only `E3`.

| Check | Result |
| --- | --- |
| Install | Nothing is hoisted to the workspace root or into pnpm's virtual store. Each app resolves its hosts at the tested version. |
| Builds | Each app builds E2 and E3 with its own config, not the root's. Each bundle holds the selected branch only. |
| Plugin removed, missing target | Each app fails resolving `build-gates/compile-time` without the plugin, and with `BG001` without a target. No output is written. |
| CLI | `pnpm exec build-gates` runs `validate --all-targets`, `doctor`, which finds the config and the host at its version, and `scan --forbid` in each app. |

## Yarn Plug'n'Play

`npm run test:yarn-pnp` installs the packed package with Yarn 4.19.0,
`nodeLinker: pnp` and `pnpMode: strict`, into a workspace of the same two
apps under a root config that lists only `E3`. The Vite app's `package.json`
has no `"type"`, so its ES module `build-gates.config.js` loads by Node's
syntax detection.

| Check | Result |
| --- | --- |
| Install | Yarn writes `.pnp.cjs` and no `node_modules` outside `.yarn/unplugged`. Each app resolves its hosts at the tested version. |
| Builds | Each app builds E2 and E3 with its own config, not the root's. Each bundle holds the selected branch only. |
| Plugin removed, missing target | Each app fails resolving `build-gates/compile-time` without the plugin, and with `BG001` without a target. No output is written. |
| CLI | `yarn exec build-gates` runs `validate --all-targets`, `doctor`, which finds the config and each host at its version, and `scan --forbid` in each app. |

Before issue #78, the Vite app's build failed with `BG006`: the adapters
loaded the config with `import()`, which PnP's loader sends down its
CommonJS path, where an ES module config fails as a `require()` cycle. The
CLI loaded it with `require` and accepted it. Both loaders now use
`require`, and with the earlier loader the check fails. Before issue #79,
`doctor` looked for hosts in `node_modules` and reported none installed;
with that lookup the check fails. Only Webpack and Vite are built under
Plug'n'Play. The other hosts are not tested with it.

The Webpack app builds with a memory cache. On Node 22.23.5 under
Plug'n'Play, a Webpack 5.113.0 build with a `filesystem` cache and an ES
module config crashes on a cold cache with `TypeError: Cannot read properties
of undefined`, at `require.cache` in Webpack's `FileSystemInfo`, with or
without Build Gates. Node 22.18.0, 24.11.0, and 24.23.0 build it.

## Bun

`npm run test:bun` installs the packed package with `bun install`, Bun
1.4.5, into a workspace of the same two apps under a root config that lists
only `E3`, and runs the hosts and the CLI with Node. Bun's runtime and its
bundler are not tested.

| Check | Result |
| --- | --- |
| Install | Bun writes `bun.lock` and uses its isolated layout: packages under `node_modules/.bun`, and nothing hoisted to the workspace root. Each app resolves its hosts at the tested version. |
| Builds | Each app builds E2 and E3 with its own config, not the root's. Each bundle holds the selected branch only. |
| Plugin removed, missing target | Each app fails resolving `build-gates/compile-time` without the plugin, and with `BG001` without a target. No output is written. |
| CLI | `build-gates` runs `validate --all-targets`, `doctor`, which finds the config and the host at its version, and `scan --forbid` in each app. |

## Module Federation

`npm run test:federation` builds a host and a remote for Node from
[a fixture](../fixtures/consumer/federation), each with `manifest: true`,
once with Webpack and once with Rspack, whose `ModuleFederationPlugin` needs
`@module-federation/runtime-tools`. The remote exposes a module that loads a
second chunk. Host and remote share a workspace package that uses `env()`,
as a singleton. Every check passes with each bundler.

| Check | Result |
| --- | --- |
| E2 and E3 | For each target, the remote entry, its chunks, and the host contain only that target's text, and `scan --forbid` finds no text from the other target. Each manifest passes `report --verify` for its target. The host prints every part for its target. |
| E3 host, E2 remote | The host's output holds only E3 code. At run time it prints the E2 remote, and the E2 copy of the shared module from its own code too: with equal versions, Webpack's share scope, and Rspack's federation runtime, pick the copy from the container with the greater `uniqueName`. `report --verify` rejects the remote's manifest for E3. |
| Plugin removed, missing target | The remote and the host, each built on its own with the rest of its federation config, fail resolving `build-gates/compile-time` without the plugin, and with `BG001` without a target. No output is written. |

## Nx

`npm run test:nx` puts four copies of the Webpack example in an Nx
workspace. The `nx:run-commands` build target of one declares the inputs and
outputs in the [setup guide](guide/monorepos.md);
another declares only its files. The last two have no config of their own and
use the workspace root's: one declares it as the guide says, as
`{workspaceRoot}/build-gates.config.js`, and the other declares the per-app
path. A file outside the outputs counts the builds that ran.

| Check | Result |
| --- | --- |
| With the guide's inputs | E2 then E3 both run. E2 again is restored from the cache. A config edit runs the build again. |
| With only the project's files | E3 after E2 restores the E2 build, which prints `E2: classic checkout`. |
| Root config, declared | An edit to the root config runs the build again. |
| Root config, per-app path declared | An edit to the root config restores the old build. |
| `build-gates doctor` | Reports `ok` for the guide's inputs in each project that uses them. It warns for the per-app path in the project that uses the root's config, naming `"{workspaceRoot}/build-gates.config.js"`, and for the project whose target leaves out `BUILD_GATES_TARGET`. With a root config that imports `shared/environments.js`, it warns that no input covers that file and names `"{workspaceRoot}/shared/environments.js"`. Without that input, an edit to the file restores the old build; with it, doctor reports `ok` and the edit runs the build again (#62). |

## Turborepo

`npm run test:turborepo` puts seven copies of the Webpack example in an npm
workspace, built with `turbo run build` and its local cache. One task
declares the `env`, `inputs`, and `outputs` in the
[setup guide](guide/monorepos.md) and writes
each target to its own directory. Three others each leave out one part of the
task, and the fifth has the guide's task without the plugin. The last two
have no config of their own and use the workspace root's: one declares it as
the guide says, as `$TURBO_ROOT$/build-gates.config.js`, and the other
declares the per-app path. A file outside the outputs counts the builds that
ran.

| Check | Result |
| --- | --- |
| With the guide's task | E2 then E3 both run. E2 and E3 again are restored from the cache, each into its own directory. A config edit runs the build again. |
| Target not declared | Strict env mode, the default, keeps `BUILD_GATES_TARGET` from the task, which fails with `BG001` without output. |
| Target in `passThroughEnv` only | E3 after E2 restores the E2 build, which prints `E2: classic checkout`. |
| Plugin removed | With the guide's task, the build fails resolving `build-gates/compile-time`, without output, and fails again on the next run: Turborepo does not cache the failure. |
| One output directory for every target | Each build cleans the directory, but restoring the E2 build after an E3 build leaves the E3 build's files next to it. |
| Root config, declared | An edit to the root config runs the build again. |
| Root config, per-app path declared | An edit to the root config restores the old build. |
| `build-gates doctor` | Reports `ok` for the guide's task in each package that uses it. It warns for the per-app path in the package that uses the root's config, naming `"$TURBO_ROOT$/build-gates.config.js"`, and for the packages whose task leaves `BUILD_GATES_TARGET` out of `env` or only passes it through. With a root config that imports `shared/environments.js`, it warns that no input covers that file and names `"$TURBO_ROOT$/shared/environments.js"`. Without that input, an edit to the file restores the old build; with it, doctor reports `ok` and the edit runs the build again (#62). |

## Package

Every consumer check installs `build-gates` from a tarball packed by
`scripts/pack-package.mjs`, which fails if a file from `files` is missing or
any other file is included. Packing the same sources twice gives the same
integrity hash. `npm run test:release` runs the release workflow's script
steps on every change: the tag and version check, and packing twice into a
directory that does not exist yet, to the same integrity. It also checks
every `run:` script in the workflows with `bash -n`. With `BUILD_GATES_PACKAGE` set to the release candidate, the
whole suite and the browser checks pass against it; a tarball with an added
`.env` fails with `unexpected files: .env`, and an unpublished version fails
with `E404`. The release workflow runs the CI matrix against the tarball it
stages for approval, and `npm test` against the published version, which also requires
its integrity to match the registry's ([ADR 0011](adr/0011-release-and-distribution.md)).
