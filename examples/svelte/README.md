# Svelte example

A Svelte component that shows one panel in the qa build and another in the prod build, with
`env()` in its template. Each build ships only its own panel. See
[components](../../docs/guide/components.md).

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/svelte
npm install
npm run dev            # qa in the dev server
npm run build:prod
```

Take `buildGates()` out of `vite.config.js`, and the build fails.
