// Production evidence for build-gates/esbuild (ADR 0006). Installs the packed
// package into a copy of examples/esbuild and drives its build script, the
// context().rebuild() API, and watch mode.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  allNames, assertMissing, cleanEnv, configSource, createRoot, expectedOutput, groupConfig, groupedCheckout,
  groupsModule, importingGroupConfig,
  prepareConsumer, replaceFile, resolutionError, runIn, verifyMapping, verifySource, watchSteps,
} from '../support.mjs';
import { spec } from '../hosts.mjs';

const baseEnv = cleanEnv();
const root = await createRoot('esbuild');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const sourceFile = join(root, 'src/checkout.js');
const groupsFile = join(root, 'groups.js');
let outputs = 0;
let esbuild;
let buildGates;

const outfile = name => join(root, 'out', `${name}-${outputs++}`, 'main.js');

/** Run a build script into a fresh output file and return its path. */
function build({ script = 'build.mjs', args = [], env, fails, warns } = {}) {
  const file = outfile('cli');
  const { output } = run([script, '--outfile', file, ...args], { env, fails });
  if (warns) assert.match(output, warns);
  else if (!fails) assert.doesNotMatch(output, /\[WARNING\]/);
  return file;
}

async function verifyBundle(file, target) {
  await verifySource(await readFile(file, 'utf8'), target);
  assert.equal(run([file]).stdout, expectedOutput(target));
}

async function prepare() {
  await prepareConsumer({
    root, run, example: 'esbuild',
    files: ['src', 'build-gates.config.js', 'build.mjs'],
    packages: [spec('esbuild')],
  });
  const require = createRequire(join(root, 'package.json'));
  esbuild = await import(pathToFileURL(require.resolve('esbuild')).href);
  ({ buildGates } = await import(pathToFileURL(require.resolve('build-gates/esbuild')).href));

  // Variants of build.mjs with different plugin lists or options.
  const script = await readFile(join(root, 'build.mjs'), 'utf8');
  const variant = async (name, from, to) => {
    assert.ok(script.includes(from), from);
    await writeFile(join(root, name), script.replace(from, to));
  };
  const plugins = 'plugins: [buildGates({ target: values.target })],';
  await variant('no-plugin.mjs', plugins, 'plugins: [],');
  await variant('skipped.mjs', plugins, 'plugins: [buildGates({ target: values.target, exclude: /src/ })],');
  // A plugin before Build Gates loads every source file itself.
  await variant('preempted.mjs', plugins, `plugins: [{
    name: 'loads-first',
    setup(build) {
      build.onLoad({ filter: /\\.js$/ }, async ({ path }) =>
        ({ contents: await (await import('node:fs/promises')).readFile(path, 'utf8'), loader: 'js' }));
    },
  }, buildGates({ target: values.target })],`);
  await variant('unbundled.mjs', 'bundle: true,', 'bundle: false,');
  await variant('readable.mjs', 'minify: true,', 'minify: false,');
}

async function verifyCli() {
  for (const target of ['E2', 'E3']) {
    await verifyBundle(build({ args: ['--target', target] }), target);
  }
  console.log('esbuild script: E2 and E3 builds passed');

  await verifyBundle(build({ env: { BUILD_GATES_TARGET: 'E2' } }), 'E2');
  await verifyBundle(build({
    args: ['--target', 'E3'], env: { BUILD_GATES_TARGET: 'E2' },
    warns: /\[WARNING\] \[BG007\] Build Gates: the target "E3" from the adapter target option overrides "E2" from the BUILD_GATES_TARGET environment variable\.[^]*Remove one of them/,
  }), 'E3');
  await verifyBundle(build({ args: ['--target', 'E3'], env: { BUILD_GATES_TARGET: 'E3' } }), 'E3');
  console.log('esbuild script: BUILD_GATES_TARGET selects a target; the plugin option outranks it, with a BG007 warning when they differ');

  // A BUILD_GATES_CLI_TARGET left in the environment outranks the option (ADR 0008), with a warning (#63).
  await verifyBundle(build({
    args: ['--target', 'E3'], env: { BUILD_GATES_CLI_TARGET: 'E2' },
    warns: /\[BG007\][^\n]*"E2" from the BUILD_GATES_CLI_TARGET environment variable overrides "E3" from the adapter target option[^]*env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/,
  }), 'E2');

  // Nested in build-gates test, a build pinned to E3 gets each outer target,
  // and warns when it differs. Removing the variables test sets, as the
  // warning says, builds E3 every time.
  const cli = join(root, 'node_modules/build-gates/cli.js');
  const pinned = outfile('nested');
  let { output } = run([cli, 'test', '--all-targets', '--', process.execPath, 'build.mjs', '--target', 'E3', '--outfile', pinned]);
  assert.equal(output.match(/\[BG007\]/g)?.length, allNames.length - 1, output);
  assert.match(output, /"E0" from the BUILD_GATES_CLI_TARGET environment variable overrides "E3"/);
  await verifyBundle(pinned, allNames.at(-1));
  ({ output } = run([cli, 'test', '--all-targets', '--', 'env', '-u', 'BUILD_GATES_CLI_TARGET', '-u', 'BUILD_GATES_TARGET',
    process.execPath, 'build.mjs', '--target', 'E3', '--outfile', pinned]));
  assert.doesNotMatch(output, /\[BG007\]/);
  assert.match(output, /Passed for every target\./);
  await verifyBundle(pinned, 'E3');
  console.log('esbuild script: BUILD_GATES_CLI_TARGET outranks the option with BG007; nested in build-gates test it warns, and env -u builds the pinned target');

  await assertMissing(build({ fails: /\[BG001\]/ }));
  await assertMissing(build({ args: ['--target', 'E9'], fails: /\[BG002\]/ }));
  await assertMissing(build({ args: ['--target', 'e3'], fails: /\[BG002\]/ }));
  console.log('esbuild script: missing and unknown targets failed without output');

  await assertMissing(build({ script: 'no-plugin.mjs', args: ['--target', 'E3'], fails: resolutionError }));
  console.log('esbuild script: the build without the plugin failed without output');

  for (const script of ['skipped.mjs', 'preempted.mjs', 'unbundled.mjs']) {
    await assertMissing(build({ script, args: ['--target', 'E3'], fails: /\[BG301\]/ }));
  }
  console.log('esbuild script: excluded files, files loaded by an earlier plugin, and bundle: false failed with BG301');

  // A compiler diagnostic points at the source line.
  await writeFile(configFile, configSource(['E3']));
  try {
    const source = await readFile(sourceFile, 'utf8');
    const line = source.split('\n').findIndex(text => text.includes("env('E2')")) + 1;
    assert.ok(line > 0);
    const file = outfile('cli');
    const { output } = run(['build.mjs', '--outfile', file, '--target', 'E3'], { fails: /\[BG102\]/ });
    assert.match(output, new RegExp(`src/checkout\\.js:${line}:\\d+`));
    await assertMissing(file);
  } finally {
    await writeFile(configFile, configSource(allNames));
  }
  console.log('esbuild script: BG102 was reported at its source line without output');
}

async function verifySourceMap() {
  const file = build({ script: 'readable.mjs', args: ['--target', 'E3'] });
  await verifyMapping({
    code: await readFile(file, 'utf8'),
    map: JSON.parse(await readFile(`${file}.map`, 'utf8')),
    original: sourceFile,
    pairs: [[/['"]new checkout['"]/, /'new checkout'/]],
  });
  console.log('esbuild source map: the selected branch maps to its original line and column');
}

function options(file, pluginOptions, extra = {}) {
  return {
    absWorkingDir: root, entryPoints: ['src/index.js'], outfile: file, bundle: true,
    platform: 'node', format: 'esm', minify: true, logLevel: 'silent',
    plugins: [buildGates(pluginOptions), ...(extra.plugins ?? [])],
    ...extra.options,
  };
}

const messages = error => (error.errors ?? []).map(item => item.text).join('\n');

async function verifyRebuild() {
  const file = outfile('context');
  const context = await esbuild.context(options(file, { target: 'E3' }));
  const rebuild = async ({ fails } = {}) => {
    await rm(file, { force: true });
    if (fails) {
      await assert.rejects(context.rebuild(), error => fails.test(messages(error)));
      await assertMissing(file);
    } else {
      await context.rebuild();
    }
  };
  const source = await readFile(sourceFile, 'utf8');
  try {
    await rebuild();
    await verifyBundle(file, 'E3');
    await writeFile(configFile, configSource(['E3']));
    await rebuild({ fails: /\[BG102\]/ });
    await writeFile(configFile, configSource(['E3', 'E3']));
    await rebuild({ fails: /\[BG003\]/ });
    await rm(configFile);
    await rebuild({ fails: /\[BG004\]/ });
    await writeFile(configFile, configSource(allNames));
    await rebuild();
    await verifyBundle(file, 'E3');
    // A group membership change with the same target rebuilds with the new
    // result, though the source did not change (ADR 0013).
    await writeFile(sourceFile, groupedCheckout(source));
    await writeFile(configFile, groupConfig(['E3']));
    await rebuild();
    assert.equal(run([file]).stdout, 'E3: new checkout');
    await writeFile(configFile, groupConfig(['E2']));
    await rebuild();
    assert.equal(run([file]).stdout, 'E3: classic checkout', 'a rebuild ignored a group change');
    // Issue #67: an edit to a file the config imports rebuilds too.
    await writeFile(groupsFile, groupsModule(['E2']));
    await writeFile(configFile, importingGroupConfig());
    await rebuild();
    assert.equal(run([file]).stdout, 'E3: classic checkout');
    await writeFile(groupsFile, groupsModule(['E3']));
    await rebuild();
    assert.equal(run([file]).stdout, 'E3: new checkout', 'a rebuild ignored an edit to a file the config imports');
    await writeFile(configFile, configSource(allNames));
    await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
    await rebuild();
    assert.equal(run([file]).stdout, 'E3: newer checkout');
  } finally {
    await context.dispose();
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }

  // The target comes from the environment and changes between rebuilds.
  const switched = await esbuild.context(options(outfile('context'), {}));
  try {
    process.env.BUILD_GATES_TARGET = 'E3';
    await switched.rebuild();
    process.env.BUILD_GATES_TARGET = 'E2';
    await assert.rejects(switched.rebuild(), error => /\[BG301\]/.test(messages(error)));
  } finally {
    delete process.env.BUILD_GATES_TARGET;
    await switched.dispose();
  }

  // No module uses Build Gates and no target is set: the build still fails.
  await writeFile(join(root, 'src/plain.js'), "console.log('plain');\n");
  const plain = outfile('plain');
  await assert.rejects(esbuild.build({ ...options(plain, {}), entryPoints: ['src/plain.js'] }),
    error => /\[BG001\]/.test(messages(error)));
  await assertMissing(plain);
  console.log('esbuild rebuild: config edits (BG102, BG003), deletion (BG004), and a target change (BG301) failed without output; fixing recovered; a group membership change rebuilt, also from a file the config imports; BG001 without Build Gates modules');
}

/** Run a watch session, calling one step per completed build. */
async function watchSession(pluginOptions, file, steps, { entry = 'src/index.js' } = {}) {
  const runner = watchSteps(steps);
  const timeout = setTimeout(() => runner.fail(new Error(`esbuild watch timed out at step ${runner.step}`)), 60_000);
  let context;
  try {
    const observer = {
      name: 'observer',
      setup(build) {
        build.onEnd(result => {
          const errors = result.errors.map(item => item.text).join('\n');
          runner.next(errors || undefined);
        });
      },
    };
    esbuild.context(options(file, pluginOptions, { plugins: [observer], options: { entryPoints: [entry] } }))
      .then(created => { context = created; return created.watch(); })
      .catch(runner.fail);
    await runner.done;
  } finally {
    clearTimeout(timeout);
    await runner.idle();
    await context?.dispose();
  }
}

async function verifyWatch() {
  const file = outfile('watch');
  const source = await readFile(sourceFile, 'utf8');
  try {
    await watchSession({ target: 'E3' }, file, [
      async errors => {
        assert.equal(errors, undefined);
        await verifyBundle(file, 'E3');
        await rm(file);
        await replaceFile(configFile, configSource(['E3']));
      },
      async errors => {
        assert.match(errors ?? '', /\[BG102\]/);
        await assertMissing(file);
        await replaceFile(configFile, configSource(['E3', 'E3']));
      },
      async errors => {
        assert.match(errors ?? '', /\[BG003\]/);
        await replaceFile(configFile, configSource(allNames));
      },
      async errors => {
        assert.equal(errors, undefined);
        await verifyBundle(file, 'E3');
        await rm(file);
        await rm(configFile);
      },
      async errors => {
        assert.match(errors ?? '', /\[BG004\]/);
        await assertMissing(file);
        await replaceFile(configFile, configSource(allNames));
      },
      // Issue #67: an edit to a file the config imports rebuilds. One change
      // per step, so each starts one rebuild; groups.js is not watched yet.
      async errors => {
        assert.equal(errors, undefined);
        await verifyBundle(file, 'E3');
        await replaceFile(groupsFile, groupsModule(['E3']));
        await replaceFile(configFile, importingGroupConfig());
      },
      async errors => {
        assert.equal(errors, undefined);
        await replaceFile(sourceFile, groupedCheckout(source));
      },
      async errors => {
        assert.equal(errors, undefined);
        assert.equal(run([file]).stdout, 'E3: new checkout');
        await replaceFile(groupsFile, groupsModule(['E2']));
      },
      async errors => {
        assert.equal(errors, undefined);
        assert.equal(run([file]).stdout, 'E3: classic checkout', 'the watch rebuild ignored an edit to a file the config imports');
        await replaceFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
      },
      async errors => {
        assert.equal(errors, undefined);
        assert.equal(run([file]).stdout, 'E3: newer checkout');
      },
    ]);
  } finally {
    await replaceFile(sourceFile, source);
    await replaceFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }

  // A plain entry still watches the config: editing it fails the rebuild.
  const plain = outfile('watch-plain');
  await writeFile(join(root, 'src/plain.js'), "console.log('plain');\n");
  try {
    await watchSession({ target: 'E3' }, plain, [
      async errors => {
        assert.equal(errors, undefined);
        await replaceFile(configFile, configSource(['E3', 'E3']));
      },
      async errors => assert.match(errors ?? '', /\[BG003\]/),
    ], { entry: 'src/plain.js' });
  } finally {
    await replaceFile(configFile, configSource(allNames));
  }
  // Without a target the first watch build fails. esbuild has nothing to
  // watch yet, so recovery needs a restart (documented, not exercised).
  const unset = outfile('watch-unset');
  await watchSession({}, unset, [
    async errors => {
      assert.match(errors ?? '', /\[BG001\]/);
      await assertMissing(unset);
    },
  ]);
  console.log('esbuild watch: config edits (BG102, BG003) and deletion (BG004) failed rebuilds without output; fixing recovered; an edit to a file the config imports rebuilt; a plain entry watches the config; a first build without a target failed with BG001');
}

/**
 * Syntax esbuild builds that Build Gates parsed only on request (#70): TC39
 * decorators and import attributes in their older assert form, in modules
 * that use env(), and a module that only mentions the specifier in a comment.
 */
async function verifySyntax() {
  const dir = join(root, 'syntax');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'data.json'), '{ "label": "from json" }\n');
  await writeFile(join(dir, 'panel.js'), [
    '// Feature flags come from build-gates/compile-time in other modules.',
    'function dec(value) { return value; }',
    '@dec class Panel {}',
    'export const panel = new Panel();',
  ].join('\n'));
  await writeFile(join(dir, 'main.js'), [
    "import { env } from 'build-gates/compile-time';",
    "import data from './data.json' assert { type: 'json' };",
    "import { panel } from './panel.js';",
    'function dec(value) { return value; }',
    "@dec class Gate { on = env('E3') ? 'E3 on' : 'E3 off'; }",
    'console.log(new Gate().on, data.label, typeof panel);',
  ].join('\n'));
  for (const target of ['E2', 'E3']) {
    const outfile = join(root, 'out', `syntax-${outputs++}.mjs`);
    await esbuild.build({
      absWorkingDir: root, entryPoints: [join(dir, 'main.js')], outfile, bundle: true, platform: 'node', format: 'esm',
      // Node does not run decorators yet, so esbuild lowers them.
      target: 'es2022', logLevel: 'silent', plugins: [buildGates({ target })],
    });
    assert.equal(run([outfile]).stdout, `${target === 'E3' ? 'E3 on' : 'E3 off'} from json object`);
  }
  // A module Build Gates cannot parse, here for `import defer`, that only
  // mentions the specifier is esbuild's to load.
  await writeFile(join(dir, 'deferred.js'), [
    '// Feature flags come from build-gates/compile-time in other modules.',
    "import defer * as later from './later.js';",
    'export const read = () => later.value;',
  ].join('\n'));
  // esbuild parses it from 0.25.7: before that, the same build without the
  // plugin fails too.
  const deferOptions = {
    absWorkingDir: root, entryPoints: [join(dir, 'deferred.js')], bundle: true, write: false, format: 'esm',
    external: ['./later.js'], logLevel: 'silent',
  };
  const parsesDefer = await esbuild.build(deferOptions).then(() => true, () => false);
  assert.equal(parsesDefer, !/^0\.25\.[0-6]$/.test(esbuild.version), `import defer in esbuild ${esbuild.version}`);
  if (parsesDefer) {
    const deferred = await esbuild.build({ ...deferOptions, plugins: [buildGates({ target: 'E3' })] });
    assert.match(deferred.outputFiles[0].text, /import defer \* as later from "\.\/later\.js"/);
  }

  // A specifier written with an escape is compiled too (#65).
  await writeFile(join(dir, 'escaped.js'),
    "import { env } from 'build\\x2dgates/compile\\u{2d}time';\nconsole.log(env('E3') ? 'E3 on' : 'E3 off');\n");
  const escaped = join(root, 'out', `syntax-${outputs++}.mjs`);
  await esbuild.build({
    absWorkingDir: root, entryPoints: [join(dir, 'escaped.js')], outfile: escaped, bundle: true, platform: 'node',
    format: 'esm', logLevel: 'silent', plugins: [buildGates({ target: 'E3' })],
  });
  assert.equal(run([escaped]).stdout, 'E3 on');

  // Without the plugin, the compile-time import fails resolution and nothing
  // is written, also for the escaped spelling.
  for (const entry of ['main.js', 'escaped.js']) {
    const bare = join(root, 'out', `syntax-${outputs++}.mjs`);
    await assert.rejects(esbuild.build({
      absWorkingDir: root, entryPoints: [join(dir, entry)], outfile: bare, bundle: true, platform: 'node',
      format: 'esm', target: 'es2022', logLevel: 'silent',
    }), resolutionError, entry);
    await assertMissing(bare);
  }
  console.log('esbuild: TC39 decorators and assert import attributes compiled, a decorated module that only mentions the specifier in a comment built, a module Build Gates cannot parse that only mentions it was left to esbuild, a specifier written with escapes compiled, and without the plugin the build failed');
}

/** BG102 for a name with a look-alike character shows it escaped (#80), as the issue's repro builds it. */
async function verifyLookAlike() {
  const file = join(root, 'src/look-alike.js');
  // The second letter is U+0430 CYRILLIC SMALL LETTER A, not "a".
  await writeFile(file, "import { env } from 'build-gates/compile-time';\nconsole.log(env('E\u0430'));\n");
  try {
    const error = await esbuild.build({
      absWorkingDir: root, entryPoints: [file], bundle: true, platform: 'node', write: false, logLevel: 'silent',
      plugins: [buildGates({ target: 'E2' })],
    }).then(() => undefined, caught => caught);
    assert.match(error?.errors?.[0]?.text ?? '', /\[BG102\] Build Gates: "E\u0430" \("E\\u0430"\) is not a configured environment\. Configured: "E0", /);
  } finally {
    await rm(file);
  }
  console.log('esbuild: BG102 for a name with a Cyrillic look-alike letter shows it escaped');
}

const cwd = process.cwd();
/** The manifest option with write: false, and without an output path. */
async function verifyManifest() {
  const options = {
    absWorkingDir: root, entryPoints: ['src/index.js'], bundle: true, platform: 'node', format: 'esm',
    logLevel: 'silent', write: false,
  };
  const outdir = join(root, 'out', `manifest-${outputs++}`);
  const result = await esbuild.build({ ...options, outdir, plugins: [buildGates({ target: 'E2', manifest: true })] });
  const file = result.outputFiles.find(({ path }) => path === join(outdir, 'build-gates.json'));
  assert.ok(file, 'outputFiles has no manifest');
  assert.equal(JSON.parse(file.text).target, 'E2');
  assert.equal(new TextDecoder().decode(file.contents), file.text);
  await assertMissing(join(outdir, 'build-gates.json'));
  // The plugin reads the outputs from a metafile, which the result keeps only if asked for.
  assert.equal(result.metafile, undefined);
  const withMetafile = await esbuild.build({ ...options, outdir, metafile: true,
    plugins: [buildGates({ target: 'E2', manifest: true })] });
  assert.ok(withMetafile.metafile.outputs);
  await assert.rejects(esbuild.build({ ...options, outdir, write: true,
    plugins: [buildGates({ target: 'E2', manifest: 'index.js' })] }), /\[BG301\][^]*already an output/);
  assert.ok(!(await readFile(join(outdir, 'index.js'), 'utf8')).includes('"tool"'), 'the manifest replaced the bundle');
  // A source map is an output too, though the manifest does not list it.
  await assert.rejects(esbuild.build({ ...options, outdir, write: true, sourcemap: true,
    plugins: [buildGates({ target: 'E2', manifest: 'index.js.map' })] }), /\[BG301\][^]*already an output/);
  assert.ok(!(await readFile(join(outdir, 'index.js.map'), 'utf8')).includes('"tool"'), 'the manifest replaced the source map');

  await assert.rejects(esbuild.build({ ...options, plugins: [buildGates({ target: 'E2', manifest: true })] }),
    /\[BG301\][^]*needs an outdir or outfile/);
  // An override is recorded in the manifest (#63), and reported as a warning.
  process.env.BUILD_GATES_CLI_TARGET = 'E3';
  try {
    const overridden = await esbuild.build({ ...options, outdir, plugins: [buildGates({ target: 'E2', manifest: true })] });
    const text = overridden.outputFiles.find(({ path }) => path === join(outdir, 'build-gates.json')).text;
    const { target, targetSource, overridden: sources } = JSON.parse(text);
    assert.deepEqual({ target, targetSource, sources }, { target: 'E3', targetSource: 'cli', sources: [{ source: 'option', target: 'E2' }] });
    assert.match(overridden.warnings[0]?.text ?? '', /^\[BG007\] /);
    assert.match(overridden.warnings[0].notes[0]?.text ?? '', /env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/);
  } finally {
    delete process.env.BUILD_GATES_CLI_TARGET;
  }
  console.log('esbuild: the manifest is in outputFiles with write: false; without an output path the build fails; an override is recorded');

  // A caller that runs one build per format at the same time and writes the
  // files itself, as tsup does (#165): each manifest it writes to the one path
  // can land on another, and the last can be any of them.
  const shared = join(root, 'out', `formats-${outputs++}`);
  const script = join(root, 'formats.mjs');
  await writeFile(script, `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import * as esbuild from 'esbuild';
    import { buildGates } from 'build-gates/esbuild';
    const results = await Promise.all(['esm', 'cjs', 'iife'].map(format => esbuild.build({
      entryPoints: { ['index-' + format]: 'src/index.js' }, bundle: true, platform: 'node', format, write: false,
      outdir: ${JSON.stringify(shared)}, legalComments: 'none', plugins: [buildGates({ target: 'E2' })],
    })));
    mkdirSync(${JSON.stringify(shared)}, { recursive: true });
    const files = results.flatMap(result => result.outputFiles);
    for (const file of files) if (!file.path.endsWith('.json')) writeFileSync(file.path, file.contents);
    const [first, ...rest] = files.filter(file => file.path.endsWith('.json')).map(file => file.text);
    console.log([first, ...rest].map(text => JSON.parse(text).outputs.length).join());
    // A shorter manifest on a longer one.
    const short = JSON.stringify({ ...JSON.parse(first), outputs: ['index-esm.js'] }, null, 2);
    writeFileSync(${JSON.stringify(join(shared, 'build-gates.json'))}, short + first.slice(short.length));
  `);
  assert.equal(run([script]).stdout, '3,3,3');
  assert.deepEqual(JSON.parse(await readFile(join(shared, 'build-gates.json'), 'utf8')).outputs,
    ['index-cjs.js', 'index-esm.js', 'index-iife.js']);
  console.log('esbuild: three parallel write: false builds each listed every output, and a manifest their caller garbled was repaired at exit');

  // The plugin added twice: the first one's target was used, and the
  // manifest named the second (#77).
  const twice = join(root, 'out', `twice-${outputs++}`);
  await assert.rejects(esbuild.build({ ...options, outdir: twice, write: true,
    plugins: [buildGates({ target: 'E2', manifest: true }), buildGates({ target: 'E3', manifest: true })] }),
  /\[BG301\][^]*added 2 times to the same esbuild build/);
  await assertMissing(twice);
  console.log('esbuild: the plugin added twice failed with BG301 without output');
}

try {
  await prepare();
  await verifyCli();
  await verifyManifest();
  await verifySyntax();
  await verifyLookAlike();
  await verifySourceMap();
  process.chdir(root);
  await verifyRebuild();
  await verifyWatch();
} finally {
  process.chdir(cwd);
  await rm(root, { recursive: true, force: true });
}
