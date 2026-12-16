// build-gates under Yarn Plug'n'Play (issues #78 and #79). Installs the
// packed package with Yarn 4 and `nodeLinker: pnp` into a workspace of two
// apps, a Webpack one and a Vite one, each with its own config under a root
// config that would reject them. There is no node_modules: everything
// resolves through .pnp.cjs, which Yarn loads into every command it runs.
// The Vite app's package.json has no "type", so its ES module config is
// loaded by Node's syntax detection, which PnP's loader bypassed (#78).
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { minimumReleaseAgeDays, spec } from '../hosts.mjs';
import {
  assertMissing, cleanEnv, configSource, createRoot, expectedOutput, packageTarball, repo,
  resolutionError, runIn, verifySource,
} from '../support.mjs';

const require = createRequire(import.meta.url);
const yarn = join(dirname(require.resolve('@yarnpkg/cli-dist/package.json')), 'bin/yarn.js');
const root = await createRoot('yarn-pnp');
// npm run sets npm_config_* variables; keep them from the Yarn project.
const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([name]) => !/^npm_/i.test(name)));
const npmRun = runIn(root, cleanEnv());
const run = runIn(root, env);

const version = name => spec(name).slice(name.length + 1);
const apps = {
  web: {
    example: 'webpack',
    files: ['src', 'build-gates.config.js', 'webpack.config.js'],
    hosts: ['webpack', 'webpack-cli'],
    type: 'module',
    // A memory cache: on Node 22.23.5 under PnP, Webpack's filesystem cache
    // crashes on a cold cache reading require.cache, with or without Build
    // Gates (docs/compatibility.md).
    setup: ['webpack.pnp.config.js', [
      "import config from './webpack.config.js';",
      "export default env => ({ ...config(env), cache: { type: 'memory' } });",
    ]],
    control: ['webpack.no-plugin.config.js', [
      "import config from './webpack.pnp.config.js';",
      'export default env => ({ ...config(env), plugins: [] });',
    ]],
  },
  site: {
    example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
    hosts: ['vite'],
    // No "type": the ES module config is loaded by syntax detection (#78).
    type: undefined,
    control: ['vite.no-plugin.config.js', [
      "import config from './vite.config.js';",
      'export default { ...config, plugins: [] };',
    ]],
  },
};

const yarnIn = (app, args, options) => run([yarn, 'workspace', app, ...args], options);

async function prepare() {
  const tarball = await packageTarball(root, npmRun);
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'yarn-pnp-consumer', private: true, workspaces: ['apps/*'],
  }));
  await writeFile(join(root, '.yarnrc.yml'), [
    'nodeLinker: pnp',
    // Strict: a package resolves only what it declares.
    'pnpMode: strict',
    'enableGlobalCache: false',
    'enableScripts: false',
    'enableTelemetry: false',
    // Skip versions too new to be installable everywhere yet, as the npm installs do.
    `npmMinimalAgeGate: ${minimumReleaseAgeDays * 24 * 60}`,
    '',
  ].join('\n'));
  await writeFile(join(root, 'yarn.lock'), '');
  // Would reject every app's E0, E1, and E2 calls if the search reached it.
  await writeFile(join(root, 'build-gates.config.js'), configSource(['E3']));
  for (const [name, { example, files, hosts, type, setup, control: [controlFile, controlSource] }] of Object.entries(apps)) {
    const dir = join(root, 'apps', name);
    await mkdir(dir, { recursive: true });
    for (const file of files) {
      await cp(join(repo, 'examples', example, file), join(dir, file), { recursive: true });
    }
    await writeFile(join(dir, controlFile), controlSource.join('\n'));
    if (setup) await writeFile(join(dir, setup[0]), setup[1].join('\n'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name, private: true, ...(type ? { type } : {}),
      devDependencies: {
        'build-gates': `file:../../${tarball}`,
        ...Object.fromEntries(hosts.map(host => [host, version(host)])),
      },
    }));
  }
  // Yarn makes installs immutable on CI; this one writes a new lockfile.
  run([yarn, 'install', '--no-immutable']);
  // Plug'n'Play: a .pnp.cjs at the root, and no node_modules in the project.
  // Yarn unpacks packages with native binaries under .yarn/unplugged.
  const entries = await readdir(root, { recursive: true });
  assert.ok(entries.includes('.pnp.cjs'), 'Yarn did not write .pnp.cjs');
  assert.deepEqual(entries.filter(name => /(^|[\\/])node_modules$/.test(name) && !name.startsWith('.yarn')), [],
    'Yarn wrote a node_modules directory');
  for (const [name, { hosts }] of Object.entries(apps)) {
    for (const host of hosts) {
      const { stdout } = yarnIn(name, ['node', '-p', `require('${host}/package.json').version`]);
      assert.equal(stdout.trim(), version(host), `${name} resolves ${host}`);
    }
  }
}

async function verifyWeb() {
  for (const target of ['E2', 'E3']) {
    yarnIn('web', ['exec', 'webpack', '--config', 'webpack.pnp.config.js', '--env', `target=${target}`]);
    const bundle = join(root, 'apps/web/dist/main.cjs');
    await verifySource(await readFile(bundle, 'utf8'), target);
    assert.equal(run([bundle]).stdout, expectedOutput(target));
  }
  // Controls: without the plugin, or without a target, nothing is written.
  const none = join(root, 'apps/web/out-none');
  yarnIn('web', ['exec', 'webpack', '--config', 'webpack.no-plugin.config.js', '--env', 'target=E3',
    '--output-path', none], { fails: resolutionError });
  yarnIn('web', ['exec', 'webpack', '--config', 'webpack.pnp.config.js', '--output-path', none], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('Yarn PnP: the Webpack app built E2 and E3 with its own config; without the plugin or a target it failed without output');
}

async function verifySite() {
  for (const target of ['E2', 'E3']) {
    yarnIn('site', ['exec', 'vite', 'build', '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: target } });
    const assets = join(root, 'apps/site/dist/assets');
    const [script] = (await readdir(assets)).filter(name => name.endsWith('.js'));
    const code = await readFile(join(assets, script), 'utf8');
    await verifySource(code, target);
    assert.ok(code.includes(target === 'E3' ? 'new checkout' : 'classic checkout'));
  }
  const none = join(root, 'apps/site/out-none');
  yarnIn('site', ['exec', 'vite', 'build', '--config', 'vite.no-plugin.config.js', '--outDir', none,
    '--logLevel', 'warn'], { env: { BUILD_GATES_TARGET: 'E3' }, fails: resolutionError });
  yarnIn('site', ['exec', 'vite', 'build', '--outDir', none, '--logLevel', 'warn'], { fails: /\[BG001\]/ });
  await assertMissing(none);
  console.log('Yarn PnP: the Vite app, with an ES module config and no "type", built E2 and E3; without the plugin or a target it failed without output');
}

function verifyCli() {
  for (const app of Object.keys(apps)) {
    yarnIn(app, ['exec', 'build-gates', 'validate', '--all-targets', 'src']);
    const { output } = yarnIn(app, ['exec', 'build-gates', 'doctor'], { env: { BUILD_GATES_TARGET: 'E3' } });
    assert.doesNotMatch(output, /^fail\b/m, output);
    assert.doesNotMatch(output, /no supported host installed/, output);
    assert.match(output, /^ok +config +build-gates\.config\.js: E0, E1, E2, E3$/m, output);
    for (const host of apps[app].hosts.filter(name => name !== 'webpack-cli')) {
      assert.match(output, new RegExp(`^ok +${host} +${host} ${version(host).replaceAll('.', '\\.')},`, 'm'), output);
    }
    yarnIn(app, ['exec', 'build-gates', 'scan', 'dist', '--allow-map-sources', '--forbid', 'classic checkout']);
  }
  console.log('Yarn PnP: validate, doctor, and scan ran in each app; doctor found the installed hosts');
}

try {
  await prepare();
  await verifyWeb();
  await verifySite();
  verifyCli();
} finally {
  await rm(root, { recursive: true, force: true });
}
