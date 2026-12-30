// Production evidence for build-gates/rollup (ADR 0005). Installs the packed
// package into a copy of examples/rollup and drives the rollup CLI, the cache
// option, and a watch session. It drives the workspace's Rollup, from the
// selected host set, unless BUILD_GATES_ROLLUP names a version: the Rollup 5
// check (fixtures/consumer/rollup5) sets it, and this check then installs that
// Rollup into the consumer and drives it there.
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, groupConfig, groupedCheckout,
  groupsModule, importingGroupConfig,
  prepareConsumer,
  overwriteFile, resolutionError, runIn, verifyMapping, verifyMidBuildEdit, verifySource, watchUntil,
} from '../support.mjs';
import { installedVersion, spec } from '../hosts.mjs';

const rollupVersion = process.env.BUILD_GATES_ROLLUP;
const baseEnv = cleanEnv();
const root = await createRoot('rollup');
/** The Rollup the check drives: its CLI, and its rollup() and watch() APIs. */
let cli;
let rollup;
let watch;
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
let outputs = 0;

/** Run the rollup CLI into a fresh output file and return its path. */
function build({ args = [], env, fails, warns, config = 'rollup.config.js' } = {}) {
  const file = join(root, 'out', String(outputs++), 'main.js');
  const { output } = run([cli, '-c', config, '--file', file, ...args], { env, fails });
  // A target override is a warning (BG007) in the build's output.
  if (warns) assert.equal(output.match(new RegExp(warns.source, 'g'))?.length, 1, output);
  else if (!fails) assert.doesNotMatch(output, /\[BG007\]/);
  return file;
}

async function verifyBundle(file, target) {
  await verifySource(await readFile(file, 'utf8'), target);
  assert.equal(run([file]).stdout, expectedOutput(target));
}

async function prepare() {
  await prepareConsumer({
    root, run, example: 'rollup',
    files: ['src', 'build-gates.config.js', 'rollup.config.js'],
    packages: [spec('@rollup/plugin-node-resolve')],
    pinned: rollupVersion ? [`rollup@${rollupVersion}`] : [],
  });
  const require = createRequire(rollupVersion ? join(root, 'package.json') : import.meta.url);
  if (rollupVersion) {
    assert.equal(installedVersion('rollup', root), rollupVersion);
    // The rollup5 check skips Node releases below its engines.node, which
    // must stay Rollup's own.
    const fixture = JSON.parse(await readFile(new URL('../rollup5/package.json', import.meta.url), 'utf8'));
    assert.equal(require('rollup/package.json').engines.node, fixture.engines.node,
      'Rollup changed its Node floor: update engines in fixtures/consumer/rollup5/package.json');
  }
  cli = require.resolve('rollup/dist/bin/rollup');
  ({ rollup, watch } = await import(pathToFileURL(require.resolve('rollup')).href));
  const variant = (name, body) => writeFile(join(root, name), [
    "import { nodeResolve } from '@rollup/plugin-node-resolve';",
    "import { buildGates, failOnUnresolvedImport } from 'build-gates/rollup';",
    "import config from './rollup.config.js';",
    `export default args => ({ ...config(args), ${body} });`,
  ].join('\n'));
  // The supported profile with the plugin removed, then stock Rollup with the
  // plugin removed, then the plugin present but excluding every source file.
  await variant('rollup.no-plugin.config.js', 'plugins: [nodeResolve()]');
  await variant('rollup.stock.config.js', 'plugins: [nodeResolve()], onwarn: undefined');
  // A shared preset's plugin and the app's own, with another target (#77).
  await variant('rollup.twice.config.js',
    "plugins: [buildGates({ target: 'E2' }), buildGates({ target: 'E3' }), nodeResolve()]");
  await variant('rollup.skipped.config.js',
    'plugins: [buildGates({ target: args.configTarget, exclude: /src/ }), nodeResolve()], onwarn: undefined');
}

async function verifyCli() {
  for (const target of ['E2', 'E3']) {
    await verifyBundle(build({ args: ['--configTarget', target] }), target);
  }
  console.log('rollup CLI: E2 and E3 builds passed');

  await verifyBundle(build({ args: ['--environment', 'BUILD_GATES_TARGET:E2'] }), 'E2');
  await verifyBundle(build({
    args: ['--configTarget', 'E3'], env: { BUILD_GATES_TARGET: 'E2' },
    // Rollup 4.70.2 labels it [plugin build-gates]; Rollup 4.0.0, Plugin build-gates:.
    warns: /\(!\) (?:\[plugin build-gates\]|Plugin build-gates:) \[BG007\] Build Gates: the target "E3" from the adapter target option overrides "E2" from the BUILD_GATES_TARGET/,
  }), 'E3');
  console.log('rollup CLI: BUILD_GATES_TARGET selects a target; the plugin option outranks it, with a BG007 warning');

  await assertMissing(build({ fails: /\[BG001\]/ }));
  await assertMissing(build({ args: ['--configTarget', 'E9'], fails: /\[BG002\]/ }));
  await assertMissing(build({ args: ['--configTarget', 'e3'], fails: /\[BG002\]/ }));
  console.log('rollup CLI: missing and unknown targets failed without output');

  await assertMissing(build({ config: 'rollup.no-plugin.config.js', args: ['--configTarget', 'E3'],
    fails: resolutionError }));
  console.log('rollup CLI: the supported profile without the plugin failed without output');

  await assertMissing(build({ config: 'rollup.skipped.config.js', args: ['--configTarget', 'E3'],
    fails: /\[BG301\]/ }));
  console.log('rollup CLI: the plugin rejected an excluded module that imports the compile-time API');

  await assertMissing(build({ config: 'rollup.twice.config.js', fails: /\[BG301\][^]*added 2 times to the same Rollup build/ }));
  console.log('rollup CLI: the plugin added twice failed with BG301 without output');

  // Outside the supported profile: record stock Rollup without the plugin.
  const stock = build({ config: 'rollup.stock.config.js', args: ['--configTarget', 'E3'] });
  assert.match(await readFile(stock, 'utf8'), /build-gates\/compile-time/);
  console.log('rollup CLI: stock warnings without the plugin still emit a residual import (unsupported)');
}

async function verifySourceMap() {
  // Without tree-shaking, code on both sides of each replaced call survives.
  const file = build({ args: ['--configTarget', 'E3', '--no-treeshake'] });
  await verifyMapping({
    code: await readFile(file, 'utf8'),
    map: JSON.parse(await readFile(`${file}.map`, 'utf8')),
    original: join(root, 'src/checkout.js'),
    pairs: [
      [/(?<=if \(true\) )\{/, /(?<=if \(env\('E3'\)\) )\{/],
      [/['"]new checkout['"]/, /'new checkout'/],
    ],
  });
  console.log('rollup source map: tokens after replaced calls map to their original line and column');
}

async function loadConfig(args) {
  const { default: factory } = await import(pathToFileURL(join(root, 'rollup.config.js')).href);
  return { ...factory(args), input: join(root, 'src/index.js') };
}

async function bundleTo(options, file) {
  const bundle = await rollup(options);
  try {
    await bundle.write({ file, format: 'es' });
    return bundle.cache;
  } finally {
    await bundle.close();
  }
}

async function verifyCache() {
  // The cache option hands transformed modules from one build to the next.
  let cache;
  for (const target of ['E2', 'E3', 'E2']) {
    const file = join(root, 'out', `cache-${outputs++}`, 'main.js');
    cache = await bundleTo({ ...await loadConfig({ configTarget: target }), cache }, file);
    await verifyBundle(file, target);
  }
  await writeFile(configFile, configSource(['E1', 'E2', 'E3']));
  try {
    const file = join(root, 'out', `cache-${outputs++}`, 'main.js');
    await assert.rejects(bundleTo({ ...await loadConfig({ configTarget: 'E3' }), cache }, file),
      /\[BG102\]/);
    await assertMissing(file);
  } finally {
    await writeFile(configFile, configSource(allNames));
  }

  // A group's membership changes a cached module's result with the same
  // target (ADR 0013), so it is recompiled.
  const checkoutFile = join(root, 'src/checkout.js');
  const checkout = await readFile(checkoutFile, 'utf8');
  await writeFile(checkoutFile, groupedCheckout(checkout));
  try {
    for (const [members, expected] of [[['E3'], 'E3: new checkout'], [['E2'], 'E3: classic checkout']]) {
      await writeFile(configFile, groupConfig(members));
      const file = join(root, 'out', `cache-${outputs++}`, 'main.js');
      cache = await bundleTo({ ...await loadConfig({ configTarget: 'E3' }), cache }, file);
      assert.equal(run([file]).stdout, expected, `a cached module with the group ${JSON.stringify(members)}`);
    }
  } finally {
    await writeFile(checkoutFile, checkout);
    await writeFile(configFile, configSource(allNames));
  }

  // Build Gates runs first; a later plugin must still be able to request
  // recompilation of a cached module that does not use Build Gates. The
  // first build reuses index.js from the cache; only the second asks again.
  const seen = [];
  const probe = version => ({
    name: 'probe',
    transform(code, id) { if (id.endsWith('index.js')) seen.push(version); },
    shouldTransformCachedModule() { return version === 2 ? true : null; },
  });
  for (const version of [1, 2]) {
    const options = await loadConfig({ configTarget: 'E2' });
    const file = join(root, 'out', `probe-${outputs++}`, 'main.js');
    cache = await bundleTo({ ...options, plugins: [...options.plugins, probe(version)], cache }, file);
  }
  assert.deepEqual(seen, [2], 'a later plugin could not request recompilation of a cached module');

  // No module uses Build Gates and no target is set: the build still fails.
  await writeFile(join(root, 'src/plain.js'), "console.log('plain');\n");
  const plain = join(root, 'out', 'plain', 'main.js');
  await assert.rejects(bundleTo({ ...await loadConfig({}), input: join(root, 'src/plain.js') }, plain),
    /\[BG001\]/);
  await assertMissing(plain);
  console.log('rollup cache: reused modules were recompiled for each target, config, and group membership; later plugins can request recompilation; BG001 without Build Gates modules');
}

// One bundle written to two outputs gets a manifest in each.
async function verifyManifestOutputs() {
  const consumer = createRequire(join(root, 'package.json'));
  const load = async name => import(pathToFileURL(consumer.resolve(name)).href);
  const { buildGates, failOnUnresolvedImport } = await load('build-gates/rollup');
  const { nodeResolve } = await load('@rollup/plugin-node-resolve');
  const bundle = await rollup({
    input: join(root, 'src/index.js'), onwarn: failOnUnresolvedImport,
    plugins: [buildGates({ target: 'E3', manifest: { sourceRevision: 'multi' } }), nodeResolve()],
  });
  try {
    for (const [format, extension] of [['es', 'js'], ['cjs', 'cjs']]) {
      const dir = join(root, 'out', `multi-${outputs++}`);
      await bundle.write({ dir, format, entryFileNames: `main.${extension}` });
      await verifyBundle(join(dir, `main.${extension}`), 'E3');
      const manifest = JSON.parse(await readFile(join(dir, 'build-gates.json'), 'utf8'));
      assert.equal(manifest.target, 'E3', format);
      assert.equal(manifest.sourceRevision, 'multi', format);
    }
  } finally {
    await bundle.close();
  }
  console.log('rollup manifest: each of two outputs from one bundle has a manifest for the target');
}

async function verifyWatch() {
  const outDir = join(root, 'out', 'watch');
  const sourceFile = join(root, 'src/checkout.js');
  const groupsFile = join(root, 'groups.js');
  const source = await readFile(sourceFile, 'utf8');
  const steps = [
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBundle(join(dir, 'main.js'), 'E3');
      },
      async edit() {
        await overwriteFile(configFile, configSource(['E3']));
      },
    },
    {
      async expect(error, dir) {
        assert.match(error?.message ?? '', /\[BG102\]/);
        await assertMissing(join(dir, 'main.js'));
      },
      async edit() {
        await overwriteFile(configFile, configSource(['E3', 'E3']));
      },
    },
    {
      async expect(error, dir) {
        assert.match(error?.message ?? '', /\[BG003\]/);
      },
      async edit() {
        await overwriteFile(configFile, configSource(allNames));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBundle(join(dir, 'main.js'), 'E3');
      },
      async edit() {
        await rm(configFile);
      },
    },
    {
      async expect(error, dir) {
        assert.match(error?.message ?? '', /\[BG004\]/);
        await assertMissing(join(dir, 'main.js'));
      },
      async edit() {
        await overwriteFile(configFile, configSource(allNames));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBundle(join(dir, 'main.js'), 'E3');
      },
      async edit() {
        await overwriteFile(configFile, groupConfig(['E3']));
      },
    },
    // A group membership change rebuilds with the new result (ADR 0013).
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBundle(join(dir, 'main.js'), 'E3');
      },
      async edit() {
        await overwriteFile(sourceFile, groupedCheckout(source));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(run([join(dir, 'main.js')]).stdout, 'E3: new checkout');
      },
      async edit() {
        await overwriteFile(configFile, groupConfig(['E2']));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(run([join(dir, 'main.js')]).stdout, 'E3: classic checkout', 'the watch rebuild ignored a group change');
      },
      async edit() {
        // Issue #67: the group's members move to a file the config imports.
        await overwriteFile(groupsFile, groupsModule(['E1', 'E2']));
        await overwriteFile(configFile, importingGroupConfig());
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(run([join(dir, 'main.js')]).stdout, 'E3: classic checkout');
        // A build from before the edit gives the same result, but does not watch groups.js.
        const { groups } = JSON.parse(await readFile(join(dir, 'build-gates.json'), 'utf8'));
        assert.deepEqual(groups, { NEW: ['E1', 'E2'] });
      },
      async edit() {
        await overwriteFile(groupsFile, groupsModule(['E3']));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(run([join(dir, 'main.js')]).stdout, 'E3: new checkout', 'the watch rebuild ignored an edit to a file the config imports');
      },
      async edit() {
        await overwriteFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(run([join(dir, 'main.js')]).stdout, 'E3: newer checkout');
      },
    },
  ];

  const watcher = watch({
    ...await loadConfig({ configTarget: 'E3' }),
    output: { file: join(outDir, 'main.js'), format: 'es' },
    watch: { buildDelay: 50 },
  });
  const session = watchUntil(steps, outDir);
  try {
    // ERROR (if any) precedes the build's END event.
    let failure;
    watcher.on('event', event => {
      if (event.result) event.result.close();
      if (event.code === 'ERROR') failure = event.error;
      if (event.code === 'END') {
        const error = failure;
        failure = undefined;
        session.complete(error);
      }
    });
    await session.done;
  } finally {
    await session.stop();
    await watcher.close();
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('rollup watch: config edits (BG102, BG003) and deletion (BG004) failed rebuilds without output; fixing recovered; a group membership change rebuilt, also when only a file the config imports changed');
}

const cwd = process.cwd();
try {
  await prepare();
  await verifyCli();
  await verifySourceMap();
  // Rollup has no project root; the plugin discovers the config from the
  // working directory, as the CLI runs do.
  process.chdir(root);
  await verifyCache();
  await verifyManifestOutputs();
  const { buildGates } = await import(pathToFileURL(createRequire(join(root, 'package.json')).resolve('build-gates/rollup')).href);
  await verifyMidBuildEdit({
    host: 'rollup', root, configFile,
    async build(entry, plugin) {
      const bundle = await rollup({
        input: entry, plugins: [plugin, buildGates({ target: 'E3' })],
        onwarn: warning => plugin.warnings.push(warning.message),
      });
      const { output } = await bundle.generate({});
      await bundle.close();
      return output;
    },
  });
  await verifyWatch();
} finally {
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
