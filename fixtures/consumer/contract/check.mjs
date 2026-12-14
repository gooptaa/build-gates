// The Build Gates contract, checked uniformly for every supported build
// profile (host × source language). Installs the packed package into a fresh
// consumer and runs each profile through the same cases. A profile cannot opt
// out of a case: adding a profile here is how a support claim is earned.
import assert from 'node:assert/strict';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import typescript from '@rollup/plugin-typescript';
import { rspack } from '@rspack/core';
import * as esbuild from 'esbuild';
import { rollup } from 'rollup';
import { build as viteBuild } from 'vite';
import webpack from 'webpack';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, prepareConsumer,
  resolutionError, runIn, verifyMapping,
} from '../support.mjs';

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
let outputs = 0;
let cli;
/** `build-gates report` output for each target, with the same source revision. */
const reports = {};

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite', files: ['build-gates.config.js'],
  });
  await cp(join(here, 'src'), join(root, 'src'), { recursive: true });
  await cp(join(here, 'tsconfig.json'), join(root, 'tsconfig.json'));
  await writeFile(join(root, 'vite.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates()] };\n");
  await writeFile(join(root, 'vite.no-plugin.config.js'), 'export default { plugins: [] };\n');
  // The vite host passes the manifest option in CONTRACT_MANIFEST.
  await writeFile(join(root, 'vite.manifest.config.js'), "import { buildGates } from 'build-gates/vite';\n" +
    'export default { plugins: [buildGates({ manifest: JSON.parse(process.env.CONTRACT_MANIFEST) })] };\n');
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

const hosts = {
  async webpack({ entry, target, adapter, outDir, readable, manifest }) {
    const compiler = webpack({
      mode: 'production', target: 'node', context: root, entry: `./${entry}`,
      output: { path: outDir, filename: 'main.cjs' }, devtool: 'source-map',
      optimization: readable ? { minimize: false } : {},
      module: {
        rules: [
          // ts-loader compiles TypeScript and JSX after Build Gates' pre-loader.
          { test: /\.(tsx?|jsx)$/, loader: tsLoader },
          // Parse .js as a project without "type": "module" does: Webpack then
          // infers the module type from the code, so a compiled module that
          // lost its module syntax would run in sloppy mode.
          { test: /\.js$/, type: 'javascript/auto' },
        ],
      },
      plugins: adapter ? [new plugins.webpack({ target, manifest })] : [],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    return join(outDir, 'main.cjs');
  },

  // Rspack runs the Webpack plugin. Its built-in SWC loader compiles
  // TypeScript and JSX, as an Rspack project usually does.
  async rspack({ entry, target, adapter, outDir, readable, manifest }) {
    const swc = parser => ({ loader: 'builtin:swc-loader', options: { jsc: { parser } } });
    const compiler = rspack({
      mode: 'production', target: 'node', context: root, entry: `./${entry}`,
      output: { path: outDir, filename: 'main.cjs' }, devtool: 'source-map',
      optimization: readable ? { minimize: false } : {},
      module: {
        rules: [
          { test: /\.tsx?$/, ...swc({ syntax: 'typescript', tsx: true }) },
          { test: /\.jsx$/, ...swc({ syntax: 'ecmascript', jsx: true }) },
          { test: /\.js$/, type: 'javascript/auto' },
        ],
      },
      plugins: adapter ? [new plugins.webpack({ target, manifest })] : [],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    return join(outDir, 'main.cjs');
  },

  async rollup({ entry, target, adapter, outDir, manifest }) {
    const file = join(outDir, 'main.js');
    const bundle = await rollup({
      input: join(root, entry),
      plugins: [
        ...(adapter ? [plugins.rollup.buildGates({ target, manifest })] : []),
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

  async esbuild({ entry, target, adapter, outDir, readable, manifest }) {
    const file = join(outDir, 'main.js');
    await esbuild.build({
      absWorkingDir: root, entryPoints: [entry], outfile: file, bundle: true, platform: 'node',
      format: 'esm', minify: !readable, sourcemap: true, logLevel: 'silent',
      plugins: adapter ? [plugins.esbuild({ target, manifest })] : [],
    });
    return file;
  },

  // A Vite SSR build, which runs in Node. Vite reads the target from the
  // environment.
  async vite({ entry, target, adapter, outDir, manifest }) {
    if (target === undefined) delete process.env.BUILD_GATES_TARGET;
    else process.env.BUILD_GATES_TARGET = target;
    process.env.CONTRACT_MANIFEST = JSON.stringify(manifest ?? null);
    try {
      await viteBuild({
        root, logLevel: 'silent',
        configFile: join(root, !adapter ? 'vite.no-plugin.config.js'
          : manifest ? 'vite.manifest.config.js' : 'vite.config.js'),
        build: {
          ssr: entry, outDir, emptyOutDir: true, sourcemap: true,
          rollupOptions: { output: { entryFileNames: 'main.js' } },
        },
      });
    } finally {
      delete process.env.BUILD_GATES_TARGET;
      delete process.env.CONTRACT_MANIFEST;
    }
    return join(outDir, 'main.js');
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
    const manifestFile = join(outDir, manifest.fileName);
    assert.equal(await readFile(manifestFile, 'utf8'), reports[target], `${profile.name} ${target}: manifest`);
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
  // the manifest option, no manifest is written.
  const mapDir = join(root, 'out', `${outputs++}`);
  const file = await profile.build({ target: 'E3', adapter: true, readable: true, outDir: mapDir });
  await assertMissing(join(mapDir, manifest.fileName));
  await verifyMapping({
    code: await readFile(file, 'utf8'),
    map: JSON.parse(await readFile(`${file}.map`, 'utf8')),
    original: sourceFile,
    pairs: [[/['"]new checkout['"]/, /'new checkout'/]],
    sourcePattern: new RegExp(`(?:^|/)${basename(sourceFile).replace('.', '\\.')}$`),
  });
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
} finally {
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
