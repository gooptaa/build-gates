// Browser evidence (TEST-BROWSER). Installs the packed package into a copy of
// examples/vite, builds its page with every supported host, and checks the
// results in headless Chromium: rendering, the Vite dev server's reload and
// error overlay, esbuild's live reload, and source maps as the browser sees
// them. Requires `npx playwright install chromium`.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import * as esbuild from 'esbuild';
import { chromium } from 'playwright';
import { rollup } from 'rollup';
import { build as viteBuild, createServer as createViteServer } from 'vite';
import webpack from 'webpack';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, prepareConsumer,
  resolutionError, runIn,
} from '../consumer/support.mjs';

const baseEnv = cleanEnv();
const root = await createRoot('browser');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const sourceFile = join(root, 'src/checkout.js');
// The throw shares a line with a replaced call, so only the Build Gates map
// puts it at its original column: compiled, `throw`, `new` and `Error` start
// 5 columns earlier. The frame starts at `Error` when the minifier drops
// `new`, as Webpack 5.114's does (`throw Error(...)`).
const boom = { file: 'src/boom.js', line: 3, columns: [15, 21, 25] };
let plugins;
let browser;

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
  });
  // An entry that throws from a compiled branch, for source map checks.
  await writeFile(join(root, boom.file), [
    "import { env } from 'build-gates/compile-time';",
    '',
    "if (env('E3')) throw new Error('boom');",
    '',
  ].join('\n'));
  await writeFile(join(root, 'vite.no-plugin.config.js'), [
    "import config from './vite.config.js';",
    'export default { ...config, plugins: [] };',
  ].join('\n'));
  await writeFile(join(root, 'boom.html'),
    '<!doctype html>\n<script type="module" src="/src/boom.js"></script>\n');
  const require = createRequire(join(root, 'package.json'));
  const load = async name => import(pathToFileURL(require.resolve(name)).href);
  plugins = {
    webpack: (await load('build-gates/webpack')).BuildGatesPlugin,
    rollup: await load('build-gates/rollup'),
    esbuild: (await load('build-gates/esbuild')).buildGates,
  };
}

// ---------------------------------------------------------------------------
// Hosts: build an entry for a browser target into a directory with a page.

const page = script => `<!doctype html>\n<main id="app"></main>\n<script src="${script}"></script>\n`;

const hosts = {
  async webpack({ target, entry, outDir, adapter = true }) {
    const compiler = webpack({
      mode: 'production', target: 'web', context: root, entry: `./${entry}`,
      output: { path: outDir, filename: 'main.js' }, devtool: 'source-map',
      plugins: adapter ? [new plugins.webpack({ target })] : [],
    });
    const stats = await new Promise((resolve, reject) =>
      compiler.run((error, result) => (error ? reject(error) : resolve(result))));
    await new Promise(resolve => compiler.close(resolve));
    if (stats.hasErrors()) throw new Error(stats.toString('errors-only'));
    await writeFile(join(outDir, 'index.html'), page('main.js'));
  },
  async rollup({ target, entry, outDir, adapter = true }) {
    const bundle = await rollup({
      input: join(root, entry), plugins: adapter ? [plugins.rollup.buildGates({ target })] : [],
      onwarn: plugins.rollup.failOnUnresolvedImport,
    });
    try {
      await bundle.write({ file: join(outDir, 'main.js'), format: 'iife', sourcemap: true });
    } finally {
      await bundle.close();
    }
    await writeFile(join(outDir, 'index.html'), page('main.js'));
  },
  async esbuild({ target, entry, outDir, adapter = true }) {
    await esbuild.build({
      absWorkingDir: root, entryPoints: [entry], outfile: join(outDir, 'main.js'), bundle: true,
      format: 'iife', platform: 'browser', minify: true, sourcemap: true, logLevel: 'silent',
      plugins: adapter ? [plugins.esbuild({ target })] : [],
    });
    await writeFile(join(outDir, 'index.html'), page('main.js'));
  },
  async vite({ target, entry, outDir, adapter = true }) {
    // Vite builds its own index.html, which loads src/main.js.
    assert.equal(entry, 'src/main.js');
    if (target === undefined) delete process.env.BUILD_GATES_TARGET;
    else process.env.BUILD_GATES_TARGET = target;
    try {
      await viteBuild({
        root, configFile: join(root, adapter ? 'vite.config.js' : 'vite.no-plugin.config.js'),
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true },
      });
    } finally {
      delete process.env.BUILD_GATES_TARGET;
    }
  },
};

const types = { '.html': 'text/html', '.js': 'text/javascript', '.map': 'application/json' };

/** Serve a directory over HTTP on a free local port. */
async function serveDir(dir) {
  const server = createHttpServer(async (request, response) => {
    const path = normalize(join(dir, new URL(request.url, 'http://x').pathname));
    const file = path.endsWith('/') ? join(path, 'index.html') : path;
    if (!file.startsWith(dir) || !(await stat(file).catch(() => null))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

// ---------------------------------------------------------------------------
// Pages

/** Open a page that fails the check on any uncaught error or failed request. */
async function openPage({ allowErrors = false } = {}) {
  const context = await browser.newContext();
  const tab = await context.newPage();
  const problems = [];
  tab.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  tab.on('console', message => message.type() === 'error' && problems.push(`console: ${message.text()}`));
  return {
    tab,
    problems,
    assertClean() {
      if (!allowErrors) assert.deepEqual(problems, [], 'the page reported errors');
    },
    close: () => context.close(),
  };
}

const appText = tab => tab.locator('#app').textContent();

async function waitForApp(tab, text, label) {
  await tab.waitForFunction(expected => document.querySelector('#app')?.textContent === expected,
    text, { timeout: 15_000 }).catch(async () =>
    assert.fail(`${label}: #app is ${JSON.stringify(await appText(tab).catch(() => null))}`));
}

async function verifyBuilds() {
  for (const [name, host] of Object.entries(hosts)) {
    for (const target of ['E2', 'E3']) {
      const outDir = join(root, 'out', `${name}-${target}`);
      await host({ target, entry: 'src/main.js', outDir });
      const server = await serveDir(outDir);
      const view = await openPage();
      try {
        await view.tab.goto(server.url);
        await waitForApp(view.tab, expectedOutput(target), `${name} ${target}`);
        view.assertClean();
      } finally {
        await view.close();
        await server.close();
      }
    }
  }
  console.log('browser builds: Webpack, Rollup, esbuild, and Vite E2 and E3 pages render the expected result');
}

/**
 * The same browser profiles must fail without output when the adapter is
 * removed or the target is missing or unknown (AGENTS.md support evidence).
 */
async function verifyFailures() {
  const cases = [
    { label: 'adapter removed', options: { target: 'E3', adapter: false }, error: resolutionError },
    { label: 'no target', options: {}, error: /\[BG001\]/ },
    { label: 'unknown target', options: { target: 'E9' }, error: /\[BG002\]/ },
  ];
  for (const [name, host] of Object.entries(hosts)) {
    for (const { label, options, error } of cases) {
      const outDir = join(root, 'out', `${name}-${label.replace(/ /g, '-')}`);
      await assert.rejects(host({ ...options, entry: 'src/main.js', outDir }),
        thrown => error.test(String(thrown?.message ?? thrown)), `${name}, ${label}`);
      for (const file of ['main.js', 'index.html']) await assertMissing(join(outDir, file));
    }
  }
  console.log('browser builds: each profile with the adapter removed, no target, or an unknown target failed without output');
}

// ---------------------------------------------------------------------------
// Source maps: trace a thrown error from Chromium's stack through the map the
// browser was given.

/** Record each script's source map URL as Chromium parsed it. */
async function recordSourceMaps(tab) {
  const maps = new Map();
  const cdp = await tab.context().newCDPSession(tab);
  cdp.on('Debugger.scriptParsed', ({ url, sourceMapURL }) => url && maps.set(url, sourceMapURL));
  await cdp.send('Debugger.enable');
  return maps;
}

async function fetchMap(tab, scriptUrl, sourceMapURL) {
  assert.ok(sourceMapURL, `Chromium found no source map for ${scriptUrl}`);
  const [, data] = sourceMapURL.match(/^data:application\/json;(?:charset=utf-8;)?base64,(.+)$/) ?? [];
  if (data) return JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
  const response = await tab.request.get(new URL(sourceMapURL, scriptUrl).href);
  assert.equal(response.status(), 200, `source map ${sourceMapURL}`);
  return response.json();
}

async function verifyThrow(view, url, label) {
  const maps = await recordSourceMaps(view.tab);
  const thrown = new Promise(resolve => view.tab.once('pageerror', resolve));
  await view.tab.goto(url);
  const error = await thrown;
  assert.equal(error.message, 'boom');
  const frame = error.stack.match(/(https?:\/\/[^\s)]+):(\d+):(\d+)/);
  assert.ok(frame, `${label}: no frame in ${error.stack}`);
  const [, scriptUrl, line, column] = frame;
  const map = await fetchMap(view.tab, scriptUrl, maps.get(scriptUrl));
  const original = originalPositionFor(new TraceMap(map), { line: Number(line), column: Number(column) - 1 });
  assert.match(original.source ?? '', /(?:^|\/)boom\.js$/, `${label}: ${JSON.stringify(original)}`);
  assert.equal(original.line, boom.line, `${label}: ${JSON.stringify(original)}`);
  assert.ok(boom.columns.includes(original.column), `${label}: ${JSON.stringify(original)}`);
  return original;
}

async function verifySourceMaps() {
  for (const [name, host] of Object.entries(hosts)) {
    if (name === 'vite') continue;
    const outDir = join(root, 'out', `${name}-boom`);
    await host({ target: 'E3', entry: boom.file, outDir });
    const server = await serveDir(outDir);
    const view = await openPage({ allowErrors: true });
    try {
      await verifyThrow(view, server.url, name);
    } finally {
      await view.close();
      await server.close();
    }
  }
  console.log('browser source maps: errors thrown from Webpack, Rollup, and esbuild bundles trace to their original line and column');
}

// ---------------------------------------------------------------------------
// Vite dev server

async function overlayText(tab) {
  return tab.evaluate(() => document.querySelector('vite-error-overlay')?.shadowRoot?.textContent ?? null);
}

async function waitForOverlay(tab, code) {
  await tab.waitForFunction(text => document.querySelector('vite-error-overlay')?.shadowRoot
    ?.textContent.includes(text), `[${code}]`, { timeout: 15_000 }).catch(async () =>
    assert.fail(`no ${code} overlay; overlay is ${JSON.stringify(await overlayText(tab))}`));
}

const setMarker = tab => tab.evaluate(() => { window.buildGatesMarker = true; });
const hasMarker = tab => tab.evaluate(() => window.buildGatesMarker === true);

async function verifyViteDev() {
  process.env.BUILD_GATES_TARGET = 'E3';
  const server = await createViteServer({
    root, configFile: join(root, 'vite.config.js'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  const source = await readFile(sourceFile, 'utf8');
  const view = await openPage({ allowErrors: true });
  try {
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}/`;
    const { tab } = view;
    await tab.goto(base);
    await waitForApp(tab, 'E3: new checkout', 'initial page');

    await setMarker(tab);
    await writeFile(configFile, configSource(['E3']));
    await waitForOverlay(tab, 'BG102');
    assert.equal(await hasMarker(tab), false, 'the page did not reload after the config edit');

    await writeFile(configFile, configSource(['E3', 'E3']));
    await waitForOverlay(tab, 'BG003');

    await writeFile(configFile, configSource(allNames));
    await waitForApp(tab, 'E3: new checkout', 'restored config');
    assert.equal(await overlayText(tab), null, 'the overlay stayed after recovery');

    await setMarker(tab);
    await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
    await waitForApp(tab, 'E3: newer checkout', 'source edit');
    console.log('vite dev in Chromium: config edits reload the page and show BG102 and BG003 in the overlay; restoring recovers; source edits update the page');

    const boomView = await openPage({ allowErrors: true });
    try {
      await verifyThrow(boomView, `${base}boom.html`, 'vite dev');
    } finally {
      await boomView.close();
    }
    console.log('vite dev source maps: an error thrown from a compiled module traces to its original line and column');
  } finally {
    await view.close();
    await server.close();
    delete process.env.BUILD_GATES_TARGET;
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
  }
}

// ---------------------------------------------------------------------------
// esbuild serve with live reload

async function verifyEsbuildServe() {
  const servedir = join(root, 'out', 'esbuild-serve');
  await mkdir(servedir, { recursive: true });
  // esbuild's documented live reload: the page reloads on each changed build.
  await writeFile(join(servedir, 'index.html'), `${page('main.js')}<script>
new EventSource('/esbuild').addEventListener('change', () => location.reload());
</script>\n`);
  const context = await esbuild.context({
    absWorkingDir: root, entryPoints: ['src/main.js'], outfile: join(servedir, 'main.js'),
    bundle: true, format: 'iife', platform: 'browser', logLevel: 'silent',
    plugins: [plugins.esbuild({ target: 'E3' })],
  });
  const source = await readFile(sourceFile, 'utf8');
  const view = await openPage({ allowErrors: true });
  try {
    await context.watch();
    const { port } = await context.serve({ servedir, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${port}/`;
    const { tab } = view;
    await tab.goto(base);
    await waitForApp(tab, 'E3: new checkout', 'initial page');

    await setMarker(tab);
    await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
    await waitForApp(tab, 'E3: newer checkout', 'source edit');
    assert.equal(await hasMarker(tab), false, 'the page did not reload after the source edit');

    // A broken config fails the rebuild: the page keeps the last good build.
    await setMarker(tab);
    await writeFile(configFile, configSource(['E3']));
    // esbuild serve stops serving the bundle after a failed rebuild.
    await tab.waitForFunction(async () => (await fetch('/main.js')).status !== 200,
      null, { timeout: 10_000 });
    assert.equal(await hasMarker(tab), true, 'the page reloaded into a failed build');
    assert.equal(await appText(tab), 'E3: newer checkout');

    // Fixing the config, with a source change pending, reloads the page.
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await waitForApp(tab, 'E3: new checkout', 'restored config');
    assert.equal(await hasMarker(tab), false, 'the page did not reload after the config fix');
    console.log('esbuild serve in Chromium: source edits live-reload the page; a broken config stops serving the bundle without reloading the page; fixing it reloads');
  } finally {
    await view.close();
    await context.dispose();
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
  }
}

const cwd = process.cwd();
try {
  await prepare();
  // Rollup discovers the config from the working directory.
  process.chdir(root);
  browser = await chromium.launch();
  await verifyBuilds();
  await verifyFailures();
  await verifySourceMaps();
  await verifyViteDev();
  await verifyEsbuildServe();
} finally {
  await browser?.close();
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
