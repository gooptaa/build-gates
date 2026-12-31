# Rollup

```js
// rollup.config.js
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { buildGates, failOnUnresolvedImport } from 'build-gates/rollup';

export default (args = {}) => ({
  input: 'src/index.js',
  output: { file: 'dist/main.js', format: 'es' },
  plugins: [buildGates({ target: args.configTarget }), nodeResolve()],
  onwarn: failOnUnresolvedImport,
});
```

`rollup -c --configTarget E3` builds E3. Put `buildGates()` before plugins that
compile TypeScript or JSX. Keep `onwarn: failOnUnresolvedImport`: Rollup on
its own only warns about an import it cannot resolve, and still writes the
bundle, so without it a missing plugin would not fail the build.
