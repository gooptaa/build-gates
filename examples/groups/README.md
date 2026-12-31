# Groups example

Environment [groups](../../docs/guide/config.md#groups) with the Webpack
plugin. The config lists four environments and two groups: `TEST` is DEV and
QA, and `E3` is E3-A and E3-B. `src/checkout.js` gates code to a group,
`env('E3')`, to a group and an environment together, `env('E3', 'QA')`, and
to the other group, `env('TEST')`.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/groups
npm install
npm run build:dev  && npm start    # DEV: classic checkout, old search, test data
npm run build:qa   && npm start    # QA: classic checkout, new search, test data
npm run build:e3-a && npm start    # E3-A: new checkout, new search, live data
npm run build:e3-b && npm start    # E3-B: new checkout, new search, live data
```

Each build is still for one environment. `dist/build-gates.json` records the
target and the groups:

```sh
npx build-gates report --verify dist/build-gates.json --target E3-B
```

`npx build-gates validate --all-targets src` compiles the sources for each of
the four environments; it never treats a group as a target.

Failures to try:

- `npx webpack --env target=E3` fails with `BG002`: a group is not a target.
- `env('E4')` in `src/checkout.js` fails with `BG102`: neither an environment
  nor a group.
- Add `'PROD'` to the `TEST` group in `build-gates.config.js`: the build fails
  with `BG003`. With `// @ts-check` at the top of the config, or `checkJs`,
  your editor flags it as you type, through `defineConfig`'s types.
- Remove the plugin from `webpack.config.js`: the build fails because
  `build-gates/compile-time` has no runtime module.
