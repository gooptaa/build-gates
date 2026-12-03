# Roadmap

## Current checkpoint

Build Gates is in the foundation phase of the [workspace architecture](architecture.md). The
original seed is retained locally and the public design seed preserves its
technical requirements and proposals. `build-gates` is the GitHub repository
name and remains a working npm name. The public npm registry returned HTTP 404
on December 3, 2026. Package ownership and trademark suitability are open.

The maintainer's license choice is pending. Select and record the Node version,
workspace tooling, lockfile, and CI commands with the first executable fixture,
so the chosen checks can run from a clean checkout.

## Next work package — RFC-001

Prove the compile-only module contract in a small consumer of a locally packed
prototype. Read [seed sections 9 and 10](design-seed.md#9-the-fail-loud-compilation-contract)
before choosing the fixture design.

1. Create declarations for the compile-time entry point and exercise the
   consumer's TypeScript resolution using a packed install.
2. Use a reachable predicate and observable branch markers. Try two explicit
   targets with a minimal transformer. Confirm the expected marker for each
   target and inspect emitted artifacts for residual imports and calls.
3. Run the equivalent production build with the adapter omitted and with it
   attached to the wrong file type. Require a nonzero exit and check for a
   shippable artifact. Reject missing and invalid targets with the adapter enabled.
4. Start with one production bundler and expand the spike to Webpack, Rollup,
   and esbuild. Probe externalization, optimization and transpile ordering.
   Record dev, watch and Jest behavior for each profile proposed for support.
5. Update [compatibility](compatibility.md) with exact versions, commands,
   diagnostics, and artifact observations. Write an ADR accepting or revising
   the package-entry design. A successful build with a residual compile-time
   dependency blocks the affected support claim.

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
6. **Beta and npm publication.** Resolve license and distribution decisions,
   verify packed installs in isolated consumers, document supported versions and
   optimizer limits, and meet the seed's beta acceptance criteria.

See [seed sections 20–23](design-seed.md#20-phased-implementation-roadmap)
for work package identifiers, release gates, and open design decisions.
