# Rspack

Rspack 2.2 and later run the Webpack plugin:

```js
// rspack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  entry: './src/index.js',
  cache: { type: 'persistent' },
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

`rspack build --env=target=E3` builds E3; Rspack's CLI rejects
`--env target=E3`. The plugin keys the persistent cache by the target and the
config's value, and adds the config file to its build dependencies, so a build
never reuses modules compiled for another target or config. As with Webpack,
each target gets its own cache under `cache.storage.directory`, unless you set
`cache.storage.location`; give concurrent builds a directory each. See [examples/rspack](../../examples/rspack/README.md).
