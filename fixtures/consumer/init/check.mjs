// build-gates init (issue #147), followed to the letter: each file it says to
// create or add to gets exactly the code it prints, and then the tool has to
// build each environment, and fail once the plugin is gone again.
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { spec } from '../hosts.mjs';
import { cleanEnv, createRoot, installedBin, prepareConsumer, removeRoot, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('init');
// The oldest Vite and the oldest esbuild here can't be installed together.
const esbuildRoot = await createRoot('init-esbuild');
const env = { ...cleanEnv(), NO_COLOR: '1' };

const gated = "import { env } from 'build-gates/compile-time';\nexport const flow = env('qa') ? 'QA_FLOW' : 'PROD_FLOW';\n";
const testOf = globals => `${globals}import { flow } from './flow.js';\ntest('flow', () => expect(flow).toBe(process.env.EXPECTED));\n`;
const files = {
  'src/flow.js': gated,
  'src/index.js': "import { flow } from './flow.js';\nconsole.log(flow);\n",
  'index.html': '<script type="module" src="/src/index.js"></script>\n',
  'src/flow.test.js': testOf("import { expect, test } from 'vitest';\n"),
  'src/flow.jest.js': testOf(''),
};
const bins = { Webpack: 'webpack/bin/webpack.js', Rspack: '@rspack/cli/bin/rspack.js', Rollup: 'rollup/dist/bin/rollup', Vite: 'vite/bin/vite.js',
  Vitest: 'vitest/vitest.mjs', Jest: 'jest/bin/jest.js' };
const commands = {
  Webpack: file => ['build', '--mode', 'production', '--config', file],
  Rspack: file => ['build', '--mode', 'production', '--config', file],
  Rollup: file => ['--config', file, '--input', 'src/index.js', '--dir', 'dist'],
  Vite: file => ['build', '--config', file],
  Vitest: file => ['run', '--config', file],
  Jest: file => ['--config', file, '--testMatch', '**/*.jest.js'],
};
const runsTests = tool => tool === 'Vitest' || tool === 'Jest';

// The bin is installed in one of the two apps, and runs in a directory under it.
const cli = (dir, args, options) =>
  runIn(dir, env)([installedBin(dir.startsWith(esbuildRoot) ? esbuildRoot : root), ...args], options);
const init = (dir, args = []) => JSON.parse(cli(dir, ['init', ...args, '--format', 'json']).stdout);
const text = async dir => (await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && /\.[cm]?js$/.test(entry.name)).map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');

/** Build or test with a tool for both environments, then fail without the plugin. */
async function verifyTool(dir, tool, args, file) {
  const run = runIn(dir, env);
  const extra = tool === 'Jest' ? { NODE_OPTIONS: '--experimental-vm-modules' } : {};
  for (const [target, own, other] of [['qa', 'QA_FLOW', 'PROD_FLOW'], ['prod', 'PROD_FLOW', 'QA_FLOW']]) {
    await rm(join(dir, 'dist'), { recursive: true, force: true });
    run(args, { env: { ...extra, BUILD_GATES_TARGET: target, EXPECTED: own } });
    if (runsTests(tool)) continue;
    const output = await text(join(dir, 'dist'));
    assert.ok(output.includes(own) && !output.includes(other), `${tool} ${target}`);
  }
  // The same without the plugin; Rollup keeps the onwarn line, as init says to.
  const code = await readFile(join(dir, file), 'utf8');
  await writeFile(join(dir, file), code.replace(/^ {2}(?:plugins: .*|transform: \{\n[\s\S]*?^ {2}\},)$/m, ''));
  assert.notEqual(await readFile(join(dir, file), 'utf8'), code);
  run(args, { env: { ...extra, BUILD_GATES_TARGET: 'qa', EXPECTED: 'QA_FLOW' }, fails: resolutionError });
  await writeFile(join(dir, file), code);
}

async function prepare(dir, packages) {
  await prepareConsumer({ root: dir, run: runIn(dir, env), example: 'vite', files: [], packages: packages.map(spec) });
  await mkdir(join(dir, 'src'), { recursive: true });
  for (const [path, content] of Object.entries(files)) await writeFile(join(dir, path), content);
}

/** An app where no tool has a config yet: init names the files to create. */
async function verifyNewFiles() {
  cli(root, ['init'], { fails: /needs --environments, such as --environments dev,qa,prod/ });
  cli(root, ['init', '--environments', ' , '], { fails: /at least one environment name/ });
  cli(root, ['init', '--environments', 'qa,qa'], { fails: /BG003/ });
  assert.ok(!(await readdir(root)).some(name => name.startsWith('build-gates.config')), 'a failed init wrote a config');

  const result = init(root, ['--environments', 'qa, prod']);
  assert.equal(result.created, true);
  assert.equal(result.configFile, 'build-gates.config.js');
  assert.deepEqual(result.environments, ['qa', 'prod']);
  assert.deepEqual(result.steps.map(({ tool, file }) => [tool, file]), [
    ['Webpack', 'webpack.config.js'], ['Rspack', 'rspack.config.js'], ['Rollup', 'rollup.config.js'], ['Vite', 'vite.config.js'], ['Jest', 'jest.config.js'],
  ]);
  for (const { file, code } of result.steps) await writeFile(join(root, file), code);
  for (const { tool, file } of result.steps) {
    await verifyTool(root, tool, [join(root, 'node_modules', bins[tool]), ...commands[tool](file)], file);
  }
  await verifyTool(root, 'Vitest', [join(root, 'node_modules', bins.Vitest), ...commands.Vitest('vite.config.js')], 'vite.config.js');

  // Again: nothing left to do, and nothing written.
  const before = await readFile(join(root, 'build-gates.config.js'), 'utf8');
  const again = init(root);
  assert.deepEqual([again.created, again.steps, again.problems], [false, [], []]);
  assert.match(cli(root, ['init', '--environments', 'qa,prod']).stdout, /webpack\.config\.js has the plugin for Webpack\./);
  cli(root, ['init', '--environments', 'dev'], { fails: /already lists qa, prod\. init changes no existing file/ });
  assert.equal(await readFile(join(root, 'build-gates.config.js'), 'utf8'), before);
  assert.match(cli(root, ['doctor', '--target', 'qa']).stdout, /ok {4}webpack adapter/);
  console.log('init: following it, Webpack, Rspack, Rollup, Vite, Vitest and Jest build each environment, and fail without the plugin');
}

/** A CommonJS package, whose existing configs use module.exports. */
async function verifyCommonJs() {
  const app = join(root, 'commonjs');
  await mkdir(app);
  for (const path of ['src', 'index.html']) await cp(join(root, path), join(app, path), { recursive: true });
  await writeFile(join(app, 'src/package.json'), '{ "type": "module" }');
  const pkg = { name: 'commonjs', type: 'commonjs', dependencies: { webpack: '*', vitest: '*' } };
  await writeFile(join(app, 'package.json'), JSON.stringify(pkg));
  await writeFile(join(app, 'webpack.config.js'), 'module.exports = {};\n');
  // The config above is another app's to change: naming environments writes one here.
  assert.equal(init(app).configFile.endsWith('/build-gates.config.js'), true);
  const { created, configFile, steps } = init(app, ['--environments', "qa,prod,it's"]);
  assert.deepEqual([created, configFile], [true, 'build-gates.config.mjs']);
  assert.deepEqual(steps.map(({ tool, file }) => [tool, file]), [['Webpack', 'webpack.config.js'], ['Vitest', 'vitest.config.mjs']]);
  assert.match(steps[0].code, /^const \{ BuildGatesPlugin \} = require\(/);
  for (const { tool, file, code } of steps) {
    await writeFile(join(app, file), code);
    await verifyTool(app, tool, [join(root, 'node_modules', bins[tool]), ...commands[tool](file)], file);
  }

  // CommonJS without module.exports, and ES syntax that Vite would take here too.
  const finished = await readFile(join(app, 'webpack.config.js'), 'utf8');
  const syntax = async text => {
    await writeFile(join(app, 'webpack.config.js'), text);
    return /require\(/.test(init(app).steps.find(({ tool }) => tool === 'Webpack').code);
  };
  assert.equal(await syntax("// import nothing\nexports.mode = 'production';\n"), true);
  assert.equal(await syntax("const load = () => import('x');\nexports.load = load;\n"), true);
  assert.equal(await syntax('export default {};\n'), false);
  await writeFile(join(app, 'webpack.config.js'), finished);

  // Jest's config in package.json.
  await writeFile(join(app, 'package.json'), JSON.stringify({ ...pkg, dependencies: { jest: '*', '@swc/jest': '*' }, jest: {} }));
  const [jest] = init(app).steps;
  assert.deepEqual([jest.tool, jest.file], ['Jest', 'package.json']);
  assert.deepEqual(JSON.parse(`{${jest.code}}`).jest.transform, { '\\.[jt]sx?$': ['build-gates/jest', { transformer: '@swc/jest' }] });
  // Or in jest.config.json, which has to stay the only one.
  await writeFile(join(app, 'package.json'), JSON.stringify({ ...pkg, dependencies: { jest: '*' } }));
  await writeFile(join(app, 'jest.config.json'), '{}');
  const [json] = init(app).steps;
  assert.deepEqual([json.tool, json.file], ['Jest', 'jest.config.json']);
  await writeFile(join(app, 'jest.config.json'), json.code);
  for (const [target, expected] of [['qa', 'QA_FLOW'], ['prod', 'PROD_FLOW']]) {
    runIn(app, env)([join(root, 'node_modules', bins.Jest), '--testMatch', '**/*.jest.js'],
      { env: { NODE_OPTIONS: '--experimental-vm-modules', BUILD_GATES_TARGET: target, EXPECTED: expected } });
  }
  assert.deepEqual(init(app).steps, []);
  console.log('init: a CommonJS package gets an .mjs config and require() in its existing files');
}

async function verifyEsbuild() {
  const { steps } = init(esbuildRoot, ['--environments', 'qa,prod']);
  assert.deepEqual(steps.map(({ tool, file }) => [tool, file]), [['esbuild', undefined]]);
  await writeFile(join(esbuildRoot, 'build.mjs'), steps[0].code.replace('  bundle: true,', "  bundle: true, entryPoints: ['src/index.js'], outdir: 'dist', minify: true,"));
  await verifyTool(esbuildRoot, 'esbuild', [join(esbuildRoot, 'build.mjs')], 'build.mjs');
  console.log('init: the esbuild code builds each environment, and fails without the plugin');
}

/**
 * doctor accepts the cache inputs that init prints, for an app's own config and
 * for the workspace's, with the files that it imports.
 */
async function verifyRunners() {
  for (const own of [true, false]) {
    const workspace = join(esbuildRoot, own ? 'own' : 'shared');
    const app = join(workspace, 'apps/shop');
    await mkdir(join(workspace, '.git'), { recursive: true });
    await mkdir(app, { recursive: true });
    await writeFile(join(workspace, 'package.json'), '{ "type": "module" }');
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', scripts: { build: 'x' } }));
    await writeFile(join(workspace, 'nx.json'), '{}');
    await writeFile(join(workspace, 'turbo.json'), '{ "tasks": { "build": {} } }');
    const home = own ? app : workspace;
    init(home, ['--environments', 'qa,prod']);
    await mkdir(join(home, 'gates'));
    await writeFile(join(home, 'gates/names.js'), "export default ['qa', 'prod'];\n");
    await writeFile(join(home, 'build-gates.config.js'), "import environments from './gates/names.js';\nexport default { environments };\n");
    const { steps } = init(app);
    const [nx, turbo] = steps;
    assert.deepEqual(steps.map(({ tool }) => tool), ['Nx', 'Turborepo']);
    for (const { code } of steps) assert.match(code, /build-gates\.config\.js".*gates\/names\.js"/);
    await writeFile(join(app, 'project.json'), `{ "targets": { "build": { "executor": "nx:run-script", ${nx.code} } } }`);
    await writeFile(join(workspace, 'turbo.json'), `{ "tasks": { "build": { ${turbo.code} } } }`);
    const output = cli(app, ['doctor', '--target', 'qa']).stdout;
    assert.match(output, /ok {4}nx inputs/);
    assert.match(output, /ok {4}turborepo inputs/);
    assert.deepEqual(init(app).steps, []);
  }
  // At the workspace's root, they are for the defaults of the projects below.
  const shared = join(esbuildRoot, 'shared');
  const [atRootNx, atRootTurbo] = init(shared).steps.filter(({ tool }) => tool === 'Nx' || tool === 'Turborepo');
  await writeFile(join(shared, 'nx.json'), `{ "targetDefaults": { "build": { ${atRootNx.code} } } }`);
  await writeFile(join(shared, 'turbo.json'), `{ "tasks": { "build": { ${atRootTurbo.code} } } }`);
  await writeFile(join(shared, 'apps/shop/project.json'), '{ "name": "shop", "targets": { "build": { "command": "x", "cache": true } } }');
  const fromRoot = cli(join(shared, 'apps/shop'), ['doctor', '--target', 'qa']).stdout;
  for (const check of ['nx inputs', 'turborepo inputs']) assert.match(fromRoot, new RegExp(`ok {4}${check}`), fromRoot);

  // An Nx workspace inside a Turborepo one: each has its own root.
  const nested = join(esbuildRoot, 'nested');
  const inner = join(nested, 'inner');
  await mkdir(join(nested, '.git'), { recursive: true });
  await mkdir(inner);
  await writeFile(join(nested, 'turbo.json'), '{ "tasks": { "build": {} } }');
  await writeFile(join(inner, 'package.json'), '{ "name": "inner", "type": "module", "scripts": { "build": "x" } }');
  await writeFile(join(inner, 'nx.json'), '{}');
  assert.deepEqual(init(inner, ['--environments', 'qa,prod']).steps.map(({ tool, file }) => [tool, file]), [['Nx', undefined], ['Turborepo', '../turbo.json']]);

  // No input can name a file outside the workspace: doctor's warning stays.
  const app = join(esbuildRoot, 'own/apps/shop');
  await writeFile(join(esbuildRoot, 'names.js'), "export default ['qa', 'prod'];\n");
  await writeFile(join(app, 'build-gates.config.js'), "import environments from '../../../names.js';\nexport default { environments };\n");
  assert.deepEqual(init(app).warnings.map(({ check }) => check), ['nx inputs', 'turborepo inputs']);
  console.log('init: doctor accepts the Nx and Turborepo inputs it prints');
}

try {
  await prepare(root, ['webpack', 'webpack-cli', '@rspack/core', '@rspack/cli', 'rollup', 'vite', 'vitest', 'jest']);
  await prepare(esbuildRoot, ['esbuild']);
  await verifyNewFiles();
  await verifyCommonJs();
  await verifyEsbuild();
  await verifyRunners();
} finally {
  await removeRoot(root);
  await removeRoot(esbuildRoot);
}
