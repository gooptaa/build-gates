// What each bundler's optimizer removes once Build Gates has run
// (docs/guide/semantics.md). Build Gates replaces each env() call with a
// literal and removes its import; removing the unselected branch, unused
// modules, and unreachable dynamic imports is the bundler's work. This check builds one
// fixture with every host, records what each removes, and fails if the
// behavior changes, or if a module's top-level side effect is lost. It also
// records that source maps carry the original source, removed branches
// included, unless each bundler's option to leave sources out is set.
//
// The removal cases (issue #28) build cases/index.js, which imports one
// module per way of writing gated code, for E2 and E3, minified and not.
// Each case prints a CASE_ marker only from code gated to E3. Every E3 build
// must keep and print every marker, and no E2 build may print one: that is
// Build Gates' guarantee. Which markers remain in the E2 code is the
// bundler's behavior, recorded in removal.json per host set and rendered
// into docs/guide/semantics.md. `node fixtures/consumer/optimizer/check.mjs
// --update` rewrites both from the observed results.
import assert from 'node:assert/strict';
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { rspack } from '@rspack/core';
import * as esbuild from 'esbuild';
import { rollup } from 'rollup';
import { build as viteBuild } from 'vite';
import webpack from 'webpack';

import { cleanEnv, createRoot, prepareConsumer, runIn, removeRoot } from '../support.mjs';
import { hostSetName, installedVersion } from '../hosts.mjs';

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
  await cp(join(here, 'cases'), join(root, 'cases'), { recursive: true });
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


/** A Webpack or Rspack build: they take the same options. */
async function buildWith(bundler, { input, target, outDir, readable, maps }) {
  const compiler = bundler({
    mode: 'production', target: 'node', context: root, entry: `./${input}`,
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
}

// Each host builds `input` for Node into `outDir`, minified unless
// `readable`, with each host's default code splitting, and returns the entry
// file to run. `maps` is 'full' for source maps with their sources, or
// 'nosources' for maps without them; by default there are none.
const hosts = {
  webpack: options => buildWith(webpack, options),
  // Rspack runs the Webpack plugin, and minifies with SWC.
  rspack: options => buildWith(rspack, options),

  async rollup({ input, target, outDir, readable, maps }) {
    const bundle = await rollup({ input: join(root, input), plugins: [plugins.rollup({ target })] });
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

  async esbuild({ input, target, outDir, readable, maps }) {
    await esbuild.build({
      absWorkingDir: root, entryPoints: { main: input }, outdir: outDir, bundle: true, platform: 'node',
      format: 'esm', minify: !readable, logLevel: 'silent', plugins: [plugins.esbuild({ target })],
      sourcemap: Boolean(maps), sourcesContent: maps !== 'nosources',
    });
    return join(outDir, 'main.js');
  },

  async vite({ input, target, outDir, readable, maps }) {
    process.env.BUILD_GATES_TARGET = target;
    try {
      await viteBuild({
        root, logLevel: 'silent', configFile: join(root, 'vite.config.js'),
        build: {
          ssr: input, outDir, emptyOutDir: true, minify: !readable, sourcemap: Boolean(maps),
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
  const file = await hosts[host]({ input: 'src/entry.js', target, outDir, readable });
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
  // Unminified E2: Webpack and Rspack keep the unused function of the side-effect
  // module; esbuild keeps the unselected side of `false ? a : b`.
  readableE2: {
    output: outputs2, files: 1,
    contains: { ...removed, sideEffect: ['webpack', 'rspack'].includes(host) }, unselected: host === 'esbuild',
  },
}]));

/**
 * Build E2 with source maps and report whether the E3 branch's text, which
 * the bundle no longer contains, is in the code and in the maps.
 */
async function observeMaps(host, maps) {
  const outDir = join(root, 'out', `${outputs++}`);
  await hosts[host]({ input: 'src/entry.js', target: 'E2', outDir, maps });
  const names = await readdir(outDir, { recursive: true });
  const text = async pattern => (await Promise.all(names.filter(name => pattern.test(name))
    .map(name => readFile(join(outDir, name), 'utf8')))).join('\n');
  const mapText = await text(/\.map$/);
  assert.ok(mapText.includes('"mappings"'), `${host} ${maps} wrote no source map`);
  return { code: (await text(/\.[cm]?js$/)).includes(markers.unselected.E2), map: mapText.includes(markers.unselected.E2) };
}

/** The removal cases, in the order the docs list them. */
const cases = [
  ['Gate shapes', [
    ['if', "`if (env('E3')) { … }`"],
    ['ternary', "`env('E3') ? a : b`"],
    ['and', "`env('E3') && f()`"],
    ['negated-else', "`if (!env('E3')) { … } else { … }`"],
    ['several-names', "`env('E1', 'E3')`"],
    ['early-return', "`if (!env('E3')) return;` in a function"],
    ['callback', 'A gate inside a callback'],
    ['switch', "`switch (env('E3'))`"],
    ['while', "`while (env('E3')) { … }`, and `for`"],
  ]],
  ['The value passed through code first', [
    ['local-const', "`const on = env('E3'); if (on)`"],
    ['exported-const', "`export const on = env('E3')`, imported by another module"],
    ['function-wrapper', "`function on() { return env('E3'); }`"],
    ['object-property', "`const features = { on: env('E3') }`"],
    ['default-parameter', "`function f(on = env('E3'))`"],
  ]],
  ['Declared outside the gate, used only inside it', [
    ['hoisted-string', 'A string constant'],
    ['hoisted-function', 'A function'],
    ['hoisted-class', 'A class'],
  ]],
  ['Imported, used only inside the gate', [
    ['named-import', 'A function from a module with no side effects'],
    ['namespace-import', '`import * as features`'],
    ['barrel', 'A function re-exported by a barrel file'],
    ['class-import', 'A class with a static field'],
    ['side-effect-import', 'A function from a module with a top-level side effect'],
    ['side-effects-false', 'The same, in a package with `"sideEffects": false`'],
    ['lazy-import', "`import()` inside the gate"],
  ]],
];
const caseNames = cases.flatMap(([, rows]) => rows.map(([name]) => name));
const marker = name => `CASE_${name.toUpperCase().replaceAll('-', '_')}`;

/** Build cases/index.js and report which markers the code keeps and what it prints. */
async function observeCases(host, target, readable) {
  const outDir = join(root, 'out', `${outputs++}`);
  const file = await hosts[host]({ input: 'cases/index.js', target, outDir, readable });
  const names = (await readdir(outDir, { recursive: true })).filter(name => /\.[cm]?js$/.test(name));
  const code = (await Promise.all(names.map(name => readFile(join(outDir, name), 'utf8')))).join('\n');
  return {
    kept: caseNames.filter(name => code.includes(marker(name))),
    output: run([file]).stdout.split('\n').filter(Boolean).sort(),
  };
}

const removalFile = join(here, 'removal.json');
const semanticsFile = fileURLToPath(new URL('../../../docs/guide/semantics.md', import.meta.url));
const tableStart = '<!-- removal-table:start (generated by fixtures/consumer/optimizer/check.mjs --update) -->';
const tableEnd = '<!-- removal-table:end -->';
const hostTitles = { webpack: 'Webpack', rspack: 'Rspack', rollup: 'Rollup', esbuild: 'esbuild', vite: 'Vite' };

/** The docs table for one host set's results. */
function renderTable(results) {
  const cell = (host, name) => {
    const minified = !results[host].minified.kept.includes(name);
    const readable = !results[host].readable.kept.includes(name);
    if (minified && readable) return 'removed';
    if (minified) return 'minified only';
    if (readable) return 'unminified only';
    return '**kept**';
  };
  const lines = [`| In the E2 build, code gated to E3 | ${Object.values(hostTitles).join(' | ')} |`,
    `| --- |${' --- |'.repeat(Object.keys(hostTitles).length)}`];
  for (const [group, rows] of cases) {
    lines.push(`| **${group}** |${' |'.repeat(Object.keys(hostTitles).length)}`);
    for (const [name, label] of rows) {
      lines.push(`| ${label} | ${Object.keys(hostTitles).map(host => cell(host, name)).join(' | ')} |`);
    }
  }
  return lines.join('\n');
}

/** Sentences naming what the oldest hosts keep that the newest remove, or the reverse. */
function renderDifferences(newest, oldest) {
  const labels = Object.fromEntries(cases.flatMap(([, rows]) => rows));
  const notes = [];
  for (const [host, title] of Object.entries(hostTitles)) {
    for (const [setting, words] of [['minified', 'minified'], ['readable', 'unminified']]) {
      const kept = oldest[host][setting].kept;
      const now = newest[host][setting].kept;
      const more = kept.filter(name => !now.includes(name)).map(name => labels[name]);
      const fewer = now.filter(name => !kept.includes(name)).map(name => labels[name]);
      if (more.length) notes.push(`- The oldest supported ${title}, ${words}, also keeps: ${more.join('; ')}.`);
      if (fewer.length) notes.push(`- The oldest supported ${title}, ${words}, removes: ${fewer.join('; ')}.`);
    }
  }
  return notes.length ? `\n\n${notes.join('\n')}` : '';
}

async function verifyCases() {
  const results = {};
  for (const host of Object.keys(hosts)) {
    results[host] = {};
    for (const [setting, readable] of [['minified', false], ['readable', true]]) {
      // E3 keeps and runs every case, so each marker is real.
      const e3 = await observeCases(host, 'E3', readable);
      assert.deepEqual(e3.kept, caseNames, `${host} ${setting} E3 kept every case`);
      for (const name of caseNames) assert.ok(e3.output.includes(marker(name)), `${host} ${setting} E3 printed ${marker(name)}`);
      // E2 never runs gated code, whatever the bundler leaves in.
      const e2 = await observeCases(host, 'E2', readable);
      const ran = e2.output.filter(line => line.startsWith('CASE_'));
      assert.deepEqual(ran, [], `${host} ${setting} E2 ran gated code`);
      results[host][setting] = e2;
    }
  }
  const recorded = JSON.parse(await readFile(removalFile, 'utf8').catch(() => '{}'));
  if (process.argv.includes('--update')) {
    recorded[hostSetName] = results;
    await writeFile(removalFile, `${JSON.stringify(recorded, null, 2)}\n`);
  } else {
    assert.deepEqual(results, recorded[hostSetName],
      `${hostSetName} hosts removed different code than removal.json records; if the change is expected, run with --update and review the docs`);
  }
  // The docs show the newest hosts.
  const semantics = await readFile(semanticsFile, 'utf8');
  const [before, rest] = semantics.split(tableStart);
  assert.ok(rest?.includes(tableEnd), `${semanticsFile} has no removal table markers`);
  const newest = recorded.newest ?? results;
  const differences = recorded.oldest ? renderDifferences(newest, recorded.oldest) : '';
  const table = `${tableStart}\n${renderTable(newest)}${differences}\n${tableEnd}`;
  const updated = `${before}${table}${rest.slice(rest.indexOf(tableEnd) + tableEnd.length)}`;
  if (process.argv.includes('--update')) await writeFile(semanticsFile, updated);
  else assert.equal(semantics, updated, 'docs/guide/semantics.md does not show removal.json: run with --update');
  for (const host of Object.keys(hosts)) {
    const kept = results[host].minified.kept;
    console.log(`optimizer: ${host} (${hostSetName}) ran no gated code in E2; minified, it kept ${kept.length} of ${caseNames.length} cases${kept.length ? `: ${kept.join(', ')}` : ''}`);
  }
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
  await verifyCases();
} finally {
  process.chdir(cwd);
  await removeRoot(root);
}
