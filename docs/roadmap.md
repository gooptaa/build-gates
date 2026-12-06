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

## Next work package — browser integration tests (TEST-BROWSER)

Add Playwright checks for behavior that only a browser shows. The packed-consumer
checks in Node remain the primary gates; browser checks cover what they cannot.

- Run each host's E2 and E3 builds in Chromium and assert the rendered result,
  replacing the stub `document` in the Vite check.
- Vite dev server: a config edit reloads the page, `BG102` and `BG003` appear in
  the error overlay, restoring the config recovers, and a source edit updates
  the module.
- esbuild `serve`: live reload after config and source edits.
- Source maps: through the Chrome DevTools Protocol, a thrown error's stack
  points to the original line.
- Chromium only, with a cached browser download, in a separate CI job.

## Subsequent milestones

1. **Bundler coverage.** Add Rspack with its own compatibility
   milestone and lifecycle tests, and verify `vite build --watch`.
2. **Test integration.** Add Jest with explicit targets, existing transformer
   composition, cache isolation, and omission tests for each supported module mode.
3. **CLI and release workflows.** Add target-matrix validation, diagnostics for
   project setup, and artifact provenance. Decide how `--target` and `--config`
   reach host processes started by the CLI.
4. **Beta and npm publication.** Resolve the npm distribution shape,
   verify packed installs in isolated consumers, document supported versions and
   optimizer limits, and meet the seed's beta acceptance criteria.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
