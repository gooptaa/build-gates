# ADR 0002 — Resolve configuration and targets in the shared core

**Status:** Accepted for the compiler and first adapter. Implemented in
`packages/core` and exercised by the packed-consumer fixture. The `groups` config key is added by
[ADR 0013](0013-environment-groups.md).

## Context

RFC-002 defines how every Build Gates host selects one target and the closed set
of names `env()` can test. Webpack, Rollup, esbuild, Vite, Rspack, Jest, and the
CLI must give the same inputs the same meaning, and caches must never reuse a
transform produced for another target or config. The expected setup is:
install `build-gates` as a development dependency, import `env` from
`build-gates/compile-time`, write a config, and add the host plugin or loader.

## Decision

### Configuration

A config is an object with one key, `environments`: a non-empty array of
unique, non-empty strings. Names are compared exactly. No trimming, case
folding, or pattern restriction applies, so `prod` and `PROD` are distinct
names. Unknown keys are rejected so misspellings cannot pass silently. New keys
require a later decision.

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

`defineConfig` returns its argument and exists for type inference. The core
validates the loaded value regardless of how the config was written.

### Config discovery

Without an explicit path, discovery starts in the host's working directory and
moves to each parent, as ESLint does. The first directory containing a config
source wins. Sources are `build-gates.config.js`, `build-gates.config.mjs`,
`build-gates.config.cjs`, and a `build-gates` key in `package.json`. A
`package.json` without the key is not a source. Two sources in one directory
fail with `BG005` instead of being ranked. An explicit path is resolved against
the working directory and skips discovery. The CLI `--config` flag outranks the
adapter `config` option.

*Amended for issue #81.* Discovery still walks to the filesystem root, so a
project without a config uses one above it, even outside its repository.
Stopping at the repository root was not adopted: it would reverse this
decision for workspaces whose config is above a nested repository. Instead,
the manifest records the config's path (ADR 0009), and `build-gates doctor`
warns when a discovered config is outside the git repository of the
directory it runs in.

Config modules load synchronously so that Webpack loaders and Jest transformers
can resolve without async hooks. `.js` follows the nearest `package.json`
`type`. ES module configs need a default export and cannot use top-level await.
Loading a config executes project code. TypeScript configs are out of scope.

### Target selection

Each invocation has exactly one target. Sources are ranked, highest first:

1. The Build Gates CLI `--target` flag.
2. The adapter `target` option.
3. The `BUILD_GATES_TARGET` environment variable.

A source is supplied when its value is defined. The highest supplied source
decides. An empty or non-string value fails instead of falling through to a
lower source. Lower sources that were overridden are reported in the
resolution so adapters and the CLI can show them. There is no default target.

*Amended for issue #63.* When a lower source names a different target, the
resolution's `warnings` holds a `BG007` message naming both, and every adapter
shows it in its host's warning output: Webpack's and Rspack's compilation
warnings, Rollup's and Vite's `this.warn`, esbuild's `onStart` warnings, and
standard error under Jest, which has no warning channel for transformers. A
`--target` flag passed in-process does not warn, since it is explicit. The
build manifest records the override ([ADR 0009](0009-build-manifest.md)).

### Diagnostics

Errors are `BuildGatesError` instances whose message starts with the code.
Hosts must report them as failed builds or test runs.

| Code | Meaning |
| --- | --- |
| `BG001` | No target supplied, or the deciding source is empty or not a string. |
| `BG002` | The target is not a configured environment. |
| `BG003` | The config value is malformed: not an object, unknown keys, missing or empty `environments`, empty or non-string names, or duplicates. |
| `BG004` | No config was found, or an explicit config path does not exist or lacks the package key. |
| `BG005` | More than one config source exists in the deciding directory. |
| `BG006` | A config source failed to load or parse, or has an unsupported file type or no default export. |
| `BG007` | A warning, not an error: a lower target source named a different target (issue #63). |

The config is validated before the target. Compiler diagnostics (`BG1xx`) are
defined by the compiler work packages.

### Cache and watch inputs

`resolveBuildGates` returns the normalized config, its `sha256` digest, the
target, the deciding source, a `cacheKey` combining the core version, config
digest, and target, and the config file as a watch dependency. Adapters fold
`cacheKey` into every transform cache key and register the dependency with the
host. Environment order is part of the digest, so a reordered config misses
the cache without changing results.

### Package shape

Applications install one package, `build-gates`. It exposes
`build-gates/compile-time` (types only, ADR 0001), `build-gates/config` (a
runtime module), and host integrations as subpaths such as
`build-gates/webpack`. Host packages are optional peer dependencies.
`@build-gates/core` is a private workspace package with no host dependencies.
[ADR 0004](0004-webpack-adapter.md) ships its source inside `build-gates`.

## Alternatives considered

- **Failing when target sources disagree.** Rejected in favor of an explicit
  ranking, so a CI wrapper can override a checked-in adapter option. Overridden
  sources remain visible in the resolution, and from issue #63 a disagreement
  is a `BG007` warning.
- **Ranking multiple config files in one directory.** Rejected because a stray
  file could silently change the environment set.
- **Restricting names to a pattern.** Rejected; any non-empty string is
  allowed, and exact matching removes ambiguity.
- **Separate adapter packages.** Deferred; one install keeps setup simple, and
  subpaths can still be split before the first public release.

## Consequences

- A config with top-level await or a TypeScript config fails with `BG006`.
- Node caches a loaded config module for the process. Reloading a changed
  config in watch mode is part of the watch and cache work package.
- *Amended for issue #67.* `resolveBuildGatesFresh` loads the config in a new
  worker thread, so the files it imports are evaluated again too, and lists
  them, with the config, in the resolution's `dependencies` (and in a failed
  resolution's error). The worker finds them with Node's `module.registerHooks`
  ([ADR 0015](0015-host-behavior.md)). A load is reused while the config and
  every file it loaded keep their contents, so an unchanged config costs no
  worker. The value is copied out of the worker, so it must be plain data: a
  config with a function in it fails with `BG006`. Adapters watch every file
  in `dependencies`.
- *Amended for issue #78.* The worker loads the config with `require`, as
  `loadConfig` does, not with `import()`, so the two loaders accept the same
  configs. Under Yarn Plug'n'Play, `import()` of an ES module `.js` config in
  a package without `"type"` goes through PnP's CommonJS path and fails as a
  `require()` cycle, while `require` loads it by Node's syntax detection. An
  ES module config whose imports use top-level await now fails in both, with
  the same hint.
- Discovery can reach a config above the project root. The resolution reports
  the chosen file.
- The CLI passes `--target` and `--config` to host processes it starts in
  `BUILD_GATES_CLI_TARGET` and `BUILD_GATES_CLI_CONFIG`, which the core reads
  as the CLI source ([ADR 0008](0008-cli.md)). In-process callers pass them as
  `cli`.

See the [compatibility record](../compatibility.md) for the fixture evidence.
