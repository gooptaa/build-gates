# ADR 0005 — Share one plugin between Rollup and Vite

**Status:** Accepted for Rollup 4.69.3 and Vite 8.4.1 on Node 24.23.0.
Implemented in `packages/build-gates/plugin-core.js`, `rollup.js`, and
`vite.js`, and proven by `npm run test:rollup` and `npm run test:vite`.

## Context

Rollup and Vite use the same plugin hooks for resolution and transformation.
Vite 8 builds with Rolldown and runs its own plugin container in the dev
server. ADR 0001 found that stock Rollup only warns about an unresolved import
and writes the bundle anyway, so a Rollup build with the adapter removed can
ship a residual compile-time import.

## Decision

### One plugin, two entry points

`build-gates/rollup` and `build-gates/vite` both export `buildGates(options)`,
built from one shared plugin. Options are `target`, `config` (ADR 0002),
`include` (default `/\.[cm]?[jt]sx?$/`), and `exclude` (default
`node_modules`). `include` and `exclude` take a RegExp, a function, or an array
of them, tested against the module path without its query. Virtual modules are
skipped. Unknown options throw. `rollup` and `vite` are optional peer
dependencies.

- **`buildStart`** resolves the config and target with `resolveBuildGatesFresh`
  on every build and watch rebuild, registers the config as a watch file, and
  fails the build on a resolution error before any module is transformed.
- **`transform`** compiles matching modules that mention the specifier,
  registers the config as a watch file for each, and records the resolution's
  cache key in the module's `meta`. In a build, it uses the resolution from
  `buildStart` for every module. In Vite's dev server and Vitest, which
  compile modules one by one, it first re-resolves if the config file's
  content hash differs from the one read, so a module compiled again after an
  error never uses a stale resolution while a watcher event is still pending.
  Concurrent re-resolutions share one read.
- **A config edit during a build** (issue #128) does not change that build:
  every module, the manifest, and the provenance check use the config it
  started with, as in Webpack, Rspack, and esbuild. Builds re-resolved per
  module before, so an edit could compile two modules for two configs, and the
  provenance check then failed on the app's own source with `BG302`. A watcher
  builds again after the edit, except during a session's first build, before
  it watches the config, so `buildEnd` warns when the files differ from the
  ones read. Rejected: failing the build with a message of its own, since an
  edit at that moment is common in watch mode and the output is consistent.
- **One plugin per build** (issue #77), as ADR 0004 decides for Webpack: a
  second Build Gates plugin fails with `BG301`. Each plugin object carries a
  `Symbol.for` marker. Rollup's `buildStart` counts them in the input
  options' plugins; Vite's `configResolved` counts them in the resolved
  config, since the dev server's `buildStart` gets no plugin list. Without
  this, the first plugin compiled every module with its own target and a
  later one's target was ignored.
- **`resolveId`** fails with `BG301` when `build-gates/compile-time` reaches
  module resolution. A compiled module never imports it, so the importer was
  excluded or the plugin runs too late. This catches skipped modules even under
  Rollup's stock warning policy. Vite's dependency scanner reads raw sources,
  so during a scan the specifier is marked external instead.
- **`shouldTransformCachedModule`** recompiles a cached module whose recorded
  cache key differs from the current one. Rollup's `cache` option otherwise
  reuses a module compiled for another target. Rollup passes the transformed
  code to this hook, so the decision uses `meta`, not the code. Otherwise the
  hook returns `null`: it is a first-result hook, and `false` would stop later
  plugins from requesting recompilation.

### Rollup

Place `buildGates()` before TypeScript, JSX, and resolution plugins. Some
plugins compile in their `load` hook, which runs before every `transform`
hook: `@rollup/plugin-typescript` does, so Build Gates compiles TypeScript's
output. Builds are still correct, but a diagnostic would point into that
output, so when the code differs from the file on disk and compilation fails,
the plugin compiles the file on disk and reports its diagnostic, which has the
original position. The plugin
discovers the config from the working directory. The supported profile also
sets `onwarn: failOnUnresolvedImport`, exported by `build-gates/rollup` and
configured independently of the plugin, so that removing the plugin fails the
build instead of emitting the import as an external dependency.

### Vite

The Vite plugin runs with `enforce: 'pre'`, discovers the config from Vite's
`root`, and adds the config to the dev server's watcher once `buildStart`
locates it. In the dev server, a
config change re-resolves in `hotUpdate`, invalidates every module the plugin
compiled, and sends a full reload. Vite also invalidates those modules through
the config watch files registered in `transform`. Tests show either mechanism
is sufficient on 8.4.1; both are kept. Without a target, the dev server fails
to start.

Vitest runs the same plugin. Its `fsModuleCache` keys modules by plugin names
but not options, so `configureVitest` registers a cache key generator that adds
the target and config for every module Build Gates compiles, and returns
`false` (no caching) while the config is stale. Vitest turns off HMR, so when the config
is edited, deleted, or recreated the plugin reports each compiled or cached module as changed
through `vitest.watcher.onFileChange`; Vitest then invalidates it in every project,
including its `fsModuleCache` entry, and reruns its tests. Both APIs are documented, from
Vitest 5.0 and 4.0. The plugin fails with `BG301` if either is missing, since the
cache would otherwise reuse modules compiled for another target. Earlier versions emitted
`change` events on the dev server's watcher instead, which relied on undocumented wiring
between Vite's watcher and Vitest ([#52](https://github.com/gooptaa/build-gates/issues/52)).

Vite's watcher drops a change to a file within 50 ms of the previous one. A
config saved twice in quick succession, as format-on-save can, then produced
one event, for the first save, and the modules stayed compiled for it until
another file changed. After every config event, in the dev server and in
Vitest, the plugin checks the config's contents again 100 ms later, and
reloads again if they changed since it last read them. Vite does not document
the 50 ms window ([ADR 0015](0015-host-behavior.md)), so the plugin checks once more after 1 s, in case a later
version widens it.

## Alternatives considered

- **Strict warnings inside the plugin.** Would not hold when the plugin is
  removed, which is the failure ADR 0001 requires the profile to catch.
- **Separate Rollup and Vite implementations.** Duplicates the semantics the
  architecture requires hosts to share.
- **Relying only on watcher events in the dev server.** On CI, a config edit
  reached a re-requested module before the watcher event, and the module was
  compiled against the previous config.
- **Checking the code in `shouldTransformCachedModule`.** Tests showed the hook
  receives transformed code, so the check never fired and an E3 build reused an
  E2 module.

## Consequences

- Stock Rollup without the plugin still emits a residual import. That profile
  is unsupported, and the check records it.
- Modules addressed only through a query, such as Vue single-file component
  blocks, are matched by their file path. Vite compiles whole Vue and Svelte
  components first ([ADR 0017](0017-vue-and-svelte.md)). Other languages need
  their own evidence.
- Rolldown does not run `shouldTransformCachedModule`. Vite builds do not reuse
  transformed modules across builds by default. `vite build --watch` re-reads
  the config on each rebuild, as the Rollup watch mode does.
- `configureServer` watches the config located at startup. A config created
  later in a nearer directory is not picked up until restart.

See the [compatibility record](../compatibility.md) and the examples for
[Rollup](../../examples/rollup/README.md) and [Vite](../../examples/vite/README.md).
