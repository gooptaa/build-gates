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

## Next work package — RFC-002

Specify and implement the shared config and target validation contract. Cover a
closed, case-sensitive environment set, duplicate and empty sets, and missing
or unknown targets. Document how hosts supply one explicit target, resolve the
config, and include both inputs in cache keys. Use the fixture's E2/E3 cases as
integration controls, and retain the Rollup warning-only case as a documented
boundary. The subsequent compiler work replaces the fixture rewrite with
scope-aware transformations.

## Subsequent milestones

1. **RFC-002 and compiler MVP.** Specify config and target semantics, then
   implement scope-aware predicate replacement, diagnostics, and source maps.
2. **First production adapter.** Add a real consumer example and verify
   positive and negative builds, watch invalidation, and target cache isolation.
3. **Bundler coverage.** Give Webpack, Rollup, and esbuild individual
   compatibility milestones. Add Vite and Rspack profiles with dedicated
   lifecycle tests, including Vite dev and build behavior.
4. **Test integration.** Add Jest with explicit targets, existing transformer
   composition, cache isolation, and omission tests for each supported module mode.
5. **CLI and release workflows.** Add target-matrix validation, diagnostics for
   project setup, and artifact provenance.
6. **Beta and npm publication.** Resolve the npm distribution shape,
   verify packed installs in isolated consumers, document supported versions and
   optimizer limits, and meet the seed's beta acceptance criteria.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
