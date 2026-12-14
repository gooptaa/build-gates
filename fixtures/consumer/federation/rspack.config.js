import { join, resolve } from 'node:path';

import { rspack } from '@rspack/core';
import { BuildGatesPlugin } from 'build-gates/webpack';

const { ModuleFederationPlugin } = rspack.container;
const shared = { 'gated-shared': { singleton: true, requiredVersion: false } };

// The Webpack fixture's host and remote, built with Rspack:
//   rspack build --config-name remote --env=target=E3 --env=out=dist/remote
//   rspack build --config-name host --env=target=E3 --env=out=dist/host --env=remote=dist/remote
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
