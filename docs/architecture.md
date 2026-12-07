# Architecture

Build Gates is a compiler with a family of integrations. Applications write
one compile-time predicate API and select one configured target per invocation.
Build and test hosts invoke the same compiler. The CLI uses the same configuration
and target rules to validate and orchestrate those invocations.

## Workspace layout

Use one monorepo. Add workspace packages as their first executable use lands.

| Path | Responsibility |
| --- | --- |
| `packages/core/` | Validate and normalize configuration and targets. Resolve imported bindings, transform predicates, and produce diagnostics and source maps. |
| `packages/build-gates/` | Own the stable application-facing compile-time import and configuration API: `build-gates/compile-time` and `build-gates/config`. |
| `packages/adapter-<host>/` | Integrate the shared compiler with one host. Own hook and loader ordering, file coverage, error propagation, and watch or cache behavior. |
| `packages/cli/` | Expose target validation, matrix execution, and diagnostics for setup and release workflows. The command ships as the `build-gates` package's `bin` for now ([ADR 0008](adr/0008-cli.md)). |
| `fixtures/consumer/` | Exercise packed artifacts in real consumers with independent host configuration and shared scenario inputs where useful. |
| `examples/` | Demonstrate verified integrations with runnable applications. |

The compiler has no host dependencies. Each adapter owns only the dependencies
and peer requirements for its host. Share fixtures for semantic parity and keep
host-specific tests where the build lifecycle differs. Test adapters against
packed workspace artifacts in isolated consumers so workspace resolution cannot
mask missing files or incorrect exports.

## Public API and releases

Keep the application-facing import stable across tools. Applications install
one package, `build-gates`, which exposes `build-gates/compile-time`,
`build-gates/config`, and host integrations as subpaths with optional peer
dependencies ([ADR 0002](adr/0002-config-and-target-resolution.md)). Workspace
boundaries keep host dependencies out of the core. The core's source is copied
into `build-gates` when it is packed ([ADR 0004](adr/0004-webpack-adapter.md)).
The name, version channels, and release workflow are recorded in
[ADR 0011](adr/0011-release-and-distribution.md).

Start with one reproducible workspace install, one lockfile, and a root
verification command. Run core tests and the applicable host profiles in CI.
Ship documented compatibility ranges only after a packed consumer passes
the relevant release checks. Expand the matrix as each integration earns support.

## Integration contract

Webpack, Rollup, esbuild, Vite, Rspack, and Jest share predicate semantics,
configuration validation, and diagnostic meanings. Each host must prove target
selection, transformation, artifact or test behavior, and missing-integration
failure through its normal commands. Include cache isolation when the host
caches transforms and configuration invalidation when it supports watch mode.
Report optimizer behavior separately from compiler correctness.

See the [roadmap](roadmap.md) for sequencing and the [compatibility record](compatibility.md)
for the support matrix.
