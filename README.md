# Build Gates

Build Gates is a compile-time feature flagging tool for JavaScript and TypeScript.
It is designed for applications that ship distinct builds from the same source.
Each invocation selects an explicit target. Build Gates replaces predicates such
as `env('E3')` with Boolean literals and removes the compile-time import so the
optimizer can remove unreachable code. In each supported build or test profile,
missing integration must fail before a broken artifact can ship.

The project is organized around a shared compiler with integrations for build
tools such as Webpack, Rollup, esbuild, Vite, and Rspack, test tooling such as
Jest, and a CLI for target validation and build orchestration. The same target
and predicate must have the same meaning across these entry points.

**Project status:** Foundation prototype. The [RFC-001 fixture](fixtures/consumer/rfc-001/check.mjs)
tests a packed, declaration-only import in real builds and test runs. The shared
core resolves the project config and one explicit target for every host, as
described in [ADR 0002](docs/adr/0002-config-and-target-resolution.md), and
compiles predicates by binding, as described in [ADR 0003](docs/adr/0003-compiler-transform.md). The
compatibility record describes the tested profiles and their limits. Use the
Node version in `.nvmrc`, then run `npm ci` and `npm test` to reproduce it.

## Supported hosts

Webpack 5.101 and later 5.x, Rollup 4, Vite 8, and esbuild 0.28 are supported
on Node 22.18 and later 22.x and on Node 24.11 and later 24.x, in the profiles listed in the
[compatibility record](docs/compatibility.md#supported-versions). Each has a runnable
example: [Webpack](examples/webpack/README.md),
[Rollup](examples/rollup/README.md), [Vite](examples/vite/README.md), and
[esbuild](examples/esbuild/README.md). Rollup also needs
`onwarn: failOnUnresolvedImport` from `build-gates/rollup`, and esbuild needs
`bundle: true`.

Tests run against code compiled for the target, too: Vitest 5.1.2 and later 5.x through the Vite
plugin, and Jest 30.2 and later 30.x through `build-gates/jest`, which runs before `babel-jest`,
`@swc/jest`, or another transformer
([example](examples/jest/README.md)).

The `build-gates` command checks that sources compile for each target
(`build-gates validate --all-targets`), runs a build or test command once per
target (`build-gates test --all-targets -- npm test`), and reports setup
problems (`build-gates doctor`). It is a convenience, not a safeguard: a
build without the adapter fails on its own ([ADR 0008](docs/adr/0008-cli.md)).

With `manifest: true`, the Webpack, Rollup, Vite, and esbuild adapters write
`build-gates.json` into the output: the target, the environments, and the
config digest. `build-gates report` prints the same manifest, and
`build-gates report --verify dist/build-gates.json --target E3` checks one in a
release pipeline ([ADR 0009](docs/adr/0009-build-manifest.md)).

## Webpack quick start

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

```js
// src/checkout.js
import { env } from 'build-gates/compile-time';

export const checkout = () => (env('E3') ? 'new checkout' : 'classic checkout');
```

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

`webpack --env target=E3` builds E3. Without a target the build fails with
`BG001`, and without the plugin it fails because `build-gates/compile-time` has
no runtime module. Build Gates is not yet published to npm.

- [Architecture](docs/architecture.md) for workspace layout and package boundaries.
- [Design seed](docs/design-seed.md) for requirements and proposed mechanisms.
- [Roadmap](docs/roadmap.md) for the next contribution and release milestones.
- [Compatibility](docs/compatibility.md) for toolchain results and support status.
- [Contributing](CONTRIBUTING.md) for development and review.

Build Gates is licensed under [Apache License 2.0](LICENSE).
