# ADR 0006 — Load Build Gates modules in an esbuild plugin

**Status:** Accepted for esbuild 0.28.2 on Node 24.23.0. Implemented in
`packages/build-gates/esbuild.js`, and proven by `npm run test:esbuild`.

## Context

esbuild has no transform hook. A plugin changes a file's contents in `onLoad`,
and only the first `onLoad` callback that returns contents runs for a file.
esbuild has no config file, so projects call its JavaScript API from a build
script. Experiments with 0.28.2 showed:

- `onLoad` runs again on every `context().rebuild()` and watch rebuild, even
  for unchanged files.
- Errors returned from `onStart` fail the build before output is written.
  Errors returned from `onEnd` also fail it, but after output is written.
- With `bundle: false`, imports are not resolved, so `onResolve` never sees
  them.
- Watch mode watches only files that a load or resolve result registers.
  esbuild ignores `watchFiles` on an `onResolve` result without a path, with a
  warning. After a failed rebuild it keeps the previous watch set.

## Decision

`build-gates/esbuild` exports `buildGates(options)`, with the same options as
the Rollup and Vite plugin (ADR 0005), and shares its option parsing and
resolution session. `esbuild` is an optional peer dependency.

- **`onStart`** resolves the config and target with `resolveBuildGatesFresh`
  on every build and rebuild, and fails the build on a resolution error before
  any output is written. It also fails with `BG301` unless `bundle` is `true`.
  A target that changes between rebuilds fails with `BG301`. So does a build
  with more than one Build Gates plugin (issue #77), counted in
  `initialOptions.plugins` by a `Symbol.for` marker, as ADR 0004 rejects a
  second Webpack plugin. Each instance resolved its own target, the first
  compiled every module, and a later one's manifest named its own target.
- **Entry points** are resolved through `build.resolve()`, so other plugins and
  esbuild still resolve them, and the result adds the config to `watchFiles`.
  Builds with no Build Gates module therefore still rebuild on config edits.
- **`onLoad`** claims a JavaScript or TypeScript file only when it passes
  `include` and `exclude` and mentions `build-gates/compile-time`. It returns
  the compiled contents with an inline source map, the loader for the file's
  extension, and the config as a watch file. Every other file is left to
  esbuild and later plugins.
- **`onResolve`** fails with `BG301` when `build-gates/compile-time` reaches
  resolution. The importing file was excluded, or another plugin loaded it
  first.
- Diagnostics become esbuild messages, one per diagnostic, with the file, line,
  and column, and the hint as a note.

Place `buildGates()` before plugins that load JavaScript or TypeScript files.

## Alternatives considered

- **Failing from `onEnd`.** It runs after output is written, which breaks the
  no-output guarantee.
- **Failing resolution errors from the entry-point `onResolve`.** This keeps
  the config watched after a failed first watch build, but a plugin that
  resolves entry points earlier would bypass it.
- **A composition API for other `onLoad` plugins.** Deferred until a supported
  plugin needs it. Until then, ordering and `include`/`exclude` decide which
  plugin loads a file, and the resolution guard fails loudly when Build Gates
  loses.

## Consequences

- If the first build of a watch session fails resolution, for example with no
  target, esbuild has nothing to watch: fix the problem and restart. Later
  failures recover when the config is fixed.
- Builds with `bundle: false` are refused, because the guard cannot run.
- Files that another plugin must load, such as Svelte or Vue components, are
  not compiled by Build Gates and fail with `BG301` if they import the
  compile-time API.
- esbuild has no persistent cache, and `onLoad` runs on every rebuild, so no
  cross-target reuse is possible.

See the [compatibility record](../compatibility.md) and the
[example](../../examples/esbuild/README.md).
