// The README's quick start, built as it is written (issue #203): both
// environments, then each way it says a build fails. The npm README has to
// show the same code.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { spec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, runIn } from '../support.mjs';

const root = await createRoot('readme');
const run = runIn(root, { ...cleanEnv(), NO_COLOR: '1' });
const read = path => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
const [readme, packageReadme] = await Promise.all([read('README.md'), read('packages/build-gates/README.md')]);
const codeIn = text => Object.fromEntries([...text.matchAll(/^```js\n\/\/ (\S+)\n([\s\S]*?)^```$/gm)].map(([, path, code]) => [path, code]));
const shown = codeIn(readme);
assert.deepEqual(Object.keys(shown), ['src/main.js', 'build-gates.config.js', 'vite.config.js']);
assert.deepEqual(codeIn(packageReadme), shown, 'the npm README shows other code than the README');
for (const [path, code] of Object.entries(shown)) assert.equal(await read(`examples/starter/${path}`), code, `examples/starter/${path} differs from the README`);
/** The error lines that the README shows, with `[...]` and `...` for any text. */
const quoted = [...readme.matchAll(/^```console\n([\s\S]*?)^```$/gm)].flatMap(([, text]) => text.split('\n')).filter(line => line && !line.startsWith('$'));
const pattern = line => new RegExp(line.split(/\[\.\.\.\]|\.\.\./).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\n]*'));
const [noPlugin, noTarget, unknownName] = quoted;

const build = (target, options) => run([join(root, 'node_modules/vite/bin/vite.js'), 'build'], { env: target ? { BUILD_GATES_TARGET: target } : {}, ...options });
async function output(target) {
  await rm(join(root, 'dist'), { recursive: true, force: true });
  build(target);
  const names = (await readdir(join(root, 'dist'), { recursive: true })).filter(name => name.endsWith('.js'));
  return (await Promise.all(names.map(name => readFile(join(root, 'dist', name), 'utf8')))).join('\n');
}

try {
  await prepareConsumer({ root, run, example: 'vite', files: [], packages: [spec('vite')] });
  const files = {
    ...shown,
    'index.html': '<!doctype html>\n<script type="module" src="/src/main.js"></script>\n',
    'src/debug-panel.js': await read('examples/starter/src/debug-panel.js'),
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  assert.match(await output('qa'), /debug panel/);
  assert.doesNotMatch(await output('prod'), /debug panel/);

  assert.equal(quoted.length, 3, quoted.join('\n'));
  build(undefined, { fails: pattern(noTarget) });
  await writeFile(join(root, 'src/main.js'), shown['src/main.js'].replace("env('qa')", "env('prd')"));
  build('prod', { fails: pattern(unknownName) });
  await writeFile(join(root, 'src/main.js'), shown['src/main.js']);
  await writeFile(join(root, 'vite.config.js'), shown['vite.config.js'].replace('buildGates()', ''));
  build('prod', { fails: pattern(noPlugin) });
  console.log('readme: the quick start ships the debug panel only to qa, and fails without the plugin, without a target and with an unknown name, with the messages it shows');
} finally {
  await removeRoot(root);
}
