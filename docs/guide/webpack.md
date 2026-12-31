# Webpack

```js
// webpack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  entry: './src/index.js',
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

`webpack --env target=E3` builds E3. The plugin adds its loader as a pre-loader,
so it sees your source before `babel-loader`, `ts-loader`, or other loaders. It keys Webpack's
persistent cache by the target and the config's value, and adds the config file to its build
dependencies, so a config that reads an environment variable or a file is keyed by what it
returns. Do not add the loader yourself.

Each target gets its own persistent cache: the plugin appends the target to
`cache.name`, with `-build-gates-E3` for E3, so switching between targets
reuses each one's modules. A `cacheLocation` you set yourself stays one cache.
It is still keyed by the target, so it is never wrong, but every change of
target rebuilds every module. Leave it unset, or set `cacheDirectory` instead.
Builds that run at the same time, such as one job per target in CI, should
use a separate `cacheDirectory` each: concurrent builds in one cache
directory have hung Webpack and crashed Rspack, with or without Build Gates.
