# esbuild example

A Node application whose checkout flow differs between the E2 and E3 builds.
`buildGates()` in `build.mjs` replaces each `env('NAME')` call with `true` or
`false` for the selected target.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/esbuild
npm install
npm run build:e3 && npm start    # E3: new checkout
npm run build:e2 && npm start    # E2: classic checkout
```

`BUILD_GATES_TARGET=E3 node build.mjs` selects the target from the environment
instead. The `target` option outranks the environment variable.

The plugin requires `bundle: true`, and must come before any plugin that loads
JavaScript or TypeScript files. esbuild lets only one plugin load a file, so a
file another plugin loads first is not compiled; its compile-time import then
fails the build with `BG301`.

`npm run watch` rebuilds when sources or `build-gates.config.js` change. If the
first watch build fails because the target or config is invalid, esbuild has
no files to watch yet: fix the problem and restart.

Failures to try:

- `node build.mjs` with no target fails with `BG001`.
- `node build.mjs --target E9` fails with `BG002`.
- Remove `buildGates()` from the plugins: the build fails because
  `build-gates/compile-time` has no runtime module.
