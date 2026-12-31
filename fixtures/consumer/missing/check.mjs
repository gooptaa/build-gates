// The messages that docs/guide/errors.md quotes for a build without the
// plugin, so that someone who searches for one finds the page. Each tool here
// runs without Build Gates, has to fail, and has to print what the page says.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hostSetName, spec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, runIn } from '../support.mjs';

const root = await createRoot('missing');
// esbuild has its own app: the oldest Vite and the oldest esbuild here can't be
// installed together.
const esbuildRoot = await createRoot('missing-esbuild');
const guide = await readFile(fileURLToPath(new URL('../../../docs/guide/errors.md', import.meta.url)), 'utf8');

const gated = "import { env } from 'build-gates/compile-time';\nconsole.log(env('qa') ? 'new' : 'old');\n";
const files = {
  'src/checkout.js': gated,
  'index.html': '<script type="module" src="/src/checkout.js"></script>\n',
  'webpack.mjs': "import webpack from 'webpack';\nconst bundle = webpack;\n",
  'rspack.mjs': "import { rspack } from '@rspack/core';\nconst bundle = rspack;\n",
  'esbuild.mjs': "import { build } from 'esbuild';\nawait build({ entryPoints: ['src/checkout.js'], bundle: true, outdir: 'dist' }).catch(() => process.exit(1));\n",
  'rollup.config.mjs': "import { failOnUnresolvedImport } from 'build-gates/rollup';\n" +
    "export default { input: 'src/checkout.js', output: { dir: 'dist' }, onwarn: failOnUnresolvedImport };\n",
  'src/checkout.vitest.js': `import { test } from 'vitest';\n${gated}test('checkout', () => {});\n`,
  'vitest.config.mjs': "export default { test: { include: ['src/checkout.vitest.js'] } };\n",
  'src/checkout.jest.cjs': "const { env } = require('build-gates/compile-time');\ntest('checkout', () => env('qa'));\n",
  'jest.config.cjs': "module.exports = { testMatch: ['**/checkout.jest.cjs'], transform: {} };\n",
};
for (const name of ['webpack.mjs', 'rspack.mjs']) {
  files[name] += "bundle({ mode: 'production', context: import.meta.dirname, entry: './src/checkout.js' }, (error, stats) => {\n" +
    "  console.error(error ?? stats.toString('errors-only'));\n  process.exit(error || stats.hasErrors() ? 1 : 0);\n});\n";
}

const module = path => join(root, 'node_modules', path);
// The commands to run for each row of the page's table.
const commands = {
  Webpack: [[join(root, 'webpack.mjs')]],
  Rspack: [[join(root, 'rspack.mjs')]],
  Rollup: [[module('rollup/dist/bin/rollup'), '--config', 'rollup.config.mjs']],
  'Vite, Vitest': [
    [module('vite/bin/vite.js'), 'build'],
    // A server build, where Vite leaves packages that it can resolve to Node.
    [module('vite/bin/vite.js'), 'build', '--ssr', 'src/checkout.js'],
    [module('vitest/vitest.mjs'), 'run'],
  ],
  esbuild: [[join(esbuildRoot, 'esbuild.mjs')]],
  Jest: [[module('jest/bin/jest.js')]],
  'Node.js, running the source': [[join(root, 'src/checkout.js')]],
};

/** What a command that has to fail printed, on one line without colors, box drawing or backslashes. */
function failure(args) {
  let output;
  try {
    runIn(args[0].startsWith(esbuildRoot) ? esbuildRoot : root, cleanEnv())(args);
  } catch (error) {
    output = error.message;
  }
  assert.ok(output, `${args.join(' ')} succeeded without the plugin`);
  return flat(output.replaceAll('\\', '/').replace(/\u001b\[[\d;]*m/g, '').replace(/[│×╰─▶╭]/g, ' '));
}
const flat = text => text.replace(/\s+/g, ' ');

try {
  for (const [dir, packages] of [
    [root, ['webpack', '@rspack/core', 'rollup', 'vite', 'vitest', 'jest']],
    [esbuildRoot, ['esbuild']],
  ]) {
    await prepareConsumer({ root: dir, run: runIn(dir, cleanEnv()), example: 'vite', files: [], packages: packages.map(spec) });
    await mkdir(join(dir, 'src'), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      await writeFile(join(dir, path), text);
    }
  }
  // Anything else here can make a build without the plugin succeed (ADR 0001).
  const { exports } = JSON.parse(await readFile(module('build-gates/package.json'), 'utf8'));
  assert.deepEqual(Object.keys(exports['./compile-time']), ['types']);

  const section = guide.slice(guide.indexOf('## Missing integration'), guide.indexOf('## Config and target'));
  const rows = [...section.matchAll(/^\| ([^|]+) \| `([^`]+)`/gm)].map(([, tool, message]) => [tool, message]);
  assert.deepEqual(rows.map(([tool]) => tool), Object.keys(commands));
  const wrong = [];
  for (const [tool, message] of rows) {
    // `...` on the page stands for a path or a list that depends on the project.
    const parts = message.split('...').map(part => flat(part).trim());
    for (const args of commands[tool]) {
      const output = failure(args);
      let at = 0;
      for (const part of parts) {
        const found = output.indexOf(part, at);
        if (found === -1) {
          wrong.push(`${tool}, ${args.slice(1).join(' ')}: no "${part}" in\n${output.slice(0, 1500)}`);
          break;
        }
        at = found + part.length;
      }
    }
  }
  assert.equal(wrong.length, 0, `docs/guide/errors.md quotes messages that the ${hostSetName} hosts don't print:\n${wrong.join('\n\n')}`);
  console.log(`missing: ${rows.length} quoted messages match the ${hostSetName} hosts, and every build without the plugin fails`);
} finally {
  await removeRoot(root);
  await removeRoot(esbuildRoot);
}
