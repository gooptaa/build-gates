# ADR 0004 — Ship the Webpack adapter as a plugin in the one installed package

**Status:** Accepted for Webpack 5.113.0 on Node 24.23.0. Implemented in
`packages/build-gates/webpack.js` and proven by `npm run test:webpack`.

## Context

Webpack is the first production host (ADAPTER-001 and ADAPTER-002). The adapter
must select the target and config through the shared core, compile every module
that uses Build Gates, propagate diagnostics as failed builds, keep persistent
and watch caches correct, and chain source maps. Applications install only
`build-gates` (ADR 0002), so the core must ship inside that package.

## Decision

### Packaging

`scripts/build-package.mjs` copies `packages/core/src` into
`packages/build-gates/vendor/core` before packing (`prepack`, `npm run build`,
and both consumer checks). Package code imports it as `#core` through the
`imports` field. `build-gates` declares the core's third-party dependencies
(`@babel/parser`, `@babel/traverse`, `magic-string`) at the same exact versions,
and the build script fails if they diverge. `@build-gates/core` stays a private
workspace package, so no second public package or npm scope is needed.

`webpack` is an optional peer dependency, `^5.113.0`. The tested version is
5.113.0. The range only constrains installation; the compatibility record
lists what is supported.

### Configuration

```js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default env => ({
  // ...
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

Options are `target` and `config` (ADR 0002), and the rule conditions `test`
(default `/\.[cm]?[jt]sx?$/`), `include`, and `exclude` (default
`node_modules`). Unknown options throw. Users add only the plugin, which
registers its own loader.

### Behavior

- **Resolution.** The plugin resolves the config and target from the Webpack
  `context` at the start of every run with `resolveBuildGatesFresh`, so a
  long-lived process never compiles against a config module Node cached
  earlier. When the plugin is applied it only locates the config file. For a
  single build, a resolution error fails `beforeRun`, so nothing compiles or
  emits.
- **Compilation.** The plugin adds an `enforce: 'pre'` rule, so the compiler
  sees the author's source before TypeScript, Babel, or JSX loaders run. The
  loader gets the resolution from the plugin through the loader context.
  Without the plugin, the loader fails with `BG301`. Applying the plugin twice
  to a compiler also fails with `BG301`.
- **Diagnostics.** Compiler errors fail the module. The plugin's `shouldEmit`
  hook refuses to emit any compilation with a Build Gates error, including in
  development mode, where Webpack otherwise emits despite module errors.
- **Persistent cache.** With `cache.type: 'filesystem'`, the plugin appends the
  core version and the selected target to `cache.version`, and adds the config
  file to `cache.buildDependencies`, which Webpack tracks together with the
  files it imports. A cache written for another target, config, or Build Gates
  version is discarded. Alternating targets reuses nothing, at the cost of
  rebuilding. Webpack has normalized the options when the plugin applies, so
  the build dependency takes the form of the entries already there
  (`{ dependency, optional }` in Webpack 5.113); a bare path made storing the
  cache fail. The target in `cache.version` follows ADR 0002 precedence,
  including the CLI target that `build-gates test` passes (ADR 0008).
  Neither that timing nor the normalized shape is documented (ADR 0015), so
  the plugin fails with `BG301` on a cache type or shape it does not
  recognize, instead of leaving the cache unkeyed.
- **Watch.** The compilation and each module that mentions the compile-time
  specifier depend on the config file. `watchRun` resolves on the first run,
  after the config changes or is removed, and after a failure, and Webpack rebuilds the
  dependent modules. A resolution error is added to the compilation, so it
  fails the build even when no module uses Build Gates, and the watcher keeps
  running. Fixing the config recovers. Changing the target requires a restart.
- **Source maps.** When the module's `sourceMap` flag is set, the loader returns
  the compiler's map. As a pre-loader it normally runs first; a preceding
  loader's input map is not composed.

### Codes

| Code | Meaning |
| --- | --- |
| `BG301` | Conflicting or incomplete integration: the loader without the plugin, the plugin applied twice, or a target change during a watch session. |

## Alternatives considered

- **Publish `@build-gates/core` separately.** Needs a scope and a second
  release, and the consumer check would have to install two tarballs.
- **Bundle the core with its dependencies into one file.** Avoids dependencies
  but ships Babel inside `build-gates` and hides the dependency graph from npm.
- **Loader-only setup.** Users would wire the loader and the target separately,
  and nothing would key the persistent cache.
- **Separate cache names per target.** Avoids rebuilds when alternating
  targets, but changes the user's cache layout. Revisit if rebuild cost matters.

## Consequences

- Webpack's development mode still writes output when the plugin is omitted
  entirely. The build exits nonzero with a resolution error. The supported
  profile is production mode, or `optimization.emitOnErrors: false`.
- Modules imported by the config file are not reloaded in watch mode.
- A loader placed before Build Gates must not change the source; its map would
  be discarded.
- Rspack and other Webpack-compatible hosts need their own evidence. Rspack 2
  has it, and runs this plugin ([ADR 0014](0014-rspack.md)).

See the [compatibility record](../compatibility.md) and the
[example](../../examples/webpack/README.md).
