# build-gates

Compile-time environment gates for JavaScript and TypeScript.

Write ordinary Boolean conditions, compile them for one target per build, and
let your bundler remove code that cannot run. If the plugin is missing, the
build fails instead of quietly shipping code that decides at run time.

> **Beta.** The API may change before 1.0.0. Install it with
> `npm install --save-dev build-gates@beta`.

`npx build-gates init` writes the config and prints what to add for each of your tools.
The result, with Webpack:

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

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
// webpack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  entry: './src/index.js',
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

`webpack --env target=E3` builds E3, where `env('E3')` is `true` and the
`classic checkout` branch is removed. `env()` also takes several names, and
the config can name families of environments as groups. A build without a target fails with
`BG001`. A build without the plugin fails too: `build-gates/compile-time` has
no runtime module.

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
- [Recipes, and moving from DefinePlugin or import.meta.env](https://github.com/gooptaa/build-gates/blob/main/docs/guide/recipes.md)
- [Setup for each tool](https://github.com/gooptaa/build-gates/blob/main/docs/guide/setup.md)
- [What Build Gates does to your code](https://github.com/gooptaa/build-gates/blob/main/docs/guide/semantics.md)
- [Errors](https://github.com/gooptaa/build-gates/blob/main/docs/guide/errors.md)
- [ESLint plugin](https://github.com/gooptaa/build-gates/blob/main/docs/guide/eslint.md)
- [Sharing gated libraries](https://github.com/gooptaa/build-gates/blob/main/docs/guide/libraries.md)
- [Build Gates in CI](https://github.com/gooptaa/build-gates/blob/main/docs/guide/ci.md)
- [Stability and support](https://github.com/gooptaa/build-gates/blob/main/docs/guide/stability.md)
- [Changelog](https://github.com/gooptaa/build-gates/blob/main/CHANGELOG.md)

Licensed under the Apache License 2.0.
