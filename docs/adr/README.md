# Architecture decisions

Use numbered files such as `0001-compile-time-entry-point.md`. Include status,
context, decision, alternatives, consequences, and links to reproducible
evidence. Mark superseded decisions and link to their replacements.

Some ADRs cite sections of the design seed, the project's original design
document. It was retired once its open decisions were recorded here; its last
version is in the git history as `docs/design-seed.md`, and its principles
and security boundaries are in the [architecture](../architecture.md).

- [ADR 0001](0001-compile-time-entry-point.md) records the compile-time package
  entry decision and its tested limits.
- [ADR 0002](0002-config-and-target-resolution.md) records config discovery,
  target precedence, diagnostics, cache inputs, and the package shape.
- [ADR 0003](0003-compiler-transform.md) records the compiler's parser and
  editing stack, predicate semantics, and diagnostics.
- [ADR 0004](0004-webpack-adapter.md) records the Webpack plugin, its cache and
  watch behavior, and how the core ships inside `build-gates`.
- [ADR 0005](0005-rollup-vite-adapter.md) records the shared Rollup and Vite
  plugin, the strict Rollup profile, and dev-server config reloading.
- [ADR 0006](0006-esbuild-adapter.md) records the esbuild plugin, how it
  composes with other `onLoad` plugins, and watch behavior.
- [ADR 0007](0007-jest-transformer.md) records the Jest transformer, how it
  composes with the project's transformer, and its cache key.
- [ADR 0008](0008-cli.md) records the `build-gates` command, what each
  command checks, and how it passes the target and config to hosts.
- [ADR 0009](0009-build-manifest.md) records the build manifest, the adapter
  `manifest` option, and `build-gates report`.
- [ADR 0010](0010-supported-versions.md) records the supported Node and host
  versions, the floors, and the CI matrix that tests them.
- [ADR 0011](0011-release-and-distribution.md) records the package name, the
  version channels, the tarball checks, and the trusted-publishing release
  workflow.
- [ADR 0012](0012-eslint-plugin.md) records the optional ESLint plugin, its
  rules, and the nesting analysis.
- [ADR 0013](0013-environment-groups.md) records environment groups in the
  config: validation, no nesting, the digest, the manifest, and the types.
- [ADR 0014](0014-rspack.md) records Rspack 2 support through the Webpack
  plugin: its persistent cache, its errors, and the 2.2.0 floor.
- [ADR 0015](0015-host-behavior.md) lists the host behavior each adapter
  relies on, whether the host documents it, and how each undocumented
  dependency is protected.
- [ADR 0016](0016-compiled-output-provenance.md) records how a build detects
  output compiled ahead of time for another target or config (#61), and
  turns the manifest on by default.
- [ADR 0017](0017-vue-and-svelte.md) compiles `env()` inside Vue and Svelte
  components in Vite (#151).
