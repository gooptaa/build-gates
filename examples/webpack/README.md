# Webpack example

A Node application whose checkout flow differs between the E2 and E3 builds.
`src/checkout.js` imports `env` from `build-gates/compile-time`, and
`BuildGatesPlugin` in `webpack.config.js` replaces each `env('NAME')` call
with `true` or `false` for the selected target.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/webpack
npm install
npm run build:e3 && npm start    # E3: new checkout
npm run build:e2 && npm start    # E2: classic checkout
```

`BUILD_GATES_TARGET=E3 npx webpack` selects the target from the environment
instead. The `--env target` option outranks the environment variable.

Failures to try:

- `npx webpack` with no target fails with `BG001`.
- `npx webpack --env target=E9` fails with `BG002`.
- Remove the plugin from `webpack.config.js`: the build fails because
  `build-gates/compile-time` has no runtime module.

The production output contains only the selected branch. Webpack's minifier
removes the other one; Build Gates itself only replaces the calls.
