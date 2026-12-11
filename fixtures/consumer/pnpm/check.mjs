// build-gates under pnpm (issue #25). Installs the packed package with pnpm
// into a workspace of two apps, a Webpack one and a Vite one, each with its
// own config under a root config that would reject them. Hoisting is off, so
// anything build-gates loads that it does not declare fails to resolve.
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { assertHostVersions, minimumReleaseAgeDays, spec } from '../hosts.mjs';
import {
  assertMissing, cleanEnv, configSource, createRoot, expectedOutput, packageTarball, repo,
  resolutionError, runIn, verifySource,
} from '../support.mjs';

const require = createRequire(import.meta.url);
const pnpm = join(dirname(require.resolve('pnpm/package.json')), 'bin/pnpm.mjs');
const root = await createRoot('pnpm');
// pnpm reads npm_config_* as its own settings; npm run sets several.
const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([name]) => !/^npm_/i.test(name)));
const npmRun = runIn(root, cleanEnv());
const run = runIn(root, env);

const version = name => spec(name).slice(name.length + 1);
const apps = {
  web: {
    example: 'webpack',
    files: ['src', 'build-gates.config.js', 'webpack.config.js'],
    hosts: ['webpack', 'webpack-cli'],
    // The example config with the plugin removed.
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

const pnpmIn = (app, args, options) => run([pnpm, '--filter', app, ...args], options);

async function prepare() {
  const tarball = await packageTarball(root, npmRun);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'pnpm-consumer', private: true }));
  await writeFile(join(root, 'pnpm-workspace.yaml'), [
    'packages: [apps/*]',
    // Off, so a package resolves only what it declares.
    'hoist: false',
    'engineStrict: true',
    // Skip versions too new to be installable everywhere yet, as the npm installs do.
    `minimumReleaseAge: ${minimumReleaseAgeDays * 24 * 60}`,
    'storeDir: .pnpm-store',
    'cacheDir: .pnpm-cache',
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
  run([pnpm, 'install', '--ignore-scripts', '--reporter', 'append-only']);
  for (const [name, { hosts }] of Object.entries(apps)) assertHostVersions(hosts, join(root, 'apps', name));
  // Isolated: nothing but the workspace's own metadata at the root.
  const top = (await readdir(join(root, 'node_modules'))).filter(name => !name.startsWith('.'));
  assert.deepEqual(top, [], 'pnpm hoisted packages to the workspace root');
  const modules = JSON.parse(await readFile(join(root, 'node_modules/.modules.yaml'), 'utf8'));
  assert.deepEqual([modules.nodeLinker, modules.hoistedDependencies], ['isolated', {}],
    'pnpm hoisted dependencies');
}

async function verifyWeb() {
  for (const target of ['E2', 'E3']) {
    pnpmIn('web', ['exec', 'webpack', '--env', `target=${target}`]);
    const bundle = join(root, 'apps/web/dist/main.cjs');
    await verifySource(await readFile(bundle, 'utf8'), target);
    assert.equal(run([bundle]).stdout, expectedOutput(target));
  }
  // Controls: without the plugin, or without a target, nothing is written.
  const none = join(root, 'apps/web/out-none');
  pnpmIn('web', ['exec', 'webpack', '--config', 'webpack.no-plugin.config.js', '--env', 'target=E3',
    '--output-path', none], { fails: resolutionError });
  pnpmIn('web', ['exec', 'webpack', '--output-path', none], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('pnpm: the Webpack app built E2 and E3 with its own config; without the plugin or a target it failed without output');
}

async function verifySite() {
  for (const target of ['E2', 'E3']) {
    pnpmIn('site', ['exec', 'vite', 'build', '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: target } });
    const assets = join(root, 'apps/site/dist/assets');
    const [script] = (await readdir(assets)).filter(name => name.endsWith('.js'));
    const code = await readFile(join(assets, script), 'utf8');
    await verifySource(code, target);
    assert.ok(code.includes(target === 'E3' ? 'new checkout' : 'classic checkout'));
  }
  const none = join(root, 'apps/site/out-none');
  pnpmIn('site', ['exec', 'vite', 'build', '--config', 'vite.no-plugin.config.js', '--outDir', none,
    '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: 'E3' }, fails: resolutionError });
  pnpmIn('site', ['exec', 'vite', 'build', '--outDir', none, '--logLevel', 'warn'], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('pnpm: the Vite app built E2 and E3 with its own config; without the plugin or a target it failed without output');
}

function verifyCli() {
  for (const app of Object.keys(apps)) {
    pnpmIn(app, ['exec', 'build-gates', 'validate', '--all-targets', 'src']);
    const { output } = pnpmIn(app, ['exec', 'build-gates', 'doctor'], { env: { BUILD_GATES_TARGET: 'E3' } });
    assert.doesNotMatch(output, /^fail\b/m, output);
    assert.match(output, /^ok +config +build-gates\.config\.js: E0, E1, E2, E3$/m, output);
    for (const host of apps[app].hosts.filter(name => name !== 'webpack-cli')) {
      assert.match(output, new RegExp(`^ok +${host} +${host} ${version(host).replaceAll('.', '\\.')},`, 'm'), output);
    }
    pnpmIn(app, ['exec', 'build-gates', 'scan', 'dist', '--allow-map-sources', '--forbid', 'classic checkout']);
  }
  console.log('pnpm: validate, doctor, and scan ran in each app');
}

try {
  await prepare();
  await verifyWeb();
  await verifySite();
  verifyCli();
} finally {
  await rm(root, { recursive: true, force: true });
}
