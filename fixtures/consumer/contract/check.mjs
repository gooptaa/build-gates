// The Build Gates contract, checked uniformly for every supported build
// profile (host × source language). Installs the packed package into a fresh
// consumer and runs each profile through the same cases. A profile cannot opt
// out of a case: adding a profile here is how a support claim is earned.
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { nodeResolve } from '@rollup/plugin-node-resolve';
import typescript from '@rollup/plugin-typescript';
import { rspack } from '@rspack/core';
import { rollup } from 'rollup';
import webpack from 'webpack';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, prepareConsumer,
  resolutionError, runIn, verifyMapping, installTeamLibrary,
} from '../support.mjs';
import { importHost, isOverridden, spec } from '../hosts.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const tsLoader = require.resolve('ts-loader');
const baseEnv = cleanEnv();
const root = await createRoot('contract');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const languages = ['js', 'jsx', 'ts', 'tsx'];
// Builds with the adapter write this manifest into their output directory.
const manifest = { fileName: 'meta/build-gates.json', sourceRevision: 'contract-rev' };
let plugins;
let viteBuild;
let esbuild;
let outputs = 0;
let cli;
/** `build-gates report` output for each target, with the same source revision. */
const reports = {};

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite', files: ['build-gates.config.js'],
    packages: ['vite', 'esbuild'].filter(isOverridden).map(spec),
  });
  ({ build: viteBuild } = await importHost('vite', root));
  esbuild = await importHost('esbuild', root);
  await cp(join(here, 'src'), join(root, 'src'), { recursive: true });
  await cp(join(here, 'tsconfig.json'), join(root, 'tsconfig.json'));
  // A later step that removes comments, as ts-loader with removeComments or
  // Babel with comments: false does (CONTRACT_STRIP for Vite).
  await writeFile(join(root, 'strip-loader.cjs'), `module.exports = ${stripSource};\n`);
  await writeFile(join(root, 'vite.config.js'), "import { buildGates } from 'build-gates/vite';\n" +
    `const strip = ${stripSource};\n` +
    "export default { plugins: [buildGates(), ...(process.env.CONTRACT_STRIP ? [{ name: 'strip', transform: code => strip(code) }] : [])] };\n");
  await writeFile(join(root, 'vite.no-plugin.config.js'), 'export default { plugins: [] };\n');
  // The vite host passes the manifest option in CONTRACT_MANIFEST.
  await writeFile(join(root, 'vite.manifest.config.js'), "import { buildGates } from 'build-gates/vite';\n" +
    'export default { plugins: [buildGates({ manifest: JSON.parse(process.env.CONTRACT_MANIFEST) })] };\n');
  await writeFile(join(root, 'vite.packages.config.js'), "import { buildGates } from 'build-gates/vite';\n" +
    'export default { plugins: [buildGates({ packages: JSON.parse(process.env.CONTRACT_PACKAGES) })] };\n');
  const consumer = createRequire(join(root, 'package.json'));
  const load = async name => import(pathToFileURL(consumer.resolve(name)).href);
  plugins = {
    webpack: (await load('build-gates/webpack')).BuildGatesPlugin,
    rollup: await load('build-gates/rollup'),
    esbuild: (await load('build-gates/esbuild')).buildGates,
  };
  cli = join(root, 'node_modules/.bin/build-gates');
  for (const target of ['E2', 'E3']) {
    reports[target] = run([cli, 'report', '--target', target, '--source-revision', manifest.sourceRevision]).output;
  }
}

// ---------------------------------------------------------------------------
// Hosts. Each builds `entry` for Node into `outDir` and returns the output
// file, or throws without writing output. `readable` turns off minification;
// `manifest` passes the adapter's manifest option.

const usesTypeScript = entry => /\.(tsx?|jsx)$/.test(entry);
const strip = code => code.replace(/\/\*! build-gates bg1:[0-9a-f]{16} \*\/\n?/g, '');
const stripSource = String(strip);
const stripRules = strip => (strip ? [{ test: /\.js$/, loader: join(root, 'strip-loader.cjs') }] : []);

/** A Webpack or Rspack plugin that emits a file without a module, as a copy plugin does. */
const emitAssetPlugin = name => ({
  apply: ({ hooks, webpack: { sources } }) => hooks.thisCompilation.tap('asset', compilation =>
    compilation.hooks.processAssets.tap('asset', () => compilation.emitAsset(name, new sources.RawSource('plain;')))),
});

const hosts = {
  async webpack({ entry, target, adapter, outDir, readable, manifest, strip, fileName = 'main.cjs', asset, compile }) {
    const compiler = webpack({
      mode: 'production', target: 'node', context: root, entry: `./${entry}`,
      output: { path: outDir, filename: fileName }, devtool: 'source-map',
      optimization: readable ? { minimize: false } : {},
      module: {
        rules: [
          // ts-loader compiles TypeScript and JSX after Build Gates' pre-loader.
          { test: /\.(tsx?|jsx)$/, loader: tsLoader },
          // Parse .js as a project without "type": "module" does: Webpack then
          // infers the module type from the code, so a compiled module that
          // lost its module syntax would run in sloppy mode.
          { test: /\.js$/, type: 'javascript/auto' },
          ...stripRules(strip),
        ],
      },
      plugins: [...(adapter ? [new plugins.webpack({ target, manifest, ...(compile && { packages: compile }) })] : []), ...(asset ? [emitAssetPlugin(asset)] : [])],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    return join(outDir, fileName);
  },

  // Rspack runs the Webpack plugin. Its built-in SWC loader compiles
  // TypeScript and JSX, as an Rspack project usually does.
  async rspack({ entry, target, adapter, outDir, readable, manifest, strip, fileName = 'main.cjs', asset, compile }) {
    const swc = parser => ({ loader: 'builtin:swc-loader', options: { jsc: { parser } } });
    const compiler = rspack({
      mode: 'production', target: 'node', context: root, entry: `./${entry}`,
      output: { path: outDir, filename: fileName }, devtool: 'source-map',
      optimization: readable ? { minimize: false } : {},
      module: {
        rules: [
          { test: /\.tsx?$/, ...swc({ syntax: 'typescript', tsx: true }) },
          { test: /\.jsx$/, ...swc({ syntax: 'ecmascript', jsx: true }) },
          { test: /\.js$/, type: 'javascript/auto' },
          ...stripRules(strip),
        ],
      },
      plugins: [...(adapter ? [new plugins.webpack({ target, manifest, ...(compile && { packages: compile }) })] : []), ...(asset ? [emitAssetPlugin(asset)] : [])],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    return join(outDir, fileName);
  },

  async rollup({ entry, target, adapter, outDir, manifest, packages, strip: stripComments, fileName = 'main.js', asset, compile }) {
    const file = join(outDir, fileName);
    const bundle = await rollup({
      input: join(root, entry),
      plugins: [
        ...(adapter ? [plugins.rollup.buildGates({ target, manifest, packages: compile })] : []),
        // Only the provenance cases import an installed package.
        ...(packages ? [nodeResolve()] : []),
        ...(stripComments ? [{ name: 'strip', transform: strip }] : []),
        ...(asset ? [{ name: 'asset', generateBundle() { this.emitFile({ type: 'asset', fileName: asset, source: 'plain;' }); } }] : []),
        ...(usesTypeScript(entry)
          ? [typescript({ tsconfig: join(root, 'tsconfig.json'), include: ['**/*.ts', '**/*.tsx', '**/*.jsx'], outDir, noEmitOnError: true })]
          : []),
      ],
      onwarn: plugins.rollup.failOnUnresolvedImport,
    });
    try {
      await bundle.write({ file, format: 'es', sourcemap: true });
    } finally {
      await bundle.close();
    }
    return file;
  },

  async esbuild({ entry, target, adapter, outDir, readable, manifest, fileName = 'main.js', asset, compile }) {
    const file = join(outDir, fileName);
    await esbuild.build({
      absWorkingDir: root, entryPoints: [asset ? 'lib/src/uses-asset.js' : entry], outfile: file, bundle: true, platform: 'node',
      format: 'esm', minify: !readable, sourcemap: true, logLevel: 'silent',
      // The file loader writes the module it loads as an asset.
      ...(asset ? { assetNames: '[name]' } : {}),
      plugins: [
        ...(asset ? [{ name: 'asset', setup: build => build.onLoad({ filter: /[\\/]asset[\\/]/ }, () => ({ contents: 'plain;', loader: 'file' })) }] : []),
        ...(adapter ? [plugins.esbuild({ target, manifest, packages: compile })] : []),
      ],
    });
    return file;
  },

  // A Vite SSR build, which runs in Node. Vite reads the target from the
  // environment.
  async vite({ entry, target, adapter, outDir, manifest, strip, fileName = 'main.js', emptyOutDir = true, compile }) {
    if (target === undefined) delete process.env.BUILD_GATES_TARGET;
    else process.env.BUILD_GATES_TARGET = target;
    if (strip) process.env.CONTRACT_STRIP = '1';
    process.env.CONTRACT_MANIFEST = JSON.stringify(manifest ?? null);
    process.env.CONTRACT_PACKAGES = JSON.stringify(compile ?? null);
    try {
      await viteBuild({
        root, logLevel: 'silent',
        configFile: join(root, !adapter ? 'vite.no-plugin.config.js'
          : compile ? 'vite.packages.config.js'
          : manifest !== undefined ? 'vite.manifest.config.js' : 'vite.config.js'),
        // Bundle the installed library of the provenance cases: an SSR build
        // leaves node_modules packages external, and no build checks code it
        // does not bundle.
        // For the packages option, the plugin does this.
        // `inner` is never left to it, so that the build has to reject it.
        ssr: { noExternal: compile ? ['inner'] : ['@acme/lib', '@acme/ui', 'inner'] },
        build: {
          ssr: entry, outDir, emptyOutDir, sourcemap: true,
          rollupOptions: { output: { entryFileNames: fileName } },
        },
      });
    } finally {
      delete process.env.BUILD_GATES_TARGET;
      delete process.env.CONTRACT_MANIFEST;
      delete process.env.CONTRACT_PACKAGES;
      delete process.env.CONTRACT_STRIP;
    }
    return join(outDir, fileName);
  },
};

// ---------------------------------------------------------------------------
// The contract

/** Every JavaScript, HTML, or JSON file under `dir`; empty if `dir` is missing. */
async function emitted(dir) {
  const entries = await readdir(dir, { recursive: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(name => /\.(c|m)?js$|\.html$|\.json$/.test(name));
}

async function expectFailure(profile, options, pattern, label) {
  const outDir = join(root, 'out', `${outputs++}`);
  await assert.rejects(profile.build({ ...options, outDir }),
    error => pattern.test(String(error?.message ?? error)), `${profile.name}: ${label}`);
  assert.deepEqual(await emitted(outDir), [], `${profile.name}: ${label} wrote output`);
}

function lineOf(source, text) {
  const line = source.split('\n').findIndex(content => content.includes(text)) + 1;
  assert.ok(line > 0, text);
  return line;
}

async function verifyProfile(profile) {
  const sourceFile = join(root, profile.entry);
  const source = await readFile(sourceFile, 'utf8');

  // Builds for each target run and contain no compile-time residue. Their
  // manifest names the target, byte for byte as `build-gates report` does.
  for (const target of ['E2', 'E3']) {
    const outDir = join(root, 'out', `${outputs++}`);
    const file = await profile.build({ target, adapter: true, outDir, manifest });
    const code = await readFile(file, 'utf8');
    assert.ok(!code.includes('build-gates/compile-time'), `${profile.name} ${target}: residual import`);
    assert.doesNotMatch(code, /\benv\s*\(/, `${profile.name} ${target}: residual env() call`);
    assert.equal(run([file]).stdout, expectedOutput(target), `${profile.name} ${target}`);
    // The manifest is `build-gates report`'s, plus the stamp and the outputs
    // of a build that compiled a module (ADR 0016).
    const manifestFile = join(outDir, manifest.fileName);
    const { stamp, outputs: listed, ...reported } = JSON.parse(await readFile(manifestFile, 'utf8'));
    assert.equal(`${JSON.stringify(reported, null, 2)}\n`, reports[target], `${profile.name} ${target}: manifest`);
    assert.match(stamp, /^bg1:[0-9a-f]{16}$/, `${profile.name} ${target}: stamp`);
    assert.ok(listed.includes(`../${basename(file)}`), `${profile.name} ${target}: outputs ${listed}`);
    run([cli, 'report', '--verify', manifestFile, '--target', target]);
    run([cli, 'report', '--verify', manifestFile, '--target', target === 'E2' ? 'E3' : 'E2'],
      { fails: /does not match: its target is/ });
  }

  // A manifest file name that is already an output fails the build instead
  // of replacing that output. esbuild has written its output by then.
  {
    const outDir = join(root, 'out', `${outputs++}`);
    const fileName = /^(webpack|rspack) /.test(profile.name) ? 'main.cjs' : 'main.js';
    await assert.rejects(profile.build({ target: 'E3', adapter: true, outDir, manifest: { fileName } }),
      error => /\[BG301\][^]*manifest file name/.test(String(error?.message ?? error)),
      `${profile.name}: manifest collision`);
    const left = await readFile(join(outDir, fileName), 'utf8').catch(() => '');
    assert.ok(!left.includes('"tool": "build-gates"'), `${profile.name}: the manifest replaced the output`);
  }

  // The adapter removed, or no or an unknown target: fail without output or
  // a manifest.
  await expectFailure(profile, { target: 'E3', adapter: false }, resolutionError, 'adapter removed');
  await expectFailure(profile, { adapter: true, manifest }, /\[BG001\]/, 'no target');
  await expectFailure(profile, { target: 'E9', adapter: true, manifest }, /\[BG002\]/, 'unknown target');
  await expectFailure(profile, { target: 'e3', adapter: true, manifest }, /\[BG002\]/, 'target with the wrong case');

  // A compiler diagnostic names the file and line, and writes nothing.
  await writeFile(configFile, configSource(['E3']));
  try {
    const line = lineOf(source, "env('E2')");
    await expectFailure(profile, { target: 'E3', adapter: true, manifest },
      new RegExp(`\\[BG102\\][^]*${basename(sourceFile).replace('.', '\\.')}[^\\n]*:${line}:\\d+`),
      'diagnostic location');
  } finally {
    await writeFile(configFile, configSource(allNames));
  }

  // A group stands for its environments (ADR 0013): with the entry's
  // env('E0', 'E1') written as a group, each target builds what it did, and
  // the manifest records the group. A group is not a target.
  await writeFile(configFile, configSource(allNames, { EARLY: ['E0', 'E1'] }));
  const grouped = source.replace("env('E0', 'E1')", "env('EARLY')");
  assert.notEqual(grouped, source, `${profile.name}: no env('E0', 'E1') to group`);
  await writeFile(sourceFile, grouped);
  try {
    for (const target of ['E1', 'E2']) {
      const outDir = join(root, 'out', `${outputs++}`);
      const file = await profile.build({ target, adapter: true, outDir, manifest });
      assert.equal(run([file]).stdout, expectedOutput(target), `${profile.name} ${target} with a group`);
      const manifestFile = join(outDir, manifest.fileName);
      assert.deepEqual(JSON.parse(await readFile(manifestFile, 'utf8')).groups, { EARLY: ['E0', 'E1'] });
      run([cli, 'report', '--verify', manifestFile, '--target', target]);
    }
    await expectFailure(profile, { target: 'EARLY', adapter: true, manifest },
      /\[BG002\][^]*"EARLY"[^]*is a group, not an environment/, 'group as target');
  } finally {
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
  }

  // The selected branch shares a line with the replaced call, so only a map
  // that includes Build Gates' edit puts it at its original column. Without
  // the manifest option, the default manifest is written (ADR 0016); with
  // false, none is.
  const mapDir = join(root, 'out', `${outputs++}`);
  const file = await profile.build({ target: 'E3', adapter: true, readable: true, outDir: mapDir });
  await assertMissing(join(mapDir, manifest.fileName));
  assert.equal(JSON.parse(await readFile(join(mapDir, 'build-gates.json'), 'utf8')).target, 'E3',
    `${profile.name}: default manifest`);
  {
    const outDir = join(root, 'out', `${outputs++}`);
    const off = await profile.build({ target: 'E3', adapter: true, readable: true, outDir, manifest: false });
    await assertMissing(join(outDir, 'build-gates.json'));
    assert.doesNotMatch(await readFile(off, 'utf8'), /build-gates bg1:/, `${profile.name}: stamp without a manifest`);
  }
  await verifyMapping({
    code: await readFile(file, 'utf8'),
    map: JSON.parse(await readFile(`${file}.map`, 'utf8')),
    original: sourceFile,
    pairs: [[/['"]new checkout['"]/, /'new checkout'/]],
    sourcePattern: new RegExp(`(?:^|/)${basename(sourceFile).replace('.', '\\.')}$`),
  });
}

// ---------------------------------------------------------------------------
// Output compiled ahead of time for another target (ADR 0016, issue #61)

const libSource = "import { env } from 'build-gates/compile-time';\n" +
  "export const libInfo = () => (env('E3') ? 'lib for E3' : 'lib for another target');\n";

/**
 * A library compiled on its own for E2, as an Nx buildable library or a
 * package published already compiled would be, in three places: beside its
 * manifest, without the manifest (only the stamp comment), and as an
 * installed package.
 */
async function prepareLibrary() {
  await mkdir(join(root, 'lib/src'), { recursive: true });
  await writeFile(join(root, 'lib/src/index.js'), libSource);
  const dist = join(root, 'lib/dist');
  const file = await hosts.esbuild({ entry: 'lib/src/index.js', target: 'E2', adapter: true, outDir: dist, readable: true });
  const compiled = await readFile(file, 'utf8');
  assert.match(compiled, /\/\*! build-gates bg1:[0-9a-f]{16} \*\//, 'the library has no stamp comment');
  const recorded = JSON.parse(await readFile(join(dist, 'build-gates.json'), 'utf8'));
  assert.deepEqual([recorded.target, recorded.outputs], ['E2', ['main.js']]);

  await mkdir(join(root, 'lib/comment-only'), { recursive: true });
  await writeFile(join(root, 'lib/comment-only/main.js'), compiled);
  // Beside its manifest, without the comment, as a minifier leaves it.
  await mkdir(join(root, 'lib/manifest-only'), { recursive: true });
  await writeFile(join(root, 'lib/manifest-only/main.js'), compiled.replace(/\/\*! build-gates bg1:[0-9a-f]{16} \*\/\n?/g, ''));
  await cp(join(dist, 'build-gates.json'), join(root, 'lib/manifest-only/build-gates.json'));
  // The same, in a format's own directory below the manifest, with the
  // package.json that marks its files as ES modules (#130).
  await mkdir(join(root, 'lib/marked/esm'), { recursive: true });
  await cp(join(root, 'lib/manifest-only/main.js'), join(root, 'lib/marked/esm/main.js'));
  await writeFile(join(root, 'lib/marked/esm/package.json'), '{ "type": "module" }\n');
  await writeFile(join(root, 'lib/marked/build-gates.json'), JSON.stringify({ ...recorded, outputs: ['esm/main.js'] }));
  await writeFile(join(root, 'lib/package.json'), JSON.stringify({ name: 'lib', private: true, type: 'module' }));

  const installed = join(root, 'node_modules/@acme/lib');
  await mkdir(installed, { recursive: true });
  await cp(dist, installed, { recursive: true });
  await writeFile(join(installed, 'package.json'),
    JSON.stringify({ name: '@acme/lib', version: '1.0.0', type: 'module', exports: './main.js' }));

  await mkdir(join(root, 'lib/src/asset'), { recursive: true });
  await writeFile(join(root, 'lib/src/asset/first.js'), 'plain;');
  await writeFile(join(root, 'lib/src/uses-asset.js'), "import './effect.js';\nimport url from './asset/first.js';\nconsole.log(url);\n");
  await writeFile(join(root, 'lib/src/plain.js'), "console.log('plain');\n");
  await writeFile(join(root, 'lib/src/effect.js'),
    "import { env } from 'build-gates/compile-time';\n" +
    "console.log(env('E3') ? 'lib for E3' : 'lib for another target');\n");

  await writeFile(join(root, 'src/stamp-in-string.js'),
    "export const example = '/*! build-gates bg1:0000000000000000 */';\nconsole.log(example);\n");
  for (const [name, from] of [['beside', '../lib/dist/main.js'], ['comment', '../lib/comment-only/main.js'],
    ['manifest-only', '../lib/manifest-only/main.js'], ['marked', '../lib/marked/esm/main.js'], ['installed', '@acme/lib']]) {
    await writeFile(join(root, `src/uses-lib-${name}.js`),
      `import { libInfo } from '${from}';\nconsole.log(libInfo());\n`);
  }
}

/** Issue #155: a library installed with its env() calls in place, and the option that compiles it. */
async function verifyPackages(host) {
  const build = (entry, target, compile, adapter = true) => {
    const outDir = join(root, 'out', `${outputs++}`);
    return hosts[host]({ entry, target, adapter, packages: true, outDir, compile }).then(
      file => ({ stdout: run([file]).stdout }), async error => {
        assert.deepEqual(await emitted(outDir), [], `${host}: a failed build wrote output`);
        return { error: String(error?.message ?? error) };
      });
  };
  for (const target of ['E2', 'E3']) {
    const { stdout, error } = await build('src/uses-ui.js', target, ['@acme/ui']);
    assert.equal(stdout, `ui for ${target === 'E3' ? 'E3' : 'another target'}`, `${host}: ${error}`);
  }
  assert.equal((await build('src/uses-ui-nested.js', 'E3', ['@acme/ui', 'inner'])).stdout, 'inner for E3');
  // Neither the library, unless named, nor what it depends on.
  const unnamed = (await build('src/uses-ui.js', 'E3')).error;
  const nested = (await build('src/uses-ui-nested.js', 'E3', ['@acme/ui'])).error;
  for (const [error, name] of [[unnamed, '@acme/ui'], [nested, 'inner']]) {
    assert.match(error ?? 'built', ['webpack', 'rspack'].includes(host) ? resolutionError
      : new RegExp(`\\[BG301\\][^]*installed package ${name}: [^]*add "${name}" to the packages option`), host);
  }
  // The same build with the plugin removed.
  assert.match((await build('src/uses-ui.js', 'E3', undefined, false)).error ?? 'built', resolutionError, host);
  assert.match((await build('src/uses-ui.js', 'E3', ['@acme/*'])).error, /packages must be an array of package names/);
  console.log(`contract: ${host} compiled an installed library named in packages, in pnpm's layout, and failed without the option or the plugin`);
}

async function verifyProvenance(host) {
  const build = (entry, target) => hosts[host]({
    entry, target, adapter: true, readable: true, packages: true, outDir: join(root, 'out', `${outputs++}`),
  });
  for (const [name, why] of [['beside', /"E2", as .*build-gates\.json records/], ['comment', /its stamp is bg1:/],
    ['manifest-only', /"E2", as .*manifest-only[\\/]build-gates\.json records/],
    ['marked', /"E2", as .*marked[\\/]build-gates\.json records/],
    ['installed', /"E2", as .*node_modules[\\/]@acme[\\/]lib[\\/]build-gates\.json records/]]) {
    const entry = `src/uses-lib-${name}.js`;
    await assert.rejects(build(entry, 'E3'),
      error => /\[BG302\]/.test(String(error?.message ?? error)) && why.test(String(error?.message ?? error)),
      `${host}: a library compiled for E2 (${name}) in an E3 build`);
    assert.equal(run([await build(entry, 'E2')]).stdout, 'lib for another target', `${host}: the same library in an E2 build`);
  }
  // An E2 build that rebundles the library without compiling a module of its
  // own records the library's stamp, comment or not, so a later E3 build that
  // bundles this output still fails.
  for (const name of ['beside', 'manifest-only']) {
    const outDir = join(root, 'out', `${outputs++}`);
    await hosts[host]({ entry: `src/uses-lib-${name}.js`, target: 'E2', adapter: true, readable: true, packages: true, outDir });
    const rebundled = JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8'));
    assert.match(rebundled.stamp ?? '', /^bg1:/, `${host}: a rebundle of the ${name} library lost its stamp`);
  }

  // A build whose later step removes the stamp comments still records that it
  // compiled a module: its manifest has the stamp and lists its output.
  // esbuild runs one onLoad per file, so nothing runs after Build Gates.
  if (host !== 'esbuild') {
    const outDir = join(root, 'out', `${outputs++}`);
    const file = await hosts[host]({ entry: 'lib/src/index.js', target: 'E2', adapter: true, readable: true, strip: true, outDir });
    assert.doesNotMatch(await readFile(file, 'utf8'), /build-gates bg1:/, `${host}: the strip step left the comment`);
    const stripped = JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8'));
    assert.match(stripped.stamp ?? '', /^bg1:/, `${host}: a build whose comments were removed lost its stamp`);
  }

  // The manifest lists an output whatever its name, so a later build finds it
  // when a minifier removed the comments.
  if (['webpack', 'rspack', 'esbuild'].includes(host)) {
    const outDir = join(root, 'out', `${outputs++}`);
    await hosts[host]({ entry: 'lib/src/index.js', target: 'E2', adapter: true, readable: true, fileName: 'main.bundle', outDir });
    const named = JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8'));
    assert.deepEqual(named.outputs, ['main.bundle'], `${host}: outputs of a build without a .js name`);
  }

  // Two builds of the library into one directory, as one per format, share a
  // manifest that lists both outputs, so a later build finds either one after
  // a minifier removed the comments (#129). Another target's build names itself
  // and keeps the record of the files it leaves there (#164).
  {
    const outDir = join(root, 'lib', `shared-${host}`);
    const buildLibrary = (fileName, target = 'E2', options = {}) => hosts[host]({
      ...options,
      entry: 'lib/src/effect.js', target, adapter: true, readable: true, fileName, outDir, emptyOutDir: false,
    });
    const listed = async () => JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8')).outputs;
    const others = async () => (JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8')).others ?? [])
      .map(({ target, outputs: names }) => [target, names]);
    const first = await buildLibrary('first.js');
    await buildLibrary('second.js');
    assert.deepEqual(await listed(), ['first.js', 'second.js'], `${host}: outputs of two builds into one directory`);
    await writeFile(first, strip(await readFile(first, 'utf8')));
    const entry = `src/uses-shared-${host}.js`;
    await writeFile(join(root, entry), `import '../lib/shared-${host}/first.js';\n`);
    await assert.rejects(build(entry, 'E3'),
      error => /\[BG302\]/.test(String(error?.message ?? error)) && /"E2", as /.test(String(error?.message ?? error)),
      `${host}: the first of two outputs compiled for E2 in an E3 build`);
    assert.equal(run([await build(entry, 'E2')]).stdout, 'lib for another target');
    await buildLibrary('second.js', 'E3');
    assert.deepEqual([await listed(), await others()], [['second.js'], [['E2', ['first.js']]]], `${host}: outputs after a build for another target`);
    await assert.rejects(build(entry, 'E3'),
      error => /\[BG302\]/.test(String(error?.message ?? error)) && /"E2", as /.test(String(error?.message ?? error)),
      `${host}: an output for E2 that an E3 build left in its directory, in an E3 build`);
    assert.equal(run([await build(entry, 'E2')]).stdout, 'lib for another target');
    // An asset that replaces an output an earlier build compiled is not
    // listed, although its build compiled another one. Vite's SSR builds
    // write no assets.
    if (host !== 'vite') {
      await buildLibrary('first.js', 'E3');
      await buildLibrary('second.js', 'E3', { asset: 'first.js' });
      assert.equal(await readFile(first, 'utf8'), 'plain;');
      assert.deepEqual(await listed(), ['second.js'], `${host}: outputs after an asset replaced one`);
    }
    // esbuild shares the record: it replaces an output with one that has no
    // compiled code, and this host's next build must not list that again.
    if (host !== 'esbuild') {
      await buildLibrary('first.js', 'E3');
      await hosts.esbuild({ entry: 'lib/src/plain.js', target: 'E3', adapter: true, fileName: 'first.js', outDir });
      await buildLibrary('second.js', 'E3');
      assert.deepEqual(await listed(), ['second.js'], `${host}: outputs after esbuild replaced one`);
    }
    // Vite's builds read the target from the environment, so they cannot overlap here.
    if (host !== 'vite') {
      await Promise.all(['third.js', 'fourth.js'].map(name => buildLibrary(name, 'E3')));
      assert.deepEqual(await listed(), ['fourth.js', 'second.js', 'third.js'], `${host}: outputs of two parallel builds`);
    }
  }

  // A module that only contains the comment's text in a string is not stamped.
  {
    const outDir = join(root, 'out', `${outputs++}`);
    const file = await hosts[host]({ entry: 'src/stamp-in-string.js', target: 'E3', adapter: true, readable: true, outDir });
    assert.equal(run([file]).stdout, '/*! build-gates bg1:0000000000000000 */', `${host}: a stamp-shaped string`);
  }

  // Without the plugin, nothing checks: the library's E2 code ships in an E3
  // build. That is the gap the plugin closes.
  const outDir = join(root, 'out', `${outputs++}`);
  const unchecked = await hosts[host]({
    entry: 'src/uses-lib-beside.js', target: 'E3', adapter: false, readable: true, packages: true, outDir,
  });
  assert.equal(run([unchecked]).stdout, 'lib for another target');
}

const profiles = Object.entries(hosts).flatMap(([host, build]) => languages.map(language => ({
  name: `${host} ${language}`,
  entry: `src/entry-${language}.${language}`,
  build: options => build({ ...options, entry: `src/entry-${language}.${language}` }),
})));

const cwd = process.cwd();
try {
  await prepare();
  // Rollup discovers the config from the working directory.
  process.chdir(root);
  // CONTRACT_ONLY=<text> runs only the profiles whose name contains it.
  const only = process.env.CONTRACT_ONLY;
  for (const profile of profiles.filter(({ name }) => !only || name.includes(only))) {
    await verifyProfile(profile);
    console.log(`contract: ${profile.name} passed every case`);
  }
  await prepareLibrary();
  await installTeamLibrary(root);
  await writeFile(join(root, 'src/uses-ui.js'), "import { ui } from '@acme/ui';\nconsole.log(ui());\n");
  await writeFile(join(root, 'src/uses-ui-nested.js'), "import { inner } from '@acme/ui/nested';\nconsole.log(inner());\n");
  for (const host of Object.keys(hosts).filter(name => !only || only.startsWith(name))) {
    await verifyPackages(host);
    await verifyProvenance(host);
    console.log(`contract: ${host} failed with BG302 on a library compiled for another target, beside its manifest, by its stamp comment, by its manifest alone, and installed; it accepted the library for its own target, a rebundle kept the stamp, and two builds into one directory recorded both outputs, for one target or two`);
  }
} finally {
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
