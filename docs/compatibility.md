# Compatibility

RFC-001 tests a packed prototype installed (`--prefer-offline`) in a temporary
consumer outside the workspace. Run `npm ci` and `npm test` from the repository root on Node 24.23.0.
The test runner uses real tool APIs and the TypeScript, Node, and Jest CLI entry
points. These are fixture results for pinned versions. Supported version ranges
will come with production adapters.

| Profile | RFC-001 result |
| --- | --- |
| TypeScript 6.0.3, `bundler` and `nodenext` | `noEmit` accepts the TS and TSX files. ESM and CommonJS transpilation preserve a runtime-visible dependency. |
| Node 24.23.0, ESM and CommonJS | Direct `import` and `require` exit nonzero with `ERR_PACKAGE_PATH_NOT_EXPORTED`. |
| Webpack 5.113.0, production mode, Node target | Minified configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| esbuild 0.28.2, bundled/minified, Node platform | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| Rollup 4.69.3 + node-resolve 16.0.3, CommonJS output, fatal unresolved imports | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. A configured watch session rebuilds after a source edit. |
| Rollup 4.69.3 + node-resolve 16.0.3, default warning policy | Omitted integration emits `UNRESOLVED_IMPORT` warnings and writes a bundle with a residual import. This profile fails the contract. |
| Jest 30.5.2, CommonJS and ESM, cache disabled | Both targets pass with the fixture transformer. Omitting or skipping the Build Gates step fails resolution. Missing and invalid targets fail validation. |
| Vite 8.4.1, dev server | A configured TS module request returns HTTP 200 with the transformed code. An omitted-integration request fails import analysis with HTTP 500. |
| Vite production build, Rspack, CLI | Pending. |

Positive bundler cases run the emitted artifact for E2 and E3, check the
observed marker, and inspect the bundle for a residual import or `env` call.
Negative cases distinguish resolution errors from target errors and check that
the build did not write the unique output file. Exact host options and commands
are in the [fixture runner](../fixtures/consumer/rfc-001/check.mjs) and
[bundler profiles](../fixtures/consumer/rfc-001/bundlers.mjs).

All three production bundlers can emit an artifact containing the unresolved
import if that specifier is explicitly externalized. Aliasing, persistent cache
isolation, watched configuration changes, browser bundle profiles, and
third-party Jest transformer composition still require evidence.

## RFC-002 config and target controls

The same fixture writes `build-gates.config.js` in the consumer root using
`defineConfig` from the packed `build-gates/config`. Each host resolves it
through `@build-gates/core` with the target supplied as the adapter option and
an empty environment, so the developer's shell cannot affect results.

| Check | Result on Node 24.23.0 |
| --- | --- |
| `build-gates/config` in the packed consumer | Node ESM `import` and CommonJS `require` load `defineConfig`. TypeScript 6.0.3 type-checks the config with `checkJs` under `bundler` and `nodenext`. |
| Webpack, esbuild, strict Rollup, Jest CommonJS and ESM | E2 and E3 builds pass using the discovered config. A missing target fails with `BG001`, `E99` and `e3` fail with `BG002`, an explicit config with duplicate names fails with `BG003`, and a missing explicit config fails with `BG004`. No failed case writes an artifact. |
| Core unit tests (`npm run test:core`) | Config validation, discovery from `.js`, `.mjs`, `.cjs`, and `package.json`, parent search, ambiguity, load failures, target precedence, and cache keys pass. |

Config reloading in watch mode and persistent cache isolation are not yet
exercised in a host.

## Compiler MVP

Since the compiler MVP, every fixture host runs `transform` from
`@build-gates/core` (Babel parser and traverse 8.1.5, magic-string 1.4.5)
instead of the RFC-001 text rewrite. The fixture plugins and loaders are test
harnesses, not production adapters.

| Check | Result on Node 24.23.0 |
| --- | --- |
| Webpack, esbuild, strict Rollup, Jest CommonJS and ESM | All RFC-001 and RFC-002 cases still pass with compiler output. With a config that omits `E3`, the sources' `env('E3')` call fails each host with `BG102` and no artifact. Webpack and Rollup receive the compiler's source map. |
| Vite 8.4.1 dev server | The configured request serves compiler output with `true ? "marker-E3"`. |
| Compiler unit tests (`npm run test:core`) | Binding resolution, aliases, shadowing, JSX and TSX, value contexts, every `BG101`–`BG104` form, and source-map positions after edits pass. |

Host-level source-map chaining for these harness profiles is not verified.

## Webpack adapter

`npm run test:webpack` packs `build-gates`, installs it with `--prefer-offline` into a
copy of [examples/webpack](../examples/webpack/README.md) outside the
workspace, and runs the webpack CLI. Every build writes to a fresh output
directory. The RFC-001 Webpack profile also uses the packed `BuildGatesPlugin`.

**Supported:** Webpack 5.113.0 with webpack-cli 7.3.1 on Node 24.23.0, production
mode or `optimization.emitOnErrors: false`, `target: 'node'`, JavaScript
sources, and the filesystem or memory cache.

| Check | Result |
| --- | --- |
| E2 and E3 production builds | Exit 0. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. The minifier removes the unselected branch. |
| Target sources | `BUILD_GATES_TARGET` alone selects E2. With `--env target=E3` and `BUILD_GATES_TARGET=E2`, the bundle is E3. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed, production | Fails resolving `build-gates/compile-time`. No output is written. |
| Build Gates error, development | A config without `E0`–`E2` fails with `BG102`. No output is written. |
| Plugin removed, development | Fails with a resolution error, but Webpack still writes the bundle. Outside the supported profile. |
| Source maps | In a development build, the token after a replaced `env()` call on the same line and the selected branch body map to their original line and column in `src/checkout.js`, with the original source content. |
| Filesystem cache | E2, E3, E2, E3 builds sharing one cache directory each produce the correct bundle. Editing the config to drop `E0` fails with `BG102` despite the warm cache. Without the target in the cache version, or without the config build dependency, the suite fails. |
| Watch | After the initial build, editing the config to drop names fails the rebuild with `BG102`, a duplicate-name config fails with `BG003`, and deleting the config fails with `BG004`. None writes output. Restoring the config and editing source both rebuild correctly. |
| Watch resolution errors | With an entry that never uses Build Gates and no target, the build fails with `BG001` and writes nothing. A session started in the same process with a target missing from the config fails with `BG002`, then rebuilds correctly once the config is fixed. |
| RFC-001 profile (TS and TSX through a fixture transpiler) | All ten cases pass with the packed plugin, including the skipped case (`test: /\.feature$/`). |

TypeScript loaders after Build Gates (`ts-loader`, `babel-loader`), browser
targets, Rspack, and other Webpack 5 versions are not yet tested.

## Rollup adapter

`npm run test:rollup` packs `build-gates`, installs it with
`@rollup/plugin-node-resolve` 16.0.3 into a copy of
[examples/rollup](../examples/rollup/README.md), and runs the rollup CLI and
API. Every build writes to a fresh output file.

**Supported:** Rollup 4.69.3 on Node 24.23.0, with `buildGates()` before other
plugins and `onwarn: failOnUnresolvedImport`.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. Tree-shaking removes the unselected branch. |
| Target sources | `--environment BUILD_GATES_TARGET:E2` selects E2. `--configTarget E3` outranks `BUILD_GATES_TARGET=E2`. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed, supported profile | Fails on the unresolved `build-gates/compile-time` import. No output is written. |
| Plugin excluding the sources, stock warnings | The plugin fails resolution with `BG301`. No output is written. |
| Plugin removed, stock warnings | Writes a bundle with a residual import. Unsupported. |
| Source maps | Without tree-shaking, the token after a replaced call on the same line and the branch body map to their original line and column, with the original source content. |
| `cache` option | E2, E3, E2 builds passing the previous build's cache each produce the correct bundle. A config edit fails with `BG102` despite the cache. A plugin after Build Gates can still request recompilation of a cached module. Without the cache-key check, the E3 build reused the E2 module. |
| No Build Gates module, no target | Fails with `BG001` and no output. |
| Watch | Config edits fail rebuilds with `BG102` and `BG003`, and deleting the config fails with `BG004`. None writes output. Restoring the config and editing source both rebuild correctly. |

## Vite adapter

`npm run test:vite` installs the packed package into a copy of
[examples/vite](../examples/vite/README.md) and runs `vite build` and the dev
server. Each build writes to a fresh directory, and the entry chunk runs in
Node with a minimal `document`.

**Supported:** Vite 8.4.1 (Rolldown 1.3.4) on Node 24.23.0, `vite build` and
the dev server, JavaScript sources.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0. The entry chunk renders the expected result and contains neither `build-gates/compile-time` nor an `env(` call. The minifier removes the unselected branch. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed | Fails resolving `build-gates/compile-time`. No output is written. |
| Plugin excluding the sources | Fails with `BG301`. No output is written. |
| Build source map | With `--minify false`, the selected branch maps to its original line and column, with the original source content. |
| Dev server | Serves the E3 module with an inline source map: the token after a replaced call and the branch body map to their original positions. Config edits are served as `BG102` and `BG003` errors, deleting the config as `BG004`, and restoring it recovers. |
| Dev server without a target | Fails to start with `BG001`. |

`vite build --watch`, SSR, framework plugins (React, Vue), TypeScript sources,
and other Vite and Rollup versions are not yet tested. The RFC-001 Rollup and
Vite profiles still use the fixture plugin.

For future results, record the fixture, exact versions and options, commands,
exit status or host error, diagnostic, and artifact inspection.

## esbuild adapter

`npm run test:esbuild` packs `build-gates`, installs it with esbuild 0.28.2 into
a copy of [examples/esbuild](../examples/esbuild/README.md), and runs its build
script and the esbuild API. Every build writes to a fresh output file.

**Supported:** esbuild 0.28.2 on Node 24.23.0, `bundle: true`, with
`buildGates()` before plugins that load JavaScript or TypeScript files.

| Check | Result |
| --- | --- |
| E2 and E3 builds | Exit 0 with no warnings. Bundles print the expected result and contain neither `build-gates/compile-time` nor an `env(` call. Minification removes the unselected branch. |
| Target sources | `BUILD_GATES_TARGET=E2` selects E2. The `target` option E3 outranks `BUILD_GATES_TARGET=E2`. |
| Missing and unknown targets | No target fails with `BG001`; `E9` and `e3` fail with `BG002`. No output is written. |
| Plugin removed | Fails resolving `build-gates/compile-time`. No output is written. |
| Sources excluded, loaded first by another plugin, or `bundle: false` | Fails with `BG301`. No output is written. |
| Compiler diagnostics | A config without E2 fails with `BG102` at `src/checkout.js` and the line of the `env('E2')` call. No output is written. |
| Source maps | Unminified, the selected branch maps to its original line and column, with the original source content. |
| `context().rebuild()` | Config edits fail with `BG102` and `BG003`, deleting the config fails with `BG004`, and none writes output. Restoring the config and editing source rebuild correctly. A target from `BUILD_GATES_TARGET` that changes between rebuilds fails with `BG301`. |
| No Build Gates module, no target | Fails with `BG001` and no output. |
| Watch | Config edits fail rebuilds with `BG102` and `BG003`, and deleting the config fails with `BG004`. None writes output, and fixing recovers. An entry without Build Gates modules still rebuilds on a config edit. A first build without a target fails with `BG001`; recovering needs a restart. |

`serve` mode, TypeScript and JSX sources, other `onLoad` plugins beyond the
ordering check, and other esbuild versions are not yet tested. The RFC-001
esbuild profile still uses the fixture plugin.

## Browser checks

`npm run test:browser` installs the packed package into a copy of
[examples/vite](../examples/vite/README.md) and checks the results in headless
Chromium (Playwright 1.65.2). It runs in its own CI job.

| Check | Result |
| --- | --- |
| Builds for a browser target | Webpack (`target: 'web'`), Rollup (IIFE), esbuild (`platform: 'browser'`), and Vite build the page for E2 and E3. Each renders the expected result with no page or console errors. |
| Browser profiles without the adapter or target | Each of those profiles with the adapter removed fails resolving `build-gates/compile-time`; with no target it fails with `BG001`, and with `E9` with `BG002`. None writes `main.js` or `index.html`. The Rollup profile keeps `onwarn: failOnUnresolvedImport`; without it, the build with the adapter removed succeeds. |
| Vite dev server | A config edit reloads the page and shows `BG102`, then `BG003`, in the error overlay. Restoring the config renders the page and removes the overlay. A source edit updates the page. |
| esbuild `serve` | With esbuild's live-reload snippet, a source edit reloads the page. A broken config stops serving the bundle without reloading the page, and fixing it reloads. |
| Source maps in the browser | An error thrown on the same line as a replaced call is traced from Chromium's stack frame, through the source map Chromium reports over CDP, to its original line and column, for Webpack, Rollup, esbuild, and the Vite dev server. Without the Build Gates map, the frame maps to the compiled column. |

Other browsers, HMR that preserves module state, and framework plugins are not
yet tested.
