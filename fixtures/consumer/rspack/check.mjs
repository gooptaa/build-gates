// Production evidence for Rspack 2 running BuildGatesPlugin from
// build-gates/webpack (ADR 0014). Installs the packed package and Rspack into
// a copy of examples/rspack and drives the real Rspack CLI, the persistent
// cache, `build-gates test`, and watch sessions, as webpack/check.mjs does
// for Webpack.
import assert from 'node:assert/strict';
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { spec } from '../hosts.mjs';
import { verifyStaleLibrary } from '../stale-library.mjs';
import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, groupConfig, groupedCheckout,
  groupsModule, importingGroupConfig,
  prepareConsumer, replaceFile, resolutionError, runIn, verifyMapping, verifySource, watchSteps,
} from '../support.mjs';

const root = await createRoot('rspack');
const run = runIn(root, cleanEnv());
const cli = join(root, 'node_modules/@rspack/cli/bin/rspack.js');
const bin = join(root, 'node_modules/.bin/build-gates');
const configFile = join(root, 'build-gates.config.js');
const groupsFile = join(root, 'groups.js');
const valueConfig = [
  "import { defineConfig } from 'build-gates/config';",
  `export default defineConfig({ environments: ${JSON.stringify(allNames)},`,
  "  groups: { NEW: process.env.NEW_MEMBERS === 'E2' ? ['E2'] : ['E3'] } });",
].join('\n');
const sourceFile = join(root, 'src/checkout.js');
const loads = join(root, 'loads.log');
let outputs = 0;

/** Run `rspack build` into a fresh output directory and return the bundle path. */
function build({ args = [], env, fails, warns, config = 'rspack.config.js' } = {}) {
  const dir = join(root, 'out', String(outputs++));
  const { output } = run([cli, 'build', '-c', config, '-o', dir, ...args], { env, fails });
  // A target override is a warning (BG007) in the build's output.
  if (warns) assert.match(output, warns);
  else if (!fails) assert.doesNotMatch(output, /\[BG007\]/);
  return join(dir, 'main.cjs');
}

/** Check the bundle's source and what it prints. */
async function verifyBundle(bundle, target) {
  await verifySource(await readFile(bundle, 'utf8'), target);
  assert.equal(run([bundle]).stdout, expectedOutput(target));
}

async function prepare() {
  await prepareConsumer({
    root, run, example: 'rspack', files: ['src', 'build-gates.config.js', 'rspack.config.js'],
    packages: [spec('@rspack/core'), spec('@rspack/cli')],
  });
  // The example with the plugin removed; a development build with a config
  // that rejects the example's E0, E1, and E2 calls; and the example with a
  // loader that records each module Rspack compiles, as opposed to restoring
  // from its persistent cache.
  await writeFile(join(root, 'rspack.no-plugin.config.js'), [
    "import config from './rspack.config.js';",
    'export default env => ({ ...config(env), plugins: [] });',
  ].join('\n'));
  await writeFile(join(root, 'narrow.config.mjs'), "export default { environments: ['E3'] };");
  await writeFile(join(root, 'rspack.narrow.config.js'), [
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './rspack.config.js';",
    'export default env => ({',
    "  ...config(env), mode: 'development',",
    "  plugins: [new BuildGatesPlugin({ target: 'E3', config: 'narrow.config.mjs' })],",
    '});',
  ].join('\n'));
  await writeFile(join(root, 'count-loader.cjs'), [
    "const { appendFileSync } = require('node:fs');",
    "const { basename, join } = require('node:path');",
    'module.exports = function count(source) {',
    "  appendFileSync(join(__dirname, 'loads.log'), `${basename(this.resourcePath)}\\n`);",
    '  return source;',
    '};',
  ].join('\n'));
  await writeFile(join(root, 'rspack.counted.config.js'), [
    "import { join } from 'node:path';",
    "import config from './rspack.config.js';",
    'export default env => {',
    '  const options = config(env);',
    "  const rule = { test: /\\.js$/, include: join(import.meta.dirname, 'src'), loader: join(import.meta.dirname, 'count-loader.cjs') };",
    '  return {',
    '    ...options,',
    '    module: { rules: [rule] },',
    '    cache: {',
    '      ...options.cache, buildDependencies: [...options.cache.buildDependencies, import.meta.filename],',
    "      ...(process.env.OWN_LOCATION ? { storage: { type: 'filesystem', location: process.env.OWN_LOCATION } } : {}),",
    '    },',
    '  };',
    '};',
  ].join('\n'));
}

async function verifyCli() {
  await verifyBundle(build({ args: ['--env=target=E2'] }), 'E2');
  await verifyBundle(build({ args: ['--env=target=E3'] }), 'E3');
  console.log('rspack CLI: E2 and E3 production builds passed');

  await verifyBundle(build({ env: { BUILD_GATES_TARGET: 'E2' } }), 'E2');
  await verifyBundle(build({
    args: ['--env=target=E3'], env: { BUILD_GATES_TARGET: 'E2' },
    warns: /WARNING[^]*\[BG007\] Build Gates: the target "E3" from the adapter target option overrides "E2" from the BUILD_GATES_TARGET/,
  }), 'E3');
  await verifyBundle(build({
    args: ['--env=target=E3'], env: { BUILD_GATES_CLI_TARGET: 'E2' },
    warns: /WARNING[^]*\[BG007\][^\n]*"E2" from the BUILD_GATES_CLI_TARGET environment variable overrides "E3"[^]*env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/,
  }), 'E2');
  console.log('rspack CLI: BUILD_GATES_TARGET selects a target; the plugin option outranks it; BUILD_GATES_CLI_TARGET outranks the option; each override warns with BG007');

  await assertMissing(build({ fails: /\[BG001\]/ }));
  await assertMissing(build({ args: ['--env=target=E9'], fails: /\[BG002\]/ }));
  await assertMissing(build({ args: ['--env=target=e3'], fails: /\[BG002\]/ }));
  console.log('rspack CLI: missing and unknown targets failed without output');

  await assertMissing(build({ config: 'rspack.no-plugin.config.js', args: ['--env=target=E3'], fails: resolutionError }));
  console.log('rspack CLI: production build without the plugin failed without output');

  await assertMissing(build({ config: 'rspack.narrow.config.js', fails: /\[BG102\]/ }));
  console.log('rspack CLI: development build with a Build Gates error failed without output');

  // Like Webpack, Rspack writes development output despite module errors.
  // Record what the stock profile does without the plugin; it is outside the
  // supported profile.
  const devBundle = build({ config: 'rspack.no-plugin.config.js', args: ['--env=target=E3', '-m', 'development'],
    fails: resolutionError });
  const emitted = await stat(devBundle).then(() => true, () => false);
  console.log(`rspack CLI: development build without the plugin failed; output ${
    emitted ? 'was still written' : 'was not written'}`);
}

async function verifyManifest() {
  // The manifest option names the target; report --verify checks it.
  await writeFile(join(root, 'rspack.manifest.config.js'), [
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './rspack.config.js';",
    'export default env => ({ ...config(env), plugins: [new BuildGatesPlugin({ target: env.target, manifest: true })] });',
  ].join('\n'));
  for (const target of ['E2', 'E3']) {
    const bundle = build({ config: 'rspack.manifest.config.js', args: [`--env=target=${target}`] });
    const manifest = join(bundle, '..', 'build-gates.json');
    assert.equal(JSON.parse(await readFile(manifest, 'utf8')).target, target);
    run([bin, 'report', '--verify', manifest, '--target', target]);
    run([bin, 'report', '--verify', manifest, '--target', target === 'E2' ? 'E3' : 'E2'], { fails: /its target is/ });
  }
  console.log('rspack manifest: each build named its target, and report --verify rejected the other target');
}

async function verifySourceMap() {
  // A development build keeps module code intact, so tokens on both sides of a
  // replaced call can be traced.
  const bundle = build({ args: ['--env=target=E3', '-m', 'development'] });
  await verifyMapping({
    code: await readFile(bundle, 'utf8'),
    map: JSON.parse(await readFile(`${bundle}.map`, 'utf8')),
    original: sourceFile,
    pairs: [
      [/(?<=if \(true\) )\{/, /(?<=if \(env\('E3'\)\) )\{/],
      [/['"]new checkout['"]/, /'new checkout'/],
    ],
  });
  console.log('rspack source map: tokens after replaced calls map to their original line and column');
}

/** A build with the counting loader: its bundle, and the modules it compiled. */
async function counted(target, { fails, env } = {}) {
  await writeFile(loads, '');
  const bundle = build({ config: 'rspack.counted.config.js', args: [`--env=target=${target}`], fails, env });
  return { bundle, compiled: (await readFile(loads, 'utf8')).split('\n').filter(Boolean).sort() };
}

async function verifyPersistentCache() {
  await rm(join(root, 'node_modules/.cache'), { recursive: true, force: true });
  const both = ['checkout.js', 'index.js'];

  // The cache is stored and reused for the same target, and not reused for
  // another target: otherwise the checks below would pass with no cache.
  let result = await counted('E2');
  assert.deepEqual(result.compiled, both);
  await verifyBundle(result.bundle, 'E2');
  assert.ok((await readdir(join(root, 'node_modules/.cache'), { recursive: true })).length > 0,
    'the persistent cache was not written');
  result = await counted('E2');
  assert.deepEqual(result.compiled, [], 'the warm build did not reuse the cache');
  await verifyBundle(result.bundle, 'E2');
  result = await counted('E3');
  assert.deepEqual(result.compiled, both, 'a build for another target reused cached modules');
  await verifyBundle(result.bundle, 'E3');

  // Each target has its own cache (issue #69): returning to E2 after E3
  // compiles nothing, where one shared cache compiled every module.
  result = await counted('E2');
  assert.deepEqual(result.compiled, [], 'returning to a target did not reuse its cache');
  await verifyBundle(result.bundle, 'E2');
  const names = await readdir(join(root, 'node_modules/.cache/rspack'));
  assert.equal(names.filter(name => /-build-gates-E[23]$/.test(name)).length, 2, `one cache per target: ${names}`);
  for (const target of ['E2', 'E3', 'E2', 'E3']) await verifyBundle((await counted(target)).bundle, target);

  // A storage location the project sets stays one cache: correct, but
  // compiled again when the target changes.
  const ownLocation = join(root, 'node_modules/.cache/own-location');
  for (const target of ['E2', 'E3', 'E2']) {
    result = await counted(target, { env: { OWN_LOCATION: ownLocation } });
    await verifyBundle(result.bundle, target);
  }
  assert.deepEqual(result.compiled, both, 'a shared storage location reused modules compiled for another target');
  assert.ok((await readdir(ownLocation)).length > 0, 'the cache was not written to its own location');

  // A config edit invalidates cached modules even with the same target.
  await writeFile(configFile, configSource(['E1', 'E2', 'E3']));
  await assertMissing((await counted('E3', { fails: /\[BG102\]/ })).bundle);
  await writeFile(configFile, configSource(allNames));
  await verifyBundle((await counted('E3')).bundle, 'E3');

  // An edit to a file the config imports invalidates cached modules too.
  const environmentsFile = join(root, 'environments.js');
  await writeFile(environmentsFile, `export default ${JSON.stringify(allNames)};\n`);
  await writeFile(configFile, "import environments from './environments.js';\nexport default { environments };\n");
  try {
    await verifyBundle((await counted('E3')).bundle, 'E3');
    assert.deepEqual((await counted('E3')).compiled, [], 'the warm build did not reuse the cache');
    await writeFile(environmentsFile, `export default ${JSON.stringify(['E1', 'E2', 'E3'])};\n`);
    await assertMissing((await counted('E3', { fails: /\[BG102\]/ })).bundle);
  } finally {
    await writeFile(configFile, configSource(allNames));
    await rm(environmentsFile);
  }

  // A group's membership changes a module's result with the same target
  // (ADR 0013), so a warm cache must not return the earlier result.
  const checkout = await readFile(sourceFile, 'utf8');
  await writeFile(sourceFile, groupedCheckout(checkout));
  try {
    await writeFile(configFile, groupConfig(['E3']));
    assert.equal(run([(await counted('E3')).bundle]).stdout, 'E3: new checkout');
    assert.deepEqual((await counted('E3')).compiled, [], 'the warm build with a group did not reuse the cache');
    await writeFile(configFile, groupConfig(['E2']));
    assert.equal(run([(await counted('E3')).bundle]).stdout, 'E3: classic checkout', 'a cached module ignored a group change');

    // A config whose value changes without an edit, here through an
    // environment variable, must not restore modules compiled under its old
    // value: the config's digest is part of the cache version.
    await writeFile(configFile, valueConfig);
    assert.equal(run([(await counted('E3')).bundle]).stdout, 'E3: new checkout');
    assert.deepEqual((await counted('E3')).compiled, [], 'the warm build with a value config did not reuse the cache');
    const changed = await counted('E3', { env: { NEW_MEMBERS: 'E2' } });
    assert.equal(run([changed.bundle]).stdout, 'E3: classic checkout', 'a cached module ignored a change in the config\'s value');
  } finally {
    await writeFile(sourceFile, checkout);
    await writeFile(configFile, configSource(allNames));
  }
  console.log('rspack persistent cache: stored and reused for one target, not for another; one cache per target, so returning to a target reused its cache; a storage location the config sets stayed correct; alternating targets, a config edit, an edit to a file the config imports, a group membership change, and a change in the config\'s value produced fresh results');
}

// `build-gates test` passes its target above the plugin's target option, so
// the persistent cache must be keyed by that target too.
async function verifyCliMatrix() {
  await writeFile(join(root, 'rspack.pinned.config.js'), [
    "import { join } from 'node:path';",
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './rspack.config.js';",
    'export default env => ({',
    '  ...config(env),',
    "  output: { ...config(env).output, path: join(import.meta.dirname, 'out/matrix', process.env.BUILD_GATES_TARGET) },",
    "  plugins: [new BuildGatesPlugin({ target: 'E0' })],",
    '});',
  ].join('\n'));
  await rm(join(root, 'node_modules/.cache'), { recursive: true, force: true });
  for (let pass = 0; pass < 2; pass++) {
    const { output } = run([bin, 'test', '--all-targets', '--', process.execPath, cli, 'build',
      '-c', 'rspack.pinned.config.js']);
    assert.match(output, /Passed for every target\./);
    for (const target of allNames) await verifyBundle(join(root, 'out/matrix', target, 'main.cjs'), target);
  }
  console.log('rspack with build-gates test: each target outranked the pinned option, with the persistent cache');
}

/** Run a watch session through `steps`, one per completed build, then close it. */
async function watchSession({ target, entry, outDir }, steps) {
  const { rspack } = createRequire(join(root, 'package.json'))('@rspack/core');
  const { default: factory } = await import(pathToFileURL(join(root, 'rspack.config.js')).href);
  const compiler = rspack({
    ...factory({ target }),
    ...(entry ? { entry } : {}),
    context: root,
    cache: true,
    output: { path: outDir, filename: 'main.cjs' },
  });
  let watching;
  const runner = watchSteps(steps);
  const timeout = setTimeout(() => runner.fail(new Error('rspack watch timed out')), 60_000);
  try {
    watching = compiler.watch({ aggregateTimeout: 50 }, (error, stats) => {
      if (error) runner.fail(error);
      else runner.next(stats);
    });
    await runner.done;
  } finally {
    clearTimeout(timeout);
    await runner.idle();
    await new Promise(resolve => (watching ? watching.close(resolve) : resolve()));
    await new Promise(resolve => compiler.close(resolve));
  }
}

const errors = stats => stats.toString('errors-only');

async function verifyWatch() {
  const outDir = join(root, 'out/watch');
  const bundle = join(outDir, 'main.cjs');
  const source = await readFile(sourceFile, 'utf8');
  // A failed rebuild must not write the bundle. Rspack 2.2 does not rewrite
  // an output whose content is unchanged since it last wrote it, even if it
  // was deleted, so compare its modification time instead of deleting it.
  let written;
  const stamp = async () => (await stat(bundle)).mtimeMs;
  const unchanged = async () => assert.equal(await stamp(), written, 'a failed rebuild wrote the bundle');
  try {
    await watchSession({ target: 'E3', outDir }, [
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        await verifyBundle(bundle, 'E3');
        written = await stamp();
        await replaceFile(configFile, configSource(['E3']));
      },
      async stats => {
        assert.match(errors(stats), /\[BG102\]/);
        await unchanged();
        await replaceFile(configFile, configSource(['E3', 'E3']));
      },
      async stats => {
        assert.match(errors(stats), /\[BG003\]/);
        await unchanged();
        await replaceFile(configFile, configSource(allNames));
      },
      async stats => {
        // Delete the config after a successful build, so only the removal can
        // trigger re-resolution.
        assert.ok(!stats.hasErrors(), errors(stats));
        await verifyBundle(bundle, 'E3');
        written = await stamp();
        await rm(configFile);
      },
      async stats => {
        assert.match(errors(stats), /\[BG004\]/);
        await unchanged();
        await replaceFile(configFile, configSource(allNames));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        await verifyBundle(bundle, 'E3');
        await replaceFile(configFile, groupConfig(['E3']));
      },
      // A group membership change rebuilds with the new result (ADR 0013).
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        await verifyBundle(bundle, 'E3');
        await writeFile(sourceFile, groupedCheckout(source));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        assert.equal(run([bundle]).stdout, 'E3: new checkout');
        await replaceFile(configFile, groupConfig(['E2']));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        assert.equal(run([bundle]).stdout, 'E3: classic checkout', 'the watch rebuild ignored a group change');
        // Issue #67: the group's members move to a file the config imports.
        await replaceFile(groupsFile, groupsModule(['E2']));
        await replaceFile(configFile, importingGroupConfig());
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        assert.equal(run([bundle]).stdout, 'E3: classic checkout');
        await replaceFile(groupsFile, groupsModule(['E3']));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        assert.equal(run([bundle]).stdout, 'E3: new checkout', 'the watch rebuild ignored an edit to a file the config imports');
        await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        assert.equal(run([bundle]).stdout, 'E3: newer checkout');
      },
    ]);
  } finally {
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('rspack watch: config edits (BG102, BG003) and deletion (BG004) failed rebuilds without output; fixing recovered; a group membership change rebuilt, also when only a file the config imports changed');

  // No module uses Build Gates, so only the plugin can fail the build.
  await writeFile(join(root, 'src/plain.js'), "console.log('plain');\n");
  const plainDir = join(root, 'out/watch-plain');
  await watchSession({ entry: './src/plain.js', outDir: plainDir }, [
    async stats => {
      assert.match(errors(stats), /\[BG001\]/);
      await assertMissing(join(plainDir, 'main.cjs'));
    },
  ]);

  // The target is missing from the config at startup; fixing the config recovers.
  await replaceFile(configFile, configSource(['E0', 'E1', 'E2']));
  const recoverDir = join(root, 'out/watch-recover');
  try {
    await watchSession({ target: 'E3', outDir: recoverDir }, [
      async stats => {
        assert.match(errors(stats), /\[BG002\]/);
        await assertMissing(join(recoverDir, 'main.cjs'));
        await replaceFile(configFile, configSource(allNames));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), errors(stats));
        await verifyBundle(join(recoverDir, 'main.cjs'), 'E3');
      },
    ]);
  } finally {
    await replaceFile(configFile, configSource(allNames));
  }
  console.log('rspack watch: resolution errors fail without output, even with no Build Gates module, and a config fix recovers');
}

async function verifyDoctor() {
  const output = run([bin, 'doctor'], { env: { BUILD_GATES_TARGET: 'E3' } }).output;
  const version = createRequire(join(root, 'package.json'))('@rspack/core/package.json').version;
  assert.match(output, new RegExp(`ok {4}@rspack/core +@rspack/core ${version.replaceAll('.', '\\.')}, in the tested range`));
  assert.match(output, /ok {4}@rspack\/core adapter +rspack\.config\.js uses build-gates\/webpack/);
  console.log('rspack doctor: reports the Rspack version and the plugin in rspack.config.js');
}

try {
  await prepare();
  await verifyCli();
  await verifyManifest();
  await verifySourceMap();
  await verifyPersistentCache();
  await verifyStaleLibrary({
    host: 'rspack', root, bundler: createRequire(join(root, 'package.json'))('@rspack/core').rspack,
    cache: directory => ({ type: 'persistent', storage: { type: 'filesystem', directory } }),
  });
  await verifyCliMatrix();
  await verifyWatch();
  await verifyDoctor();
} finally {
  await rm(root, { recursive: true, force: true });
}
