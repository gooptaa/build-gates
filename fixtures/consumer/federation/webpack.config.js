import { join, resolve } from 'node:path';

import { BuildGatesPlugin } from 'build-gates/webpack';
import webpack from 'webpack';

const { ModuleFederationPlugin } = webpack.container;
const shared = { 'gated-shared': { singleton: true, requiredVersion: false } };

// A host and a remote, each built and deployed on its own:
//   webpack --config-name remote --env target=E3 --env out=dist/remote
//   webpack --config-name host --env target=E3 --env out=dist/host --env remote=dist/remote
// Each build writes build-gates.json naming its target.
export default (env = {}) => {
  const base = name => ({
    name,
    mode: 'production',
    target: 'async-node',
    context: import.meta.dirname,
    output: { path: resolve(env.out ?? join('dist', name)), chunkFilename: '[id].cjs', uniqueName: name, clean: true },
    plugins: [new BuildGatesPlugin({ target: env.target, manifest: true })],
  });
  const remote = base('remote');
  const host = base('host');
  return [
    {
      ...remote,
      entry: {},
      plugins: [...remote.plugins, new ModuleFederationPlugin({
        name: 'remote',
        filename: 'remoteEntry.cjs',
        library: { type: 'commonjs-module' },
        exposes: { './widget': './remote/widget.js' },
        shared,
      })],
    },
    {
      ...host,
      entry: './host/index.js',
      output: { ...host.output, filename: 'main.cjs' },
      plugins: [...host.plugins, new ModuleFederationPlugin({
        name: 'host',
        remoteType: 'commonjs',
        remotes: { remote: join(resolve(env.remote ?? join('dist', 'remote')), 'remoteEntry.cjs') },
        shared,
      })],
    },
  ];
};
