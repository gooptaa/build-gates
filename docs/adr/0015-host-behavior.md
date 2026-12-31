# ADR 0015 — Host behavior the adapters rely on

**Status:** Accepted (issue #52). Covers the adapters of
[ADR 0004](0004-webpack-adapter.md), [ADR 0005](0005-rollup-vite-adapter.md),
[ADR 0006](0006-esbuild-adapter.md), [ADR 0007](0007-jest-transformer.md),
[ADR 0012](0012-eslint-plugin.md), and [ADR 0014](0014-rspack.md).

## Context

Each adapter works because its host behaves a certain way. Where that behavior
is only in the host's source, or was found by experiment, a minor or patch
release can change it without notice. The peer ranges accept such a release
as soon as it is published, before Dependabot proposes it, and the checks
catch a change only in the cases they exercise. Some of these dependencies
are load-bearing: if the behavior changed, a build could use the wrong target
or a stale config, a cache could return a module compiled for another target,
a rejected build could write output, or a config edit could fail to rebuild.

Issue #52 audited every adapter against each host's documentation, read from
the documentation sources on 2026-12-14.

## Decision

Every place an adapter relies on its host is listed below. "Documented" means
the host's documentation describes the API or behavior; "experimental" means
it is documented but outside the host's semver promise. For each load-bearing
dependency that is experimental or undocumented, the adapter does the first
of these that works:

1. **Replace it** with documented behavior.
2. **Check it at runtime**, and fail with a `BG` error rather than continue
   silently without it.
3. **Pin it with a check** on the oldest and newest hosts, shown to catch the
   change by disabling the code that depends on it.
4. **Record it** here, with the versions it was verified on and how a change
   would show.

Dependencies whose change would fail loudly, or would affect only a message or
the manifest, are recorded but not otherwise protected.

### Node (the core)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| `module.registerHooks`, in the worker that loads the config afresh, to list the local files the config imports or requires (#67) | Experimental: Stability 1.1 on Node 22, and on Node 24 before 24.13.1; 1.2, release candidate, from 24.13.1 | Yes: an edit to an imported file must rebuild a watch session | Feature-checked: without it only the config file is watched, as before #67. The core and watch checks of every host, on the oldest and newest Node of each line, fail if discovery is disabled |
| A worker thread has its own module caches, and gets a copy of `process.env` when it starts | Documented | Yes: a fresh load evaluates the config and its imports again | Core and watch checks |

### Webpack and Rspack (`build-gates/webpack`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| The loader context's `_module.buildInfo` is the module's, writable from a loader, and kept by the persistent caches, to record that Build Gates compiled the module when a later loader removes its stamp comment (#61) | Undocumented: `_module` is deprecated in Webpack's loader API; Rspack exposes it too | Yes: otherwise such a build's manifest has no stamp | A probe on Webpack 5.113 and Rspack 2.3.7, cold and warm cache; the contract's strip cases on both hosts |
| A pre-loader's `buildInfo` entry on a library module is kept by both hosts' caches, and `module.loaders` is empty for a module with none, to tell that a restored module is older than the library's manifest (#133). In Rspack, an entry set from a compilation hook is not kept | Undocumented | Yes: the old target's code passes beside the new manifest | The Webpack and Rspack checks' stale library cases, which fail without the detection |
| `compilation.hooks.finishModules`, and each module's `resource` and `originalSource()`, the source after its loaders, to check every bundled module's provenance (#61). Webpack documents the hook; `originalSource()` is in both hosts' module API and types but not their guides | Hook documented; `originalSource()` typed, not described | Yes: a library compiled for another target must fail with `BG302` | The contract's provenance cases fail on both hosts if the check sees no module |
| `PROCESS_ASSETS_STAGE_REPORT`, after the hosts settle output names, to list the outputs in the manifest | Documented by both | Yes: a manifest that lists a stale name records no output a later build can find | Contract manifest cases on both hosts |
| `beforeRun`, `watchRun`, `thisCompilation`, `compilation`, `shouldEmit`, and `processAssets` at `PROCESS_ASSETS_STAGE_ADDITIONAL` | Documented by both | Yes | Every Webpack and Rspack check |
| `compiler.modifiedFiles` and `removedFiles` in `watchRun` | Documented by both | Yes: a config edit re-resolves | Watch checks |
| `cache.version` and `cache.buildDependencies` (Webpack `filesystem`, including `{ dependency, optional }` entries from 5.111; Rspack `persistent`, `string[]`) | Documented by both | Yes: the cache key | Cache checks |
| Setting those options in `apply()`, after the host has normalized them and before its cache plugins read them, in the normalized shape | Undocumented | Yes: the cache key | Runtime: `BG301` for a cache type or shape the plugin does not recognize (#56). Cache checks on both hosts |
| Both hosts default `cache.name`, and the cache's location as its directory joined with that name, after `apply()` and before `afterEnvironment`, so the plugin can rename the cache per target in `afterEnvironment` (#69). Webpack documents the `cacheLocation` default and that different names coexist; Rspack documents neither | Undocumented timing | No: without it, each target change rebuilds every module, and the version still keys the cache | Cache checks on both hosts fail if the rename is skipped: a build returning to a target must compile nothing |
| Webpack's `version` export, through `compiler.webpack`, to choose the `{ dependency, optional }` form when no build dependency exists to copy, as through the Node API (#68) | Exported and typed; the guides don't describe it | No: a wrong choice makes every cache store fail, and the build is uncached but correct | The Webpack Node API cache check, on the oldest and newest hosts, fails with the older form on 5.113 |
| `NormalModule.getCompilationHooks(compilation).loader`, to give the loader the plugin's state | Undocumented in both | Fails loudly: without it, the loader fails with `BG301` | Recorded |
| A Rspack `ModuleBuildError` keeps the loader error's message but not its `code` | Undocumented (`RspackError` documents `message` and `error`) | Yes: a development build with an error must not emit | Matches the text Build Gates writes, not Rspack's prefix (#56). The Rspack check's development build fails if the match is disabled |
| `compilation.errors.some()` missed errors in Rspack 2.0.0 | A fixed bug, below the 2.2.0 floor | No | The array is copied first; harmless if fixed |
| Rspack caches a loader's results only when its rule opts in with `use.cache` | Documented | Would be: the loader's options do not include the target | Recorded. The plugin's rule does not opt in |
| Rspack `experiments.newCache` | Experimental | Yes, if a project enables it | Recorded. The cache check passed with it on 2.3.7; CI does not run it |

### Vite and Vitest (`build-gates/vite`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| `moduleParsed` receives every module Vite bundles, with its transformed `code`, in a build; the dev server and Vitest do not call it (#61) | Documented (Rollup plugin API, which Vite follows) | Yes in builds: provenance is checked there only | The contract's Vite provenance cases |
| `hotUpdate` with `this.environment.moduleGraph.invalidateModule` and `environment.hot.send({ type: 'full-reload' })` | Documented | Yes: a config edit reloads | Vite dev and browser checks |
| `server.watcher` is chokidar, and `watcher.add` | Documented | Yes: the config outside the root is watched | Vitest watch check |
| The watcher drops a change within 50 ms of the previous one | Undocumented | Yes: a second quick save | Checks again 100 ms and 1 s after each config event (#57). The Vite dev and Vitest watch checks save twice quickly |
| On Linux, the watcher stops watching a deleted file outside the root | Undocumented | Yes: recreating the config | The plugin adds the path again. The Vitest watch check recreates the config, on Linux in CI |
| `@vitejs/plugin-vue` and `@sveltejs/vite-plugin-svelte` compile a component from the code that earlier `transform` hooks return, not from the file on disk (#151) | Undocumented. Vue's plugin reads the disk only to compare versions after an edit | Fails loudly: the import reaches resolution, with `BG301` | The components check fails if either reads the file again |
| `configureVitest` and `defineCacheKeyGenerator` | Documented, from Vitest 3.1 and 5.0 | Yes: the `fsModuleCache` key | Runtime: `BG301` if missing (#57). Vitest run checks across targets and groups |
| `vitest.watcher.onFileChange`, to rerun the tests after a config edit | Documented, from Vitest 4.0 | Yes | Runtime: `BG301` if missing (#57). The Vitest watch check fails if the call is removed. Replaces synthetic `change` events on Vite's watcher, which relied on undocumented wiring |
| `resolveId`'s `scan` option, set by Vite's dependency scanner | Undocumented | Expected to fail loudly, with `BG301` from the scan; not tested | Recorded |
| Vitest inlines the packages in Vite's `ssr.noExternal`, which the `packages` option sets | Undocumented | Loud: a package left to Node throws on its first `env()` import | Vitest packages check |
| Vite's own `generateBundle` drops assets from builds that emit none, such as SSR builds | Undocumented | Manifest only | The plugin's `generateBundle` runs last (`order: 'post'`) |
| `environment.config.isWorker`, and `environment.getTopLevelConfig()` with the app's `root` and `outDir` in a worker build, to give a worker's record to the app's manifest (#127) | Typed; the guides don't describe them | Fails loudly: without them the worker writes its own manifest, which collides with the app's, `BG301` | The Vite check's worker builds, on the oldest and newest Vite |
| An inline worker is a module `<entry>?worker&inline` in the `moduleIds` of the chunk that holds its code (#127) | The import syntax is documented; the module is not | Yes: the chunk is not listed, and a worker for another target passes | The Vite check's inline worker builds fail if the chunk is missing from `outputs`, or a mismatch passes |
| A worker's files are in the app's `bundle` when a `generateBundle` with `order: 'post'` runs (#127) | Undocumented | Yes: a worker's files not found there are not listed in the manifest | The Vite check's worker builds fail if they are missing from `outputs` |

### Rollup (`build-gates/rollup`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| `moduleParsed` runs for every module, cached ones included, with its transformed `code` (#61) | Documented | Yes: provenance and whether the build compiled a module | The contract's Rollup provenance cases |
| `buildStart`, `resolveId`, `transform`, `this.addWatchFile`, `this.error`, `\0` ids for virtual modules | Documented | Yes | Rollup checks |
| `shouldTransformCachedModule` receives the module's `meta` from its last transform | Documented | Yes: the `cache` option | Rollup cache check |
| The warning code `UNRESOLVED_IMPORT` in `failOnUnresolvedImport` | Log codes are documented; this one is not listed | Yes: the strict profile must fail without the plugin | The Rollup check of that profile without the plugin |

### esbuild (`build-gates/esbuild`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| `metafile.inputs` lists every file the build bundled, relative to the working directory, and is read in `onEnd` after esbuild has written its outputs (#61) | Documented | Yes: a mismatch fails the build, with its outputs already on disk | The contract's esbuild provenance cases |
| `onStart`, `onResolve`, `onLoad`, `onEnd`, `build.resolve`, `watchFiles`, changing `initialOptions` in `setup`, changing the result in `onEnd` | Documented | Yes | esbuild checks |
| `watchFiles` count only from a result with a path | Undocumented | No: the workaround, re-resolving each entry point with `build.resolve`, uses only documented APIs, and keeps working if esbuild changes | Recorded. The watch check edits the config of a build with no Build Gates module |
| The shape of an entry pushed to `outputFiles` for the manifest with `write: false` | Undocumented | Manifest only | The esbuild check reads it |
| esbuild leaves an entry pushed to `outputFiles` as it is, so that its `contents` are generated when the caller reads them (#165) | Undocumented | Manifest only: read earlier, it lists fewer of the parallel builds' outputs until the process exits | The esbuild check's three parallel builds each list all three outputs |

### Jest (`build-gates/jest`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| The transformer interface: `process`, `processAsync`, `getCacheKey`, `getCacheKeyAsync`, `canInstrument`, and `configString` and `transformerConfig` in the options | Documented | Yes: the cache key | Jest checks across targets with a shared cache |
| `createTransformer` may return a promise | Undocumented (the documented type returns the transformer) | Fails loudly: Jest would find no `process` | Recorded |
| The cache key Jest builds for a transformer without `getCacheKey` (source, path, `configString`, instrumentation) | Undocumented | No: Build Gates' own inputs are always in the key; only a project transformer without `getCacheKey` depends on it | Recorded |
| Loading the project's transformer from the working directory, as Jest does from `rootDir` | Undocumented | Fails loudly when not found | Recorded |

### ESLint (`build-gates/eslint`)

| Reliance | Status | Load-bearing | Protection |
| --- | --- | --- | --- |
| `context.sourceCode`, `context.physicalFilename`, `context.settings`, `sourceCode.getDeclaredVariables` | Documented | Diagnostics only | ESLint check |

## Alternatives considered

- **Requiring every dependency to be documented.** Two load-bearing ones have
  no documented replacement: setting the cache options from a plugin, and
  Rspack's error wrapping. Dropping them would mean dropping persistent cache
  support or the no-emit guarantee in development builds.
- **Failing on any host error in `shouldEmit`.** Documented, but it would stop
  development builds from writing output on errors unrelated to Build Gates,
  which Webpack and Rspack otherwise allow.

## Consequences

- A new adapter, or new adapter code, that relies on undocumented host
  behavior adds a row here, and a check shown to fail when that behavior
  changes ([AGENTS.md](../../AGENTS.md#code-review-rules)).
- When a Dependabot PR fails a check, the rows here say which behavior to
  suspect.
- The table is accurate as of the versions in the
  [compatibility record](../compatibility.md#supported-versions); a host that
  documents a behavior later moves its row to "Documented".
