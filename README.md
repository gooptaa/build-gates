# Build Gates

Compile-time environment gates for JavaScript and TypeScript.

Write ordinary Boolean conditions, compile them for a known target, and let
your bundler remove code that cannot run. Build Gates makes the build
integration part of the contract: if the plugin is missing, the build fails
instead of quietly shipping code that decides at run time.

**Status:** beta. Install it with `npm install --save-dev build-gates@beta`;
the API may change before 1.0.0. See the [changelog](CHANGELOG.md).

These docs describe the branch or tag you are viewing, and `main` can be ahead of
the latest release. For the version you installed, follow the links on
[npm](https://www.npmjs.com/package/build-gates), or open its tag.

## Quick start

`npx build-gates init` writes the config and prints what to add for each of your tools.
By hand, list your environments in a config at the project root:

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

Gate code with `env()`:

```js
// src/checkout.js
import { env } from 'build-gates/compile-time';

export function checkout() {
  if (env('E3')) {
    return 'new checkout';
  }
  return 'classic checkout';
}
```

```js
// src/index.js
import { checkout } from './checkout.js';

console.log(checkout());
```

Add the plugin for your build tool. With Webpack:

```js
// webpack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  target: 'node',
  entry: './src/index.js',
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

Build once per target:

```console
$ webpack --env target=E3 && node dist/main.js
new checkout
$ webpack --env target=E2 && node dist/main.js
classic checkout
```

For E3, Build Gates compiles `env('E3')` to `true` and removes the import;
Webpack's minifier then drops the `classic checkout` branch. For E2 it compiles
to `false`, and the `new checkout` branch is dropped instead. Neither string
appears in the other target's bundle.

`env()` takes several names, `env('E2', 'E3')`, and the config can name
families of environments as [groups](docs/guide/setup.md#groups), such as
`groups: { E3: ['E3-A', 'E3-B'] }`, so that `env('E3')` is true in both
([examples/groups](examples/groups/README.md)).

A build must name its target. Without one it fails:

```console
$ webpack
[webpack-cli] ✖ BuildGatesError: [BG001] Build Gates: no target was supplied.
Pass --target, set the adapter's target option, or set BUILD_GATES_TARGET.
```

## Remove the plugin; see the build fail

`build-gates/compile-time` has no runtime module, so a build that does not run
Build Gates cannot resolve it. Delete the plugin from `webpack.config.js` and
build again:

```console
$ webpack --env target=E3
ERROR in ./src/checkout.js 1:0-47
Module not found: Error: "./compile-time" is not exported under the conditions [...] from package .../build-gates
webpack 5.113.0 compiled with 1 error
```

No bundle is written. Rspack, Rollup, Vite, Vitest, esbuild, and Jest fail the
same way; Rollup needs `onwarn: failOnUnresolvedImport` for it, because on its own
it only warns. See [errors](docs/guide/errors.md).

## Supported tools

| Tool | Versions | Example |
| --- | --- | --- |
| Webpack | 5.101 and later 5.x | [examples/webpack](examples/webpack/README.md) |
| Rspack | 2.2 and later 2.x, through the Webpack plugin | [examples/rspack](examples/rspack/README.md) |
| Rollup | 4.x and 5.x | [examples/rollup](examples/rollup/README.md) |
| Vite | 7.x and 8.x | [examples/vite](examples/vite/README.md) |
| Vitest | 5.1.2 and later 5.x, through the Vite plugin | [examples/vite](examples/vite/README.md) |
| esbuild | 0.25.x to 0.28.x | [examples/esbuild](examples/esbuild/README.md) |
| Jest | 29.x and 30.2 and later 30.x, before `babel-jest`, `@swc/jest`, or another transformer | [examples/jest](examples/jest/README.md) |
| ESLint (optional, editor feedback) | 9.x and 10.x, flat config | [examples/eslint](examples/eslint/README.md) |

Rsbuild, Rslib, Rolldown, tsdown and tsup run one of these, and work with its plugin: see
[setup](docs/guide/setup.md#rsbuild-rslib-rolldown-tsdown-and-tsup).
[Next.js 16](docs/guide/setup.md#nextjs) works with `--webpack`, and not with Turbopack.

On Node 22.18 and later 22.x, 24.11 and later 24.x, and 26.13 and later 26.x, on
Linux, macOS and Windows.
CI tests the oldest and newest of each range; see the
[compatibility record](docs/compatibility.md#supported-versions).

## Guide

- [When to use Build Gates](docs/guide/choosing.md): how it compares with
  `DefinePlugin`, `import.meta.env` and runtime feature flags, and what to do if you
  build once and promote.
- [Recipes](docs/guide/recipes.md): moving from `DefinePlugin` or `import.meta.env`,
  and gating a route, a component, a stylesheet and tests.
- [Setup](docs/guide/setup.md): the config, choosing a target, each build
  tool, TypeScript, the `build-gates` CLI, and the build manifest.
- [What Build Gates does to your code](docs/guide/semantics.md): the rules for
  `env()`, what your bundler removes, static imports and side effects, and
  what Build Gates cannot do.
- [Errors](docs/guide/errors.md): every error code and how to fix it.
- [Guarantees](docs/guide/guarantees.md): what Build Gates guarantees, what
  it relies on your setup and other tools for, and what each check proves.
- [Sharing gated libraries](docs/guide/libraries.md): publish a library with its
  `env()` calls, and compile it in each app.
- [Build Gates in CI](docs/guide/ci.md): a workflow, exit codes and JSON output.
- [What it costs at build time](docs/guide/performance.md): measurements for each
  build tool.
- [Stability and support](docs/guide/stability.md): what a version number
  promises, and how long Node and tool versions are supported.
- [ESLint plugin](docs/guide/eslint.md): the same errors, and gates that can
  never be true, in your editor.

## For contributors

- [Contributing](CONTRIBUTING.md): development, verification, and review.
  Use the Node version in `.nvmrc`, then `npm ci && npm test`.
- [Security policy](SECURITY.md): how to report a vulnerability.
- [Architecture](docs/architecture.md) and the [decision records](docs/adr).
- [Compatibility](docs/compatibility.md): what each check proves.
- [Roadmap](docs/roadmap.md): what the beta covers and what comes next.

Build Gates is licensed under the [Apache License 2.0](LICENSE).
