// build-gates installed with Bun's package manager. Installs the packed
// package with `bun install` into a workspace of two apps, a Webpack one and
// a Vite one, each with its own config under a root config that would reject
// them, and runs the hosts and the CLI with Node. Bun's runtime and bundler
// are not tested.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { minimumReleaseAgeDays, spec } from '../hosts.mjs';
import {
  assertMissing, cleanEnv, configSource, createRoot, expectedOutput, packageTarball, repo,
  resolutionError, runIn, verifySource, installedBin, removeRoot,
} from '../support.mjs';

const require = createRequire(import.meta.url);
// The bun package's postinstall script moves the platform package's binary
// into bun/bin/bun.exe; without install scripts, it stays where it was.
const arch = { x64: 'x64', arm64: 'aarch64' }[process.arch];
const bun = [
  join(dirname(require.resolve('bun/package.json')), 'bin/bun.exe'),
  join(dirname(require.resolve(`@oven/bun-${process.platform === 'win32' ? 'windows' : process.platform}-${arch}/package.json`)),
    process.platform === 'win32' ? 'bin/bun.exe' : 'bin/bun'),
].find(file => existsSync(file) && statSync(file).size > 1_000_000);
assert.ok(bun, 'no Bun binary installed; run npm ci');
const root = await createRoot('bun');
// npm run sets npm_config_* variables; keep them from the Bun project.
const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([name]) => !/^npm_/i.test(name)));
const npmRun = runIn(root, cleanEnv());
const run = runIn(root, env);

function bunInstall() {
  const result = spawnSync(bun, ['install', '--no-progress'], {
    cwd: root, encoding: 'utf8', env, timeout: 120_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

const version = name => spec(name).slice(name.length + 1);
const apps = {
  web: {
    example: 'webpack',
    files: ['src', 'build-gates.config.js', 'webpack.config.js'],
    hosts: ['webpack', 'webpack-cli'],
    control: ['webpack.no-plugin.config.js', [
      "import config from './webpack.config.js';",
      'export default env => ({ ...config(env), plugins: [] });',
    ]],
  },
  site: {
    example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
    hosts: ['vite'],
    control: ['vite.no-plugin.config.js', [
      "import config from './vite.config.js';",
      'export default { ...config, plugins: [] };',
    ]],
  },
};

/** Run a package's bin from an app with Node, as `bun run` would for a Node script. */
const bin = (app, name, args, options) => {
  const modules = join(root, 'apps', app, 'node_modules');
  // Bun's links on Windows are programs, not scripts for Node.
  const file = process.platform === 'win32' ? join(modules, name, 'bin', `${name}.js`) : join(modules, '.bin', name);
  return runIn(join(root, 'apps', app), env)([file, ...args], options);
};

async function prepare() {
  const tarball = await packageTarball(root, npmRun);
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'bun-consumer', private: true, workspaces: ['apps/*'],
  }));
  // Skip versions too new to be installable everywhere yet, as the npm installs do.
  await writeFile(join(root, 'bunfig.toml'), [
    '[install]',
    `minimumReleaseAge = ${minimumReleaseAgeDays * 86_400}`,
    '',
  ].join('\n'));
  // Would reject every app's E0, E1, and E2 calls if the search reached it.
  await writeFile(join(root, 'build-gates.config.js'), configSource(['E3']));
  for (const [name, { example, files, hosts, control: [controlFile, controlSource] }] of Object.entries(apps)) {
    const dir = join(root, 'apps', name);
    await mkdir(dir, { recursive: true });
    for (const file of files) {
      await cp(join(repo, 'examples', example, file), join(dir, file), { recursive: true });
    }
    await writeFile(join(dir, controlFile), controlSource.join('\n'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name, private: true, type: 'module',
      devDependencies: {
        'build-gates': `file:../../${tarball}`,
        ...Object.fromEntries(hosts.map(host => [host, version(host)])),
      },
    }));
  }
  bunInstall();
  assert.ok((await readdir(root)).includes('bun.lock'), 'Bun did not write bun.lock');
  // Bun's default for a new workspace: isolated, with packages under
  // node_modules/.bun and nothing hoisted to the root.
  assert.ok(existsSync(join(root, 'node_modules/.bun')), 'Bun did not use its isolated layout');
  const top = (await readdir(join(root, 'node_modules'))).filter(name => !name.startsWith('.'));
  assert.deepEqual(top, [], `Bun hoisted packages to the workspace root: ${top}`);
  for (const [name, { hosts }] of Object.entries(apps)) {
    for (const host of hosts) {
      const file = join(root, 'apps', name, 'node_modules', host, 'package.json');
      assert.equal(JSON.parse(await readFile(file, 'utf8')).version, version(host), `${name} resolves ${host}`);
    }
  }
}

async function verifyWeb() {
  const app = join(root, 'apps/web');
  for (const target of ['E2', 'E3']) {
    bin('web', 'webpack', ['--env', `target=${target}`]);
    const bundle = join(app, 'dist/main.cjs');
    await verifySource(await readFile(bundle, 'utf8'), target);
    assert.equal(run([bundle]).stdout, expectedOutput(target));
  }
  // Controls: without the plugin, or without a target, nothing is written.
  const none = join(app, 'out-none');
  bin('web', 'webpack', ['--config', 'webpack.no-plugin.config.js', '--env', 'target=E3',
    '--output-path', none], { fails: resolutionError });
  bin('web', 'webpack', ['--output-path', none], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('Bun: the Webpack app built E2 and E3 with its own config; without the plugin or a target it failed without output');
}

async function verifySite() {
  const app = join(root, 'apps/site');
  for (const target of ['E2', 'E3']) {
    bin('site', 'vite', ['build', '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: target } });
    const assets = join(app, 'dist/assets');
    const [script] = (await readdir(assets)).filter(name => name.endsWith('.js'));
    const code = await readFile(join(assets, script), 'utf8');
    await verifySource(code, target);
    assert.ok(code.includes(target === 'E3' ? 'new checkout' : 'classic checkout'));
  }
  const none = join(app, 'out-none');
  bin('site', 'vite', ['build', '--config', 'vite.no-plugin.config.js', '--outDir', none,
    '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: 'E3' }, fails: resolutionError });
  bin('site', 'vite', ['build', '--outDir', none, '--logLevel', 'warn'], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('Bun: the Vite app built E2 and E3 with its own config; without the plugin or a target it failed without output');
}

function verifyCli() {
  for (const app of Object.keys(apps)) {
    const appRun = runIn(join(root, 'apps', app), env);
    const cli = installedBin(join(root, 'apps', app));
    appRun([cli, 'validate', '--all-targets', 'src']);
    const { output } = appRun([cli, 'doctor'], { env: { BUILD_GATES_TARGET: 'E3' } });
    assert.doesNotMatch(output, /^fail\b/m, output);
    assert.match(output, /^ok +config +build-gates\.config\.js: E0, E1, E2, E3$/m, output);
    for (const host of apps[app].hosts.filter(name => name !== 'webpack-cli')) {
      assert.match(output, new RegExp(`^ok +${host} +${host} ${version(host).replaceAll('.', '\\.')},`, 'm'), output);
    }
    appRun([cli, 'scan', 'dist', '--allow-map-sources', '--forbid', 'classic checkout']);
  }
  console.log('Bun: validate, doctor, and scan ran in each app');
}

try {
  await prepare();
  await verifyWeb();
  await verifySite();
  verifyCli();
} finally {
  await removeRoot(root);
}
