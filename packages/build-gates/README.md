# build-gates

[![npm](https://img.shields.io/npm/v/build-gates/beta)](https://www.npmjs.com/package/build-gates) [![CI](https://github.com/gooptaa/build-gates/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/gooptaa/build-gates/actions/workflows/ci.yml) [![License](https://img.shields.io/npm/l/build-gates)](https://github.com/gooptaa/build-gates/blob/main/LICENSE)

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

**Status:** beta. The API may change before 1.0.0. See the [changelog](https://github.com/gooptaa/build-gates/blob/main/CHANGELOG.md).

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

On Windows, or to set it another way, see [the target](https://github.com/gooptaa/build-gates/blob/main/docs/guide/setup.md#the-target).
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

| Tool | Import | Versions |
| --- | --- | --- |
| Webpack | `build-gates/webpack` | 5.101 and later 5.x |
| Rspack | `build-gates/webpack` | 2.2 and later 2.x |
| Rollup | `build-gates/rollup` | 4.x and 5.x |
| Vite and Vitest | `build-gates/vite` | Vite 7.x and 8.x, Vitest 5.1.2 and later 5.x |
| esbuild | `build-gates/esbuild` | 0.25.x to 0.28.x |
| Jest | `build-gates/jest` | 29.x and 30.2 and later 30.x |
| ESLint (optional) | `build-gates/eslint` | 9.x and 10.x, flat config |

Node `^22.18.0 || ^24.11.0 || ^26.13.0`. The package also installs a
`build-gates` command that validates sources for every target, runs a command once per target,
diagnoses setup problems, and verifies build manifests.

- [When to use Build Gates](https://github.com/gooptaa/build-gates/blob/main/docs/guide/choosing.md)
- [Setup, with a page for each tool](https://github.com/gooptaa/build-gates/blob/main/docs/guide/setup.md)
- [Recipes, and moving from DefinePlugin or import.meta.env](https://github.com/gooptaa/build-gates/blob/main/docs/guide/recipes.md)
- [Vue and Svelte components](https://github.com/gooptaa/build-gates/blob/main/docs/guide/components.md)
- [What Build Gates does to your code](https://github.com/gooptaa/build-gates/blob/main/docs/guide/semantics.md)
- [Errors](https://github.com/gooptaa/build-gates/blob/main/docs/guide/errors.md)
- [Guarantees](https://github.com/gooptaa/build-gates/blob/main/docs/guide/guarantees.md)
- [Build Gates in CI](https://github.com/gooptaa/build-gates/blob/main/docs/guide/ci.md)
- [Sharing gated libraries](https://github.com/gooptaa/build-gates/blob/main/docs/guide/libraries.md)
- [ESLint plugin](https://github.com/gooptaa/build-gates/blob/main/docs/guide/eslint.md)
- [Instructions for coding agents](https://github.com/gooptaa/build-gates/blob/main/docs/guide/agents.md)
- [Stability and support](https://github.com/gooptaa/build-gates/blob/main/docs/guide/stability.md)
- [Changelog](https://github.com/gooptaa/build-gates/blob/main/CHANGELOG.md)
