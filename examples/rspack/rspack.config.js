import { join } from 'node:path';

import { BuildGatesPlugin } from 'build-gates/webpack';

// Rspack runs the Webpack plugin. `rspack build --env=target=E3` selects the
// target. Without it, Build Gates reads BUILD_GATES_TARGET, and fails the
// build if neither is set.
export default (env = {}) => ({
  mode: 'production',
  target: 'node',
  entry: './src/index.js',
  output: {
    path: join(import.meta.dirname, 'dist'),
    filename: 'main.cjs',
    clean: true,
  },
  devtool: 'source-map',
  cache: {
    type: 'persistent',
    buildDependencies: [import.meta.filename],
  },
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
