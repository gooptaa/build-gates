# Architecture

Build Gates is a compiler with a family of integrations. Applications write
one compile-time predicate API and select one configured target per invocation.
Build and test hosts invoke the same compiler. The CLI uses the same configuration
and target rules to validate and orchestrate those invocations.

## Workspace layout

| Path | Responsibility |
| --- | --- |
| `packages/core/` | Validate and normalize configuration and targets. Resolve imported bindings, transform predicates, and produce diagnostics, source maps, and build manifests. Not published: its source is copied into `build-gates` when it is packed ([ADR 0004](adr/0004-webpack-adapter.md)). |
| `packages/build-gates/` | The published package. The application-facing `build-gates/compile-time` and `build-gates/config`, one subpath per host (`webpack`, which Rspack also uses, `rollup`, `vite`, which Vitest also uses, `esbuild`, `jest`, `eslint`), and the `build-gates` CLI ([ADR 0008](adr/0008-cli.md)). |
| `fixtures/consumer/` | Exercise the packed package in real consumers with independent host configuration and shared scenario inputs where useful. |
| `fixtures/browser/` | Run the built pages, dev servers, and source maps in headless Chromium. |
| `examples/` | Runnable applications for each verified integration. |
| `site/` | Builds the documentation site from `docs/guide`. |
| `scripts/` | Packing, release, audit, workflow, and docs checks. |

The compiler has no host dependencies. Each host integration owns only its
hook and loader ordering, file coverage, error propagation, and watch or cache
behavior, and declares its host as an optional peer dependency. Share fixtures
for semantic parity and keep host-specific tests where the build lifecycle
differs. Test integrations against the packed package in isolated consumers so
workspace resolution cannot mask missing files or incorrect exports.

## Public API and releases

Keep the application-facing import stable across tools. Applications install
one package, `build-gates`, which exposes `build-gates/compile-time`,
`build-gates/config`, and host integrations as subpaths with optional peer
dependencies ([ADR 0002](adr/0002-config-and-target-resolution.md)). The name,
version channels, and release workflow are recorded in
[ADR 0011](adr/0011-release-and-distribution.md), and the supported versions
in [ADR 0010](adr/0010-supported-versions.md).

## Integration contract

Webpack, Rspack, Rollup, Vite, Vitest, esbuild, and Jest share predicate semantics,
configuration validation, and diagnostic meanings. Each host must prove target
selection, transformation, artifact or test behavior, and missing-integration
failure through its normal commands. Include cache isolation when the host
caches transforms and configuration invalidation when it supports watch mode.
Report optimizer behavior separately from compiler correctness. A host is
supported only when its packed consumer check also runs the same build with
the integration removed and sees it fail. Host behavior an integration relies
on, and how each undocumented dependency is protected, is listed in
[ADR 0015](adr/0015-host-behavior.md).

## Principles

1. **Safety beats expressive power.** Giving up arbitrary source-region
   removal is acceptable to prevent silent integration failures.
2. **Not runtime feature flags.** The point is compile-time evaluation and
   optimized output.
3. **Ordinary language semantics over custom syntax.** JavaScript already
   gives composition, nesting, and short-circuit logic.
4. **Compilers own correctness; linters help editors.** Never move a required
   validation into optional tooling such as the ESLint plugin or `doctor`.
5. **Shared core, thin integrations.** No duplicate logic for environments or
   predicate semantics.
6. **Measure the bundlers.** Replacing a predicate is not the same as removing
   a module.
7. **The negative test is a feature.** Every integration demonstrates what
   happens when it is missing.
8. **Design for the engineer who reads nothing.** Defaults and integration
   contracts make incorrect use hard to ship.

## Security boundaries

- A compile-time target is not runtime authorization. Do not gate secrets,
  access control, or server privileges on it alone.
- Disabled code can remain in source maps, package sources, and installed
  tarballs even when the bundle drops it
  ([semantics](guide/semantics.md#source-maps-contain-removed-code)). Code
  removal is not a security control.
- Targets are release control data: they are explicit, never inferred from
  shell state, and recorded in the [build manifest](adr/0009-build-manifest.md)
  when enabled.
- Source is parsed, never evaluated. A `.js` config file is code the build
  runs, with the build's privileges.
- The compiler makes no network requests and collects no telemetry.

[What Build Gates guarantees](guide/guarantees.md) applies these to each
check, and lists what Build Gates relies on hosts, task runners, and users for.

See the [roadmap](roadmap.md) for what comes next and the
[compatibility record](compatibility.md) for the support matrix.
