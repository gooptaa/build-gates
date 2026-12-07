# ESLint example

The Build Gates ESLint plugin reports in the editor what the build would
reject, and gates that nesting makes always true or always false. The build
still enforces correctness on its own; the plugin is optional.

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/eslint
npm install
npm run lint           # no problems
```

Then try, inside the `env('DEV', 'QA')` branch of `src/checkout.js`:

- `env('PROD')`: `no-unreachable-gate`, always false, since the branch is
  built only for DEV and QA.
- `env('DEV', 'QA')`: `no-redundant-gate`, always true there.
- `env('QA ')`: `valid-gates`, `[BG102]`, not a configured environment.

See [the ESLint guide](../../docs/guide/eslint.md).
