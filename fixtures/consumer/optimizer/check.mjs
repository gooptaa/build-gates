// What each bundler's optimizer removes once Build Gates has run (design
// seed section 12). Build Gates replaces each env() call with a literal and
// removes its import; removing the unselected branch, unused modules, and
// unreachable dynamic imports is the bundler's work. This check builds one
// fixture with every host, records what each removes, and fails if the
// behavior changes, or if a module's top-level side effect is lost. It also
// records that source maps carry the original source, removed branches
// included, unless each bundler's option to leave sources out is set.
import assert from 'node:assert/strict';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as esbuild from 'esbuild';
import { rollup } from 'rollup';
import { build as viteBuild } from 'vite';
import webpack from 'webpack';

import { cleanEnv, createRoot, prepareConsumer, runIn } from '../support.mjs';
import { installedVersion } from '../hosts.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = await createRoot('optimizer');
const run = runIn(root, cleanEnv());
const markers = {
  pure: 'PURE_FEATURE_MARKER',
  sideEffect: 'SIDE_EFFECT_FEATURE_MARKER',
  lazy: 'LAZY_FEATURE_MARKER',
  unselected: { E2: 'E3 branch', E3: 'other branch' },
};
let plugins;
let outputs = 0;

async function prepare() {
  await prepareConsumer({ root, run, example: 'vite', files: ['build-gates.config.js'] });
  await cp(join(here, 'src'), join(root, 'src'), { recursive: true });
  const consumer = createRequire(join(root, 'package.json'));
  const load = async name => import(pathToFileURL(consumer.resolve(name)).href);
  plugins = {
    webpack: (await load('build-gates/webpack')).BuildGatesPlugin,
    rollup: (await load('build-gates/rollup')).buildGates,
    esbuild: (await load('build-gates/esbuild')).buildGates,
  };
  await writeFile(join(root, 'vite.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates()] };\n");
}

const entry = 'src/entry.js';

// Each host builds the entry for Node into `outDir`, minified unless
// `readable`, with each host's default code splitting, and returns the entry
// file to run. `maps` is 'full' for source maps with their sources, or
// 'nosources' for maps without them; by default there are none.
const hosts = {
  async webpack({ target, outDir, readable, maps }) {
    const compiler = webpack({
      mode: 'production', target: 'node', context: root, entry: `./${entry}`,
      devtool: { full: 'source-map', nosources: 'nosources-source-map' }[maps] ?? false,
      output: { path: outDir, filename: 'main.cjs', chunkFilename: '[id].chunk.cjs' },
      optimization: readable ? { minimize: false } : {},
      plugins: [new plugins.webpack({ target })],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    return join(outDir, 'main.cjs');
  },

  async rollup({ target, outDir, readable, maps }) {
    const bundle = await rollup({ input: join(root, entry), plugins: [plugins.rollup({ target })] });
    try {
      await bundle.write({
        dir: outDir, format: 'es', entryFileNames: 'main.js', compact: !readable,
        sourcemap: Boolean(maps), sourcemapExcludeSources: maps === 'nosources',
      });
    } finally {
      await bundle.close();
    }
    return join(outDir, 'main.js');
  },

  async esbuild({ target, outDir, readable, maps }) {
    await esbuild.build({
      absWorkingDir: root, entryPoints: { main: entry }, outdir: outDir, bundle: true, platform: 'node',
      format: 'esm', minify: !readable, logLevel: 'silent', plugins: [plugins.esbuild({ target })],
      sourcemap: Boolean(maps), sourcesContent: maps !== 'nosources',
    });
    return join(outDir, 'main.js');
  },

  async vite({ target, outDir, readable, maps }) {
    process.env.BUILD_GATES_TARGET = target;
    try {
      await viteBuild({
        root, logLevel: 'silent', configFile: join(root, 'vite.config.js'),
        build: {
          ssr: entry, outDir, emptyOutDir: true, minify: !readable, sourcemap: Boolean(maps),
          rollupOptions: { output: { entryFileNames: 'main.js', sourcemapExcludeSources: maps === 'nosources' } },
        },
      });
    } finally {
      delete process.env.BUILD_GATES_TARGET;
    }
    return join(outDir, 'main.js');
  },
};

/** Build, run, and report what the output contains. */
async function observe(host, target, readable = false) {
  const outDir = join(root, 'out', `${outputs++}`);
  const file = await hosts[host]({ target, outDir, readable });
  const names = (await readdir(outDir, { recursive: true })).filter(name => /\.[cm]?js$/.test(name));
  const code = (await Promise.all(names.map(name => readFile(join(outDir, name), 'utf8')))).join('\n');
  return {
    output: run([file]).stdout.split('\n'),
    files: names.length,
    contains: Object.fromEntries(['pure', 'sideEffect', 'lazy'].map(key => [key, code.includes(markers[key])])),
    unselected: code.includes(markers.unselected[target]),
  };
}

// What each host was observed to do. A change here is a change in bundler
// behavior to document, except the outputs, which are correctness: every
// target runs the side-effect module's top-level code.
const outputs2 = ['side effect ran', 'other branch'];
const outputs3 = ['side effect ran', markers.pure, markers.sideEffect, 'E3 branch', markers.lazy];
const removed = { pure: false, sideEffect: false, lazy: false };
const expected = Object.fromEntries(Object.keys(hosts).map(host => [host, {
  // Minified E2: the unselected branch, the unused pure module, the unused
  // function of the side-effect module, and the unreachable import() are gone.
  E2: { output: outputs2, files: 1, contains: removed, unselected: false },
  // E3: everything is kept; the lazy module is a separate chunk, except with
  // esbuild, which inlines it when code splitting is off (its default).
  E3: {
    output: outputs3, files: host === 'esbuild' ? 1 : 2,
    contains: { pure: true, sideEffect: true, lazy: true }, unselected: false,
  },
  // Unminified E2: Webpack keeps the unused function of the side-effect
  // module; esbuild keeps the unselected side of `false ? a : b`.
  readableE2: {
    output: outputs2, files: 1,
    contains: { ...removed, sideEffect: host === 'webpack' }, unselected: host === 'esbuild',
  },
}]));

/**
 * Build E2 with source maps and report whether the E3 branch's text, which
 * the bundle no longer contains, is in the code and in the maps.
 */
async function observeMaps(host, maps) {
  const outDir = join(root, 'out', `${outputs++}`);
  await hosts[host]({ target: 'E2', outDir, maps });
  const names = await readdir(outDir, { recursive: true });
  const text = async pattern => (await Promise.all(names.filter(name => pattern.test(name))
    .map(name => readFile(join(outDir, name), 'utf8')))).join('\n');
  const mapText = await text(/\.map$/);
  assert.ok(mapText.includes('"mappings"'), `${host} ${maps} wrote no source map`);
  return { code: (await text(/\.[cm]?js$/)).includes(markers.unselected.E2), map: mapText.includes(markers.unselected.E2) };
}

const cwd = process.cwd();
try {
  await prepare();
  // Rollup discovers the config from the working directory.
  process.chdir(root);
  for (const host of Object.keys(hosts)) {
    for (const [name, target, readable] of [['E2', 'E2', false], ['E3', 'E3', false], ['readableE2', 'E2', true]]) {
      assert.deepEqual(await observe(host, target, readable), expected[host][name], `${host} ${name}`);
    }
    // The E2 bundle has no E3 branch, but a map with sources has the whole
    // original file. Leaving sources out of the map leaves the branch out.
    assert.deepEqual(await observeMaps(host, 'full'), { code: false, map: true }, `${host} full maps`);
    // Vite 8.0.0 and 8.0.1 bundle with a Rolldown that has no
    // sourcemapExcludeSources (added in 1.0.0-rc.11, Vite 8.0.2): it warns
    // that the key is invalid and keeps the sources.
    const keepsSources = host === 'vite' && /^8\.0\.[01]$/.test(installedVersion('vite', here));
    assert.deepEqual(await observeMaps(host, 'nosources'), { code: false, map: keepsSources },
      `${host} maps without sources`);
    console.log(`optimizer: ${host} kept every side effect and removed what it was recorded to remove; its maps carry removed source unless sources are excluded`);
  }
} finally {
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
