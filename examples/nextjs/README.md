# Next.js example

`env()` in a server component and in a client component. Next.js has to use Webpack, not
Turbopack, its default. See [Next.js](../../docs/guide/nextjs.md).

From the repository root, on the Node version in `.nvmrc`:

```sh
npm ci
npm run build          # copies the shared core into packages/build-gates
cd examples/nextjs
npm install
npm run dev            # qa in the dev server
npm run build:prod
```

Each environment builds into its own directory, `.next/qa` or `.next/prod`, and
`npm run start:prod` serves the prod build.
