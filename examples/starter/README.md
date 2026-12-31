# Starter

The [quick start](../../README.md#quick-start) as a project, with the published package.
[Open it in StackBlitz](https://stackblitz.com/github/gooptaa/build-gates/tree/main/examples/starter?file=src%2Fmain.js),
or copy this directory and run:

```sh
npm install
npm run dev            # qa: the page has the debug panel
npm run build:prod     # prod: dist has no trace of it
```

Then try to break it: take `buildGates()` out of `vite.config.js`, or write `env('prd')`.
