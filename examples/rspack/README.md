# Rspack example

The [Webpack example](../webpack) built with Rspack 2. Rspack runs
`BuildGatesPlugin` from `build-gates/webpack` unchanged: `rspack.config.js`
adds it, and it replaces each `env('NAME')` call in `src/checkout.js` with
`true` or `false` for the selected target.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/rspack
npm install
npm run build:e3 && npm start    # E3: new checkout
npm run build:e2 && npm start    # E2: classic checkout
```

`BUILD_GATES_TARGET=E3 npx rspack build` selects the target from the
environment instead. The `--env=target=E3` option outranks the environment
variable. Write it with `=`: Rspack 2's CLI rejects `--env target=E3`.

Failures to try:

- `npx rspack build` with no target fails with `BG001`.
- `npx rspack build --env=target=E9` fails with `BG002`.
- Remove the plugin from `rspack.config.js`: the build fails because
  `build-gates/compile-time` has no runtime module.

The persistent cache in `rspack.config.js` is keyed by the target and the
config, so a build for one target never reuses modules compiled for another.
