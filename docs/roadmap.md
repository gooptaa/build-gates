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

## Next work package — first production adapter (ADAPTER-001 and ADAPTER-002)

Ship the first host integration as a `build-gates` subpath. Webpack is the
recommended first host because its stock production profile already fails
without the adapter. Decide how core code ships inside `build-gates`. Add a
runnable example and prove, with a packed install, positive and negative builds,
chained source maps, watch invalidation and config reloading, and cache
isolation between targets and configs. Publish a supported version range only
for what the evidence covers.

## Subsequent milestones

1. **First production adapter.** Add a real consumer example and verify
   positive and negative builds, watch invalidation, config reloading, and target
   cache isolation. Decide whether core ships bundled in `build-gates` or as a
   published dependency.
2. **Bundler coverage.** Give Webpack, Rollup, and esbuild individual
   compatibility milestones. Add Vite and Rspack profiles with dedicated
   lifecycle tests, including Vite dev and build behavior.
3. **Test integration.** Add Jest with explicit targets, existing transformer
   composition, cache isolation, and omission tests for each supported module mode.
4. **CLI and release workflows.** Add target-matrix validation, diagnostics for
   project setup, and artifact provenance. Decide how `--target` and `--config`
   reach host processes started by the CLI.
5. **Beta and npm publication.** Resolve the npm distribution shape,
   verify packed installs in isolated consumers, document supported versions and
   optimizer limits, and meet the seed's beta acceptance criteria.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
