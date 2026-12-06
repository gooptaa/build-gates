# Jest example

A checkout module whose behavior differs between the E2 and E3 targets, with
its test. `build-gates/jest` in `jest.config.js` compiles each module that
uses Build Gates for the selected target, then hands every module to the
transformer the project already uses: `babel-jest` here, `@swc/jest` in
`jest.swc.config.js`.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/jest
npm install
npm run test:e3        # BUILD_GATES_TARGET=E3 jest
npm run test:e2
npm run test:e3:swc    # the same with @swc/jest
```

To run in Jest's ESM mode, add `extensionsToTreatAsEsm: ['.ts']` to the
config and run `node --experimental-vm-modules node_modules/jest/bin/jest.js`.

Pass the transformer you would otherwise list in `transform` as the
`transformer` option, and its options as `transformerOptions`. Build Gates
leaves modules that do not import `build-gates/compile-time` unchanged for
that transformer, so unrelated tests behave as before. Jest's cache key
includes the target and the config, so runs for different targets can share
a cache.

Failures to try:

- `npx jest` with no target fails the checkout test with `BG001`. The
  unrelated test still passes.
- `BUILD_GATES_TARGET=E9 npx jest` fails it with `BG002`.
- Replace `build-gates/jest` with `babel-jest` in `jest.config.js`: the test
  fails because `build-gates/compile-time` has no runtime module.
