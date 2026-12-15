// The task-runner cache guidance in docs/guide/setup.md, under Turborepo
// (issue #40), as nx/check.mjs does for Nx. Copies of the Webpack example in
// an npm workspace:
// - `web` declares the target and the config as task inputs and writes each
//   target to its own output directory, as the guide says. A build for
//   another target must rerun, and the same inputs restore from the cache.
// - `undeclared` leaves the target out. Turborepo's strict env mode then
//   keeps it from the task, which fails with BG001.
// - `naive` passes the target through without hashing it, so an E3 run
//   restores the E2 build: the cache is in use, and the guide is needed.
// - `shared` declares the inputs but writes every target to one directory. A
//   restore does not remove the other target's files, which is why the guide
//   asks for a directory per target.
// - `bare` is the guide's task with the plugin removed. Its build fails, and
//   Turborepo does not cache the failure.
// - `inherit` has no config of its own and uses the workspace root's,
//   declared with $TURBO_ROOT$ as the guide says for that case. `perapp`
//   declares the per-app path instead, which names no file, so a root config
//   edit restores a stale build (issue #62).
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { spec, toolSpec } from '../hosts.mjs';
import {
  assertMissing, cleanEnv, configSource, createRoot, expectedOutput, prepareConsumer, repo, resolutionError, runIn,
} from '../support.mjs';

const root = await createRoot('turborepo');
const run = runIn(root, {
  ...cleanEnv(), TURBO_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', TURBO_NO_UPDATE_NOTIFIER: '1', TURBO_UI: 'false',
});
const turbo = join(root, 'node_modules/turbo/bin/turbo');
const runs = join(root, 'runs.log');

// The guide's task, and the variations that leave part of it out.
const guided = { env: ['BUILD_GATES_TARGET'], inputs: ['$TURBO_DEFAULT$', 'build-gates.config.js'], outputs: ['dist/**'] };
const projects = {
  web: { task: guided, out: 'dist/$BUILD_GATES_TARGET' },
  undeclared: { task: { outputs: ['dist/**'] }, out: 'dist' },
  naive: { task: { passThroughEnv: ['BUILD_GATES_TARGET'], outputs: ['dist/**'] }, out: 'dist' },
  shared: { task: guided, out: 'dist', file: '$BUILD_GATES_TARGET.cjs' },
  bare: { task: guided, out: 'dist/$BUILD_GATES_TARGET', plugin: false },
  inherit: {
    task: { ...guided, inputs: ['$TURBO_DEFAULT$', '$TURBO_ROOT$/build-gates.config.js'] },
    out: 'dist/$BUILD_GATES_TARGET', ownConfig: false,
  },
  perapp: { task: guided, out: 'dist/$BUILD_GATES_TARGET', ownConfig: false },
};

async function prepare() {
  await prepareConsumer({
    root, run, example: 'webpack', files: [],
    packages: [spec('webpack'), spec('webpack-cli'), toolSpec('turbo')],
  });
  // Turborepo finds the packages through the workspace, and the package
  // manager through packageManager.
  const npmVersion = run([process.env.npm_execpath, '--version']).stdout;
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  await writeFile(join(root, 'package.json'), JSON.stringify({
    ...pkg, packageManager: `npm@${npmVersion}`, workspaces: ['apps/*'],
  }));
  // Outside a git repository, Turborepo still reads .gitignore. Without it,
  // the outputs of one build are inputs of the next, and nothing is restored.
  await writeFile(join(root, '.gitignore'), ['node_modules', 'dist', '.turbo', 'runs.log', ''].join('\n'));
  await writeFile(join(root, 'build-gates.config.js'), configSource(['E0', 'E1', 'E2', 'E3']));
  await writeFile(join(root, 'turbo.json'), JSON.stringify({
    tasks: Object.fromEntries(Object.entries(projects).map(([name, { task }]) => [`${name}#build`, task])),
  }));
  // Counts the builds that ran, as opposed to those restored from the cache.
  await writeFile(join(root, 'record.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.argv[2], `${process.argv[3]} ${process.env.BUILD_GATES_TARGET}\\n`);",
  ].join('\n'));
  for (const [name, { out, file = 'main.cjs', plugin = true, ownConfig = true }] of Object.entries(projects)) {
    const dir = join(root, 'apps', name);
    await mkdir(dir, { recursive: true });
    for (const item of ['src', 'webpack.config.js', ...(ownConfig ? ['build-gates.config.js'] : [])]) {
      await cp(join(repo, 'examples/webpack', item), join(dir, item), { recursive: true });
    }
    if (!plugin) {
      await writeFile(join(dir, 'webpack.config.js'), [
        "import config from './webpack.example.js';",
        'export default env => ({ ...config(env), plugins: [] });',
      ].join('\n'));
      await cp(join(repo, 'examples/webpack/webpack.config.js'), join(dir, 'webpack.example.js'));
    }
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name, private: true, type: 'module',
      scripts: {
        build: `node ../../record.mjs ${runs} ${name} && webpack --no-cache --output-path ${out} --output-filename ${file}`,
      },
    }));
  }
}

const ran = async name => (await readFile(runs, 'utf8').catch(() => '')).split('\n')
  .filter(line => line.startsWith(`${name} `));

/** Run the project's build for `target` through Turborepo, with its local cache. */
function build(name, target, options) {
  return run([turbo, 'run', 'build', `--filter=${name}`, '--output-logs=errors-only'],
    { env: { BUILD_GATES_TARGET: target }, ...options });
}
const output = (name, ...path) => run([join(root, 'apps', name, ...path)]).stdout;

async function verifyGuided() {
  build('web', 'E2');
  build('web', 'E3');
  assert.deepEqual(await ran('web'), ['web E2', 'web E3']);
  // The same inputs restore from the cache.
  await rm(join(root, 'apps/web/dist'), { recursive: true });
  build('web', 'E2');
  assert.deepEqual(await ran('web'), ['web E2', 'web E3']);
  assert.equal(output('web', 'dist/E2/main.cjs'), expectedOutput('E2'));
  build('web', 'E3');
  assert.equal(output('web', 'dist/E3/main.cjs'), expectedOutput('E3'));
  assert.deepEqual(await ran('web'), ['web E2', 'web E3']);
  // A config edit is an input change, so it rebuilds.
  await writeFile(join(root, 'apps/web/build-gates.config.js'), `${configSource(['E0', 'E1', 'E2', 'E3'])}\n// edited\n`);
  build('web', 'E2');
  assert.deepEqual(await ran('web'), ['web E2', 'web E3', 'web E2']);
  assert.equal(output('web', 'dist/E2/main.cjs'), expectedOutput('E2'));
  console.log('turborepo: with the target and config as inputs, another target or a config edit rebuilt; the same inputs restored from the cache');
}

async function verifyUndeclared() {
  build('undeclared', 'E2', { fails: /\[BG001\]/ });
  await assertMissing(join(root, 'apps/undeclared/dist/main.cjs'));
  console.log('turborepo: without the target as an input, strict env mode kept it from the task, which failed with BG001 without output');
}

async function verifyNaive() {
  build('naive', 'E2');
  assert.equal(output('naive', 'dist/main.cjs'), expectedOutput('E2'));
  // Passed through but not hashed, the target does not change the cache key.
  build('naive', 'E3');
  assert.equal(output('naive', 'dist/main.cjs'), expectedOutput('E2'));
  assert.deepEqual(await ran('naive'), ['naive E2']);
  console.log('turborepo: with the target passed through but not an input, an E3 run restored the E2 build');
}

async function verifyRemoved() {
  // Twice: a failed task is not cached, so the second run fails too.
  for (let attempt = 0; attempt < 2; attempt++) {
    build('bare', 'E3', { fails: resolutionError });
    await assertMissing(join(root, 'apps/bare/dist/E3/main.cjs'));
  }
  assert.deepEqual(await ran('bare'), ['bare E3', 'bare E3']);
  console.log('turborepo: with the guide\'s task and the plugin removed, the build failed without output each time, and nothing was cached');
}

async function verifyShared() {
  // Each build cleans the directory; a restore only writes its own files.
  const files = async () => (await readdir(join(root, 'apps/shared/dist'))).filter(name => name.endsWith('.cjs')).sort();
  build('shared', 'E2');
  build('shared', 'E3');
  assert.deepEqual(await files(), ['E3.cjs']);
  build('shared', 'E2');
  assert.deepEqual(await ran('shared'), ['shared E2', 'shared E3']);
  assert.deepEqual(await files(), ['E2.cjs', 'E3.cjs']);
  assert.equal(output('shared', 'dist/E3.cjs'), expectedOutput('E3'));
  console.log('turborepo: in one output directory for every target, restoring the E2 build left the E3 build\'s files');
}

async function verifyInherited() {
  const names = ['inherit', 'perapp'];
  for (const name of names) {
    build(name, 'E2');
    build(name, 'E2');
    assert.equal(output(name, 'dist/E2/main.cjs'), expectedOutput('E2'));
  }
  await writeFile(join(root, 'build-gates.config.js'), `${configSource(['E0', 'E1', 'E2', 'E3'])}\n// edited\n`);
  for (const name of names) build(name, 'E2');
  // With the workspace root's config as an input, its edit rebuilt the app.
  assert.deepEqual(await ran('inherit'), ['inherit E2', 'inherit E2']);
  // With the per-app path, the edit changed no input, and Turborepo restored the old build.
  assert.deepEqual(await ran('perapp'), ['perapp E2']);
  console.log('turborepo: for an app that uses the workspace root\'s config, declaring it with $TURBO_ROOT$ made its edit rebuild; the per-app path restored the old build');
}

try {
  await prepare();
  await verifyGuided();
  await verifyUndeclared();
  await verifyNaive();
  await verifyRemoved();
  await verifyShared();
  await verifyInherited();
} finally {
  await rm(root, { recursive: true, force: true });
}
