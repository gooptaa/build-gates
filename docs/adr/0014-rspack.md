# ADR 0014 — Rspack through the Webpack plugin

**Status:** Accepted (issue #40). Amends [ADR 0004](0004-webpack-adapter.md)
and [ADR 0010](0010-supported-versions.md).

## Context

Rspack implements Webpack's plugin and loader APIs, so the Webpack plugin
might work in it unchanged. ADR 0004 left Rspack unsupported until it had its
own evidence. A Module Federation check for Rspack (issue #40) would imply
support, so it needed that evidence first.

Run through the same cases as Webpack, the plugin built the right branch for
each target, and failed without output when it was removed or had no target.
Three differences from Webpack surfaced, two of them wrong output:

- **Rspack's persistent cache returned another target's modules.** The plugin
  keyed only Webpack's `filesystem` cache. With Rspack's
  `cache: { type: 'persistent' }`, an E3 build after an E2 build restored the
  E2 modules, and an edit to a file the config imports was ignored. The
  example's own config uses that cache, so its second build was wrong.
- **A development build with a Build Gates error wrote output.** The plugin's
  `shouldEmit` hook recognized a Build Gates error by its `code`. Rspack wraps
  a loader's error in a `ModuleBuildError` that keeps only its message. In
  Rspack 2.0.0, `compilation.errors.some()` also missed errors the array held.
- **Rspack 2.0 and 2.1 rebuilt every module that uses Build Gates.** When the
  same file is both a loader dependency and a compilation file dependency,
  as the config is, their persistent cache never reused those modules. Rspack
  2.2.0 fixed it. The output was correct.

## Decision

- Rspack 2 uses `BuildGatesPlugin` from `build-gates/webpack`. There is no
  `build-gates/rspack` entry point; one can be added if the hosts diverge.
- For a `persistent` cache, the plugin adds the target, the Build Gates
  version, and any earlier version to `cache.version`, and the config file to
  `cache.buildDependencies`, Rspack's array form of what it does for
  Webpack's `filesystem` cache.
- `shouldEmit` copies `compilation.errors` before searching it, and also
  recognizes a Build Gates error by its message. It matches the text Build
  Gates writes (`[BG102] Build Gates: ...`), not the prefix Rspack adds, since
  Rspack documents neither (ADR 0015).
- The supported range is `^2.2.0`, tested at 2.2.0 and the newest 2.x, with
  `@rspack/cli`. Rspack 1 is not supported: it configures the persistent cache
  differently, under `experiments.cache`.
- Rspack is a peer dependency, optional like the others, and
  `build-gates doctor` checks `rspack.config.*` for `build-gates/webpack`.
- Evidence: a consumer check with the cases of the Webpack check, Rspack
  profiles in the contract checks, compiling TypeScript and JSX with
  Rspack's built-in SWC loader, and the Module Federation check run with
  Rspack as well as Webpack.

## Alternatives considered

- **A separate Rspack plugin.** The Webpack plugin needed three small
  changes, and both hosts run them; a second plugin would duplicate the
  adapter.
- **Supporting Rspack 2.0 and 2.1.** Their output is correct, but their warm
  builds recompile modules that use Build Gates. Avoiding that would mean not
  adding the config to the compilation's file dependencies outside watch
  mode, a change to the Webpack path for two old Rspack releases.

## Consequences

- Rspack's CLI takes the target as `--env=target=E3`; it rejects
  `--env target=E3`.
- In watch mode, Rspack 2.2 does not rewrite an output whose content is
  unchanged since it last wrote it, even after it was deleted. The checks
  detect writes by modification time.
- Alternating targets with one persistent cache rebuilds, as with Webpack.
- Rspack's development mode, like Webpack's, still writes output when the
  plugin is omitted entirely; the build exits nonzero with a resolution error.
- Module Federation in Rspack needs `@module-federation/runtime-tools`
  installed. With it, a host built for E3 that loads a remote built for E2
  resolves the shared singleton as Webpack does.

See the [compatibility record](../compatibility.md#rspack) and the
[example](../../examples/rspack/README.md).
