// Production evidence for build-gates/vite (ADR 0005). Installs the packed
// package into a copy of examples/vite and drives `vite build` and the dev
// server.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, groupConfig, groupedCheckout,
  groupsModule, importingGroupConfig,
  prepareConsumer, overwriteFile, resolutionError, runIn, verifyMapping, verifyMidBuildEdit, verifySource, watchUntil, removeRoot, installTeamLibrary,
} from '../support.mjs';
import { importHost, isOverridden, spec } from '../hosts.mjs';

const require = createRequire(import.meta.url);
/** The Vite the check drives: the workspace's, or one installed in the consumer. */
let cli;
let viteBuild;
let createLogger;
let createServer;
const baseEnv = cleanEnv();
const root = await createRoot('vite');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const groupsFile = join(root, 'groups.js');
let outputs = 0;

/** Run `vite build` into a fresh directory and return it. */
function build({ args = [], env, fails, warns, config = 'vite.config.js' } = {}) {
  const outDir = join(root, 'out', String(outputs++));
  const { output } = run([cli, 'build', '--config', config, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn', ...args],
    { env, fails });
  // A target override is a warning (BG007) in the build's output.
  if (warns) assert.match(output, warns);
  else if (!fails) assert.doesNotMatch(output, /\[BG007\]/);
  return outDir;
}

async function entryScript(outDir) {
  const html = await readFile(join(outDir, 'index.html'), 'utf8');
  const [, src] = html.match(/<script type="module"[^>]*src="([^"]+)"/) ?? [];
  assert.ok(src, 'index.html has no module script');
  return join(outDir, src);
}

/** Run the page's entry chunk in Node with a minimal document. */
function render(script) {
  return run(['--input-type=module', '-e', [
    'const app = {};',
    'globalThis.document = { querySelector: () => app };',
    'await import(process.env.BUNDLE);',
    'console.log(app.textContent);',
  ].join('\n')], { env: { BUNDLE: pathToFileURL(script).href } }).stdout;
}

async function verifyBuild(outDir, target) {
  const script = await entryScript(outDir);
  await verifySource(await readFile(script, 'utf8'), target);
  assert.equal(render(script), expectedOutput(target));
}

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
    packages: isOverridden('vite') ? [spec('vite')] : [],
  });
  cli = join(isOverridden('vite') ? join(root, 'node_modules/vite') : join(require.resolve('vite/package.json'), '..'), 'bin/vite.js');
  ({ build: viteBuild, createLogger, createServer } = await importHost('vite', root));
  const variant = (name, plugins) => writeFile(join(root, name), [
    "import { buildGates } from 'build-gates/vite';",
    "import config from './vite.config.js';",
    `export default { ...config, plugins: ${plugins} };`,
  ].join('\n'));
  await variant('vite.no-plugin.config.js', '[]');
  await variant('vite.skipped.config.js', '[buildGates({ exclude: /src/ })]');
  // A stand-in for a framework plugin: a .vue file whose script it loads (#142).
  await variant('vite.component.config.js', `[buildGates(), {
    name: 'component',
    resolveId: source => (source === 'virtual-panel' ? ${JSON.stringify(join(root, 'src/Panel.vue'))} : null),
    load: id => (id.endsWith('Panel.vue') ? "import { env } from 'build-gates/compile-time';\\nconsole.log(env('E3'));" : null),
    transform: (code, id) => (id.endsWith('/src/index.js') || id.endsWith('/src/main.js') ? "import 'virtual-panel';\\n" + code : null),
  }]`);
  await variant('vite.manifest.config.js', '[buildGates({ manifest: true })]');
  await variant('vite.no-manifest.config.js', '[buildGates({ manifest: false })]');
}

async function verifyCli() {
  for (const target of ['E2', 'E3']) {
    await verifyBuild(build({ env: { BUILD_GATES_TARGET: target } }), target);
  }
  console.log('vite build: E2 and E3 builds passed');

  await verifyBuild(build({
    env: { BUILD_GATES_TARGET: 'E2', BUILD_GATES_CLI_TARGET: 'E3' },
    warns: /\[BG007\] Build Gates: the target "E3" from the BUILD_GATES_CLI_TARGET environment variable overrides "E2" from the BUILD_GATES_TARGET[^]*env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/,
  }), 'E3');
  console.log('vite build: BUILD_GATES_CLI_TARGET outranks BUILD_GATES_TARGET, with a BG007 warning');

  const outDir = build({ config: 'vite.manifest.config.js', env: { BUILD_GATES_TARGET: 'E2' } });
  await verifyBuild(outDir, 'E2');
  assert.equal(JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8')).target, 'E2');
  // On by default (ADR 0016); manifest: false writes none.
  assert.equal(JSON.parse(await readFile(join(build({ env: { BUILD_GATES_TARGET: 'E2' } }), 'build-gates.json'), 'utf8')).target, 'E2');
  await assertMissing(join(build({ config: 'vite.no-manifest.config.js', env: { BUILD_GATES_TARGET: 'E2' } }), 'build-gates.json'));
  console.log('vite build: build-gates.json names the target by default, and manifest: false writes none');

  for (const [env, code] of [[{}, 'BG001'], [{ BUILD_GATES_TARGET: 'E9' }, 'BG002'],
    [{ BUILD_GATES_TARGET: 'e3' }, 'BG002']]) {
    await assertMissing(join(build({ env, fails: new RegExp(`\\[${code}\\]`) }), 'index.html'));
  }
  console.log('vite build: missing and unknown targets failed without output');

  await assertMissing(join(build({ config: 'vite.no-plugin.config.js',
    env: { BUILD_GATES_TARGET: 'E3' }, fails: resolutionError }), 'index.html'));
  console.log('vite build: the build without the plugin failed without output');

  await assertMissing(join(build({ config: 'vite.skipped.config.js',
    env: { BUILD_GATES_TARGET: 'E3' }, fails: /\[BG301\]/ }), 'index.html'));
  await assertMissing(join(build({ config: 'vite.component.config.js',
    env: { BUILD_GATES_TARGET: 'E3' }, fails: /\[BG301\][^\n]*compiles \.vue files only in Vite, from the file as it is written[^\n]*Panel\.vue/ }), 'index.html'));
  console.log('vite build: the plugin rejected an excluded module, and a component file, that import the compile-time API');
}

async function verifyBuildSourceMap() {
  const script = await entryScript(build({ env: { BUILD_GATES_TARGET: 'E3' }, args: ['--minify', 'false'] }));
  await verifyMapping({
    code: await readFile(script, 'utf8'),
    map: JSON.parse(await readFile(`${script}.map`, 'utf8')),
    original: join(root, 'src/checkout.js'),
    pairs: [[/['"]new checkout['"]/, /'new checkout'/]],
  });
  console.log('vite build source map: the selected branch maps to its original line and column');
}

async function poll(url, accept, label) {
  const deadline = Date.now() + 15_000;
  let last;
  while (Date.now() < deadline) {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    last = { status: response.status, body: await response.text() };
    if (accept(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`${label}: last response ${last?.status} ${last?.body.slice(0, 300)}`);
}

function inlineMap(body) {
  const [, data] = body.match(/sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,(\S+)/) ?? [];
  assert.ok(data, 'the dev response has no inline source map');
  return JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
}

async function withServer(target, check, configFile = 'vite.config.js') {
  if (target === undefined) delete process.env.BUILD_GATES_TARGET;
  else process.env.BUILD_GATES_TARGET = target;
  const server = await createServer({
    root, configFile: join(root, configFile), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, ws: false },
  });
  try {
    await check(server);
  } finally {
    await server.close();
    delete process.env.BUILD_GATES_TARGET;
  }
}

/** Issue #155: the dev server bundles installed packages ahead of time, without plugins, except those named. */
async function verifyDevPackages() {
  await installTeamLibrary(root);
  await writeFile(join(root, 'src/uses-ui.js'), "import { ui } from '@acme/ui';\nconsole.log(ui());\n");
  await writeFile(join(root, 'vite.packages.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates({ packages: ['@acme/ui'] })] };\n");
  await withServer('E3', async server => {
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    const { body } = await poll(`${base}/src/uses-ui.js`, ({ status }) => status === 200, 'the module');
    const [, library] = /from "([^"]*@acme[^"]*)"/.exec(body) ?? assert.fail(body);
    assert.doesNotMatch(library, /\.vite\/deps/);
    await poll(`${base}${library}`, ({ status, body }) => status === 200 && /\(?true\)? \? ["']ui for E3/.test(body)
      && !body.includes('build-gates/compile-time'), 'the compiled library');
  }, 'vite.packages.config.js');
  // With the plugin removed, the server bundles the library ahead of time, and
  // that or the import in it fails: no response has the library's code for a target.
  await withServer('E3', async server => {
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    const { status, body } = await fetch(`${base}/src/uses-ui.js`).then(async response => ({ status: response.status, body: await response.text() }));
    const [, library] = /from "([^"]*(?:@acme|deps)[^"]*)"/.exec(body) ?? [];
    const served = library && await fetch(`${base}${library}`).then(async response => ({ status: response.status, body: await response.text() }));
    assert.ok(status !== 200 || !served || served.status !== 200 || !/ui for/.test(served.body), `served without the plugin: ${served?.body}`);
  }, 'vite.no-plugin.config.js');
  console.log('vite dev: an installed library named in packages was served compiled for the target');
}

async function verifyDevServer() {
  const checkoutFile = join(root, 'src/checkout.js');
  const checkout = await readFile(checkoutFile, 'utf8');
  await withServer('E3', async server => {
    await server.listen();
    const url = `http://127.0.0.1:${server.httpServer.address().port}/src/checkout.js`;
    const ok = ({ status, body }) => status === 200 && /if \(true\)/.test(body)
      && !body.includes('build-gates/compile-time');
    const first = await poll(url, ok, 'initial E3 module');
    await verifyMapping({
      code: first.body, map: inlineMap(first.body), original: join(root, 'src/checkout.js'),
      pairs: [
        [/(?<=if \(true\) )\{/, /(?<=if \(env\('E3'\)\) )\{/],
        [/['"]new checkout['"]/, /'new checkout'/],
      ],
    });

    const fails = code => ({ status, body }) => status === 500 && body.includes(`[${code}]`);
    await writeFile(configFile, configSource(['E3']));
    await poll(url, fails('BG102'), 'config without E0 to E2');
    await writeFile(configFile, configSource(['E3', 'E3']));
    await poll(url, fails('BG003'), 'config with duplicate names');
    await rm(configFile);
    await poll(url, fails('BG004'), 'deleted config');
    await writeFile(configFile, configSource(allNames));
    await poll(url, ok, 'restored config');

    // A group membership change serves the new result (ADR 0013).
    const off = ({ status, body }) => status === 200 && /if \(false\)/.test(body);
    await writeFile(checkoutFile, groupedCheckout(checkout));
    await writeFile(configFile, groupConfig(['E3']));
    await poll(url, ok, 'group with E3');
    await writeFile(configFile, groupConfig(['E2']));
    await poll(url, off, 'group without E3');

    // Issue #67: an edit to a file the config imports is served too.
    await writeFile(groupsFile, groupsModule(['E3']));
    await writeFile(configFile, importingGroupConfig());
    await poll(url, ok, 'group with E3 from groups.js');
    await writeFile(groupsFile, groupsModule(['E2']));
    await poll(url, off, 'groups.js without E3');
    await writeFile(groupsFile, groupsModule(['E3']));
    await poll(url, ok, 'groups.js with E3 again');

    // Two saves within Vite's 50 ms watcher throttle, as format-on-save can
    // make: the watcher drops the second event, and only the second changes
    // the result. The plugin checks the config again after the window.
    await writeFile(configFile, groupConfig(['E1']));
    await writeFile(configFile, groupConfig(['E3']));
    await poll(url, ok, 'second of two quick saves');
    await writeFile(configFile, groupConfig(['E1']));
    await writeFile(configFile, groupConfig(['E2']));
    await poll(url, off, 'second of two quick saves, again');
  }).finally(async () => {
    await writeFile(checkoutFile, checkout);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  });
  console.log('vite dev: E3 served with a source map; config edits (BG102, BG003) and deletion (BG004) were served as errors; fixing recovered; a group membership change, an edit to a file the config imports, and the second of two quick saves, were served');

  // Without a target the server refuses to start or to serve the module.
  await withServer(undefined, async server => {
    try {
      await server.listen();
    } catch (error) {
      assert.match(error.message, /\[BG001\]/);
      console.log('vite dev: without a target the server failed to start with BG001');
      return;
    }
    const url = `http://127.0.0.1:${server.httpServer.address().port}/src/checkout.js`;
    await poll(url, ({ status, body }) => status === 500 && body.includes('[BG001]'), 'no target');
    console.log('vite dev: without a target the module request failed with BG001');
  });
}

/** `vite build --watch`: one step per rebuild, with the build's error if any. */
async function verifyBuildWatch() {
  const outDir = join(root, 'out', 'watch');
  const sourceFile = join(root, 'src/checkout.js');
  const source = await readFile(sourceFile, 'utf8');
  const steps = [
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBuild(dir, 'E3');
      },
      async edit() {
        await overwriteFile(configFile, configSource(['E3']));
      },
    },
    {
      async expect(error, dir) {
        assert.match(error?.message ?? '', /\[BG102\]/);
        await assertMissing(join(dir, 'index.html'));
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
        await verifyBuild(dir, 'E3');
      },
      async edit() {
        await rm(configFile);
      },
    },
    {
      async expect(error, dir) {
        assert.match(error?.message ?? '', /\[BG004\]/);
        await assertMissing(join(dir, 'index.html'));
      },
      async edit() {
        await overwriteFile(configFile, configSource(allNames));
      },
    },
    // Issue #67: an edit to a file the config imports rebuilds. One change
    // per step; groups.js is not watched until the config imports it.
    {
      async expect(error, dir) {
        assert.ifError(error);
        await verifyBuild(dir, 'E3');
      },
      async edit() {
        await overwriteFile(groupsFile, groupsModule(['E3']));
        await overwriteFile(configFile, importingGroupConfig());
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
      },
      async edit() {
        await overwriteFile(sourceFile, groupedCheckout(source));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(render(await entryScript(dir)), 'E3: new checkout');
      },
      async edit() {
        await overwriteFile(groupsFile, groupsModule(['E2']));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(render(await entryScript(dir)), 'E3: classic checkout',
          'the watch rebuild ignored an edit to a file the config imports');
      },
      async edit() {
        await overwriteFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
      },
    },
    {
      async expect(error, dir) {
        assert.ifError(error);
        assert.equal(render(await entryScript(dir)), 'E3: newer checkout');
      },
    },
  ];

  process.env.BUILD_GATES_TARGET = 'E3';
  let watcher;
  const session = watchUntil(steps, outDir);
  try {
    watcher = await viteBuild({
      root, configFile: join(root, 'vite.config.js'), logLevel: 'silent',
      build: { outDir, emptyOutDir: true, watch: {} },
    });
    let failure;
    watcher.on('event', event => {
      if (event.result) event.result.close();
      if (event.code === 'ERROR') failure = event.error;
      if (event.code !== 'END') return;
      const error = failure;
      failure = undefined;
      session.complete(error);
    });
    await session.done;
  } finally {
    await session.stop();
    await watcher?.close();
    delete process.env.BUILD_GATES_TARGET;
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('vite build --watch: config edits (BG102, BG003) and deletion (BG004) failed rebuilds without output; fixing recovered; an edit to a file the config imports rebuilt; source edits rebuilt');
}

/**
 * Issue #67: the plugin session that Vite, Vitest, Rollup, esbuild, and Jest
 * share must compare a file with the contents the config read, not with the
 * contents after the load. Here the config rewrites the file it imported
 * while it evaluates, so the first resolution is already out of date.
 * Watcher events would hide a mistake, so drive the session directly.
 */
async function verifySessionFingerprint() {
  const { createSession } = await import(pathToFileURL(join(root, 'node_modules/build-gates/plugin-core.js')).href);
  await writeFile(groupsFile, groupsModule(['E2']));
  await writeFile(configFile, [
    "import { writeFileSync } from 'node:fs';",
    importingGroupConfig(),
    `writeFileSync(new URL('./groups.js', import.meta.url), ${JSON.stringify(groupsModule(['E3']))});`,
  ].join('\n'));
  try {
    const session = createSession({ target: 'E3' });
    session.context.cwd = root;
    await session.refresh();
    assert.deepEqual(session.getState().resolution.config.groups.NEW, ['E2']);
    assert.equal(session.isCurrent(), false, 'the session took the edited file for the one the config read');
    await session.ensureCurrent();
    assert.deepEqual(session.getState().resolution.config.groups.NEW, ['E3']);
    assert.equal(session.isCurrent(), true);
  } finally {
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('vite plugin session: a file the config imported and changed while loading made the session reload');
}

/**
 * Syntax Vite builds that Build Gates parsed only on request (#70): a
 * TypeScript 5 standard decorator with an auto-accessor, and import
 * attributes in their older assert form. Node cannot run decorators yet, so
 * the output is read, not run.
 */
async function verifySyntax() {
  const dir = join(root, 'syntax');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'data.json'), '{ "label": "from json" }\n');
  await writeFile(join(dir, 'main.ts'), [
    "import { env } from 'build-gates/compile-time';",
    "import data from './data.json' assert { type: 'json' };",
    'function dec<T>(value: T): T { return value; }',
    "export class Gate { @dec accessor on = env('E3') ? 'E3 on' : 'E3 off'; }",
    'export const label: string = data.label;',
  ].join('\n'));
  const viteSyntaxBuild = async (configFile, outDir) => {
    process.env.BUILD_GATES_TARGET = 'E3';
    try {
      await viteBuild({
        root, configFile: join(root, configFile), logLevel: 'silent',
        build: { rollupOptions: { input: join(dir, 'main.ts') }, outDir, emptyOutDir: true, minify: false },
      });
    } finally {
      delete process.env.BUILD_GATES_TARGET;
    }
  };
  const outDir = join(root, 'out', String(outputs++));
  await viteSyntaxBuild('vite.config.js', outDir);
  const files = await readdir(join(outDir, 'assets'));
  const code = (await Promise.all(files.filter(name => name.endsWith('.js'))
    .map(name => readFile(join(outDir, 'assets', name), 'utf8')))).join('\n');
  assert.match(code, /"E3 on"/);
  assert.doesNotMatch(code, /build-gates\/compile-time|env\(/);

  // Without the plugin, the compile-time import fails resolution and nothing is written.
  const bare = join(root, 'out', String(outputs++));
  await assert.rejects(viteSyntaxBuild('vite.no-plugin.config.js', bare), resolutionError);
  await assertMissing(bare);

  // A module Build Gates cannot parse, here for `import defer`, that only
  // mentions the specifier is left to Vite and later plugins.
  const { buildGates } = await import(pathToFileURL(join(root, 'node_modules/build-gates/vite.js')).href);
  const plugin = buildGates({ target: 'E3' });
  const context = { addWatchFile() {}, warn() {}, error(error) { throw error; } };
  plugin.configResolved({ root, plugins: [plugin] });
  await plugin.buildStart.call(context, { plugins: [plugin] });
  const deferred = "// flags come from build-gates/compile-time\nimport defer * as later from './later.js';\n";
  assert.equal(await plugin.transform.call(context, deferred, join(dir, 'deferred.js')), null);
  console.log('vite build: a TypeScript accessor decorator and assert import attributes compiled, without the plugin the build failed, and the plugin left a module it cannot parse that only mentions the specifier');
}

/** A library in Vite's default formats: one build, two outputs, one manifest (#129). */
async function verifyLibraryFormats() {
  await writeFile(join(root, 'vite.lib.config.js'), [
    "import { buildGates } from 'build-gates/vite';",
    "export default { plugins: [buildGates()], build: { lib: { entry: 'src/checkout.js', name: 'Lib', fileName: 'lib' } } };",
  ].join('\n'));
  const outDir = build({ config: 'vite.lib.config.js', env: { BUILD_GATES_TARGET: 'E2' } });
  const { outputs: listed } = JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8'));
  assert.deepEqual(listed, ['lib.js', 'lib.umd.cjs']);
  await writeFile(join(root, 'vite.lib-missing.config.js'), [
    "export default { plugins: [], build: { lib: { entry: 'src/checkout.js', name: 'Lib', fileName: 'lib' } } };",
  ].join('\n'));
  const missing = build({ config: 'vite.lib-missing.config.js', env: { BUILD_GATES_TARGET: 'E2' }, fails: resolutionError });
  for (const file of ['lib.js', 'lib.umd.cjs']) await assertMissing(join(missing, file));
  console.log('vite build: the manifest of a library in two formats lists both outputs; without the plugin the library build failed');
}

/**
 * Workers that use the compile-time API, with the plugin in worker.plugins
 * too (#127): the app's manifest covers the workers' files, whichever of the
 * app and its workers use the API.
 */
async function verifyWorkers() {
  const dir = join(root, 'workers');
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<script type="module" src="/src/main.js"></script>\n');
  const spawnWorkers = ['one', 'two'].map(name =>
    `new Worker(new URL('./${name}.js', import.meta.url), { type: 'module' });\n`).join('');
  for (const name of ['one', 'two']) {
    await writeFile(join(dir, `src/${name}.js`), "import { env } from 'build-gates/compile-time';\n" +
      `self.postMessage(env('E3') ? '${name} for E3' : '${name} for another target');\n`);
  }
  const config = (name, app, worker) => writeFile(join(dir, name), [
    "import { buildGates } from 'build-gates/vite';",
    'const shared = buildGates();',
    `export default { root: import.meta.dirname, plugins: [${app}], worker: { plugins: () => [${worker}] } };`,
  ].join('\n'));
  await config('defaults.config.js', 'buildGates()', 'buildGates()');
  await config('shared.config.js', 'shared', 'shared');
  await config('mismatch.config.js', 'buildGates()', "buildGates({ target: 'E2' })");
  await config('unlisted.config.js', 'buildGates()', 'buildGates({ manifest: false })');
  await config('missing.config.js', 'buildGates()', '');
  await config('silent-app.config.js', 'buildGates({ manifest: false })', "buildGates({ target: 'E2' })");
  await config('silent-worker.config.js', 'buildGates()', "buildGates({ target: 'E2', manifest: false })");

  const env = { BUILD_GATES_TARGET: 'E3' };
  const record = async outDir => {
    const { target, stamp, outputs: listed = [] } = JSON.parse(await readFile(join(outDir, 'build-gates.json'), 'utf8'));
    return { target, stamped: stamp !== undefined, names: listed.map(name => name.replace(/^assets\/(.*)-[\w-]{8}\.js$/, '$1')) };
  };
  for (const [app, names] of [['', ['one', 'two']],
    ["import { env } from 'build-gates/compile-time';\nconsole.log(env('E3') ? 'app for E3' : 'app for another target');\n", ['index', 'one', 'two']]]) {
    await writeFile(join(dir, 'src/main.js'), app + spawnWorkers);
    for (const name of ['defaults.config.js', 'shared.config.js']) {
      const outDir = build({ config: join(dir, name), env });
      assert.deepEqual(await record(outDir), { target: 'E3', stamped: true, names }, name);
      const files = (await readdir(join(outDir, 'assets'))).filter(file => file.endsWith('.js'));
      const code = (await Promise.all(files.map(file => readFile(join(outDir, 'assets', file), 'utf8')))).join('\n');
      assert.ok(code.includes('one for E3') && code.includes('two for E3') && !code.includes('for another target'), name);
    }
  }
  assert.deepEqual((await record(build({ config: join(dir, 'unlisted.config.js'), env }))).names, ['index']);
  const mismatched = async main => {
    await writeFile(join(dir, 'src/main.js'), main);
    // Whichever of the plugins writes a manifest.
    for (const name of ['mismatch.config.js', 'silent-app.config.js', 'silent-worker.config.js']) {
      await assertMissing(join(build({ config: join(dir, name), env,
        fails: /\[BG301\][^]*the worker was compiled for "E2", but this build is for "E3"/ }), 'index.html'));
    }
  };
  await mismatched(spawnWorkers);

  // An inline worker's code is a string in the chunk that imports it, here
  // the app's own, and one inside another worker's chunk.
  const inline = "import One from './one.js?worker&inline';\nnew One();\n";
  const nestedInline = "new Worker(new URL('./outer.js', import.meta.url), { type: 'module' });\n";
  await writeFile(join(dir, 'src/outer.js'), inline);
  for (const [main, names] of [[inline, ['index']], [nestedInline, ['outer']]]) {
    await writeFile(join(dir, 'src/main.js'), main);
    for (const name of ['defaults.config.js', 'shared.config.js']) {
      assert.deepEqual(await record(build({ config: join(dir, name), env })), { target: 'E3', stamped: true, names }, name);
    }
    await assertMissing(join(build({ config: join(dir, 'missing.config.js'), env, fails: resolutionError }), 'index.html'));
  }
  await mismatched(inline);
  await mismatched(nestedInline);
  await assertMissing(join(build({ config: join(dir, 'missing.config.js'), env, fails: resolutionError }), 'index.html'));
  // A session or a failed build whose app plugin writes no manifest leaves
  // nothing behind for the next build of the same app in this process.
  const { buildGates } = await import(pathToFileURL(join(root, 'node_modules/build-gates/vite.js')).href);
  await writeFile(join(dir, 'src/main.js'), spawnWorkers);
  const outDir = join(root, 'out/worker-sessions');
  const inProcess = (manifest, options = {}) => viteBuild({
    root: dir, configFile: false, logLevel: 'silent',
    plugins: [buildGates({ target: 'E3', manifest }), ...(options.plugins ?? [])],
    worker: {
      plugins: () => [buildGates({ target: 'E3' })],
      ...(options.entryFileNames ? { rollupOptions: { output: { entryFileNames: options.entryFileNames } } } : {}),
    },
    build: { outDir, emptyOutDir: true, ...options.build },
  });
  const watcher = await inProcess(false, { build: { watch: {} } });
  await new Promise((resolve, reject) => {
    watcher.on('event', event => {
      event.result?.close();
      if (event.code === 'ERROR') reject(event.error);
      if (event.code === 'END') resolve();
    });
  });
  await watcher.close();
  await inProcess(true);
  assert.deepEqual((await record(outDir)).names, ['one', 'two'], 'a build after a closed watch session');
  // A worker compiled again without the API is no longer listed.
  const stable = { build: { emptyOutDir: false }, entryFileNames: 'assets/[name]-00000000.js' };
  const worker = await readFile(join(dir, 'src/one.js'), 'utf8');
  await rm(outDir, { recursive: true });
  await inProcess(true, stable);
  assert.deepEqual((await record(outDir)).names, ['one', 'two']);
  await writeFile(join(dir, 'src/one.js'), "self.postMessage('plain');\n");
  await inProcess(true, stable);
  await writeFile(join(dir, 'src/one.js'), worker);
  assert.deepEqual((await record(outDir)).names, ['two'], 'a worker replaced by one without the API');
  await assert.rejects(inProcess(false, { plugins: [{ name: 'fail', renderChunk() { throw new Error('planned'); } }] }), /planned/);
  await inProcess(true);
  assert.deepEqual((await record(outDir)).names, ['one', 'two'], 'a build after a failed one');
  console.log("vite build: the app's manifest lists its workers' files and the chunks with inline workers, with separate plugins and a shared one; a worker for another target failed with BG301, with and without manifests, and one without the plugin failed to resolve the import");
}

/** The plugin added twice, as a shared preset and an app config can (#77). */
async function verifyTwice() {
  await writeFile(join(root, 'vite.twice.config.js'), [
    "import { buildGates } from 'build-gates/vite';",
    "export default { plugins: [buildGates({ target: 'E2' }), buildGates({ target: 'E3' })] };",
  ].join('\n'));
  await assertMissing(build({ config: 'vite.twice.config.js', fails: /\[BG301\][^]*added 2 times to the same Vite build/ }));
  await assert.rejects(createServer({
    root, configFile: join(root, 'vite.twice.config.js'), logLevel: 'silent', server: { port: 0, ws: false },
  }), /\[BG301\][^]*added 2 times to the same Vite build/);
  console.log('vite: the plugin added twice failed vite build without output, and the dev server, with BG301');
}

try {
  await prepare();
  await verifyCli();
  await verifyBuildSourceMap();
  await verifySessionFingerprint();
  await verifyLibraryFormats();
  await verifyWorkers();
  await verifyTwice();
  await verifySyntax();
  await verifyDevServer();
  await verifyDevPackages();
  const { buildGates } = await import(pathToFileURL(join(root, 'node_modules/build-gates/vite.js')).href);
  await verifyMidBuildEdit({
    host: 'vite build', root, configFile,
    async build(entry, plugin) {
      const { output } = await viteBuild({
        root, configFile: false, plugins: [plugin, buildGates({ target: 'E3' })],
        customLogger: { ...createLogger('silent'), warn: message => plugin.warnings.push(message) },
        build: { write: false, minify: false, rollupOptions: { input: entry } },
      });
      return output;
    },
  });
  await verifyBuildWatch();
} finally {
  await removeRoot(root);
}
