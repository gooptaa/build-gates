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

## Next work package — compiler MVP (CORE-001 to CORE-003)

Replace the fixture's text rewrite with scope-aware transformation in
`packages/core`. Identify imports from `build-gates/compile-time` by binding,
including aliases and shadowing. Replace valid `env('NAME')` calls with Boolean
literals, remove the import, and reject unsupported uses with `BG1xx`
diagnostics. Produce source maps. Take the target and environments from the
`resolveBuildGates` result, and keep the fixture's positive and negative cases
passing.

## Subsequent milestones

1. **Compiler MVP.** Implement scope-aware predicate replacement, diagnostics,
   and source maps, including JSX and TSX parsing.
2. **First production adapter.** Add a real consumer example and verify
   positive and negative builds, watch invalidation, config reloading, and target
   cache isolation. Decide whether core ships bundled in `build-gates` or as a
   published dependency.
3. **Bundler coverage.** Give Webpack, Rollup, and esbuild individual
   compatibility milestones. Add Vite and Rspack profiles with dedicated
   lifecycle tests, including Vite dev and build behavior.
4. **Test integration.** Add Jest with explicit targets, existing transformer
   composition, cache isolation, and omission tests for each supported module mode.
5. **CLI and release workflows.** Add target-matrix validation, diagnostics for
   project setup, and artifact provenance. Decide how `--target` and `--config`
   reach host processes started by the CLI.
6. **Beta and npm publication.** Resolve the npm distribution shape,
   verify packed installs in isolated consumers, document supported versions and
   optimizer limits, and meet the seed's beta acceptance criteria.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
