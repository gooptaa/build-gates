# Vite example

A page whose checkout flow differs between the E2 and E3 builds. `buildGates()`
in `vite.config.js` replaces each `env('NAME')` call with `true` or `false`
for the selected target, in the dev server and in production builds.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/vite
npm install
npm run dev            # E3 in the dev server
npm run build:e2 && npm run preview
```

Vitest runs the same plugin from `vite.config.js`, so tests use the code
compiled for the selected target:

```sh
npm run test:e2        # BUILD_GATES_TARGET=E2 vitest run
npm run test:e3
```

A test run without a target fails with `BG001`, like a build.

While the dev server runs, editing `build-gates.config.js` recompiles the
modules that use Build Gates and reloads the page. Removing `E3` from the
config shows `BG102` in the error overlay.

Failures to try:

- `npx vite build` with no target fails with `BG001`.
- `BUILD_GATES_TARGET=E9 npx vite build` fails with `BG002`.
- Remove `buildGates()` from the plugins: the build fails because
  `build-gates/compile-time` has no runtime module.
