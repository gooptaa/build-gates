# esbuild

```js
// build.mjs
import * as esbuild from 'esbuild';
import { buildGates } from 'build-gates/esbuild';

await esbuild.build({
  entryPoints: ['src/index.js'],
  outfile: 'dist/main.js',
  bundle: true,
  minify: true,
  plugins: [buildGates({ target: process.env.TARGET })],
});
```

`bundle: true` is required. Put `buildGates()` before plugins that load
JavaScript or TypeScript files.
