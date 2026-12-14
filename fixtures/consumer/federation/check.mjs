// Module Federation with Webpack (issue #25) and Rspack (issue #40). A host
// and a remote are built and deployed separately, each for its own target.
// For each bundler, checks that each target's remote entry, chunks, and host
// contain only that target's code, that each build's manifest names its
// target, and records what a host built for one target runs when it loads a
// remote built for another.
import assert from 'node:assert/strict';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { spec, toolSpec } from '../hosts.mjs';
import {
  assertMissing, cleanEnv, createRoot, prepareConsumer, resolutionError, runIn,
} from '../support.mjs';

const root = await createRoot('federation');
const run = runIn(root, cleanEnv());
const bin = join(root, 'node_modules/.bin/build-gates');

// Each bundler's CLI, config, and arguments for one side of the federation.
const bundlers = {
  webpack: {
    cli: join(root, 'node_modules/webpack-cli/bin/cli.js'), config: 'webpack.config.js',
    args: (config, name, env) => ['--config', config, '--config-name', name,
      ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`])],
  },
  // Rspack 2's CLI takes --env=key=value only.
  rspack: {
    cli: join(root, 'node_modules/@rspack/cli/bin/rspack.js'), config: 'rspack.config.js',
    args: (config, name, env) => ['build', '-c', config, '--config-name', name,
      ...Object.entries(env).map(([key, value]) => `--env=${key}=${value}`)],
  },
};
let bundler;
const parts = ['host', 'remote', 'chunk', 'shared'];
const other = { E2: 'E3', E3: 'E2' };
const marker = (part, target) => `${part}-${target}-only`;

/** Build one side into out/<bundler>/<dir>/<name>; a host loads the remote in <dir>/remote. */
function build(name, target, { dir = target, remote = target, config = bundler.config, fails } = {}) {
  const out = join(root, 'out', bundler.name, dir, name);
  const env = { ...(target ? { target } : {}), out, remote: join(root, 'out', bundler.name, remote, 'remote') };
  run([bundler.cli, ...bundler.args(config, name, env)], { fails });
  return out;
}

const host = dir => JSON.parse(run([join(root, 'out', bundler.name, dir, 'host/main.cjs')]).stdout);
const verify = (out, target) => run([bin, 'report', '--verify', join(out, 'build-gates.json'), '--target', target]);

async function contents(out) {
  const files = (await readdir(out)).filter(name => name.endsWith('.cjs'));
  return Object.fromEntries(await Promise.all(
    files.map(async name => [name, await readFile(join(out, name), 'utf8')])));
}

async function verifyTarget(target) {
  const remote = build('remote', target);
  const hostOut = build('host', target);

  // The remote's own code is split across its entry and chunks; each holds
  // only this target's branch, so the check is not passing on empty output.
  const files = await contents(remote);
  assert.ok(Object.keys(files).length > 2, 'the remote was not split into chunks');
  const holding = text => Object.keys(files).filter(name => files[name].includes(text));
  assert.equal(holding(marker('remote', target)).length, 1);
  assert.ok(!holding(marker('chunk', target)).includes('remoteEntry.cjs'),
    'details.js was not a separate chunk');
  assert.equal(holding(marker('chunk', target)).length, 1);
  assert.equal(holding(marker('shared', target)).length, 1);
  for (const out of [remote, hostOut]) {
    run([bin, 'scan', out, ...parts.flatMap(part => ['--forbid', marker(part, other[target])])]);
    verify(out, target);
  }
  assert.deepEqual(host(target), {
    host: marker('host', target), hostShared: marker('shared', target),
    remote: marker('remote', target), chunk: marker('chunk', target),
    remoteShared: marker('shared', target),
  });
}

async function verifyMixed() {
  // An E3 host loading an E2 remote. Each build still holds only its own
  // target's code, and each manifest says so, but at run time the singleton
  // shared module comes from whichever container wins the share scope; with
  // equal versions Webpack, and Rspack's federation runtime, pick the greater
  // uniqueName, here the remote's.
  const hostOut = build('host', 'E3', { dir: 'mixed', remote: 'E2' });
  run([bin, 'scan', hostOut, ...parts.flatMap(part => ['--forbid', marker(part, 'E2')])]);
  assert.deepEqual(host('mixed'), {
    host: 'host-E3-only', hostShared: 'shared-E2-only',
    remote: 'remote-E2-only', chunk: 'chunk-E2-only', remoteShared: 'shared-E2-only',
  });
  // The manifests are how a deployment catches it.
  verify(hostOut, 'E3');
  run([bin, 'report', '--verify', join(root, 'out', bundler.name, 'E2/remote/build-gates.json'), '--target', 'E3'],
    { fails: /its target is E2, not E3/ });
}

async function verifyControls() {
  // Each side on its own, with the rest of its federation config, fails
  // without the plugin or without a target and writes nothing. The host
  // control loads the gated E3 remote.
  const noPlugin = `${bundler.name}.no-plugin.config.js`;
  await writeFile(join(root, noPlugin), [
    `import config from './${bundler.config}';`,
    'export default env => config(env).map(options => ({',
    "  ...options, plugins: options.plugins.filter(plugin => plugin.constructor.name !== 'BuildGatesPlugin'),",
    '}));',
  ].join('\n'));
  for (const name of ['remote', 'host']) {
    await assertMissing(build(name, 'E3', { dir: 'no-plugin', remote: 'E3',
      config: noPlugin, fails: resolutionError }));
    await assertMissing(build(name, undefined, { dir: 'no-target', remote: 'E3', fails: /\[BG001\]/ }));
  }
}

try {
  await prepareConsumer({
    root, run, example: 'federation',
    from: fileURLToPath(new URL('.', import.meta.url)),
    files: ['build-gates.config.js', 'webpack.config.js', 'rspack.config.js', 'host', 'remote', 'shared'],
    packages: [spec('webpack'), spec('webpack-cli'), spec('@rspack/core'), spec('@rspack/cli'),
      toolSpec('@module-federation/runtime-tools'), './shared'],
  });
  for (const [name, options] of Object.entries(bundlers)) {
    bundler = { name, ...options };
    for (const target of ['E2', 'E3']) await verifyTarget(target);
    console.log(`module federation (${name}): each target's remote entry, chunks, and host held only that target's code; each manifest named its target`);
    await verifyMixed();
    console.log(`module federation (${name}): an E3 host loading an E2 remote ran the E2 remote and the E2 copy of a shared module; report --verify rejected the remote's manifest for E3`);
    await verifyControls();
    console.log(`module federation (${name}): the remote and the host each failed without output with the plugin removed or no target`);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
