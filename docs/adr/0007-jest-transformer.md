# ADR 0007 — Compose a Jest transformer with the project's own

**Status:** Accepted for Jest 30.5.2 on Node 24.23.0, with `babel-jest` 30.5.2
(Babel 8.1.5) and `@swc/jest` 0.2.39 (`@swc/core` 1.16.30). Implemented in
`packages/build-gates/jest.js`, and proven by `npm run test:jest`.

## Context

Jest applies one transformer per file, chosen by the `transform` patterns.
Projects already use one, such as `babel-jest`, `@swc/jest`, or `ts-jest`, to
compile TypeScript, JSX, and ES modules. Replacing it with a Build Gates
transformer would break the project's other tests. Reading Jest 30.5.2's
`@jest/transform`:

- Jest awaits `createTransformer`, and calls it once per test file.
- Transformer options travel to workers as JSON, so they cannot hold regular
  expressions or functions.
- Without `getCacheKey`, the cache key covers the file, the Jest config, and
  instrumentation, but not the environment, so `BUILD_GATES_TARGET` would not
  be part of it.
- CommonJS mode calls `process` and `getCacheKey`; ESM mode prefers
  `processAsync` and `getCacheKeyAsync`.

## Decision

`build-gates/jest` wraps a downstream transformer, named by the `transformer`
option (default `babel-jest`, Jest's own default) and configured by
`transformerOptions`. It loads the downstream from the working directory and
calls its `createTransformer` when it has one.

- **Resolution.** `createTransformer` resolves the config fresh, from the
  working directory or the `config` option, with the target from the `target`
  option or `BUILD_GATES_TARGET`. Because Jest calls it per test file, every
  test file, including watch-mode reruns, sees the current config.
- **Compilation.** A module that contains `build-gates/compile-time` is
  compiled, and the result passes to the downstream with its source map
  inline. Babel and SWC read an inline input map by default, so stack traces
  keep original columns. Other modules pass through unchanged.
- **Errors.** A resolution error is thrown for each module that refers to the
  compile-time API (an import, re-export, dynamic import, or `require` of it,
  found by parsing), so only those test files fail. Unrelated tests still run,
  including ones that mention the specifier in a comment or string.
- **Cache key.** The downstream's key (or the key Jest would build without
  one), the core version, the downstream's name, and, for modules that use
  Build Gates, the resolution's cache key, which covers the target and the
  config contents.
- **Options.** The downstream gets its own options as `transformerConfig`.
  No `include` or `exclude`: Jest's `transform` patterns and
  `transformIgnorePatterns` choose files.

## Alternatives considered

- **A Babel plugin** would cover only Babel projects, and Jest's cache would
  still miss the target unless every project configured it.
- **Chaining source maps in the wrapper** would need a remapping dependency.
  Inline input maps need none, and both tested downstreams honor them.
- **Resolving lazily in `process`** would need a synchronous fresh config
  read, which Node's module cache does not offer for ES module configs.

## Consequences

- A downstream that ignores inline input maps reports columns of the compiled
  code on lines with a replaced call. Line numbers are always right.
- The config is read once per test file.
- A downstream with only `processAsync` works only in ESM mode; CommonJS mode
  reports that clearly.
- `ts-jest` needs `isolatedModules` (#166): its type checker reads a file it has
  not seen from disk, not the code it is given.
- Babel 7 is tested with Jest 29 only. [ADR 0010](0010-supported-versions.md) has
  the tested Jest versions.

See the [compatibility record](../compatibility.md#jest) and the
[example](../../examples/jest/README.md).
