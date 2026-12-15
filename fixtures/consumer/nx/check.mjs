// The task-runner cache guidance in docs/guide/setup.md, under Nx (issue
// #25). Two copies of the Webpack example: `web` declares the target and the
// config as inputs, as the guide says; `naive` declares only its files. A
// build for another target must rerun `web`, and does restore a stale build
// of `naive`, which shows the cache is in use. `inherit` has no config of
// its own and uses the workspace root's, declared as the guide says for that
// case; `projectRoot` declares the per-app path instead, which names no file,
// so a root config edit restores a stale build (issue #62).
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { spec, toolSpec } from '../hosts.mjs';
import { cleanEnv, configSource, createRoot, expectedOutput, prepareConsumer, repo, runIn } from '../support.mjs';

const root = await createRoot('nx');
const run = runIn(root, {
  ...cleanEnv(), NX_DAEMON: 'false', NX_NO_CLOUD: 'true', NX_TUI: 'false', NX_INTERACTIVE: 'false',
  NX_CACHE_DIRECTORY: join(root, '.nx/cache'), NX_WORKSPACE_DATA_DIRECTORY: join(root, '.nx/workspace-data'),
});
const nx = join(root, 'node_modules/nx/dist/bin/nx.js');
const runs = join(root, 'runs.log');

// The guide's inputs and outputs, and a project that leaves the target out.
const projects = {
  web: ['default', { env: 'BUILD_GATES_TARGET' }, '{projectRoot}/build-gates.config.js'],
  naive: ['default'],
  inherit: ['default', { env: 'BUILD_GATES_TARGET' }, '{workspaceRoot}/build-gates.config.js'],
  projectRoot: ['default', { env: 'BUILD_GATES_TARGET' }, '{projectRoot}/build-gates.config.js'],
};
// Projects without a config of their own, which use the workspace root's.
const inheriting = new Set(['inherit', 'projectRoot']);

async function prepare() {
  await prepareConsumer({
    root, run, example: 'webpack', files: [],
    packages: [spec('webpack'), spec('webpack-cli'), toolSpec('nx')],
  });
  await writeFile(join(root, 'build-gates.config.js'), configSource(['E0', 'E1', 'E2', 'E3']));
  await writeFile(join(root, 'nx.json'), JSON.stringify({ namedInputs: { default: ['{projectRoot}/**/*'] } }));
  // Counts the builds that ran, as opposed to those restored from the cache.
  await writeFile(join(root, 'record.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.argv[2], `${process.argv[3]} ${process.env.BUILD_GATES_TARGET}\\n`);",
  ].join('\n'));
  for (const [name, inputs] of Object.entries(projects)) {
    const dir = join(root, 'apps', name);
    await mkdir(dir, { recursive: true });
    const files = ['src', 'webpack.config.js', ...(inheriting.has(name) ? [] : ['build-gates.config.js'])];
    for (const file of files) {
      await cp(join(repo, 'examples/webpack', file), join(dir, file), { recursive: true });
    }
    await writeFile(join(dir, 'project.json'), JSON.stringify({
      name,
      targets: {
        build: {
          executor: 'nx:run-commands',
          cache: true,
          inputs,
          outputs: ['{workspaceRoot}/dist/{projectRoot}'],
          options: {
            cwd: `apps/${name}`,
            command: `node ../../record.mjs ${runs} ${name} && node ../../node_modules/webpack-cli/bin/cli.js --output-path ../../dist/apps/${name} --no-cache`,
          },
        },
      },
    }));
  }
}

const ran = async () => (await readFile(runs, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);

/** Run the project's build for `target` and return what its output prints. */
async function build(name, target) {
  run([nx, 'run', `${name}:build`, '--outputStyle=static'], { env: { BUILD_GATES_TARGET: target } });
  return run([join(root, 'dist/apps', name, 'main.cjs')]).stdout;
}

async function verifyGuided() {
  assert.equal(await build('web', 'E2'), expectedOutput('E2'));
  assert.equal(await build('web', 'E3'), expectedOutput('E3'));
  assert.deepEqual(await ran(), ['web E2', 'web E3']);
  // The same inputs restore from the cache.
  assert.equal(await build('web', 'E2'), expectedOutput('E2'));
  assert.deepEqual(await ran(), ['web E2', 'web E3']);
  // A config edit is an input change, so it rebuilds.
  await writeFile(join(root, 'apps/web/build-gates.config.js'),
    `${configSource(['E0', 'E1', 'E2', 'E3'])}\n// edited\n`);
  assert.equal(await build('web', 'E2'), expectedOutput('E2'));
  assert.deepEqual(await ran(), ['web E2', 'web E3', 'web E2']);
  console.log('nx: with the target and config as inputs, another target or a config edit rebuilt; the same inputs restored from the cache');
}

async function verifyNaive() {
  assert.equal(await build('naive', 'E2'), expectedOutput('E2'));
  // Without the target as an input, Nx restores the E2 build for E3.
  assert.equal(await build('naive', 'E3'), expectedOutput('E2'));
  assert.deepEqual((await ran()).filter(line => line.startsWith('naive')), ['naive E2']);
  console.log('nx: without the target as an input, an E3 run restored the E2 build');
}

async function verifyInherited() {
  for (const name of inheriting) {
    assert.equal(await build(name, 'E2'), expectedOutput('E2'));
    assert.equal(await build(name, 'E2'), expectedOutput('E2'));
  }
  await writeFile(join(root, 'build-gates.config.js'), `${configSource(['E0', 'E1', 'E2', 'E3'])}\n// edited\n`);
  for (const name of inheriting) assert.equal(await build(name, 'E2'), expectedOutput('E2'));
  const lines = await ran();
  // With the workspace root's config as an input, its edit rebuilt the app.
  assert.deepEqual(lines.filter(line => line.startsWith('inherit ')), ['inherit E2', 'inherit E2']);
  // With the per-app path, the edit changed no input, and Nx restored the old build.
  assert.deepEqual(lines.filter(line => line.startsWith('projectRoot ')), ['projectRoot E2']);
  console.log('nx: for an app that uses the workspace root\'s config, declaring that file made its edit rebuild; the per-app path restored the old build');
}

/** Run build-gates doctor in a project and return its line for the Nx inputs. */
function doctor(name) {
  const { stdout } = runIn(join(root, 'apps', name), cleanEnv())([join(root, 'node_modules/build-gates/cli.js'), 'doctor']);
  const lines = stdout.split('\n');
  const start = lines.findIndex(line => /^\w+\s+nx inputs\s/.test(line));
  assert.ok(start >= 0, stdout);
  const end = lines.findIndex((line, index) => index > start && /^\w+\s{2}/.test(line));
  return lines.slice(start, end).join('\n');
}

/**
 * Issue #62: build-gates doctor compares the config and the files it imports
 * with each Build Gates target's inputs. A warning it gives is real: the file
 * it names does not change the hash. Its suggestion is right: with it, an
 * edit to the file rebuilds.
 */
async function verifyDoctor() {
  assert.match(doctor('web'), /^ok\s+nx inputs\s+build: the inputs cover the config/);
  assert.match(doctor('inherit'), /^ok\s+nx inputs\s+build: the inputs cover the config/);
  assert.match(doctor('projectRoot'),
    /^warn\s+nx inputs\s+build: no input covers build-gates\.config\.js, the config; add "\{workspaceRoot\}\/build-gates\.config\.js"/);
  assert.match(doctor('naive'), /^warn\s+nx inputs\s+no target in apps\/naive\/project\.json declares \{ "env": "BUILD_GATES_TARGET" \}/);

  // The root config takes its environments from a file it imports.
  await mkdir(join(root, 'shared'));
  await writeFile(join(root, 'shared/environments.js'), "export const names = ['E0', 'E1', 'E2', 'E3'];\n");
  await writeFile(join(root, 'build-gates.config.js'), [
    "import { defineConfig } from 'build-gates/config';",
    "import { names } from './shared/environments.js';",
    'export default defineConfig({ environments: names });',
  ].join('\n'));
  assert.match(doctor('inherit'),
    /^warn\s+nx inputs\s+build: no input covers shared\/environments\.js, imported by the config; add "\{workspaceRoot\}\/shared\/environments\.js"/);

  // Without that input, an edit to the imported file restores the old build.
  const count = async () => (await ran()).filter(line => line.startsWith('inherit ')).length;
  await build('inherit', 'E2');
  const before = await count();
  await writeFile(join(root, 'shared/environments.js'), "export const names = ['E0', 'E1', 'E2', 'E3'];\n// edited\n");
  await build('inherit', 'E2');
  assert.equal(await count(), before, 'an edit to an undeclared import rebuilt');

  // With the input doctor suggests, doctor is satisfied and the edit rebuilds.
  const projectFile = join(root, 'apps/inherit/project.json');
  const project = JSON.parse(await readFile(projectFile, 'utf8'));
  project.targets.build.inputs.push('{workspaceRoot}/shared/environments.js');
  await writeFile(projectFile, JSON.stringify(project));
  assert.match(doctor('inherit'), /^ok\s+nx inputs\s+build: the inputs cover the config and the file it imports \(1\)/);
  await build('inherit', 'E2');
  const declared = await count();
  await writeFile(join(root, 'shared/environments.js'), "export const names = ['E0', 'E1', 'E2', 'E3'];\n// edited again\n");
  await build('inherit', 'E2');
  assert.equal(await count(), declared + 1, 'an edit to a declared import restored the old build');
  console.log('nx: build-gates doctor accepted the guide\'s inputs, and named the per-app path, a project without the target, and an undeclared import; that import\'s edit restored the old build until doctor\'s suggested input was added');
}

try {
  await prepare();
  await verifyGuided();
  await verifyNaive();
  await verifyInherited();
  await verifyDoctor();
} finally {
  await rm(root, { recursive: true, force: true });
}
