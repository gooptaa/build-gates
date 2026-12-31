// What Build Gates adds to a build (issue #159), on a generated app: 2,000
// modules, of which one in ten uses env() and one in fifty only mentions the
// specifier in a comment.
//
// The check counts how many modules Build Gates parses, which is the same on
// every machine: the ones that name the specifier, once each, and after an
// edit only the edited one. Any other module must cost only a text search.
//
// `npm run bench` also measures the time, against the same app with the calls
// written as literals and no plugin. docs/guide/performance.md has the results.
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { rspack } from '@rspack/core';
import * as esbuild from 'esbuild';
import { rollup } from 'rollup';
import { build as viteBuild } from 'vite';
import webpack from 'webpack';

import { hosts as versions } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, runIn } from '../support.mjs';

const measure = process.argv.includes('--measure');
const total = 2000;
const isGated = index => index % 10 === 0;
const mentions = index => index % 50 === 1;
const gated = Array.from({ length: total }, (_, index) => index).filter(isGated).length;
const mentioned = Array.from({ length: total }, (_, index) => index).filter(mentions).length;

// Count the modules the installed Build Gates parses.
globalThis.buildGatesParses = 0;
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    return specifier === '@babel/parser' && context.parentURL?.includes('/build-gates/') ? { ...resolved, url: `${resolved.url}?counted`, format: 'module', shortCircuit: true } : resolved;
  },
  load(url, context, next) {
    if (!url.endsWith('?counted')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `import * as real from ${JSON.stringify(url.replace('?counted', ''))};
      // Not the config, which is read once.
      export const parse = (...args) => { if (!args[0].includes('defineConfig')) globalThis.buildGatesParses += 1; return real.parse(...args); };` };
  },
});

const root = await createRoot('performance');
const run = runIn(root, cleanEnv());
let plugins;

function moduleSource(index, literal, version = 0) {
  const uses = isGated(index);
  const body = Array.from({ length: 12 }, (_, n) => `
/** Adds up the lines of an order, with its discount. */
export function total${n}(lines, discount = ${n}) {
  const sum = lines.reduce((all, { price, count }) => all + price * count, 0);
  return { sum, label: \`${index}-${n}: \${sum - discount}\`, version: ${version} };
}
`).join('');
  return `${uses && !literal ? "import { env } from 'build-gates/compile-time';\n" : ''}${mentions(index) ? '// Not gated: build-gates/compile-time\n' : ''}` +
    `${body}export const value = ${uses ? (literal ? 'true' : "env('E3')") : 'true'} ? total0([]).label : total1([]).label;\n`;
}

async function prepare() {
  await prepareConsumer({ root, run, example: 'vite', files: ['build-gates.config.js'] });
  for (const literal of [false, true]) {
    const src = join(root, literal ? 'plain' : 'gated');
    await mkdir(src);
    for (let index = 0; index < total; index += 1) await writeFile(join(src, `m${index}.js`), moduleSource(index, literal));
    await writeFile(join(src, 'main.js'), `${Array.from({ length: total }, (_, index) => `import { value as v${index} } from './m${index}.js';\n`).join('')}` +
      `console.log([${Array.from({ length: total }, (_, index) => `v${index}`).join(', ')}].length);\n`);
  }
  const consumer = createRequire(join(root, 'package.json'));
  const load = async name => import(pathToFileURL(consumer.resolve(name)).href);
  plugins = {
    webpack: (await load('build-gates/webpack')).BuildGatesPlugin,
    rollup: (await load('build-gates/rollup')).buildGates,
    esbuild: (await load('build-gates/esbuild')).buildGates,
    vite: (await load('build-gates/vite')).buildGates,
  };
}

/** Webpack and Rspack in watch mode. */
const bundler = make => async ({ src, outDir, plugin }) => {
  const compiler = make({
    mode: 'development', devtool: 'source-map', target: 'node', context: root, entry: join(src, 'main.js'),
    output: { path: outDir, filename: 'main.cjs' }, plugins: plugin ? [new plugins.webpack({ target: 'E3' })] : [],
  });
  let watching;
  let built;
  return {
    async build(write, edited) {
      const done = new Promise((resolve, reject) => {
        built = (error, stats) => {
          // A busy machine can report the previous edit twice: wait for this one's build.
          if (!error && edited && !compiler.modifiedFiles?.has(edited)) return;
          if (error ?? stats.hasErrors()) reject(error ?? new Error(stats.toString('errors-only')));
          else resolve();
        };
      });
      await write?.();
      watching ??= compiler.watch({ aggregateTimeout: 0 }, (...result) => built(...result));
      await done;
    },
    close: () => new Promise(resolve => watching.close(resolve)),
  };
};

// Each returns `build`, for the first build, and again after `write` edits a
// module where the host can build again.
const hosts = {
  webpack: bundler(webpack),
  rspack: bundler(rspack),
  async rollup({ src, outDir, plugin }) {
    let cache;
    return {
      async build(write) {
        await write?.();
        const bundle = await rollup({ input: join(src, 'main.js'), cache, plugins: plugin ? [plugins.rollup({ target: 'E3' })] : [] });
        ({ cache } = bundle);
        await bundle.write({ dir: outDir, sourcemap: true });
        await bundle.close();
      },
    };
  },
  async esbuild({ src, outDir, plugin }) {
    const context = await esbuild.context({
      absWorkingDir: root, entryPoints: [join(src, 'main.js')], bundle: true, sourcemap: true, outdir: outDir, format: 'esm',
      logLevel: 'silent', plugins: plugin ? [plugins.esbuild({ target: 'E3' })] : [],
    });
    return { build: async write => { await write?.(); await context.rebuild(); }, close: () => context.dispose() };
  },
  async vite({ src, outDir, plugin }) {
    return {
      once: true,
      build: () => viteBuild({
        root, configFile: false, logLevel: 'silent', plugins: plugin ? [plugins.vite({ target: 'E3' })] : [],
        build: { ssr: join(src, 'main.js'), outDir, emptyOutDir: true, sourcemap: true },
      }),
    };
  },
};

let builds = 0;
async function observe(host, plugin) {
  const src = join(root, plugin ? 'gated' : 'plain');
  const outDir = join(root, 'out', `${builds++}`);
  const { build, close, once } = await hosts[host]({ src, outDir, plugin });
  const timed = async (write, file) => {
    globalThis.buildGatesParses = 0;
    const start = performance.now();
    await build(write, file);
    return { ms: performance.now() - start, parses: globalThis.buildGatesParses };
  };
  try {
    const first = await timed();
    if (once) return { first };
    const edit = index => {
      const file = join(src, `m${index}.js`);
      return timed(() => writeFile(file, moduleSource(index, !plugin, builds * 10 + index)), file);
    };
    // In this order: Webpack also rebuilds a module that changed just before the last build.
    const otherEdit = await edit(23);
    return { first, otherEdit, gatedEdit: await edit(20) };
  } finally {
    await close?.();
    await rm(outDir, { recursive: true, force: true });
  }
}

const median = list => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];

const cwd = process.cwd();
try {
  await prepare();
  process.chdir(root);
  for (const host of Object.keys(hosts)) {
    const { first, gatedEdit, otherEdit } = await observe(host, true);
    assert.equal(first.parses, gated + mentioned, `${host} parsed each module that names the specifier once`);
    if (gatedEdit) assert.deepEqual([gatedEdit.parses, otherEdit.parses], [1, 0], `${host} after an edit to a module with env(), and one without`);
    console.log(`performance: ${host} parsed ${first.parses} of ${total + 1} modules${gatedEdit ? ', and after an edit only the edited module, if it uses env()' : ''}`);
  }
  if (measure) {
    const rows = [];
    for (const host of Object.keys(hosts)) {
      const times = { true: [], false: [] };
      // In turn, so that a slow moment of the machine is in both. The first pair warms up.
      for (let round = 0; round < 8; round += 1) {
        for (const plugin of round % 2 ? [true, false] : [false, true]) {
          const seen = await observe(host, plugin);
          if (round > 0) times[plugin].push(seen);
        }
      }
      const cell = key => {
        if (!times.true[0][key]) return '';
        const [without, withPlugin] = [false, true].map(plugin => median(times[plugin].map(seen => seen[key].ms)));
        return `${Math.round(without)} → ${Math.round(withPlugin)} ms (${(withPlugin / without).toFixed(2)}×)`;
      };
      rows.push(`| ${host} ${versions[host === 'rspack' ? '@rspack/core' : host]} | ${cell('first')} | ${cell('gatedEdit')} | ${cell('otherEdit')} |`);
    }
    console.log(`\n${cpus()[0].model}, ${Math.round(totalmem() / 2 ** 30)} GB, Node ${process.version}\n\n` +
      `| Host | First build | After an edit to a module with \`env()\` | After an edit to another |\n| --- | --- | --- | --- |\n${rows.join('\n')}`);
  }
} finally {
  process.chdir(cwd);
  await removeRoot(root);
}
