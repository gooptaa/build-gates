# Rollup example

A Node application whose checkout flow differs between the E2 and E3 builds.
`buildGates()` in `rollup.config.js` replaces each `env('NAME')` call with
`true` or `false` for the selected target.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/rollup
npm install
npm run build:e3 && npm start    # E3: new checkout
npm run build:e2 && npm start    # E2: classic checkout
```

`npx rollup -c --environment BUILD_GATES_TARGET:E3` selects the target from
the environment instead. `--configTarget` outranks the environment variable.

The supported profile needs `onwarn: failOnUnresolvedImport`. Stock Rollup only
warns about an unresolved import and writes the bundle anyway, so without it a
build with the plugin removed would succeed and ship a broken import.

Failures to try:

- `npx rollup -c` with no target fails with `BG001`.
- `npx rollup -c --configTarget E9` fails with `BG002`.
- Remove `buildGates()` from the plugins: the build fails on the unresolved
  `build-gates/compile-time` import.
