// Production evidence for Vitest with build-gates/vite. Installs the packed
// package and Vitest into a copy of examples/vite and drives the vitest CLI,
// in run mode and in watch mode.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  allNames, cleanEnv, configSource, createRoot, groupConfig, groupedCheckout, groupsModule, importingGroupConfig,
  prepareConsumer, resolutionError, runIn, installTeamLibrary,
} from '../support.mjs';
import { spec } from '../hosts.mjs';

// Plain output to match against: Vitest colors it in CI even without a TTY.
const baseEnv = { ...cleanEnv(), NO_COLOR: '1' };
delete baseEnv.FORCE_COLOR;
const root = await createRoot('vitest');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const groupsFile = join(root, 'groups.js');
const sourceFile = join(root, 'src/checkout.js');
const passed = /Tests\s+1 passed/;
let vitest;

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
    packages: [spec('vite'), spec('vitest')],
  });
  vitest = join(root, 'node_modules/vitest/vitest.mjs');
  const variant = (name, plugins) => writeFile(join(root, name), [
    "import { buildGates } from 'build-gates/vite';",
    "import config from './vite.config.js';",
    `export default { ...config, plugins: ${plugins} };`,
  ].join('\n'));
  await variant('vite.no-plugin.config.js', '[]');
  await variant('vite.skipped.config.js', '[buildGates({ exclude: /src/ })]');
  // A shared preset's plugin and the app's own, with another target (#77).
  await variant('vite.twice.config.js', "[buildGates({ target: 'E2' }), buildGates({ target: 'E3' })]");
  // A Vite config inside src for the watch check, so that nothing but the
  // plugin watches the Build Gates config in the directory above.
  await writeFile(join(root, 'src/vite.watch.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates()] };\n");
  // A test whose module throws on the same line as a replaced call.
  await mkdir(join(root, 'boom'));
  await writeFile(join(root, 'boom/boom.js'),
    "import { env } from 'build-gates/compile-time';\n\nif (env('E3')) throw new Error('boom');\n");
  await writeFile(join(root, 'boom/boom.test.js'),
    "import { test } from 'vitest';\n\ntest('imports the module', async () => { await import('./boom.js'); });\n");
}

function vitestRun({ target, config = 'vite.config.js', dir = 'src', fails } = {}) {
  return run([vitest, 'run', dir, '--config', config],
    { env: target === undefined ? {} : { BUILD_GATES_TARGET: target }, fails }).output;
}

async function verifyRuns() {
  for (const target of ['E2', 'E3']) assert.match(vitestRun({ target }), passed);
  console.log('vitest run: E2 and E3 test runs passed against code compiled for each target');

  vitestRun({ fails: /\[BG001\]/ });
  vitestRun({ target: 'E9', fails: /\[BG002\]/ });
  vitestRun({ target: 'e3', fails: /\[BG002\]/ });
  console.log('vitest run: missing and unknown targets failed the run');

  vitestRun({ target: 'E3', config: 'vite.no-plugin.config.js', fails: resolutionError });
  vitestRun({ target: 'E3', config: 'vite.skipped.config.js', fails: /\[BG301\]/ });
  console.log('vitest run: without the plugin, or with the sources excluded, the run failed');
  vitestRun({ config: 'vite.twice.config.js', fails: /\[BG301\][^]*added 2 times to the same Vite build/ });
  console.log('vitest run: the plugin added twice failed with BG301');

  await writeFile(configFile, configSource(['E3']));
  try {
    const source = await readFile(sourceFile, 'utf8');
    const line = source.split('\n').findIndex(text => text.includes("env('E2')")) + 1;
    const output = vitestRun({ target: 'E3', fails: /\[BG102\]/ });
    assert.match(output, new RegExp(`src/checkout\\.js:${line}:\\d+`));
  } finally {
    await writeFile(configFile, configSource(allNames));
  }
  console.log('vitest run: BG102 failed the run at its source line');

  // `throw` and `new` start at columns 16 and 22 in the source, and 5 columns
  // earlier in the compiled code, so only Build Gates' map gives these.
  const output = vitestRun({ target: 'E3', dir: 'boom', fails: /boom/ });
  assert.match(output, /boom\/boom\.js:3:(?:16|22)\b/);
  console.log('vitest run: an error thrown on a line with a replaced call reports its original column');
}

/**
 * A group's membership changes a module's result with the same target
 * (ADR 0013), so Vitest's fsModuleCache, which outlives the process, must
 * not return the earlier result. The test expects the new checkout for E3,
 * so it fails once the group no longer includes E3.
 */
/** Issue #155: Vitest leaves node_modules to Node, except the packages the plugin compiles. */
async function verifyPackages() {
  await installTeamLibrary(root);
  await mkdir(join(root, 'packages'));
  await writeFile(join(root, 'packages/ui.test.js'), "import { ui } from '@acme/ui';\nimport { expect, test } from 'vitest';\n\n" +
    "test('the library is compiled', () => {\n" +
    "  expect(ui()).toBe(process.env.BUILD_GATES_TARGET === 'E3' ? 'ui for E3' : 'ui for another target');\n});\n");
  await writeFile(join(root, 'vite.packages.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates({ packages: ['@acme/ui'] })] };\n");
  for (const target of ['E2', 'E3']) assert.match(vitestRun({ target, config: 'vite.packages.config.js', dir: 'packages' }), passed);
  vitestRun({ target: 'E3', dir: 'packages', fails: resolutionError });
  vitestRun({ target: 'E3', config: 'vite.no-plugin.config.js', dir: 'packages', fails: resolutionError });
  console.log('vitest run: an installed library named in packages was compiled for each target; without the option or the plugin, the run failed');
}

async function verifyGroups() {
  const source = await readFile(sourceFile, 'utf8');
  await writeFile(sourceFile, groupedCheckout(source));
  try {
    await writeFile(configFile, groupConfig(['E3']));
    for (let run = 0; run < 2; run += 1) assert.match(vitestRun({ target: 'E3' }), passed);
    await writeFile(configFile, groupConfig(['E2']));
    assert.match(vitestRun({ target: 'E3', fails: /Tests\s+1 failed/ }),
      /expected 'classic checkout' to be 'new checkout'/, 'a cached module ignored a group change');
  } finally {
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
  }
  console.log('vitest run: a group membership change with the same target recompiled cached modules');
}

/**
 * Run `vitest` in watch mode and wait for output after each step. Vitest runs
 * in `src`, so the config is in the directory above, as at a monorepo's top
 * level: the plugin must watch it.
 */
async function verifyWatch() {
  const source = await readFile(sourceFile, 'utf8');
  // Fill the fsModuleCache for this root first, so the watch run starts from
  // cached modules that Build Gates never transforms in this process.
  assert.match(runIn(join(root, 'src'), baseEnv)([vitest, 'run', '--config', 'vite.watch.config.js'],
    { env: { BUILD_GATES_TARGET: 'E3' } }).output, passed);
  const child = spawn(process.execPath, [vitest, '--watch', '--config', 'vite.watch.config.js'], {
    cwd: join(root, 'src'), env: { ...baseEnv, BUILD_GATES_TARGET: 'E3', CI: '' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  // Wait for a pattern in the output written since `from`.
  const next = async (pattern, label) => {
    const from = output.length;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (pattern.test(output.slice(from))) return;
      if (child.exitCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(`${label}: ${output.slice(from).slice(-600)}`);
  };
  try {
    const first = Date.now() + 30_000;
    while (!passed.test(output) && Date.now() < first) await new Promise(resolve => setTimeout(resolve, 100));
    assert.match(output, passed, 'initial watch run');

    let step = next(/\[BG102\]/, 'config without E0 to E2');
    await writeFile(configFile, configSource(['E3']));
    await step;
    step = next(passed, 'restored config');
    await writeFile(configFile, configSource(allNames));
    await step;
    step = next(/\[BG004\]/, 'deleted config');
    await rm(configFile);
    await step;
    step = next(/\[BG102\]/, 'config recreated without E0 to E2');
    await writeFile(configFile, configSource(['E3']));
    await step;
    step = next(passed, 'restored config after recreation');
    await writeFile(configFile, configSource(allNames));
    await step;
    // A group membership change reruns the tests with the new result.
    step = next(passed, 'config with a group');
    await writeFile(configFile, groupConfig(['E3']));
    await step;
    step = next(passed, 'source using the group');
    await writeFile(sourceFile, groupedCheckout(source));
    await step;
    step = next(/expected 'classic checkout' to be 'new checkout'/, 'group without E3');
    await writeFile(configFile, groupConfig(['E2']));
    await step;
    // Two saves within Vite's 50 ms watcher throttle: only the second, whose
    // event the watcher drops, makes the test pass again.
    step = next(passed, 'second of two quick saves');
    await writeFile(configFile, groupConfig(['E1']));
    await writeFile(configFile, groupConfig(['E3']));
    await step;
    // Issue #67: an edit to a file the config imports reruns the tests too.
    // groups.js is not watched until the config imports it.
    step = next(passed, 'config importing groups.js');
    await writeFile(groupsFile, groupsModule(['E3']));
    await writeFile(configFile, importingGroupConfig());
    await step;
    step = next(/expected 'classic checkout' to be 'new checkout'/, 'groups.js without E3');
    await writeFile(groupsFile, groupsModule(['E2']));
    await step;
    step = next(passed, 'groups.js with E3 again');
    await writeFile(groupsFile, groupsModule(['E3']));
    await step;
    step = next(passed, 'source restored');
    await writeFile(sourceFile, source);
    await step;
    step = next(/Tests\s+1 failed|AssertionError/, 'source edit');
    await writeFile(sourceFile, source.replace("'new checkout'", "'newer checkout'"));
    await step;
  } finally {
    child.kill();
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
    await rm(groupsFile, { force: true });
  }
  console.log('vitest watch: with the config outside the root, an edit (BG102), deletion (BG004), and recreation (BG102) reran the tests; restoring it passed; a group membership change, an edit to a file the config imports, the second of two quick saves, and a source edit reran');
}

/**
 * Without defineCacheKeyGenerator the fsModuleCache would reuse modules
 * compiled for another target, and without watcher.onFileChange a config edit
 * would not rerun the tests. The plugin must fail rather than run without
 * either.
 */
async function verifyRequiredApis() {
  const { buildGates } = await import(pathToFileURL(join(root, 'node_modules/build-gates/vite.js')).href);
  const apis = { defineCacheKeyGenerator() {}, vitest: { watcher: { onFileChange() {} } } };
  for (const context of [{ ...apis, defineCacheKeyGenerator: undefined }, { ...apis, vitest: { watcher: {} } }]) {
    assert.throws(() => buildGates({ target: 'E3' }).configureVitest(context), /\[BG301\].*defineCacheKeyGenerator/);
  }
  console.log('vitest plugin: without defineCacheKeyGenerator or watcher.onFileChange it failed with BG301');
}

try {
  await prepare();
  await verifyRequiredApis();
  await verifyRuns();
  await verifyPackages();
  await verifyGroups();
  await verifyWatch();
} finally {
  if (!process.env.KEEP_ROOT) await rm(root, { recursive: true, force: true });
  else console.log(`kept ${root}`);
}
