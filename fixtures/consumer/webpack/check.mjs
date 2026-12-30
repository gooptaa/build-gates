// Production evidence for build-gates/webpack (ADR 0004). Installs the packed
// package into a copy of examples/webpack outside the workspace and drives the
// real webpack CLI, the persistent cache, and a watch session.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { TraceMap, originalPositionFor, sourceContentFor } from '@jridgewell/trace-mapping';
import webpack from 'webpack';

import { releaseAgeArg } from '../hosts.mjs';
import { verifyStaleLibrary } from '../stale-library.mjs';
import {
  groupConfig, groupedCheckout, groupsModule, importingGroupConfig, packageTarball, replaceFile, watchSteps,
} from '../support.mjs';

const require = createRequire(import.meta.url);
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const cli = require.resolve('webpack-cli/bin/cli.js');
const root = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-webpack-')));
const baseEnv = { ...process.env };
delete baseEnv.BUILD_GATES_TARGET;
delete process.env.BUILD_GATES_TARGET;

const resolutionError = /(?=.*build-gates)(?=.*compile-time)(?=.*(?:resolv|find|export|missing))/i;
const configSource = names => [
  "import { defineConfig } from 'build-gates/config';",
  `export default defineConfig({ environments: ${JSON.stringify(names)} });`,
].join('\n');
const allNames = ['E0', 'E1', 'E2', 'E3'];
const valueConfig = [
  "import { defineConfig } from 'build-gates/config';",
  `export default defineConfig({ environments: ${JSON.stringify(allNames)},`,
  "  groups: { NEW: process.env.NEW_MEMBERS === 'E2' ? ['E2'] : ['E3'] } });",
].join('\n');
let outputs = 0;

function run(args, { env = {}, fails } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', env: { ...baseEnv, ...env }, timeout: 60_000,
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  if (fails) {
    assert.ok(Number.isInteger(result.status) && result.status > 0, output);
    assert.match(output, fails);
  } else {
    assert.equal(result.status, 0, output);
  }
  return { output, stdout: result.stdout.trim() };
}

/** Run the webpack CLI into a fresh output directory and return the bundle path. */
function build({ args = [], env, fails, warns, config = 'webpack.config.js' } = {}) {
  const dir = join(root, 'out', String(outputs++));
  const { output } = run([cli, '--config', config, '--output-path', dir, ...args], { env, fails });
  // A target override is a warning (BG007) in the build's output.
  if (warns) assert.match(output, warns);
  else if (!fails) assert.doesNotMatch(output, /\[BG007\]/);
  return join(dir, 'main.cjs');
}

async function assertMissing(path) {
  await assert.rejects(() => stat(path), { code: 'ENOENT' }, `${path} was emitted`);
}

async function verifyBundle(bundle, target) {
  const code = await readFile(bundle, 'utf8');
  assert.ok(!code.includes('build-gates/compile-time'), 'compile-time import survived');
  assert.doesNotMatch(code, /\benv\s*\(/);
  const expected = target === 'E3' ? 'new checkout' : 'classic checkout';
  assert.equal(run([bundle]).stdout, `${target}: ${expected}`);
  // Optimizer behavior, reported separately from compiler correctness.
  assert.ok(!code.includes(target === 'E3' ? 'classic checkout' : 'new checkout'),
    'the minifier kept the unselected branch');
  return code;
}

async function prepareConsumer() {
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run this check using npm run test:webpack');
  const tarball = await packageTarball(root, run);

  for (const name of ['src', 'build-gates.config.js', 'webpack.config.js']) {
    await cp(join(repo, 'examples/webpack', name), join(root, name), { recursive: true });
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'build-gates-webpack-consumer', private: true, type: 'module',
  }));
  run([npm, 'install', `./${tarball}`, '--ignore-scripts',
    '--no-audit', '--no-fund', '--no-package-lock', '--engine-strict', releaseAgeArg]);

  // The example config with the plugin removed, and a development build with
  // a config that rejects the example's E0, E1, and E2 calls.
  await writeFile(join(root, 'webpack.no-plugin.config.js'), [
    "import config from './webpack.config.js';",
    'export default env => ({ ...config(env), plugins: [] });',
  ].join('\n'));
  await writeFile(join(root, 'webpack.own-location.config.js'), [
    "import config from './webpack.config.js';",
    'export default env => {',
    '  const options = config(env);',
    "  return { ...options, cache: { ...options.cache, cacheLocation: `${import.meta.dirname}/node_modules/.cache/own-location` } };",
    '};',
  ].join('\n'));
  await writeFile(join(root, 'narrow.config.mjs'), "export default { environments: ['E3'] };");
  await writeFile(join(root, 'webpack.narrow.config.js'), [
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './webpack.config.js';",
    'export default env => ({',
    "  ...config(env), mode: 'development',",
    "  plugins: [new BuildGatesPlugin({ target: 'E3', config: 'narrow.config.mjs' })],",
    '});',
  ].join('\n'));
}

async function verifyCli() {
  const e2 = build({ args: ['--env', 'target=E2'] });
  await verifyBundle(e2, 'E2');
  await verifyBundle(build({ args: ['--env', 'target=E3'] }), 'E3');
  console.log('webpack CLI: E2 and E3 production builds passed');

  await verifyBundle(build({ env: { BUILD_GATES_TARGET: 'E2' } }), 'E2');
  await verifyBundle(build({
    args: ['--env', 'target=E3'], env: { BUILD_GATES_TARGET: 'E2' },
    warns: /WARNING[^]*\[BG007\] Build Gates: the target "E3" from the adapter target option overrides "E2" from the BUILD_GATES_TARGET/,
  }), 'E3');
  await verifyBundle(build({
    args: ['--env', 'target=E3'], env: { BUILD_GATES_CLI_TARGET: 'E2' },
    warns: /WARNING[^]*\[BG007\][^\n]*"E2" from the BUILD_GATES_CLI_TARGET environment variable overrides "E3"[^]*env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/,
  }), 'E2');
  console.log('webpack CLI: BUILD_GATES_TARGET selects a target; the plugin option outranks it; BUILD_GATES_CLI_TARGET outranks the option; each override warns with BG007');

  await assertMissing(build({ fails: /\[BG001\]/ }));
  await assertMissing(build({ args: ['--env', 'target=E9'], fails: /\[BG002\]/ }));
  await assertMissing(build({ args: ['--env', 'target=e3'], fails: /\[BG002\]/ }));
  console.log('webpack CLI: missing and unknown targets failed without output');

  await assertMissing(build({ config: 'webpack.no-plugin.config.js', args: ['--env', 'target=E3'],
    fails: resolutionError }));
  console.log('webpack CLI: production build without the plugin failed without output');

  await assertMissing(build({ config: 'webpack.narrow.config.js', fails: /\[BG102\]/ }));
  console.log('webpack CLI: development build with a Build Gates error failed without output');

  // Webpack writes development output despite module errors. Record what the
  // stock profile does without the plugin; it is outside the supported profile.
  const devBundle = build({ config: 'webpack.no-plugin.config.js',
    args: ['--env', 'target=E3', '--mode', 'development'], fails: resolutionError });
  const emitted = await stat(devBundle).then(() => true, () => false);
  console.log(`webpack CLI: development build without the plugin failed; output ${
    emitted ? 'was still written' : 'was not written'}`);

}

async function verifySourceMap() {
  // A development build keeps module code intact, so tokens on both sides of a
  // replaced call can be traced. (Production minification inlines checkout().)
  const bundle = build({ args: ['--env', 'target=E3', '--mode', 'development'] });
  const code = await readFile(bundle, 'utf8');
  const map = JSON.parse(await readFile(`${bundle}.map`, 'utf8'));
  const trace = new TraceMap(map);
  const source = await readFile(join(root, 'src/checkout.js'), 'utf8');
  const position = (text, pattern) => {
    const index = text.search(pattern);
    assert.ok(index >= 0, String(pattern));
    const lines = text.slice(0, index).split('\n');
    return { line: lines.length, column: lines.at(-1).length };
  };
  // The brace after the replaced call on the same line, and the branch body.
  for (const [generated, original] of [
    [/(?<=if \(true\) )\{/, /(?<=if \(env\('E3'\)\) )\{/],
    [/['"]new checkout['"]/, /'new checkout'/],
  ]) {
    const mapped = originalPositionFor(trace, position(code, generated));
    assert.match(mapped.source ?? '', /src\/checkout\.js$/);
    assert.deepEqual({ line: mapped.line, column: mapped.column }, position(source, original),
      String(generated));
    assert.equal(sourceContentFor(trace, mapped.source), source,
      'the map does not carry the original source');
  }
  console.log('webpack source map: tokens after replaced calls map to their original line and column');
}

/** Run the webpack CLI and return its output and bundle. */
function buildWithOutput(args, env) {
  const dir = join(root, 'out', String(outputs++));
  const { output } = run([cli, '--output-path', dir, ...args], { env });
  assert.doesNotMatch(output, /Caching failed/, 'webpack could not store its cache');
  return { output, bundle: join(dir, 'main.cjs') };
}

async function verifyPersistentCache() {
  const cacheDir = join(root, 'node_modules/.cache/webpack');
  await rm(cacheDir, { recursive: true, force: true });

  // The cache is stored and reused for the same target, and not reused for
  // another target: otherwise the checks below would pass with no cache.
  let { output, bundle } = buildWithOutput(['--env', 'target=E2']);
  await verifyBundle(bundle, 'E2');
  assert.ok((await readdir(cacheDir, { recursive: true })).some(name => name.endsWith('index.pack')),
    'the filesystem cache was not written');
  ({ output, bundle } = buildWithOutput(['--env', 'target=E2']));
  assert.match(output, /cached modules [^\n]*\[cached\]/, 'the warm build did not reuse the cache');
  await verifyBundle(bundle, 'E2');
  ({ output, bundle } = buildWithOutput(['--env', 'target=E3']));
  assert.match(output, /\[built\]/, 'a build for another target reused cached modules');
  await verifyBundle(bundle, 'E3');

  // Each target has its own cache (issue #69): returning to E2 after E3
  // rebuilds nothing, where one shared cache rebuilt every module.
  ({ output, bundle } = buildWithOutput(['--env', 'target=E2']));
  assert.doesNotMatch(output, /\[built\]/, 'returning to a target did not reuse its cache');
  await verifyBundle(bundle, 'E2');
  const names = (await readdir(cacheDir)).sort();
  assert.deepEqual(names.filter(name => /-build-gates-E[23]$/.test(name)).length, 2, `one cache per target: ${names}`);

  for (const target of ['E2', 'E3', 'E2', 'E3']) {
    await verifyBundle(buildWithOutput(['--env', `target=${target}`]).bundle, target);
  }

  // A cacheLocation the project sets stays one cache: correct, but rebuilt
  // when the target changes.
  const ownLocation = join(root, 'node_modules/.cache/own-location');
  await rm(ownLocation, { recursive: true, force: true });
  for (const target of ['E2', 'E3', 'E2']) {
    ({ output, bundle } = buildWithOutput(['--config', 'webpack.own-location.config.js', '--env', `target=${target}`]));
    await verifyBundle(bundle, target);
  }
  assert.match(output, /\[built\]/, 'a shared cacheLocation reused modules compiled for another target');
  assert.ok((await readdir(ownLocation)).some(name => name.endsWith('.pack')), 'the cache was not written to its own cacheLocation');

  // An edit to a file the config imports invalidates cached modules too:
  // Webpack tracks the config's imports as build dependencies.
  const environmentsFile = join(root, 'environments.js');
  await writeFile(environmentsFile, `export default ${JSON.stringify(allNames)};\n`);
  await writeFile(join(root, 'build-gates.config.js'),
    "import environments from './environments.js';\nexport default { environments };\n");
  try {
    await verifyBundle(buildWithOutput(['--env', 'target=E3']).bundle, 'E3');
    await writeFile(environmentsFile, `export default ${JSON.stringify(['E1', 'E2', 'E3'])};\n`);
    await assertMissing(build({ args: ['--env', 'target=E3'], fails: /\[BG102\]/ }));
  } finally {
    await writeFile(join(root, 'build-gates.config.js'), configSource(allNames));
    await rm(environmentsFile);
  }

  // A config edit invalidates cached modules even with the same target.
  await writeFile(join(root, 'build-gates.config.js'), configSource(['E1', 'E2', 'E3']));
  await assertMissing(build({ args: ['--env', 'target=E3'], fails: /\[BG102\]/ }));
  await writeFile(join(root, 'build-gates.config.js'), configSource(allNames));
  await verifyBundle(build({ args: ['--env', 'target=E3'] }), 'E3');

  // A group's membership changes a module's result with the same target
  // (ADR 0013), so a warm cache must not return the earlier result.
  const checkoutFile = join(root, 'src/checkout.js');
  const checkout = await readFile(checkoutFile, 'utf8');
  await writeFile(checkoutFile, groupedCheckout(checkout));
  try {
    await writeFile(join(root, 'build-gates.config.js'), groupConfig(['E3']));
    await verifyBundle(buildWithOutput(['--env', 'target=E3']).bundle, 'E3');
    ({ output, bundle } = buildWithOutput(['--env', 'target=E3']));
    assert.match(output, /\[cached\]/, 'the warm build with a group did not reuse the cache');
    await writeFile(join(root, 'build-gates.config.js'), groupConfig(['E2']));
    ({ output, bundle } = buildWithOutput(['--env', 'target=E3']));
    assert.equal(run([bundle]).stdout, 'E3: classic checkout', 'a cached module ignored a group change');

    // A config whose value changes without an edit, here through an
    // environment variable, must not restore modules compiled under its old
    // value: the config's digest is part of the cache version.
    await writeFile(join(root, 'build-gates.config.js'), valueConfig);
    ({ output, bundle } = buildWithOutput(['--env', 'target=E3']));
    assert.equal(run([bundle]).stdout, 'E3: new checkout');
    ({ output, bundle } = buildWithOutput(['--env', 'target=E3']));
    assert.match(output, /\[cached\]/, 'the warm build with a value config did not reuse the cache');
    ({ output, bundle } = buildWithOutput(['--env', 'target=E3'], { NEW_MEMBERS: 'E2' }));
    assert.equal(run([bundle]).stdout, 'E3: classic checkout', 'a cached module ignored a change in the config\'s value');
  } finally {
    await writeFile(checkoutFile, checkout);
    await writeFile(join(root, 'build-gates.config.js'), configSource(allNames));
  }
  console.log('webpack filesystem cache: stored and reused for one target, not for another; one cache per target, so returning to a target reused its cache; a cacheLocation the config sets stayed correct; alternating targets, a config edit, a group membership change, a change in the config\'s value, and an edit to a file the config imports produced fresh results');
}

// Through the Node API nothing adds a build dependency before the plugin
// does, so it cannot copy the form of an existing entry. In the form this
// Webpack does not normalize to, every store fails and nothing is cached.
async function verifyNodeApiCache() {
  const { default: factory } = await import(pathToFileURL(join(root, 'webpack.config.js')).href);
  const cacheDirectory = join(root, 'node_modules/.cache/node-api');
  await rm(cacheDirectory, { recursive: true, force: true });
  const once = () => new Promise((resolve, reject) => {
    const warnings = [];
    const compiler = webpack({
      ...factory({ target: 'E3' }),
      context: root,
      cache: { type: 'filesystem', cacheDirectory },
      output: { path: join(root, 'out', 'node-api'), filename: 'main.cjs' },
      infrastructureLogging: { level: 'none' },
    });
    compiler.hooks.infrastructureLog.tap('check', (origin, type, args) => {
      if (type === 'warn' || type === 'error') warnings.push(`${origin}: ${args.join(' ')}`);
    });
    compiler.run((error, stats) => {
      if (error) return reject(error);
      const built = stats.toJson({ modules: true, all: false }).modules.filter(module => module.built).length;
      const errors = stats.hasErrors() ? stats.toString('errors-only') : '';
      compiler.close(closeError => (closeError ? reject(closeError) : resolve({ built, warnings, errors })));
    });
  });
  const cold = await once();
  assert.equal(cold.errors, '');
  assert.deepEqual(cold.warnings, [], 'webpack could not store its cache');
  assert.ok(cold.built > 0, 'the cold build compiled nothing');
  await verifyBundle(join(root, 'out', 'node-api', 'main.cjs'), 'E3');
  const warm = await once();
  assert.deepEqual(warm.warnings, [], 'webpack could not store its cache');
  assert.equal(warm.built, 0, 'the warm build did not reuse the cache');
  await verifyBundle(join(root, 'out', 'node-api', 'main.cjs'), 'E3');
  console.log('webpack Node API: a filesystem cache without build dependencies stored, and the next build reused it');
}

// `build-gates test` passes its target to Webpack above the plugin's target
// option, so the persistent cache must be keyed by that target too: a warm
// cache must never return a module compiled for another target.
async function verifyCliMatrix() {
  await writeFile(join(root, 'webpack.pinned.config.js'), [
    "import { join } from 'node:path';",
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './webpack.config.js';",
    'export default env => ({',
    '  ...config(env),',
    "  output: { ...config(env).output, path: join(import.meta.dirname, 'out/matrix', process.env.BUILD_GATES_TARGET) },",
    "  plugins: [new BuildGatesPlugin({ target: 'E0' })],",
    '});',
  ].join('\n'));
  const bin = join(root, 'node_modules/.bin/build-gates');
  await rm(join(root, 'node_modules/.cache/webpack'), { recursive: true, force: true });
  for (let pass = 0; pass < 2; pass++) {
    const { output } = run([bin, 'test', '--all-targets', '--', process.execPath, cli,
      '--config', 'webpack.pinned.config.js']);
    assert.match(output, /Passed for every target\./);
    assert.doesNotMatch(output, /Caching failed/, 'webpack could not store its cache');
    for (const target of allNames) {
      await verifyBundle(join(root, 'out/matrix', target, 'main.cjs'), target);
    }
  }
  console.log('webpack with build-gates test: each target outranked the pinned option, with the filesystem cache');
}

async function verifyWatch() {
  const { default: factory } = await import(pathToFileURL(join(root, 'webpack.config.js')).href);
  const outDir = join(root, 'out', 'watch');
  const bundle = join(outDir, 'main.cjs');
  const compiler = webpack({
    ...factory({ target: 'E3' }),
    context: root,
    cache: { type: 'memory' },
    output: { path: outDir, filename: 'main.cjs' },
  });
  const configFile = join(root, 'build-gates.config.js');
  const groupsFile = join(root, 'groups.js');
  const sourceFile = join(root, 'src/checkout.js');
  const source = await readFile(sourceFile, 'utf8');

  const steps = [
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      await verifyBundle(bundle, 'E3');
      await rm(bundle);
      await replaceFile(configFile, configSource(['E3']));
    },
    async stats => {
      assert.match(stats.toString('errors-only'), /\[BG102\]/);
      await assertMissing(bundle);
      await replaceFile(configFile, configSource(['E3', 'E3']));
    },
    async stats => {
      assert.match(stats.toString('errors-only'), /\[BG003\]/);
      await assertMissing(bundle);
      await replaceFile(configFile, configSource(allNames));
    },
    async stats => {
      // Delete the config after a successful build, so only the removal can
      // trigger re-resolution.
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      await verifyBundle(bundle, 'E3');
      await rm(bundle);
      await rm(configFile);
    },
    async stats => {
      assert.match(stats.toString('errors-only'), /\[BG004\]/);
      await assertMissing(bundle);
      await replaceFile(configFile, configSource(allNames));
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      await verifyBundle(bundle, 'E3');
      await replaceFile(configFile, groupConfig(['E3']));
    },
    // A group membership change rebuilds with the new result (ADR 0013).
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      await verifyBundle(bundle, 'E3');
      await writeFile(sourceFile, groupedCheckout(source));
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      assert.equal(run([bundle]).stdout, 'E3: new checkout');
      await replaceFile(configFile, groupConfig(['E2']));
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      assert.equal(run([bundle]).stdout, 'E3: classic checkout', 'the watch rebuild ignored a group change');
      // Issue #67: the group's members move to a file the config imports.
      await replaceFile(groupsFile, groupsModule(['E2']));
      await replaceFile(configFile, importingGroupConfig());
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      assert.equal(run([bundle]).stdout, 'E3: classic checkout');
      await replaceFile(groupsFile, groupsModule(['E3']));
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      assert.equal(run([bundle]).stdout, 'E3: new checkout', 'the watch rebuild ignored an edit to a file the config imports');
      await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
    },
    async stats => {
      assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
      assert.equal(run([bundle]).stdout, 'E3: newer checkout');
    },
  ];

  let watching;
  const runner = watchSteps(steps);
  const timeout = setTimeout(() => runner.fail(new Error('webpack watch timed out')), 60_000);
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
    await writeFile(sourceFile, source);
    await replaceFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('webpack watch: config edits (BG102, BG003) and deletion (BG004) failed rebuilds without output; fixing recovered; a group membership change rebuilt, also when only a file the config imports changed');
}

/** Run a watch session through `steps`, one per completed build, then close it. */
async function watchSession({ target, entry, outDir }, steps) {
  const { default: factory } = await import(pathToFileURL(join(root, 'webpack.config.js')).href);
  const options = factory({ target });
  const compiler = webpack({
    ...options,
    ...(entry ? { entry } : {}),
    context: root,
    cache: { type: 'memory' },
    output: { path: outDir, filename: 'main.cjs' },
  });
  let watching;
  const runner = watchSteps(steps);
  const timeout = setTimeout(() => runner.fail(new Error('webpack watch timed out')), 60_000);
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
  }
}

async function verifyWatchResolutionErrors() {
  const configFile = join(root, 'build-gates.config.js');

  // No module uses Build Gates, so only the plugin can fail the build.
  await writeFile(join(root, 'src/plain.js'), "console.log('plain');\n");
  const plainDir = join(root, 'out', 'watch-plain');
  await watchSession({ entry: './src/plain.js', outDir: plainDir }, [
    async stats => {
      assert.match(stats.toString('errors-only'), /\[BG001\]/);
      await assertMissing(join(plainDir, 'main.cjs'));
    },
  ]);

  // The target is missing from the config at startup; fixing the config recovers.
  await replaceFile(configFile, configSource(['E0', 'E1', 'E2']));
  const outDir = join(root, 'out', 'watch-recover');
  try {
    await watchSession({ target: 'E3', outDir }, [
      async stats => {
        assert.match(stats.toString('errors-only'), /\[BG002\]/);
        await assertMissing(join(outDir, 'main.cjs'));
        await replaceFile(configFile, configSource(allNames));
      },
      async stats => {
        assert.ok(!stats.hasErrors(), stats.toString('errors-only'));
        await verifyBundle(join(outDir, 'main.cjs'), 'E3');
      },
    ]);
  } finally {
    await replaceFile(configFile, configSource(allNames));
  }
  console.log('webpack watch: resolution errors fail without output, even with no Build Gates module, and a config fix recovers');
}

/**
 * The plugin keys the cache by changing options that the host has already
 * normalized, in a shape neither Webpack nor Rspack documents.
 * Webpack's schema rejects these configs before any plugin runs, so apply the
 * plugin to stub compilers: a cache the plugin does not recognize must fail,
 * not stay unkeyed.
 */
async function verifyUnkeyableCache() {
  const { BuildGatesPlugin } = await import(pathToFileURL(join(root, 'node_modules/build-gates/webpack.js')).href);
  const apply = cache => new BuildGatesPlugin({ target: 'E3' }).apply({ context: root, options: { cache } });
  for (const cache of [
    { type: 'unknown' },
    { type: 'filesystem', buildDependencies: ['webpack.config.js'] },
    { type: 'persistent', buildDependencies: { config: ['webpack.config.js'] } },
    { type: 'persistent', version: 1 },
  ]) {
    assert.throws(() => apply(cache), /\[BG301\].*cannot key this cache by target/, JSON.stringify(cache));
  }
  console.log('webpack plugin: a cache type or shape it does not recognize failed with BG301');
}

try {
  await prepareConsumer();
  await verifyUnkeyableCache();
  await verifyCli();
  await verifySourceMap();
  await verifyPersistentCache();
  await verifyNodeApiCache();
  await verifyStaleLibrary({ host: 'webpack', root, bundler: webpack, cache: cacheDirectory => ({ type: 'filesystem', cacheDirectory }) });
  await verifyCliMatrix();
  await verifyWatch();
  await verifyWatchResolutionErrors();
} finally {
  await rm(root, { recursive: true, force: true });
}
