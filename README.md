# Build Gates

[![npm](https://img.shields.io/npm/v/build-gates/beta)](https://www.npmjs.com/package/build-gates) [![CI](https://github.com/gooptaa/build-gates/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/gooptaa/build-gates/actions/workflows/ci.yml) [![License](https://img.shields.io/npm/l/build-gates)](LICENSE)

<!-- Built and checked by fixtures/consumer/readme/check.mjs. -->
**Ship each environment only its own code, and fail the build when that can't be promised.**

```js
// src/main.js
import { env } from 'build-gates/compile-time';
import { showDebugPanel } from './debug-panel.js';

if (env('qa')) {
  showDebugPanel();
}
```

A `qa` build compiles `env('qa')` to `true`. A `prod` build compiles it to `false`, so your
bundler removes the call and the debug panel with it. There is no runtime, and nothing to
switch on in the browser.

You can do that with a bundler's `define` option too. The difference is what happens when
something is wrong:

| | `define` or `import.meta.env` | Build Gates |
| --- | --- | --- |
| The setting or plugin is missing | Quietly false, or an error when the page runs | **The build fails** |
| A misspelled environment | Quietly false | **The build fails**, and lists the names |
| No environment given | Whatever the default is | **The build fails** |
| A library built for another environment | It ships | **The build fails** |

It works the same in Vite, Webpack, Rspack, Rollup and esbuild, and in Vitest and Jest.

**Status:** beta. The API may change before 1.0.0. See the [changelog](CHANGELOG.md).

**Docs:** https://gooptaa.github.io/build-gates/

## Quick start

```sh
npm install --save-dev build-gates@beta
npx build-gates init
```

`init` asks for your environments, writes the config, and prints what to add for each tool
in your project. With Vite, you end up with this:

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['qa', 'prod'] });
```

```js
// vite.config.js
import { defineConfig } from 'vite';
import { buildGates } from 'build-gates/vite';

export default defineConfig({ plugins: [buildGates()] });
```

Name the environment for each build:

```sh
BUILD_GATES_TARGET=prod npx vite build
```

[Try it in your browser](https://stackblitz.com/github/gooptaa/build-gates/tree/main/examples/starter?file=src%2Fmain.js),
with nothing to install. On Windows, or to set the target another way, see [the target](docs/guide/setup.md#the-target).
Then `npx build-gates doctor` checks the setup.

## Try to break it

Take the plugin out of `vite.config.js` and build again:

```console
$ BUILD_GATES_TARGET=prod npx vite build
"./compile-time" is not exported under the conditions [...] from package .../build-gates
```

`build-gates/compile-time` has no code to run, so a build without the plugin can't resolve
it. Leave out the target, or write `env('prd')`, and the build fails too:

```console
[BG001] Build Gates: no target was supplied.
[BG102] Build Gates: "prd" is not a configured environment. Configured: "qa", "prod".
```

## Supported tools

| Tool | Versions | Example |
| --- | --- | --- |
| Webpack | 5.101 and later 5.x | [examples/webpack](examples/webpack/README.md) |
| Rspack | 2.2 and later 2.x, through the Webpack plugin | [examples/rspack](examples/rspack/README.md) |
| Rollup | 4.x and 5.x | [examples/rollup](examples/rollup/README.md) |
| Vite | 7.x and 8.x | [examples/vite](examples/vite/README.md) |
| Vue and Svelte components, with Vite | Vue 3 and Svelte 5 | [examples/vue](examples/vue/README.md), [examples/svelte](examples/svelte/README.md) |
| Vitest | 5.1.2 and later 5.x, through the Vite plugin | [examples/vite](examples/vite/README.md) |
| esbuild | 0.25.x to 0.28.x | [examples/esbuild](examples/esbuild/README.md) |
| Jest | 29.x and 30.2 and later 30.x, before `babel-jest`, `@swc/jest`, or another transformer | [examples/jest](examples/jest/README.md) |
| ESLint (optional, editor feedback) | 9.x and 10.x, flat config | [examples/eslint](examples/eslint/README.md) |

Rsbuild, Rslib, Rolldown, tsdown and tsup run one of these, and
[work with its plugin](docs/guide/more-bundlers.md).
[Next.js 16](docs/guide/nextjs.md) works with `--webpack`, and not with Turbopack.

On Node 22.18 and later 22.x, 24.11 and later 24.x, and 26.13 and later 26.x, on
Linux, macOS and Windows.
CI tests the oldest and newest of each range; see the
[compatibility record](docs/compatibility.md#supported-versions).

## Is it for you?

**Yes,** if you build once for each environment and some code must not reach the others:
unreleased features, debug tools, internal endpoints, or test helpers.

**No,** if you build once and promote the same files, or want to switch features without a
build. Use runtime feature flags for that. [When to use Build Gates](docs/guide/choosing.md)
compares them.

## Guide

**Start here**

- [Setup](docs/guide/setup.md), with a page for each tool, and [recipes](docs/guide/recipes.md) for moving from `DefinePlugin` or
  `import.meta.env`, and for gating a route, a component, a stylesheet and tests.
- [Vue and Svelte components](docs/guide/components.md), and [Next.js](docs/guide/nextjs.md).
- [Coding agents](docs/guide/agents.md): instructions to paste into your project.

**Know what it does**

- [What Build Gates does to your code](docs/guide/semantics.md), and what each bundler removes.
- [Guarantees](docs/guide/guarantees.md): what it promises, and what it needs from your setup.
- [Errors](docs/guide/errors.md): every code, and how to fix it.

**In a team**

- [CI](docs/guide/ci.md), [the command line](docs/guide/cli.md) and the [ESLint plugin](docs/guide/eslint.md).
- [Monorepos and task-runner caches](docs/guide/monorepos.md), and [sharing gated libraries](docs/guide/libraries.md).
- [Stability and support](docs/guide/stability.md), and [what it costs at build time](docs/guide/performance.md).

These docs describe the branch or tag you are viewing, and `main` can be ahead of the
latest release. For the version you installed, follow the links on
[npm](https://www.npmjs.com/package/build-gates), or open its tag.

## For contributors

- [Contributing](CONTRIBUTING.md): development, verification, and review.
  Use the Node version in `.nvmrc`, then `npm ci && npm test`.
- [Security policy](SECURITY.md): how to report a vulnerability.
- [Architecture](docs/architecture.md) and the [decision records](docs/adr).
- [Compatibility](docs/compatibility.md): what each check proves.
- [Roadmap](docs/roadmap.md): what the beta covers and what comes next.

Build Gates is licensed under the [Apache License 2.0](LICENSE).
