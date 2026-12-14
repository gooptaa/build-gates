import { join } from 'node:path';

import { BuildGatesPlugin } from 'build-gates/webpack';

// `webpack --env target=E3-A` selects the target: an environment, never a
// group. `manifest: true` writes dist/build-gates.json, which records the
// target and the groups.
export default (env = {}) => ({
  mode: 'production',
  target: 'node',
  entry: './src/index.js',
  output: {
    path: join(import.meta.dirname, 'dist'),
    filename: 'main.cjs',
    clean: true,
  },
  plugins: [new BuildGatesPlugin({ target: env.target, manifest: true })],
});
